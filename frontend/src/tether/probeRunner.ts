/**
 * 提线探测编排层：把 live2d-stage 的渲染侧能力（ProbeDevice）接到 tether/probe.ts 的纯函数上。
 * 见 `探测提取-完整方案.md` 的 4 个阶段：预提取 → （Modal 确认）→ 深提取 → 对接 → 验证。
 *
 * 这层只做「调用顺序 + 让出主线程 + 组装输入输出」，不含判据（判据全在 probe.ts，可单测）。
 */
import {
  PROBE_SCHEMA,
  applyMeasurement,
  diffRatio,
  measureJobs,
  polFromSignal,
  preExtract,
  SCREEN_EXPECT,
  signalOf,
  summarize,
  type Band,
  type DirSignal,
  type ParamInfo,
  type ProbeTable,
  type Shot,
  type SignalMode,
} from "./probe";

/** 只在头部区域内测、且用轮廓质心的行（头会转，局部模板会跟丢）。 */
const HEAD_ZONE = new Set(["HeadLine.x", "HeadLine.y", "CaptureLine.tilt"]);
/** 只在头部区域内测、且用局部模板跟踪的行（瞳孔位移 1~2px，轮廓完全不动）。 */
const EYE_ZONE = new Set(["EyeLine.x", "EyeLine.y"]);
/** 手臂/肩：模型下半部的局部平移，全帧轮廓会被躯干稀释，用下带 + 局部跟踪。 */
const LIMB_ZONE = new Set([
  "ArmLine.elbowL",
  "ArmLine.wristL",
  "ArmLine.handL",
  "ArmLine.elbowR",
  "ArmLine.wristR",
  "ArmLine.handR",
  "ShoulderLine.y",
]);

/**
 * 眼睛条带：头部框的 34%~62% 高度。
 * 整颗头做轮廓/跟踪会被头发与发饰带偏（yaw 只测出 −5px），眼睛条带是脸上最稳的锚（yaw −8.7px、roll ±21）。
 */
const eyeStrip = (head: Band): Band => {
  const h = head.y1 - head.y0;
  return { x0: head.x0, y0: head.y0 + h * 0.34, x1: head.x1, y1: head.y0 + h * 0.62 };
};

/** 下半身带：模型下部 35% 以下（手臂所在），用于手臂/肩的局部跟踪。 */
const lowerBand = (h: number, w: number): Band => ({ x0: 0, y0: Math.round(h * 0.35), x1: w, y1: h });

/** 渲染侧最小能力（由 live2d-stage 的 handle.probe 提供）。 */
export interface ProbeDevice {
  begin(): void;
  end(): void;
  info(id: string): ParamInfo | null;
  ids(): string[];
  shot(writes: Record<string, number>): Shot;
  headRegion(): { x: number; y: number; w: number; h: number };
  /** 像素分析区域（shot 坐标）。头/眼/歪头行只用这块，其它行不给（全帧）。 */
  headBand(): Band;
}

export interface ProbeMeta {
  slug: string;
  modelHash: string;
}

/** 让出一帧，避免深提取期间页面卡死（20 行 × 3 帧）。 */
const yieldFrame = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });

/** 预提取：只读参数表，不渲染（毫秒级）。 */
export function runPreExtract(device: ProbeDevice, meta: ProbeMeta): ProbeTable {
  const table = preExtract({
    slug: meta.slug,
    modelHash: meta.modelHash,
    lookup: (id) => device.info(id),
    mode: "pre",
  });
  return table;
}

const invert = (sig: DirSignal): DirSignal => ({
  dx: -sig.dx,
  dy: -sig.dy,
  roll: -sig.roll,
  morph: -sig.morph,
  strong: sig.strong,
});

export interface DeepProgress {
  index: number;
  total: number;
  key: string;
  cn: string;
}

/**
 * 深提取：逐 DOF 写「定义点 / 低点 / 高点」各渲染一帧，量可见变化与方向信号。
 * - vis = diff(参数低点帧, 参数高点帧)：满幅可见变化率（形体有没有跟着动）。
 * - pol = 写高点后屏幕方向是否等于期望方向（是 → +1，反 → −1）。
 *   写高点信号太弱时，退一步看「写低点是否等于期望方向」→ 反推 pol。
 */
export async function runDeepExtract(
  device: ProbeDevice,
  table: ProbeTable,
  onProgress?: (p: DeepProgress) => void,
): Promise<ProbeTable> {
  const jobs = measureJobs(table);
  let next = table;
  device.begin();
  try {
    for (let i = 0; i < jobs.length; i += 1) {
      const row = jobs[i];
      onProgress?.({ index: i, total: jobs.length, key: row.key, cn: row.cn });
      // 量程退化（min=max）没法测，跳过。
      if (row.g === row.e) {
        await yieldFrame();
        continue;
      }
      const base = device.shot({ [row.actual]: row.f });
      const shotLow = device.shot({ [row.actual]: row.e });
      const shotHigh = device.shot({ [row.actual]: row.g });
      const vis = diffRatio(shotLow, shotHigh);
      const expect = SCREEN_EXPECT[row.key] ?? null;
      const zone = HEAD_ZONE.has(row.key) ? "head" : EYE_ZONE.has(row.key) ? "eye" : LIMB_ZONE.has(row.key) ? "limb" : null;
      const head = zone === "head" || zone === "eye" ? device.headBand() : null;
      const band: Band | undefined =
        head !== null
          ? eyeStrip(head)
          : zone === "limb"
            ? lowerBand(base.h, base.w)
            : undefined;
      const mode: SignalMode = zone === "head" ? "silhouette" : zone === null ? "auto" : "track";
      const sigHigh = signalOf(base, shotHigh, band, mode);
      let pol = polFromSignal(expect, sigHigh);
      let signal = sigHigh;
      let via: "high" | "low" = "high";
      if (pol === null) {
        const sigLow = signalOf(base, shotLow, band, mode);
        const flipped = polFromSignal(expect, invert(sigLow));
        if (flipped !== null) {
          pol = flipped;
          signal = sigLow;
          via = "low";
        }
      }
      next = applyMeasurement(next, row.key, { signal, vis, pol, via });
      await yieldFrame();
    }
  } finally {
    device.end();
  }
  return next;
}

/** 一步到底：预提取 + 深提取（调试台/验收脚本用；主界面分两步是为了中间插 Modal）。 */
export async function runFullProbe(
  device: ProbeDevice,
  meta: ProbeMeta,
  onProgress?: (p: DeepProgress) => void,
): Promise<ProbeTable> {
  const pre = runPreExtract(device, meta);
  const deep = await runDeepExtract(device, pre, onProgress);
  return { ...deep, schema: PROBE_SCHEMA };
}

export { summarize };

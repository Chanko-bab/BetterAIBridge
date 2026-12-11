/**
 * 提线探测（预提取 / 深提取）——纯计算层，不碰渲染、不碰 DOM。
 * 见 `探测提取-完整方案.md`、`提线探测-标定表-模板.md`、`提线底层二维坐标系-方向语义与标定-设计.md` §7。
 *
 * 流程（每一步都可以单独跑、单独验）：
 *   预提取 preExtract：参数枚举 → 按 21 个 DOF 的 std 绑定（含别名）→ 读 [min,max] 与定义点 default → 填 e/f/g。
 *   深提取 measureOf：逐 DOF 写极值渲染两帧 → 方向信号 → 判 pol；顺带量「到底动不动」（vis）。
 *   对接   toCalib  ：把表压成 resolve 需要的 {e,f,g,pol}；运行时走分段仿射。
 *   验证   checkCalib：几何极值 → 参数极值，逐行断言（同时验 pol 与分段仿射）。
 *
 * 事实优先级：核心层读数（min/max/default）> 像素实测（vis / 方向）> JSON 设计值。
 * 屏幕方向不可判的 DOF（旋转型、形变型）不猜：pol 记 semantic（Cubism 标准方向约定），并在 note 里说明。
 */
import { cs, resolve, type CoordState, type DofCalib } from "./coordinateSystem";
import type { LineId } from "./types";

/** 表结构版本。4 = 头线 x 改为语义行（轮廓质心判向不可靠），旧表（≤3）须重测。 */
export const PROBE_SCHEMA = 5;

/** 一帧像素（RGBA，4 字节/像素）。 */
export interface Shot {
  px: Uint8Array;
  w: number;
  h: number;
}

/** 核心层读到的单个参数元信息。 */
export interface ParamInfo {
  id: string;
  min: number;
  max: number;
  def: number;
}

export type RowStatus = "ok" | "alias" | "missing" | "stage";
/** 像素分析用哪种观测量：silhouette=轮廓质心（整体平移/倾斜），track=局部模板（部件内部位移）。 */
export type SignalMode = "auto" | "silhouette" | "track";
/** pol 的来源：design=帧换算设计值；measured=像素实测；semantic=Cubism 标准方向约定（屏幕不可判）；manual=人工接线；ai=保姆看图。 */
export type PolSource = "design" | "measured" | "semantic" | "manual" | "ai";

/** 方向信号（b 相对 a 的可见位移）。 */
export interface DirSignal {
  /** 水平整像素位移（>0 = 右移）。 */
  dx: number;
  /** 垂直整像素位移（>0 = 下移）。 */
  dy: number;
  /** 上半区/下半区水平位移之差（>0 = 顶右倒）。 */
  roll: number;
  /** 上/下半区变化能量之差归一（>0 = 上半区变化更大）。 */
  morph: number;
  /** 强信号判据：|dx|、|dy|、|roll|、|morph| 里最大的那个够不够大。 */
  strong: boolean;
}

export interface ProbeRow {
  /** lineId.dofKey */
  key: string;
  lineId: LineId;
  dofKey: string;
  cn: string;
  /** 冻结表标准参数名（不许改）。 */
  std: string;
  /** 实际绑定到的参数名（别名/缺失时为空串）。 */
  actual: string;
  status: RowStatus;
  target: "param" | "stage";
  /** 参数低点 / 定义点（静止姿态）/ 高点。stage 行固定 0/0.5/1（归一化位移）。 */
  e: number;
  f: number;
  g: number;
  /** 参数声明量程（stage 行为几何量程）。 */
  range: [number, number];
  pol: 1 | -1;
  polSource: PolSource;
  /** 满幅可见变化率 0..1；-1 = 没测。 */
  vis: number;
  /** 深提取才有：方向信号 + 该 DOF 期望的屏幕方向（人话）。 */
  signal?: { dx: number; dy: number; roll: number; morph: number; expect: string };
  note: string;
}

export interface ProbeTable {
  schema: number;
  slug: string;
  modelHash: string;
  generatedAt: string;
  /** pre=只读了参数（pol 未实测）；deep=跑过像素实测；manual=人工接线；ai=人工/AI 接线后应用（未跑像素实测）。 */
  mode: "pre" | "deep" | "manual" | "ai";
  rows: ProbeRow[];
  summary: {
    total: number;
    ok: number;
    alias: number;
    missing: number;
    stage: number;
    measured: number;
    semantic: number;
  };
}

/**
 * 标准名 → 候选别名（按序取第一个存在的）。
 * 只放「不同模型对同一语义用了不同标准名」的情形；不做模糊匹配，避免把错的参数绑上。
 */
export const STD_ALIASES: Record<string, string[]> = {
  // 肩：Cubism 标准是 ParamShoulder，冻结表写的是 ParamShoulderY（Hiyori 只有前者）。
  ParamShoulderY: ["ParamShoulder"],
  // 口：部分模型只挂 ParamMouthOpenY 的变体。
  ParamMouthOpenY: ["ParamMouthOpen"],
};

/** 屏幕方向期望：几何 + 时，屏幕上应该看到什么。x 轴一律「跟手」（拖右=画面右）；「智能体视角相反」是语义层的事，不写进期望。 */
interface Expect {
  axis: "dx" | "dy" | "roll" | "morph";
  sign: 1 | -1;
  why: string;
}

/**
 * 21 个 DOF 的期望屏幕方向。null = 该 DOF 的可见量不是简单平移（旋转/形变），
 * 屏幕方向不可靠可判 → pol 走 semantic，并在 note 里写明。
 */
export const SCREEN_EXPECT: Record<string, Expect | null> = {
  // 捕线：x/y 是舞台位移（帧换算，pol 由设计定），depth/tilt 是模型旋转。
  "CaptureLine.x": { axis: "dx", sign: 1, why: "跟手：拖右 → 模型整体右移（智能体视角为左，语义层表达）" },
  "CaptureLine.y": { axis: "dy", sign: -1, why: "智能体上 = 屏幕上：模型整体上移" },
  "CaptureLine.depth": null, // ParamBodyAngleY：绕竖轴转，屏幕只看到侧移，不可判前后
  "CaptureLine.tilt": { axis: "roll", sign: 1, why: "歪头：拖右 → 头顶向屏幕右倒（与头线同一套屏幕约定）" },
  // 头线
  "HeadLine.x": { axis: "dx", sign: 1, why: "跟手：拖右 → 脸朝屏幕右（智能体视角为左）" },
  "HeadLine.y": { axis: "dy", sign: -1, why: "仰头 = 脸上移" },
  // 眼线
  "EyeLine.x": { axis: "dx", sign: 1, why: "跟手：拖右 → 瞳孔朝屏幕右（智能体看向其左）" },
  "EyeLine.y": { axis: "dy", sign: -1, why: "看上 = 瞳孔上移" },
  // 身线
  "BodyLine.x": { axis: "dx", sign: 1, why: "跟手：拖右 → 上体朝屏幕右（智能体视角为左）" },
  "BodyLine.y": { axis: "roll", sign: 1, why: "身线·y：拖右 → 上体向屏幕右倾/扭（近似，以肩线为参照）" },
  // 肩线
  "ShoulderLine.y": { axis: "dy", sign: -1, why: "耸肩 = 肩上移" },
  // 臂线：抬臂 = 向上；前臂/手同理（粗测，标 measured）
  "ArmLine.elbowL": { axis: "dy", sign: -1, why: "抬臂 = 手臂上移" },
  "ArmLine.wristL": { axis: "dy", sign: -1, why: "抬前臂 = 上移" },
  "ArmLine.handL": { axis: "dy", sign: -1, why: "抬手 = 上移" },
  "ArmLine.elbowR": { axis: "dy", sign: -1, why: "抬臂 = 手臂上移" },
  "ArmLine.wristR": { axis: "dy", sign: -1, why: "抬前臂 = 上移" },
  "ArmLine.handR": { axis: "dy", sign: -1, why: "抬手 = 上移" },
  // 呼吸 / 眨眼 / 嘴：形变或开合，屏幕方向不可判
  "BreathLine.y": null, // 胸腔起伏，幅度小
  "LeftEyeLine.y": null, // 开合，非位移
  "RightEyeLine.y": null,
  "MouthLine.open": null, // 开口，非位移
};

/**
 * 实测不可判的行：画面里确实有信号，但「这个信号代表什么方向」无法从像素上定论，
 * 硬写 measured 会把噪声当成实测。note 里写清实测事实，pol 保留设计/约定值。
 */
export const UNMEASURABLE: Record<string, string> = {
  // 仰俯是形变而不是平移：±30° 时轮廓质心上移 1.2px、眼条带质心下移 1.8px，互相矛盾。
  "HeadLine.y": "±30° 仰俯为形变（轮廓质心上移 1.2px、眼条带下移 1.8px，互相矛盾），屏幕方向不可判",
  // 头线 x：轮廓/发量质心与「脸的朝向」方向相反 —— Hiyori 实测 ParamAngleX=+30 时发量质心 −10px、虹膜质心 +3.1px、
  // 露出左耳，即脸朝屏幕右。像素质心判向会被发型骗（twintail 反向摆动），故按 Cubism 约定，pol 固定 +1。
  "HeadLine.x": "轮廓质心与脸部朝向相反（发量主导），不可判向；按 Cubism 约定 ParamAngleX+ = 脸朝屏幕右",
};

/** 深提取顺序：先头/眼（位移最干净），再身/肩/臂，最后形变类。 */
const MEASURE_ORDER: string[] = [
  "HeadLine.x", "HeadLine.y", "CaptureLine.tilt",
  "EyeLine.x", "EyeLine.y",
  "BodyLine.x", "BodyLine.y",
  "ShoulderLine.y",
  "ArmLine.elbowL", "ArmLine.wristL", "ArmLine.handL",
  "ArmLine.elbowR", "ArmLine.wristR", "ArmLine.handR",
  "CaptureLine.depth", "BreathLine.y", "LeftEyeLine.y", "RightEyeLine.y", "MouthLine.open",
];

function aliasFor(id: string): string | undefined {
  return STD_ALIASES[id]?.find((name) => cs !== undefined && name.length > 0);
}

function finite(n: unknown): number | null {
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** 参数名 → ParamInfo。 */
export type ParamLookup = (id: string) => ParamInfo | null;

/**
 * 预提取：只读核心层，不渲染。
 * - 绑定：标准名精确命中 → ok；别名命中 → alias（并记录实际名）；都不中 → missing。
 * - e/f/g：取参数声明量的 [min, max] 与 default（定义点），并夹到量程内。
 * - pol：先填 JSON 的设计值（stage 行按帧换算：x=−1、y=+1），深提取再覆盖。
 */
export function preExtract(input: {
  slug: string;
  modelHash: string;
  lookup: ParamLookup;
  now?: string;
  mode?: "pre" | "deep";
}): ProbeTable {
  const rows: ProbeRow[] = [];
  for (const line of cs.lines) {
    for (const dof of line.dofs) {
      const std = dof.param.std;
      const key = `${line.id}.${dof.key}`;
      if (dof.param.target === "stage") {
        // 舞台位移：不读参数，e/f/g 用归一化 [0,0.5,1]，pol 由帧换算定死。
        rows.push({
          key,
          lineId: line.id,
          dofKey: dof.key,
          cn: `${line.cn}·${dof.key}`,
          std,
          actual: std,
          status: "stage",
          target: "stage",
          e: 0,
          f: 0.5,
          g: 1,
          range: [dof.range[0], dof.range[1]],
          // 舞台行：translation.x/y 已经是舞台空间（+ = 屏幕上/右），镜像在帧换算/消费层做，
          // resolve 层不再翻 → pol 取 JSON 的冻结值（Hiyori 与当前 JSON 都是 +1）。
          pol: dof.param.pol ?? 1,
          polSource: "design",
          vis: -1,
          note: "舞台位移（帧换算），pol 由设计定死，深提取不参与",
        });
        continue;
      }
      const info = input.lookup(std);
      const alias = info ? null : input.lookup(aliasFor(std) ?? "");
      const hit = info ?? alias;
      if (!hit) {
        rows.push({
          key,
          lineId: line.id,
          dofKey: dof.key,
          cn: `${line.cn}·${dof.key}`,
          std,
          actual: "",
          status: "missing",
          target: "param",
          e: 0,
          f: 0,
          g: 0,
          range: [dof.range[0], dof.range[1]],
          pol: dof.param.pol ?? 1,
          polSource: "design",
          vis: -1,
          note: `模型无 ${std}${aliasFor(std) ? ` 与别名 ${aliasFor(std)}` : ""}，该 DOF 运行期跳过`,
        });
        continue;
      }
      const lo = Math.min(hit.min, hit.max);
      const hi = Math.max(hit.min, hit.max);
      const def = finite(hit.def) ?? 0;
      rows.push({
        key,
        lineId: line.id,
        dofKey: dof.key,
        cn: `${line.cn}·${dof.key}`,
        std,
        actual: hit.id,
        status: info ? "ok" : "alias",
        target: "param",
        e: lo,
        f: Math.min(hi, Math.max(lo, def)),
        g: hi,
        range: [lo, hi],
        pol: dof.param.pol ?? 1,
        polSource: "design",
        vis: -1,
        note: info ? "" : `标准名 ${std} 不存在，别名绑到 ${hit.id}`,
      });
    }
  }
  return finalize({
    schema: PROBE_SCHEMA,
    slug: input.slug,
    modelHash: input.modelHash,
    generatedAt: input.now ?? new Date().toISOString(),
    mode: input.mode ?? "pre",
    rows,
  });
}

export function finalize(table: Omit<ProbeTable, "summary"> & { summary?: ProbeTable["summary"] }): ProbeTable {
  const rows = table.rows;
  const count = (pred: (row: ProbeRow) => boolean) => rows.filter(pred).length;
  return {
    ...table,
    summary: {
      total: rows.length,
      ok: count((r) => r.status === "ok"),
      alias: count((r) => r.status === "alias"),
      missing: count((r) => r.status === "missing"),
      stage: count((r) => r.status === "stage"),
      measured: count((r) => r.polSource === "measured"),
      semantic: count((r) => r.polSource === "semantic"),
    },
  };
}

/** 深提取的作业清单（按顺序）：所有可测的 param 行。 */
export function measureJobs(table: ProbeTable): ProbeRow[] {
  const byKey = new Map(table.rows.map((row) => [row.key, row]));
  const out: ProbeRow[] = [];
  for (const key of MEASURE_ORDER) {
    const row = byKey.get(key);
    if (row && row.status !== "missing" && row.status !== "stage") {
      out.push(row);
      byKey.delete(key);
    }
  }
  // 表里新增但顺序表没列的 DOF（冻结表扩展后）也要测。
  for (const row of byKey.values()) {
    if (row.status !== "missing" && row.status !== "stage") out.push(row);
  }
  return out;
}

// ---- 像素分析 ----

function lumAt(shot: Shot, x: number, y: number): number {
  const i = (y * shot.w + x) * 4;
  return shot.px[i] * 0.299 + shot.px[i + 1] * 0.587 + shot.px[i + 2] * 0.114;
}

/** 两张同尺寸帧的变化率（0..1）：RGB 差超过阈值的像素占比。 */
export function diffRatio(a: Shot, b: Shot, threshold = 12): number {
  if (!a || !b || a.w !== b.w || a.h !== b.h) return 0;
  const pixels = a.w * a.h;
  if (!pixels) return 0;
  let changed = 0;
  for (let i = 0, o = 0; i < pixels; i += 1, o += 4) {
    const d =
      Math.abs(a.px[o] - b.px[o]) + Math.abs(a.px[o + 1] - b.px[o + 1]) + Math.abs(a.px[o + 2] - b.px[o + 2]);
    if (d > threshold) changed += 1;
  }
  return changed / pixels;
}

/** 图像区域（x1/y1 排他）。 */
export interface Band {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function clipBand(band: Band | undefined, w: number, h: number): Band {
  if (!band) return { x0: 0, y0: 0, x1: w, y1: h };
  // 必须是整数像素：带小数会让 lumAt 的浮点下标取到 undefined，整段量出 NaN。
  const x0 = Math.floor(Math.max(0, Math.min(band.x0, band.x1)));
  const x1 = Math.ceil(Math.min(w, Math.max(band.x0, band.x1)));
  const y0 = Math.floor(Math.max(0, Math.min(band.y0, band.y1)));
  const y1 = Math.ceil(Math.min(h, Math.max(band.y0, band.y1)));
  return { x0, y0, x1, y1 };
}

/** 区域内的变化能量（亮差绝对值之和）。 */
function energy(a: Shot, b: Shot, band: Band): number {
  let sum = 0;
  const x0 = Math.max(0, Math.floor(Math.min(band.x0, band.x1)));
  const x1 = Math.min(a.w, b.w, Math.ceil(Math.max(band.x0, band.x1)));
  const y0 = Math.max(0, Math.floor(Math.min(band.y0, band.y1)));
  const y1 = Math.min(a.h, b.h, Math.ceil(Math.max(band.y0, band.y1)));
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      sum += Math.abs(lumAt(b, x, y) - lumAt(a, x, y));
    }
  }
  return sum;
}

/** 墨迹权重：透明底按 alpha 取墨（alpha<40 视为背景），不透明帧退回「暗度」。 */
function inkWeight(shot: Shot, x: number, y: number, alphaOnly: boolean): number {
  const i = (y * shot.w + x) * 4;
  if (alphaOnly && shot.px[i + 3] < 40) return 0;
  return 255 - lumAt(shot, x, y);
}

/** 帧里到底有没有 alpha 信息（决定用 alpha 还是暗度取墨）。 */
function hasAlpha(shot: Shot): boolean {
  for (let i = 3, n = shot.px.length; i < n; i += 4 * 37) if (shot.px[i] < 128) return true;
  return false;
}

/** 区域内轮廓质心（墨迹加权）。 */
function silhouette(shot: Shot, band: Band, alphaOnly: boolean): { x: number; y: number; mass: number } {
  let mass = 0;
  let sx = 0;
  let sy = 0;
  for (let y = band.y0; y < band.y1; y += 1) {
    for (let x = band.x0; x < band.x1; x += 1) {
      const wgt = inkWeight(shot, x, y, alphaOnly);
      if (wgt <= 0) continue;
      mass += wgt;
      sx += wgt * x;
      sy += wgt * y;
    }
  }
  if (mass <= 0) return { x: (band.x0 + band.x1) / 2, y: (band.y0 + band.y1) / 2, mass: 0 };
  return { x: sx / mass, y: sy / mass, mass };
}

/** 两帧差能量最大点（步进粗搜 + 3×3 池化），作为模板跟踪的锚点；无变化时取区域中心。 */
function peakPoint(a: Shot, b: Shot, band: Band): { x: number; y: number; peak: number } {
  const step = 3;
  let best = -1;
  let bx = Math.round((band.x0 + band.x1) / 2);
  let by = Math.round((band.y0 + band.y1) / 2);
  for (let y = band.y0 + step; y < band.y1 - step; y += step) {
    for (let x = band.x0 + step; x < band.x1 - step; x += step) {
      let acc = 0;
      for (let oy = -step; oy <= step; oy += step) {
        for (let ox = -step; ox <= step; ox += step) {
          acc += Math.abs(lumAt(b, x + ox, y + oy) - lumAt(a, x + ox, y + oy));
        }
      }
      if (acc > best) {
        best = acc;
        bx = x;
        by = y;
      }
    }
  }
  return { x: bx, y: by, peak: Math.max(0, best) };
}

interface Track {
  dx: number;
  dy: number;
  /** 置信（0..1）：次优/最优代价差；平坦区或越界为 0。 */
  conf: number;
}

/**
 * 局部模板跟踪：以 (cx,cy) 为中心取模板，在 ±maxShift 内找绝对差最小的整像素平移。
 * 只看局部（32×32，步进 2 采样），所以能测出「瞳孔动 1px」「手臂抬 20px」这种局部位移，
 * 不会被整幅背景稀释（这正是投影法的死穴）。
 */
function patchTrack(a: Shot, b: Shot, cx: number, cy: number, half: number, maxShift: number, band: Band): Track {
  const w = Math.min(a.w, b.w);
  const h = Math.min(a.h, b.h);
  const x0 = Math.max(band.x0, Math.round(cx) - half);
  const x1 = Math.min(band.x1, Math.round(cx) + half);
  const y0 = Math.max(band.y0, Math.round(cy) - half);
  const y1 = Math.min(band.y1, Math.round(cy) + half);
  const step = 2;
  if (x1 - x0 < 10 || y1 - y0 < 10) return { dx: 0, dy: 0, conf: 0 };
  let n = 0;
  let mean = 0;
  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      mean += lumAt(a, x, y);
      n += 1;
    }
  }
  if (!n) return { dx: 0, dy: 0, conf: 0 };
  mean /= n;
  let sd = 0;
  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      const d = lumAt(a, x, y) - mean;
      sd += d * d;
    }
  }
  sd = Math.sqrt(sd / n);
  // 平坦区（纯色或半透明渐变）跟踪没有意义，直接放弃。
  if (sd < 6) return { dx: 0, dy: 0, conf: 0 };
  const costOf = (ox: number, oy: number): number => {
    let sum = 0;
    let m = 0;
    for (let y = y0; y < y1; y += step) {
      for (let x = x0; x < x1; x += step) {
        const bx = x + ox;
        const by = y + oy;
        if (bx < 0 || by < 0 || bx >= w || by >= h) return Infinity;
        sum += Math.abs(lumAt(a, x, y) - lumAt(b, bx, by));
        m += 1;
      }
    }
    return m ? sum / m : Infinity;
  };
  let bestCost = Infinity;
  let secondCost = Infinity;
  let bdx = 0;
  let bdy = 0;
  for (let oy = -maxShift; oy <= maxShift; oy += 1) {
    for (let ox = -maxShift; ox <= maxShift; ox += 1) {
      const c = costOf(ox, oy);
      if (c < bestCost) {
        secondCost = bestCost;
        bestCost = c;
        bdx = ox;
        bdy = oy;
      } else if (c < secondCost) {
        secondCost = c;
      }
    }
  }
  if (!Number.isFinite(bestCost) || bestCost > 24) return { dx: 0, dy: 0, conf: 0 };
  const conf = Number.isFinite(secondCost) && secondCost > 1e-6 ? Math.min(1, (secondCost - bestCost) / secondCost) : 1;
  return { dx: bdx, dy: bdy, conf };
}

/**
 * 方向信号：a=基准帧（定义点），b=极值帧。
 *
 * 三个观测量各管一类几何：
 * - **轮廓质心差（silhouette）**：整体平移/倾斜。头会转不会"平移"，So 头/歪头行用它（实测 yaw≈2.3px、pitch≈1.2px）；
 * - **局部模板跟踪（track）**：部件内部位移。瞳孔、手臂这种"轮廓不动、内容动"的用它；
 * - **上/下半区质心水平差（roll）**：倾斜方向。
 *
 * mode：silhouette=只信轮廓（头/歪头），track=优先局部跟踪（眼），auto=跟踪可信就用、否则轮廓。
 */
export function signalOf(a: Shot, b: Shot, region?: Band, mode: SignalMode = "auto"): DirSignal {
  const zero = { dx: 0, dy: 0, roll: 0, morph: 0, strong: false };
  const w = Math.min(a.w, b.w);
  const h = Math.min(a.h, b.h);
  if (!w || !h) return zero;
  const area = clipBand(region, w, h);
  if (area.x1 - area.x0 < 8 || area.y1 - area.y0 < 8) return zero;
  const alphaOnly = hasAlpha(a);
  const maxShift = Math.max(1, Math.min(20, Math.floor(Math.min(w, h) / 8)));
  const ca = silhouette(a, area, alphaOnly);
  const cb = silhouette(b, area, alphaOnly);
  let dx = 0;
  let dy = 0;
  if (mode === "silhouette") {
    dx = Math.round((cb.x - ca.x) * 2) / 2;
    dy = Math.round((cb.y - ca.y) * 2) / 2;
  } else {
    const peak = peakPoint(a, b, area);
    const track = patchTrack(a, b, peak.x, peak.y, 16, maxShift, area);
    if (track.conf >= 0.08 && (track.dx !== 0 || track.dy !== 0)) {
      dx = track.dx;
      dy = track.dy;
    } else if (peak.peak > 0) {
      // 形变型（不是平移）：轮廓质心差给出"整体往哪偏"。
      dx = Math.round((cb.x - ca.x) * 2) / 2;
      dy = Math.round((cb.y - ca.y) * 2) / 2;
    }
  }
  const mid = Math.floor((area.y0 + area.y1) / 2);
  const upA = silhouette(a, { ...area, y1: mid }, alphaOnly);
  const upB = silhouette(b, { ...area, y1: mid }, alphaOnly);
  const loA = silhouette(a, { ...area, y0: mid }, alphaOnly);
  const loB = silhouette(b, { ...area, y0: mid }, alphaOnly);
  const roll = Math.round((upB.x - upA.x - (loB.x - loA.x)) * 2) / 2;
  const eu = energy(a, b, { ...area, y1: mid });
  const el = energy(a, b, { ...area, y0: mid });
  const morph = eu + el > 0 ? (eu - el) / (eu + el) : 0;
  // 局部区域（头/眼）1px 就是真信号；全帧必须 2px 起。
  const minSig = region ? 1 : 2;
  const strong =
    Math.abs(dx) >= minSig || Math.abs(dy) >= minSig || Math.abs(roll) >= minSig || Math.abs(morph) >= 0.25;
  return { dx, dy, roll, morph, strong };
}

/**
 * 由方向信号判 pol：期望方向（几何 + 应该在屏幕上看到什么）与实测一致 → +1，相反 → −1。
 * 信号太弱（不可判定）返回 null，由调用方按 semantic/design 处理。
 */
export function polFromSignal(expect: Expect | null, sig: DirSignal | null): 1 | -1 | null {
  if (!expect || !sig || !sig.strong) return null;
  const value = sig[expect.axis];
  if (!Number.isFinite(value) || Math.abs(value) < 1e-9) return null;
  if (expect.axis === "morph") {
    // morph 是比例差（−1..1），符号比大小可靠。
    return Math.sign(value) === expect.sign ? 1 : -1;
  }
  // 平移/旋转：至少要动 2 px 才算数。1px 级（瞳孔）与亚像素噪声分不开，
  // 宁可走 semantic 也不要把噪声写成 measured（实测手臂 1.5px 就被当成方向）。
  if (Math.abs(value) < 2) return null;
  return Math.sign(value) === expect.sign ? 1 : -1;
}

/**
 * 可见变化低于这条线：画面上几乎一个像素都没动（模型没给这个 DOF 做变形）。
 * 注意 vis 是「占整帧的比例」，嘴只有 7×9 像素、开合也只到 0.0006 —— 所以门槛必须极低，
 * 否则会把「小部件真的在动」误判成「没做变形」。
 */
export const MIN_VIS = 0.0001;

/** 把一次深提取结果写回表（不可变，返回新表）。 */
export function applyMeasurement(
  table: ProbeTable,
  key: string,
  result: { signal: DirSignal; vis: number; pol: 1 | -1 | null; via?: "high" | "low" },
): ProbeTable {
  const expect = SCREEN_EXPECT[key] ?? null;
  const vis = Math.round(result.vis * 10000) / 10000;
  const rows = table.rows.map((row): ProbeRow => {
    if (row.key !== key) return row;
    const next: ProbeRow = {
      ...row,
      vis,
      signal: {
        dx: result.signal.dx,
        dy: result.signal.dy,
        roll: result.signal.roll,
        morph: Math.round(result.signal.morph * 1000) / 1000,
        expect: expect ? `${expect.axis}${expect.sign > 0 ? "+" : "−"}（${expect.why}）` : "屏幕不可判",
      },
    };
    const forced = UNMEASURABLE[key];
    if (forced) {
      next.polSource = "semantic";
      next.note = forced;
    } else if (vis < MIN_VIS) {
      // 画面上几乎没动：极值之间那点差别就是噪声，不能让「实测」把噪声写成方向。
      next.note = `写极值画面几乎无变化（vis=${vis}）：模型没给这个 DOF 做变形，pol 保留设计值`;
    } else if (result.pol !== null) {
      next.pol = result.pol;
      next.polSource = "measured";
      // 写低点反推的行必须标出来：信号是「低点相对定义点」的，不是高点的。
      const at = result.via === "low" ? "（写低点反推）" : "";
      next.note = expect ? `实测${at} ${expect.axis}=${result.signal[expect.axis]}` : row.note;
    } else if (expect === null) {
      next.polSource = "semantic";
      next.note = "方向不可判（形变/旋转型），pol 取 Cubism 约定/冻结表设计值";
    } else {
      next.note = `方向信号太弱（${expect.axis}）：保留设计值，需人工确认`;
    }
    return next;
  });
  return finalize({ ...table, mode: "deep", rows });
}

/** 表 → resolve 用的标定字典（缺参行不进表，运行期自动跳过）。 */
export function toCalib(table: ProbeTable): Record<string, DofCalib> {
  const out: Record<string, DofCalib> = {};
  for (const row of table.rows) {
    if (row.status === "missing") continue;
    out[row.key] = { e: row.e, f: row.f, g: row.g, pol: row.pol, param: row.actual || undefined };
  }
  return out;
}

/** 对接验证：几何极值必须落到参数极值，中点必须落到定义点。 */
export interface CalibCheck {
  key: string;
  cn: string;
  actual: string;
  geometry: [number, number, number];
  want: [number, number, number];
  got: [number, number, number];
  ok: boolean;
  detail: string;
}

export function checkCalib(table: ProbeTable): CalibCheck[] {
  const calib = toCalib(table);
  const checks: CalibCheck[] = [];
  for (const line of cs.lines) {
    for (const dof of line.dofs) {
      const key = `${line.id}.${dof.key}`;
      const row = table.rows.find((r) => r.key === key);
      if (!row || row.status === "missing") continue;
      const [lo, hi] = dof.range;
      const mid = (lo + hi) / 2;
      const state: CoordState = { [line.id]: { [dof.key]: lo } };
      const atLo = resolve(state, { calib })[dof.param.std];
      state[line.id][dof.key] = mid;
      const atMid = resolve(state, { calib })[dof.param.std];
      state[line.id][dof.key] = hi;
      const atHi = resolve(state, { calib })[dof.param.std];
      const wantLo = row.pol > 0 ? row.e : row.g;
      const wantHi = row.pol > 0 ? row.g : row.e;
      const near = (x: number, y: number) => Math.abs(x - y) <= Math.max(1e-6, Math.abs(y) * 1e-6);
      const ok = near(atLo, wantLo) && near(atMid, row.f) && near(atHi, wantHi);
      checks.push({
        key,
        cn: row.cn,
        actual: row.actual,
        geometry: [lo, mid, hi],
        want: [wantLo, row.f, wantHi],
        got: [atLo, atMid, atHi],
        ok,
        detail: ok ? "" : `几何 [${lo},${mid},${hi}] 应落 [${wantLo},${row.f},${wantHi}]，实际 [${atLo},${atMid},${atHi}]`,
      });
    }
  }
  return checks;
}

/** 解析缓存文本；schema/模型哈希不符 → null（视为过期，重测）。 */
export function parseProbeTable(text: string, expectedHash?: string): ProbeTable | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as Partial<ProbeTable>;
    if (parsed?.schema !== PROBE_SCHEMA) return null;
    if (typeof parsed.modelHash !== "string" || !Array.isArray(parsed.rows)) return null;
    if (expectedHash && parsed.modelHash && parsed.modelHash !== expectedHash) return null;
    // 旧表可能没有新枚举值：mode/polSource 收敛到白名单，未知来源按设计值。
    const mode = parsed.mode === "deep" ? "deep" : parsed.mode === "manual" ? "manual" : "pre";
    const known: PolSource[] = ["design", "measured", "semantic", "manual", "ai"];
    const rows = (parsed.rows as ProbeRow[]).map((r) => ({
      ...r,
      polSource: known.includes(r.polSource) ? r.polSource : "design",
    }));
    return { ...(parsed as ProbeTable), mode, rows };
  } catch {
    return null;
  }
}

/** pol 来源的人话（UI/Markdown 共用）。 */
export function polSourceLabel(src: PolSource): string {
  return src === "measured" ? "实测" : src === "semantic" ? "约定" : src === "manual" ? "人工" : src === "ai" ? "AI" : "设计";
}

/** 人话摘要（写日志/UI 用）。 */
export function summarize(table: ProbeTable): string {
  const s = table.summary;
  const head = table.mode === "deep" ? "深提取" : table.mode === "manual" ? "人工接线" : "预提取";
  const manual = table.rows.filter((r) => r.polSource === "manual").length;
  const ai = table.rows.filter((r) => r.polSource === "ai").length;
  const tail = manual + ai > 0 ? `；人工 ${manual}、AI ${ai}` : "";
  return `${head}：${s.total} 行，可用 ${s.ok + s.alias}（别名 ${s.alias}）、舞台 ${s.stage}、缺失 ${s.missing}；负号实测 ${s.measured}、约定 ${s.semantic}${tail}`;
}

/** 标定表（Markdown，21 行），直接贴进 `提线探测-标定表-*.md`。 */
export function toMarkdown(table: ProbeTable): string {
  const lines: string[] = [];
  const head = table.mode === "deep" ? "深提取" : table.mode === "manual" ? "人工接线" : "预提取";
  lines.push(`### ${table.slug || "未命名"} · ${head}标定表`);
  lines.push("");
  lines.push(`- 模型哈希：\`${table.modelHash}\``);
  lines.push(`- 生成时间：${table.generatedAt}`);
  lines.push(`- 摘要：${summarize(table)}`);
  lines.push("");
  lines.push("| # | 线·DOF | 标准参数 | 实际绑定 | 状态 | e（低） | f（定义点） | g（高） | 负号 | 负号来源 | 满幅可见 | 信号 dx/dy/roll/morph | 备注 |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  table.rows.forEach((row, i) => {
    const sig = row.signal
      ? `${row.signal.dx}/${row.signal.dy}/${row.signal.roll}/${row.signal.morph}`
      : "—";
    const polSrc = polSourceLabel(row.polSource);
    const vis = row.vis < 0 ? "—" : row.vis.toFixed(3);
    const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(3));
    lines.push(
      `| ${i + 1} | ${row.cn} | ${row.std} | ${row.actual || "—"} | ${row.status} | ${num(row.e)} | ${num(row.f)} | ${num(row.g)} | ${row.pol > 0 ? "+1" : "−1"} | ${polSrc} | ${vis} | ${sig} | ${row.note} |`,
    );
  });
  return lines.join("\n");
}

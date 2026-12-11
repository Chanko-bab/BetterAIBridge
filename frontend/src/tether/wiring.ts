/**
 * AI 接线的「探测包」：把 21 行自由度的「低点/高点」对照图拍下来、拼成左右对照、
 * 连同 manifest.json 与 prompt.md 交给后端落盘（`<dataRoot>/probe-cache/...`）。
 *
 * 分工：本文件只做「采样 + 拼图 + 清单」，不调用模型；AI 回合在 M3（Go 侧）。
 * 像素口径与深提取一致：低点 = 参数 min、高点 = 参数 max（按该参数自己的量程）。
 */
import type { ParamInfo, ProbeRow, ProbeTable, Shot } from "./probe";
import type { ProbeDevice } from "./probeRunner";

/** manifest 里一行自由度的形状（见设计文档 §5.3）。 */
export interface WiringDof {
  index: number;
  lineId: string;
  cn: string;
  std: string;
  range: [number, number];
  target: "param" | "stage";
  candidate: string;
  current: { param: string; negate: boolean };
  pair: string | null;
  low: number;
  high: number;
}

export interface WiringManifest {
  schema: 1;
  modelHash: string;
  slug: string;
  modelFile: string;
  vision: { model: string; note: string };
  params: Array<{ id: string; min: number; def: number; max: number }>;
  dofs: WiringDof[];
}

/** prompt.md 全文（设计文档 §5.5 原文，改动须同步文档）。 */
export const WIRING_PROMPT = `# 任务
你在给一张 Live2D 立绘做「提线参数接线」。机器已经为每个自由度拍了对照图：
一张图里左边是把候选参数写到量程低点、右边是写到量程高点（中间白线分开）。
你要判断：左→右的变化，是否符合这一行「内部值增大时画面应该怎么动」的期望，
以及候选参数是否正确。

# 输入
- manifest.json：模型参数清单 + 21 行自由度（cn/std/range/candidate/pair）。
- base.jpg：没有写任何探测值的参考帧。
- shots/<index>-pair.jpg：该行的左右对照图。

# 判断方法（按顺序）
1. 先看 pair 图：左右两半有没有稳定、可指认的差别（哪个部位移动/转动/张开）。
   差别只在头发丝、闪光、抖动上，算“看不出”。
2. 差别与「range 的正方向」比：
   - 画面变化方向与“参数值增大”一致 → negate=false（不加负号）。
   - 画面变化方向与“参数值增大”相反 → negate=true（加负号）。
   只判“要不要加负号”，不要写“正/反”“左/右”这类结论词。
3. 判断候选参数是否讲得通：例如「头线·x」写 ParamAngleX 后，头部应该转；
   若写的是手臂/身体参数，看图就能否掉 → param="", doubt="候选不匹配"。
4. 一行拿不准：confidence ≤ 0.3，并在 doubt 里写清缺什么证据。不要凑答案。

# 硬规则
- 只输出一个 JSON 对象，不要 Markdown 代码块以外的任何段落。
- 必须覆盖 manifest 里全部 dofs 的 index，一个不少。
- param 只能取 params 里的 id 或空串 ""，拼写必须一致。
- 不许修改 range / low / high，不许新增或删除行。
- evidence 只写“在图上看到了什么”（部位 + 方向 + 依据），不写推断过程。
- 输出语言：中文。

# 输出格式
{
  "schema": 1,
  "rows": [
    {"index": 0, "param": "translation.x", "negate": false, "confidence": 0.8,
     "evidence": "低→高：整个人物整体右移约 2cm，与屏幕右向一致", "doubt": ""},
    {"index": 4, "param": "ParamAngleZ", "negate": false, "confidence": 0.55,
     "evidence": "低→高：头部绕鼻尖顺时针倾斜（画面右肩下沉）", "doubt": "倾斜幅度小"}
  ]
}`;

export function buildPrompt(): string {
  return WIRING_PROMPT;
}

/** 模型文件名 → 目录安全的短哈希（sha1 前 12 位十六进制）。 */
export async function hashModel(modelFile: string): Promise<string> {
  const bytes = new TextEncoder().encode(modelFile);
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest("SHA-1", bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
      .slice(0, 12);
  }
  // 老 WebView 兜底：FNV-1a，同样只产小写字母数字。
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0").slice(0, 12);
}

export function buildManifest(
  table: ProbeTable,
  params: ParamInfo[],
  meta: { slug: string; modelHash: string; modelFile: string },
  visionModel: string,
): WiringManifest {
  const dofs: WiringDof[] = table.rows.map((row, index) => {
    const candidate = row.actual || row.std;
    const info = candidate ? params.find((p) => p.id === candidate) : undefined;
    return {
      index,
      lineId: row.lineId,
      cn: row.cn,
      std: row.std,
      range: [row.e, row.g],
      target: row.status === "stage" ? "stage" : "param",
      candidate: info ? candidate : "",
      current: { param: row.actual, negate: row.pol < 0 },
      pair: null,
      low: info ? info.min : row.e,
      high: info ? info.max : row.g,
    };
  });
  return {
    schema: 1,
    modelHash: meta.modelHash,
    slug: meta.slug,
    modelFile: meta.modelFile,
    vision: { model: visionModel, note: "由保姆调用" },
    params: params.map((p) => ({ id: p.id, min: p.min, def: p.def, max: p.max })),
    dofs,
  };
}

interface PairShot {
  index: number;
  path: string;
  low: number;
  high: number;
  dataURL: string;
}

interface PairResult {
  baseDataURL: string;
  pairs: PairShot[];
  manifest: WiringManifest;
}

const canvasOf = (w: number, h: number): HTMLCanvasElement => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};

const imageOf = (shot: Shot): ImageData => {
  const data = new Uint8ClampedArray(shot.px);
  return new ImageData(data, shot.w, shot.h);
};

/** 差分峰值点（两帧差最大的位置），用来决定裁哪一块。 */
const peakOf = (a: Shot, b: Shot): { x: number; y: number } => {
  const { w, h } = a;
  let bx = 0;
  let by = 0;
  let best = -1;
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const i = (y * w + x) * 4;
      const d =
        Math.abs(a.px[i] - b.px[i]) + Math.abs(a.px[i + 1] - b.px[i + 1]) + Math.abs(a.px[i + 2] - b.px[i + 2]);
      if (d > best) {
        best = d;
        bx = x;
        by = y;
      }
    }
  }
  return { x: bx, y: by };
};

/** 把一帧缩放后贴到目标 canvas 的指定位置。 */
const blit = (
  target: CanvasRenderingContext2D,
  shot: Shot,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
): void => {
  const src = canvasOf(shot.w, shot.h);
  src.getContext("2d")?.putImageData(imageOf(shot), 0, 0);
  target.fillStyle = "#ffffff";
  target.fillRect(dx, dy, dw, dh);
  target.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
};

/**
 * 拍探测包：每行 2 帧（低点/高点）拼成一张左右对照图，另拍一张参考帧。
 * 裁剪 = 差分峰值点 ±140px；整体缩放让拼图最长边 ≤ 900。
 */
export async function capturePairs(
  device: ProbeDevice,
  table: ProbeTable,
  meta: { slug: string; modelFile: string; visionModel: string },
  onProgress?: (done: number, total: number) => void,
): Promise<PairResult> {
  const modelHash = await hashModel(meta.modelFile);
  const params = device
    .ids()
    .map((id) => device.info(id))
    .filter((p): p is ParamInfo => p !== null);
  const manifest = buildManifest(table, params, { slug: meta.slug, modelHash, modelFile: meta.modelFile }, meta.visionModel);

  const yieldFrame = (): Promise<void> =>
    new Promise((resolve) => {
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
      else setTimeout(resolve, 0);
    });

  let pairs: PairShot[] = [];
  let baseDataURL = "";
  device.begin();
  try {
    // 参考帧：不写任何值。
    const baseShot = device.shot({});
    {
      const w = 512;
      const h = Math.max(1, Math.round((baseShot.h / baseShot.w) * w));
      const c = canvasOf(w, h);
      const ctx = c.getContext("2d");
      if (ctx) blit(ctx, baseShot, 0, 0, baseShot.w, baseShot.h, 0, 0, w, h);
      baseDataURL = c.toDataURL("image/jpeg", 0.78);
    }

    const total = table.rows.length;
    for (let index = 0; index < total; index += 1) {
      const row = table.rows[index];
      const param = row.actual;
      const info = param ? device.info(param) : null;
      const dof = manifest.dofs[index];
      if (!param || !info || row.status === "stage" || row.status === "missing") {
        dof.pair = null;
        onProgress?.(index + 1, total);
        await yieldFrame();
        continue;
      }
      const lowShot = device.shot({ [param]: info.min });
      const highShot = device.shot({ [param]: info.max });
      const peak = peakOf(lowShot, highShot);
      const pad = 140;
      const cw = Math.min(280, lowShot.w);
      const ch = Math.min(280, lowShot.h);
      const sx = Math.max(0, Math.min(lowShot.w - cw, peak.x - pad));
      const sy = Math.max(0, Math.min(lowShot.h - ch, peak.y - pad));

      const gap = 4;
      const pairW = cw * 2 + gap;
      const scale = Math.min(1, 900 / Math.max(pairW, ch));
      const outW = Math.max(2, Math.round(pairW * scale));
      const outH = Math.max(1, Math.round(ch * scale));
      const gapW = Math.max(2, outW - 2 * Math.round((outW - gap * scale) / 2));
      const half = Math.floor((outW - gapW) / 2);
      const c = canvasOf(outW, outH);
      const ctx = c.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, outW, outH);
        blit(ctx, lowShot, sx, sy, cw, ch, 0, 0, half, outH);
        blit(ctx, highShot, sx, sy, cw, ch, half + gapW, 0, outW - half - gapW, outH);
      }
      const path = `shots/${String(index).padStart(2, "0")}-pair.jpg`;
      pairs = [...pairs, { index, path, low: info.min, high: info.max, dataURL: c.toDataURL("image/jpeg", 0.78) }];
      dof.pair = path;
      dof.low = info.min;
      dof.high = info.max;
      onProgress?.(index + 1, total);
      await yieldFrame();
    }
  } finally {
    device.end();
  }
  return { baseDataURL, pairs, manifest };
}

/** AI 回来的一行建议（对应设计文档 §6 WiringRow）。 */
export interface WiringRow {
  index: number;
  param: string;
  negate: boolean;
  confidence?: number;
  evidence?: string;
  doubt?: string;
}

/** 从模型输出里抠 rows 数组（容忍代码块包裹与前后废话）。 */
export function parseWiringResult(
  text: string,
  manifest: WiringManifest,
): { rows: WiringRow[]; rejected: Array<{ index: number; why: string }> } {
  const raw = String(text ?? "").trim();
  const candidates = [raw];
  const fence = raw.indexOf("```");
  if (fence >= 0) {
    let body = raw.slice(fence + 3);
    if (body.toLowerCase().startsWith("json")) body = body.slice(4);
    const end = body.indexOf("```");
    if (end >= 0) body = body.slice(0, end);
    candidates.push(body);
  }
  let parsed: { rows?: unknown } | null = null;
  for (const clean of candidates) {
    const start = clean.indexOf("{");
    const stop = clean.lastIndexOf("}");
    if (start < 0 || stop <= start) continue;
    try {
      parsed = JSON.parse(clean.slice(start, stop + 1)) as { rows?: unknown };
      break;
    } catch {
      // 试下一个候选
    }
  }
  if (!parsed) return { rows: [], rejected: [] };
  const known = new Set(manifest.params.map((p) => p.id));
  const byIndex = new Map(manifest.dofs.map((d) => [d.index, d]));
  const rows: WiringRow[] = [];
  const rejected: Array<{ index: number; why: string }> = [];
  for (const raw of Array.isArray(parsed.rows) ? parsed.rows : []) {
    const r = raw as Record<string, unknown>;
    const index = Number(r?.index);
    if (!byIndex.has(index)) {
      rejected.push({ index, why: "清单里没有这一行" });
      continue;
    }
    const param = String(r?.param ?? "").trim();
    if (param && !known.has(param)) {
      rejected.push({ index, why: `参数「${param}」不在模型里` });
      continue;
    }
    const rawConf = Number(r?.confidence);
    const confidence = Number.isFinite(rawConf) ? Math.max(0, Math.min(1, rawConf)) : 0;
    rows.push({
      index,
      param,
      negate: r?.negate === true,
      confidence,
      evidence: String(r?.evidence ?? "").trim(),
      doubt: String(r?.doubt ?? "").trim(),
    });
  }
  return { rows, rejected };
}

/** AI 建议的最低采纳置信度（低于它的只作提示，不改表）。 */
export const AI_ADOPT_CONFIDENCE = 0.65;

/** 把 AI 行并回表：只改「参数 / 负号 / 来源 / 证据」，量程与像素值一律不动。
 *  - 置信度 < AI_ADOPT_CONFIDENCE：不采纳，只在备注里留下建议与理由；
 *  - 原来源是「实测」且 AI 结论相反：保留实测（实测比看图更硬），备注记冲突；
 *  - 其余采纳，来源记 ai。
 */
export function mergeWiringRows(seed: ProbeRow[], rows: WiringRow[]): ProbeRow[] {
  const byIndex = new Map(rows.map((r) => [r.index, r]));
  return seed.map((row, index) => {
    const ai = byIndex.get(index);
    if (!ai) return row;
    if (row.status === "stage" || !ai.param) {
      return ai.doubt ? { ...row, note: ai.doubt } : row;
    }
    const pct = Math.round((ai.confidence ?? 0) * 100);
    const pol: 1 | -1 = ai.negate ? -1 : 1;
    const head = ai.evidence ? `AI ${pct}%：${ai.evidence}` : `AI ${pct}%`;
    if ((ai.confidence ?? 0) < AI_ADOPT_CONFIDENCE) {
      const tail = ai.doubt ? `（另有疑虑：${ai.doubt}）` : "";
      return { ...row, note: `${head}（置信不足，未采纳）${tail}` };
    }
    if (row.polSource === "measured" && row.pol !== pol) {
      const tail = ai.doubt ? `（另有疑虑：${ai.doubt}）` : "";
      return { ...row, note: `AI ${pct}% 与实测相反，保留实测。${tail}` };
    }
    const tail = ai.doubt ? `（另有疑虑：${ai.doubt}）` : "";
    return { ...row, actual: ai.param, pol, polSource: "ai", note: `${head}${tail}` };
  });
}

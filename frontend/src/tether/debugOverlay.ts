/**
 * 调试叠层（框架层调试用，临时入口）。
 * 在模型上叠加「活线 / 辅线」两帧 + 可拖动的几何图形，直接驱动 CoordRuntime 的 19 个 DOF。
 *
 * 2026-12-08 第三轮修订：
 * - 眼线改「绝对坐标」独立对象：不跟头线动；拖眼线越界 → 推头线；拖头线 → 眼不动、头被眼挡住。
 * - 边条（眨眼/呼吸/肩/臂）改「相对拖动」：按增量移动，不再整屏映射跳变。
 * - 眨眼参数范围修正（gain 2 / offset 0：闭→正常→瞪大）。
 * - 臂 L/R = 形象自身左右（智能体视角），非屏幕左右。
 */
import type { CoordRuntime } from "./runtime";
import { cs, dofByKey } from "./coordinateSystem";
import type { LineId } from "./types";
import type { RegionSpec } from "./inputMap";

export interface DebugOverlayOptions {
  runtime: CoordRuntime;
  activeRegion: () => RegionSpec;
  canvas: HTMLCanvasElement;
  /** 每次拖动改写某行提线后回调（供右侧参数 Drawer 同步滑条）*/
  onDof?: (lineId: LineId, dofKey: string, value: number) => void;
}

export interface DebugOverlayHandle {
  attach(host: HTMLElement): void;
  detach(): void;
  refresh(): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

const HALF_W = 60;
const HALF_H = 40;
const EYE_REL_X = 28;
const EYE_REL_Y = 18;
const EYE_ABS_X = 58;
const EYE_ABS_Y = 38;
const MIN_HIT = 14;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/**
 * 拖动比例：像素/du。必须与 inputMap 同口径 —— 用 **该线 DOF 自身的 range**，
 * 而不是 ActiveFrame 的 ±60/±40（后者是画面框，捕线圆心只能走到 ±40/±20）。
 * 用框口径会让形象位移是鼠标位移的 1.5×/2.0×，违反「拖动 1:1 线性」。
 */
function dragScaleOf(lineId: LineId, region: RegionSpec): { x: number; y: number } {
  const half = (key: string, fallback: number) => {
    const d = dofByKey(lineId, key);
    if (!d) return fallback;
    const v = Math.max(Math.abs(d.range[0]), Math.abs(d.range[1]));
    return v > 0 ? v : fallback;
  };
  return { x: region.halfW / half("x", HALF_W), y: region.halfH / half("y", HALF_H) };
}

interface ScalarLane {
  lineId: LineId;
  dofKey: string;
  range: [number, number];
  trackEl: HTMLDivElement;
  thumbEl: HTMLDivElement;
  valEl: HTMLSpanElement;
}

type Drag =
  | { type: "pos"; lineId: LineId; startPx: number; startPy: number; startX: number; startY: number; startAbsX: number; startAbsY: number }
  | { type: "lane"; lane: ScalarLane }
  | { type: "edge"; lineId: LineId; dofKey: string; startVal: number; startPy: number }
  | { type: "rotate" }   // 捕·y：绕圆心转动 → tilt
  | { type: "radius" };  // 捕·d：沿圆心→d 射线拉半径 → depth

export function mountDebugOverlay(opts: DebugOverlayOptions): DebugOverlayHandle {
  const { runtime, activeRegion, canvas } = opts;

  /** 写一行提线，并通知外部（右侧 Drawer 的滑条需要同步，避免「这边拖了那边没动」）*/
  const setDof = (lineId: LineId, dofKey: string, value: number): void => {
    runtime.setDof(lineId, dofKey, value);
    opts.onDof?.(lineId, dofKey, value);
  };

  const layer = document.createElement("div");
  layer.className = "tether-debug";
  layer.style.cssText = [
    "position:absolute", "left:0", "top:0", "width:0", "height:0",
    "pointer-events:none", "z-index:60",
    "font:11px/1.35 ui-monospace,Consolas,monospace", "user-select:none",
  ].join(";");

  // ---- 帧框 ----
  const makeFrame = (color: string, label: string): HTMLDivElement => {
    const el = document.createElement("div");
    el.style.cssText = `position:absolute;border:1px solid ${color};border-radius:2px;transform:translate(-50%,-50%);z-index:1;`;
    const tag = document.createElement("div");
    tag.style.cssText = `position:absolute;left:2px;top:-15px;color:${color};white-space:nowrap;`;
    tag.textContent = label;
    el.appendChild(tag);
    layer.appendChild(el);
    return el;
  };
  const activeFrameEl = makeFrame("#f87171", "活线");
  const auxFrameEl = makeFrame("#fb923c", "辅线");

  // 抓取优先级 = 默认面积最小优先（越小 z 越高、越先被点中）。
  // 面积：眼 16 < 边条 400 < 捕 1600 < 头/身 2400。
  const Z: Record<string, number> = {
    EyeLine: 100, LeftEyeLine: 99, RightEyeLine: 99, BreathLine: 99, ShoulderLine: 99, ArmLine: 99,
    CaptureLine: 98, HeadLine: 97, BodyLine: 97,
  };
  const SHAPE_STYLE: Record<string, string> = {
    CaptureLine: "background:rgba(74,222,128,.30);border:1.5px solid #16a34a;border-radius:50%;",
    HeadLine: "background:rgba(96,165,250,.30);border:1.5px solid #3b82f6;",
    EyeLine: "background:rgba(229,231,235,.95);border:1px solid #6b7280;border-radius:50%;",
    BodyLine: "background:rgba(192,132,252,.30);border:1.5px solid #a855f7;",
  };
  const POSITIONAL: readonly LineId[] = ["CaptureLine", "HeadLine", "EyeLine", "BodyLine"];
  const shapeEls = new Map<LineId, HTMLDivElement>();
  for (const lineId of POSITIONAL) {
    const el = document.createElement("div");
    el.style.cssText = `position:absolute;transform:translate(-50%,-50%);cursor:grab;pointer-events:auto;z-index:${Z[lineId] ?? 3};${SHAPE_STYLE[lineId] ?? ""}`;
    el.title = lineId;
    layer.appendChild(el);
    shapeEls.set(lineId, el);
  }

  // ---- 辅助几何 ----
  const makeBar = (color: string, label: string, px: number): HTMLDivElement => {
    const el = document.createElement("div");
    el.style.cssText = `position:absolute;transform:translate(-50%,-50%);pointer-events:auto;cursor:grab;z-index:99;opacity:.9;background:${color};border-radius:3px;width:${px}px;height:${px}px;`;
    const tag = document.createElement("div");
    tag.style.cssText = "position:absolute;left:14px;top:-2px;color:#fff;text-shadow:0 1px 2px #000;font-size:10px;white-space:nowrap;pointer-events:none;";
    tag.textContent = label;
    el.appendChild(tag);
    layer.appendChild(el);
    return el;
  };
  const leftEyeEl = makeBar("#fde047", "左眼", 20);
  const rightEyeEl = makeBar("#fde047", "右眼", 20);
  const breathEl = makeBar("#67e8f9", "呼吸", 20);
  const shoulderEl = makeBar("#f9a8d4", "肩", 20);
  const armLEl = makeBar("#fdba74", "臂L", 20);
  const armREl = makeBar("#fdba74", "臂R", 20);
  const mouthEl = makeBar("#e05587", "嘴型", 20);
  // 捕线 y/d 抓取点（同眼线尺寸）：上边点→tilt（左歪右歪），右边点→depth（前倾后仰）。
  const capTopEl = makeBar("#4ade80", "y", 10);
  const capRightEl = makeBar("#4ade80", "d", 10);
  const makeHand = (label: string): HTMLDivElement => {
    const el = document.createElement("div");
    el.style.cssText = "position:absolute;transform:translate(-50%,-50%);pointer-events:auto;cursor:grab;z-index:99;width:14px;height:14px;border-radius:50%;background:#e2e8f0;border:1px solid #475569;";
    el.title = label;
    layer.appendChild(el);
    return el;
  };
  const handLEl = makeHand("handL·形象左");
  const handREl = makeHand("handR·形象右");

  // ---- 控制面板 ----
  const panel = document.createElement("div");
  panel.style.cssText = [
    "position:absolute", "right:6px", "top:6px", "pointer-events:auto",
    "background:rgba(15,23,42,.74)", "color:#e2e8f0", "border:1px solid #334155",
    "border-radius:6px", "padding:6px 8px", "max-height:84%", "overflow:auto", "min-width:190px",
  ].join(";");
  const title = document.createElement("div");
  title.style.cssText = "font-weight:bold;margin-bottom:4px;display:flex;justify-content:space-between;align-items:center;";
  title.textContent = "提线调试";
  const resetBtn = document.createElement("button");
  resetBtn.textContent = "回正";
  resetBtn.style.cssText = "font:11px ui-monospace,monospace;cursor:pointer;";
  title.appendChild(resetBtn);
  panel.appendChild(title);

  const LANE_DEFS: Array<[LineId, string, string]> = [
    ["CaptureLine", "depth", "捕·前倾"],
    ["CaptureLine", "tilt", "捕·歪头"],
    ["ArmLine", "wristL", "臂L·腕"],
    ["ArmLine", "wristR", "臂R·腕"],
  ];
  const lanes: ScalarLane[] = [];
  for (const [lineId, dofKey, label] of LANE_DEFS) {
    const dof = dofByKey(lineId, dofKey);
    if (!dof) continue;
    const row = document.createElement("div");
    row.style.cssText = "display:flex;align-items:center;gap:6px;margin:3px 0;";
    const lab = document.createElement("span");
    lab.style.cssText = "width:54px;flex:none;";
    lab.textContent = label;
    const track = document.createElement("div");
    track.style.cssText = "position:relative;flex:1;height:8px;background:#1e293b;border-radius:4px;cursor:pointer;pointer-events:auto;";
    const thumb = document.createElement("div");
    thumb.style.cssText = "position:absolute;top:50%;left:0;width:11px;height:11px;border-radius:50%;background:#facc15;transform:translate(-50%,-50%);cursor:grab;";
    track.appendChild(thumb);
    const val = document.createElement("span");
    val.style.cssText = "width:40px;flex:none;text-align:right;";
    val.textContent = "0.00";
    row.appendChild(lab);
    row.appendChild(track);
    row.appendChild(val);
    panel.appendChild(row);
    lanes.push({ lineId, dofKey, range: dof.range, trackEl: track, thumbEl: thumb, valEl: val });
  }
  layer.appendChild(panel);
  // 旧浮层面板（提线调试 / 回正 / 捕·前倾…）已由右侧「参数调试」Drawer 取代，保留逻辑但隐藏。
  panel.style.display = "none";

  // ---- 几何 ----
  // 辅线永远叠在活线下方（同宽），但底边必须落在画布内：
  // 空间不够时压缩辅线高度，保证「辅线水平中线」始终可见（否则中线掉出窗口、辅线标记无从拖动）。
  const geom = () => {
    const a = activeRegion();
    const cr = canvas.getBoundingClientRect();
    const sx = a.halfW / HALF_W;
    const sy = a.halfH / HALF_H;
    const belowTop = a.cy + a.halfH + 2;
    const belowH = Math.max(60, cr.height - belowTop - 6);
    const auxHalfH = Math.min(a.halfH, belowH / 2);
    const aux: RegionSpec = { cx: a.cx, cy: belowTop + auxHalfH, halfW: a.halfW, halfH: auxHalfH };
    return { a, aux, sx, sy };
  };

  const getDof = (lineId: LineId, dofKey: string): number => {
    const v = runtime.state()[lineId]?.[dofKey];
    return v === undefined ? 0 : v;
  };

  const containerOrigin = (lineId: LineId, g: ReturnType<typeof geom>): { cx: number; cy: number } => {
    const line = cs.lines.find((l) => l.id === lineId);
    if (lineId === "EyeLine") return { cx: g.a.cx, cy: g.a.cy };
    if (line?.container === "AuxFrame") return { cx: g.aux.cx, cy: g.aux.cy };
    return { cx: g.a.cx, cy: g.a.cy };
  };

  const align = () => {
    const cr = canvas.getBoundingClientRect();
    const parent = layer.parentElement;
    const pr = parent ? parent.getBoundingClientRect() : cr;
    layer.style.left = `${cr.left - pr.left}px`;
    layer.style.top = `${cr.top - pr.top}px`;
    layer.style.width = `${cr.width}px`;
    layer.style.height = `${cr.height}px`;
  };

  const refresh = () => {
    align();
    const g = geom();
    const placeFrame = (el: HTMLDivElement, r: RegionSpec) => {
      el.style.left = `${r.cx}px`;
      el.style.top = `${r.cy}px`;
      el.style.width = `${r.halfW * 2}px`;
      el.style.height = `${r.halfH * 2}px`;
    };
    placeFrame(activeFrameEl, g.a);
    placeFrame(auxFrameEl, g.aux);

    for (const lineId of POSITIONAL) {
      const el = shapeEls.get(lineId);
      if (!el) continue;
      if (lineId === "EyeLine") {
        // 眼线绝对位置 = 头线 + 眼线（相对）；与 DOF 单一真源一致。
        const ex = getDof("HeadLine", "x") + getDof("EyeLine", "x");
        const ey = getDof("HeadLine", "y") + getDof("EyeLine", "y");
        el.style.left = `${g.a.cx + ex * g.sx}px`;
        el.style.top = `${g.a.cy - ey * g.sy}px`;
      } else if (lineId === "CaptureLine") {
        // 圆心 = DOF (x,y)；半径随 depth；y/d 是圆上两个固定锚点，随圆心平移、随 tilt 绕圆心转动。
        const cxDu = getDof("CaptureLine", "x");
        const cyDu = getDof("CaptureLine", "y");
        const depth = getDof("CaptureLine", "depth");
        const tilt = getDof("CaptureLine", "tilt");
        const rad = 20 * (1 + depth * 0.5);
        const cxp = g.a.cx + cxDu * g.sx;
        const cyp = g.a.cy - cyDu * g.sy;
        el.style.left = `${cxp}px`;
        el.style.top = `${cyp}px`;
        const theta = tilt * (Math.PI / 4); // tilt∈[-1,1] → ±45°
        const rpx = rad * g.sx;
        // y 锚点：圆心→y 与坐标 Y 轴夹角 θ（默认 0 = 正上）。
        capTopEl.style.left = `${cxp + rpx * Math.sin(theta)}px`;
        capTopEl.style.top = `${cyp - rpx * Math.cos(theta)}px`;
        // d 锚点：θ+90°（默认正右），随旋转移动。
        capRightEl.style.left = `${cxp + rpx * Math.cos(theta)}px`;
        capRightEl.style.top = `${cyp + rpx * Math.sin(theta)}px`;
      } else {
        const o = containerOrigin(lineId, g);
        el.style.left = `${o.cx + getDof(lineId, "x") * g.sx}px`;
        el.style.top = `${o.cy - getDof(lineId, "y") * g.sy}px`;
      }
      const line = cs.lines.find((l) => l.id === lineId);
      if (line && typeof line.size === "number") {
        // 捕线：大小随 depth（d 线）变化（默认 40 直径，可 +/-50%）；其余按 JSON size。
        const rad = lineId === "CaptureLine" ? line.size * (1 + getDof("CaptureLine", "depth") * 0.5) : line.size;
        const d = Math.max(MIN_HIT, rad * 2 * g.sx);
        el.style.width = `${d}px`;
        el.style.height = `${d}px`;
      } else if (line && line.size && typeof line.size === "object") {
        el.style.width = `${Math.max(MIN_HIT, line.size.x * g.sx)}px`;
        el.style.height = `${Math.max(MIN_HIT, line.size.y * g.sy)}px`;
      }
    }

    // 辅线标记：纵向位置 = 该 DOF 量程映射到「辅线最上边 ↔ 最下边」；默认值在量程中点 = 辅线中线。
    // 活动域 = 辅线全高 − 自身高（放大后空间收窄）。
    const sxAux = g.aux.halfW / HALF_W;
    const auxTop = (lineId: LineId, dofKey: string, halfPx: number): number => {
      const d = dofByKey(lineId, dofKey);
      const [lo, hi] = d ? d.range : [-1, 1];
      const t = Math.max(0, Math.min(1, (getDof(lineId, dofKey) - lo) / (hi - lo || 1)));
      return g.aux.cy + g.aux.halfH - halfPx - t * Math.max(0, 2 * (g.aux.halfH - halfPx));
    };
    leftEyeEl.style.left = `${g.aux.cx + (HALF_W - 20) * sxAux}px`;
    leftEyeEl.style.top = `${auxTop("LeftEyeLine", "y", 10)}px`;
    rightEyeEl.style.left = `${g.aux.cx - (HALF_W - 20) * sxAux}px`;
    rightEyeEl.style.top = `${auxTop("RightEyeLine", "y", 10)}px`;
    breathEl.style.left = `${g.aux.cx - (HALF_W - 10) * sxAux}px`;
    breathEl.style.top = `${auxTop("BreathLine", "y", 10)}px`;
    shoulderEl.style.left = `${g.aux.cx + 0 * sxAux}px`;
    shoulderEl.style.top = `${auxTop("ShoulderLine", "y", 10)}px`;
    armLEl.style.left = `${g.aux.cx + 30 * sxAux}px`;
    armLEl.style.top = `${auxTop("ArmLine", "wristL", 10)}px`;
    armREl.style.display = "";
    armREl.style.left = `${g.aux.cx - 30 * sxAux}px`;
    armREl.style.top = `${auxTop("ArmLine", "wristR", 10)}px`;
    mouthEl.style.left = `${g.aux.cx + (HALF_W - 10) * sxAux}px`;
    mouthEl.style.top = `${auxTop("MouthLine", "open", 10)}px`;
    handLEl.style.display = "none";
    handREl.style.display = "none";

    for (const lane of lanes) {
      const [lo, hi] = lane.range;
      const v = getDof(lane.lineId, lane.dofKey);
      const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
      lane.thumbEl.style.left = `${(t * 100).toFixed(1)}%`;
      lane.valEl.textContent = v.toFixed(2);
    }
  };

  // ---- 拖动 ----
  let drag: Drag | null = null;

  const pointer = (e: PointerEvent) => {
    const r = layer.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onMove = (e: PointerEvent) => {
    if (!drag) return;
    const p = pointer(e);
    const g = geom();
    if (drag.type === "rotate") {
      // 捕·y：绕圆心转动 —— 角度 = 圆心→点 与 Y 轴夹角（默认 0=正上），±45° 对应 tilt ±1。
      const cxp = g.a.cx + getDof("CaptureLine", "x") * g.sx;
      const cyp = g.a.cy - getDof("CaptureLine", "y") * g.sy;
      const theta = Math.atan2(p.x - cxp, cyp - p.y);
      setDof("CaptureLine", "tilt", clamp(theta / (Math.PI / 4), -1, 1));
    } else if (drag.type === "radius") {
      // 捕·d：沿圆心→d 的射线推拉，半径受最大限制（depth 夹 ±1 → 半径 10~30）。
      const cxp = g.a.cx + getDof("CaptureLine", "x") * g.sx;
      const cyp = g.a.cy - getDof("CaptureLine", "y") * g.sy;
      const r = Math.hypot(p.x - cxp, p.y - cyp) / g.sx;
      setDof("CaptureLine", "depth", clamp((r / 20 - 1) / 0.5, -1, 1));
    } else if (drag.type === "pos") {
      // 全部改为「相对拖动」：形状从抓握点线性平移，不再瞬移到指针。
      // 比例按该线 DOF 的 range 换算 → 指针移动多少像素，形象就移动多少像素（1:1）。
      const ds = dragScaleOf(drag.lineId, g.a);
      const dxDu = (p.x - drag.startPx) / ds.x;
      const dyDu = -(p.y - drag.startPy) / ds.y;
      if (drag.lineId === "EyeLine") {
        const headX = getDof("HeadLine", "x");
        const headY = getDof("HeadLine", "y");
        const absX = clamp(drag.startAbsX + dxDu, -EYE_ABS_X, EYE_ABS_X);
        const absY = clamp(drag.startAbsY + dyDu, -EYE_ABS_Y, EYE_ABS_Y);
        let relX = absX - headX;
        let relY = absY - headY;
        if (relX > EYE_REL_X) { setDof("HeadLine", "x", absX - EYE_REL_X); relX = EYE_REL_X; }
        else if (relX < -EYE_REL_X) { setDof("HeadLine", "x", absX + EYE_REL_X); relX = -EYE_REL_X; }
        if (relY > EYE_REL_Y) { setDof("HeadLine", "y", absY - EYE_REL_Y); relY = EYE_REL_Y; }
        else if (relY < -EYE_REL_Y) { setDof("HeadLine", "y", absY + EYE_REL_Y); relY = -EYE_REL_Y; }
        setDof("EyeLine", "x", relX);
        setDof("EyeLine", "y", relY);
      } else if (drag.lineId === "HeadLine") {
        const nx = clamp(drag.startX + dxDu, -30, 30);
        const ny = clamp(drag.startY + dyDu, -20, 20);
        const absX = clamp(drag.startAbsX, nx - EYE_REL_X, nx + EYE_REL_X);
        const absY = clamp(drag.startAbsY, ny - EYE_REL_Y, ny + EYE_REL_Y);
        setDof("EyeLine", "x", absX - nx);
        setDof("EyeLine", "y", absY - ny);
        setDof("HeadLine", "x", nx);
        setDof("HeadLine", "y", ny);
      } else {
        let nx = drag.startX + dxDu;
        let ny = drag.startY + dyDu;
        if (drag.lineId === "CaptureLine") {
          const rad = 20 * (1 + getDof("CaptureLine", "depth") * 0.5);
          nx = clamp(nx, -(HALF_W - rad), HALF_W - rad);
          ny = clamp(ny, -(HALF_H - rad), HALF_H - rad);
        } else if (drag.lineId === "BodyLine") {
          nx = clamp(nx, -(HALF_W - 30), HALF_W - 30);
          ny = clamp(ny, -(HALF_H - 20), HALF_H - 20);
        }
        setDof(drag.lineId, "x", nx);
        setDof(drag.lineId, "y", ny);
      }
    } else if (drag.type === "lane") {
      const rect = drag.lane.trackEl.getBoundingClientRect();
      const t = Math.max(0, Math.min(1, (p.x - rect.left) / rect.width));
      const [lo, hi] = drag.lane.range;
      setDof(drag.lane.lineId, drag.lane.dofKey, lo + t * (hi - lo));
    } else {
      // 边条：相对拖动（按增量，不跳）。辅线标记按辅线比例、且以自身半宽收窄活动域。
      const isAux =
        drag.lineId === "LeftEyeLine" ||
        drag.lineId === "RightEyeLine" ||
        drag.lineId === "BreathLine" ||
        drag.lineId === "ShoulderLine" ||
        drag.lineId === "ArmLine" ||
        drag.lineId === "MouthLine";
      let deltaDu: number;
      if (isAux) {
        const d = dofByKey(drag.lineId, drag.dofKey);
        const [lo, hi] = d ? d.range : [-1, 1];
        const travel = Math.max(1, g.aux.halfH - 10);
        deltaDu = -(p.y - drag.startPy) * ((hi - lo) / (2 * travel));
      } else {
        // 边条（头线 x/y 等）同样按自身 range 换算，保证 1:1。
        deltaDu = (drag.startPy - p.y) / dragScaleOf(drag.lineId, g.a).y;
      }
      setDof(drag.lineId, drag.dofKey, drag.startVal + deltaDu);
    }
    runtime.tick();
    refresh();
  };

  const onUp = () => {
    drag = null;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
  };

  const startDrag = (d: Drag) => {
    drag = d;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  for (const lineId of POSITIONAL) {
    const el = shapeEls.get(lineId);
    if (!el) continue;
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const p = pointer(e);
      startDrag({
        type: "pos", lineId,
        startPx: p.x, startPy: p.y,
        startX: getDof(lineId, "x"), startY: getDof(lineId, "y"),
        startAbsX: getDof("HeadLine", "x") + getDof("EyeLine", "x"),
        startAbsY: getDof("HeadLine", "y") + getDof("EyeLine", "y"),
      });
    });
  }

  const startEdge = (lineId: LineId, dofKey: string, e: PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const p = pointer(e);
    startDrag({ type: "edge", lineId, dofKey, startVal: getDof(lineId, dofKey), startPy: p.y });
  };
  leftEyeEl.addEventListener("pointerdown", (e) => startEdge("LeftEyeLine", "y", e));
  rightEyeEl.addEventListener("pointerdown", (e) => startEdge("RightEyeLine", "y", e));
  breathEl.addEventListener("pointerdown", (e) => startEdge("BreathLine", "y", e));
  shoulderEl.addEventListener("pointerdown", (e) => startEdge("ShoulderLine", "y", e));
  armLEl.addEventListener("pointerdown", (e) => startEdge("ArmLine", "wristL", e));
  armREl.addEventListener("pointerdown", (e) => startEdge("ArmLine", "wristR", e));
  mouthEl.addEventListener("pointerdown", (e) => startEdge("MouthLine", "open", e));
  capTopEl.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    startDrag({ type: "rotate" });
  });
  capRightEl.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    startDrag({ type: "radius" });
  });
  handLEl.addEventListener("pointerdown", (e) => startEdge("ArmLine", "handL", e));
  handREl.addEventListener("pointerdown", (e) => startEdge("ArmLine", "handR", e));
  for (const lane of lanes) {
    lane.trackEl.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      startDrag({ type: "lane", lane });
    });
  }
  resetBtn.addEventListener("click", () => {
    for (const line of cs.lines) {
      for (const dof of line.dofs) {
        const [lo, hi] = dof.range;
        setDof(line.id, dof.key, lo <= 0 && 0 <= hi ? 0 : 0 < lo ? lo : hi);
      }
    }
    runtime.tick();
    refresh();
  });

  return {
    attach(target: HTMLElement) {
      const pos = getComputedStyle(target).position;
      if (pos === "static") target.style.position = "relative";
      if (layer.parentElement !== target) target.appendChild(layer);
      refresh();
    },
    detach() {
      layer.remove();
    },
    refresh,
    setVisible(visible: boolean) {
      layer.style.display = visible ? "block" : "none";
    },
    dispose() {
      if (drag) onUp();
      layer.remove();
    },
  };
}

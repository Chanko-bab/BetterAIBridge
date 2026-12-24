// #提线 · #探测
// 像素信号：两张帧之间的"往哪动、动了多少"。
// 三个观测量：轮廓质心差（整体平移/倾斜）、局部模板跟踪（部件内部位移）、上下半区质心差（倾斜）。
// 纯计算，不碰渲染与 DOM。
import type {DirSignal, Shot, SignalMode} from "./model";
import type {Expect} from "./facts";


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

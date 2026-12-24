// #控制面板 · #外壳
/**
 * 控制面板窗口尺寸预设与落位计算（纯函数，便于测试）。
 * 与 Wails 的窗口/屏幕坐标一致，全部使用 DIP。
 */

export type WindowSize = { width: number; height: number };
export type WindowPosition = { x: number; y: number };
export type WindowRect = WindowSize & WindowPosition;

export type WindowPreset = WindowSize & {
    id: string;
    label: string;
};

export const MIN_WINDOW_SIZE: WindowSize = {width: 960, height: 620};

export const WINDOW_PRESETS: readonly WindowPreset[] = [
    {id: "compact", label: "紧凑", width: 960, height: 620},
    {id: "standard", label: "标准", width: 1180, height: 780},
    {id: "wide", label: "宽屏", width: 1440, height: 900},
    {id: "fullscreen", label: "全屏", width: 1920, height: 1080},
];

/** 窗口化恢复：默认标准；无有效上次大小也回标准。 */
export const STANDARD_WINDOW_SIZE: WindowSize = {width: 1180, height: 780};
export const LAST_WINDOWED_KEY = "bab.window.last-windowed";

export type WindowedMemory = WindowSize & {x?: number; y?: number};

/** 只接受合理、非全屏尺寸的“上次窗口化大小”；旧缓存/坏值一律丢弃。 */
export function normalizeWindowedSize(raw: unknown): WindowSize | null {
    if (!raw || typeof raw !== "object") return null;
    const o = raw as {width?: unknown; height?: unknown};
    const width = Number(o.width);
    const height = Number(o.height);
    if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
    const w = Math.round(width);
    const h = Math.round(height);
    if (w < MIN_WINDOW_SIZE.width || h < MIN_WINDOW_SIZE.height) return null;
    // 历史行为可能把最大化后的尺寸存进来；它不是窗口化大小。
    if (w >= 1850 && h >= 1000) return null;
    return {width: w, height: h};
}

export function windowedTargetSize(last: WindowSize | null): WindowSize {
    const normalized = normalizeWindowedSize(last);
    return normalized ?? {...STANDARD_WINDOW_SIZE};
}

/** 窗口化记忆含位置（旧版只有 width/height 的记录仍可用于恢复大小）。 */
export function normalizeWindowedRect(raw: unknown): WindowedMemory | null {
    const size = normalizeWindowedSize(raw);
    if (!size) return null;
    const o = raw as {x?: unknown; y?: unknown};
    const x = Number(o.x);
    const y = Number(o.y);
    return {
        ...size,
        ...(Number.isFinite(x) ? {x: Math.round(x)} : {}),
        ...(Number.isFinite(y) ? {y: Math.round(y)} : {}),
    };
}

export function formatWindowSize(width: number, height: number): string {
    return `${Math.round(width)} × ${Math.round(height)}`;
}

export function findWindowPreset(width: number, height: number): WindowPreset | undefined {
    return WINDOW_PRESETS.find((preset) => preset.width === width && preset.height === height);
}

function intersectionArea(a: WindowRect, b: WindowRect): number {
    const left = Math.max(a.x, b.x);
    const top = Math.max(a.y, b.y);
    const right = Math.min(a.x + a.width, b.x + b.width);
    const bottom = Math.min(a.y + a.height, b.y + b.height);
    return Math.max(0, right - left) * Math.max(0, bottom - top);
}

function centerDistanceSq(a: WindowRect, b: WindowRect): number {
    const dx = (a.x + a.width / 2) - (b.x + b.width / 2);
    const dy = (a.y + a.height / 2) - (b.y + b.height / 2);
    return dx * dx + dy * dy;
}

/**
 * 选当前窗口所在的屏幕：优先重叠面积最大的工作区，完全不重叠时取中心最近的。
 * 屏幕工作区可能带负坐标（副屏在左侧/上方）。
 */
export function pickWorkArea(workAreas: readonly WindowRect[], current: WindowRect): WindowRect | null {
    let best: WindowRect | null = null;
    let bestOverlap = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const area of workAreas) {
        if (area.width <= 0 || area.height <= 0) continue;
        const overlap = intersectionArea(current, area);
        const distance = centerDistanceSq(current, area);
        if (overlap > bestOverlap || (overlap === bestOverlap && overlap <= 0 && distance < bestDistance)) {
            best = area;
            bestOverlap = overlap;
            bestDistance = distance;
        }
    }
    return best;
}

/**
 * 计算预设尺寸下的新窗口矩形：
 * - 尺寸放不下时先压到屏幕工作区内（不低于主窗口最小尺寸）
 * - 尽量保持当前左上角，只做必须的平移，让窗口完整落在工作区里
 * - 无屏幕信息时只改尺寸，保留原位
 */
export function fitWindowToScreen(
    current: WindowRect,
    wanted: WindowSize,
    workAreas: readonly WindowRect[],
    minSize: WindowSize = MIN_WINDOW_SIZE,
): WindowRect {
    const area = pickWorkArea(workAreas, current);
    if (!area) {
        return {
            x: current.x,
            y: current.y,
            width: Math.max(minSize.width, Math.round(wanted.width)),
            height: Math.max(minSize.height, Math.round(wanted.height)),
        };
    }
    const maxWidth = Math.max(minSize.width, Math.floor(area.width));
    const maxHeight = Math.max(minSize.height, Math.floor(area.height));
    const width = Math.min(Math.max(Math.round(wanted.width), minSize.width), maxWidth);
    const height = Math.min(Math.max(Math.round(wanted.height), minSize.height), maxHeight);
    const maxX = area.x + Math.max(0, area.width - width);
    const maxY = area.y + Math.max(0, area.height - height);
    const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
    return {
        x: clamp(Math.round(current.x), area.x, maxX),
        y: clamp(Math.round(current.y), area.y, maxY),
        width,
        height,
    };
}

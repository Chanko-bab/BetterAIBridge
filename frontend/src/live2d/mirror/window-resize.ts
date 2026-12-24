// #舞台 · #镜像窗
/**
 * 独立立绘窗「Alt + 滚轮」缩放窗口的纯计算。
 *
 * - 只缩放窗口本身（不是模型「大小」滑杆），以窗口中心为锚点；
 * - 滚轮像素量连续映射成倍率，每轴独立夹在 min/max 之间，到边界不会跳变/累积漂移；
 * - 普通滚轮不调用本函数；事件层只对 altKey 生效。
 */

export type WheelResizeRect = {x: number; y: number; width: number; height: number};
export type WheelSizeLimits = {minWidth: number; minHeight: number; maxWidth: number; maxHeight: number};

/** 100px 滚轮约缩放 10.5%；触控板的小 delta 也按同一指数连续生效。 */
export const WHEEL_RESIZE_SENSITIVITY = 0.001;

/** 只有 Alt + 有方向的滚轮才是窗口缩放；普通滚轮完全不进入缩放路径。 */
export function isAltWheelResize(ev: {altKey?: boolean; deltaY?: number}): boolean {
    return ev.altKey === true && typeof ev.deltaY === "number" && Number.isFinite(ev.deltaY) && ev.deltaY !== 0;
}

/** wheel deltaY 统一成连续像素量：行≈16px；页按视口自适应，限制单次幅度。 */
export function normalizeWheelDelta(deltaY: number, deltaMode = 0, pageHeight = 800): number {
    if (!Number.isFinite(deltaY)) return 0;
    if (deltaMode === 1) return deltaY * 16;
    if (deltaMode === 2) return deltaY * Math.max(1, pageHeight) * 0.25;
    return deltaY;
}

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

/** 正值 deltaPixels（滚轮向下）缩小，负值（向上）放大；新窗口保持旧中心。 */
export function resizeRectByWheel(
    current: WheelResizeRect,
    deltaPixels: number,
    limits: WheelSizeLimits,
): WheelResizeRect {
    if (!Number.isFinite(deltaPixels) || deltaPixels === 0) return {...current};
    const factor = Math.exp(-deltaPixels * WHEEL_RESIZE_SENSITIVITY);
    const width = clamp(Math.round(current.width * factor), limits.minWidth, limits.maxWidth);
    const height = clamp(Math.round(current.height * factor), limits.minHeight, limits.maxHeight);
    if (width === current.width && height === current.height) return {...current};
    // 中心 x/y 各自保持：先算旧中心，再由新宽高反推左上角；边界夹紧导致的缩放不产生位置漂移。
    return {
        width,
        height,
        x: Math.round(current.x + (current.width - width) / 2),
        y: Math.round(current.y + (current.height - height) / 2),
    };
}

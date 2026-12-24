// #舞台 · #镜像窗
/**
 * 独立立绘窗的 Alt + 鼠标左键拖动（纯计算，不碰 Wails）。
 *
 * 关键点：
 * - 只认 Alt + 主键；普通左键/右键/中键/滚轮一律不移动窗口（留给模型交互）；
 * - 位移用 PointerEvent.screenX/screenY（屏幕坐标）：窗口跟着移动时 clientX 会失真，screenX 不会；
 * - 允许拖到工作区边缘之外（桌面外沿也可悬出）；但至少保留一段可抓回，不会整窗消失。
 */
export type WorkAreaRect = {x: number; y: number; width: number; height: number};
export type WindowPoint = {x: number; y: number};

/** 允许越界后，仍留在工作区内的最小可抓宽度/高度（与 Go live2DWindowKeepVisible 对齐）。 */
export const LIVE2D_WINDOW_KEEP_VISIBLE = 48;

export type AltDragPointerLike = {
    button?: number;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
};

/** 只有 Alt + 鼠标左键才是拖窗起点（不看滚动/位置，纯按键判定）。 */
export const isAltDragStart = (ev: AltDragPointerLike): boolean =>
    ev.button === 0 && ev.altKey === true;

const overlapArea = (ax: number, ay: number, aw: number, ah: number, bx: number, by: number, bw: number, bh: number): number => {
    const left = Math.max(ax, bx);
    const top = Math.max(ay, by);
    const right = Math.min(ax + aw, bx + bw);
    const bottom = Math.min(ay + ah, by + bh);
    if (right <= left || bottom <= top) return 0;
    return (right - left) * (bottom - top);
};

/**
 * 选取重叠最多的工作区（完全不重叠就选中心最近的），允许窗口整段伸出桌面边缘；
 * 只把越界拉到“仍有 keep 大小可抓”的边界。窗口比工作区大时也保留双侧可动范围。
 */
export const clampWindowPosition = (
    x: number,
    y: number,
    width: number,
    height: number,
    areas: readonly WorkAreaRect[],
): WindowPoint => {
    const usable = areas.filter((a) => a && a.width > 0 && a.height > 0);
    if (usable.length === 0) return {x: Math.round(x), y: Math.round(y)};
    let best = usable[0];
    let bestScore = -1;
    for (const area of usable) {
        const score = overlapArea(x, y, width, height, area.x, area.y, area.width, area.height);
        if (score > bestScore) {
            best = area;
            bestScore = score;
        }
    }
    if (bestScore <= 0) {
        const cx = x + width / 2;
        const cy = y + height / 2;
        let bestDist = Infinity;
        for (const area of usable) {
            const dx = cx - (area.x + area.width / 2);
            const dy = cy - (area.y + area.height / 2);
            const dist = dx * dx + dy * dy;
            if (dist < bestDist) {
                best = area;
                bestDist = dist;
            }
        }
    }
    const keepX = Math.min(LIVE2D_WINDOW_KEEP_VISIBLE, Math.max(0, width), best.width);
    const keepY = Math.min(LIVE2D_WINDOW_KEEP_VISIBLE, Math.max(0, height), best.height);
    const minX = best.x - width + keepX;
    const maxX = best.x + best.width - keepX;
    const minY = best.y - height + keepY;
    const maxY = best.y + best.height - keepY;
    return {
        x: Math.round(Math.max(minX, Math.min(maxX, x))),
        y: Math.round(Math.max(minY, Math.min(maxY, y))),
    };
};

export type DragStart = {
    /** 按下瞬间窗口左上角（屏幕坐标）。 */
    winX: number;
    winY: number;
    /** 按下瞬间指针（screenX/screenY）。 */
    pointerX: number;
    pointerY: number;
};

/** 当前指针 → 窗口新位置：按下时的窗口位置 + 指针屏幕位移；可越界但保留可抓段。 */
export const dragWindowPosition = (
    start: DragStart,
    pointer: {x: number; y: number},
    width: number,
    height: number,
    areas: readonly WorkAreaRect[],
): WindowPoint => clampWindowPosition(
    start.winX + (pointer.x - start.pointerX),
    start.winY + (pointer.y - start.pointerY),
    width,
    height,
    areas,
);

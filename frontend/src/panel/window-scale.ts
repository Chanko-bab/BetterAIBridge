/**
 * 面板窗口等比缩放（2026-12-23 恢复）。
 *
 * 设计基准 = 全屏时的目标排版 1920×1080：
 *   菜单栏 369px + 页内容（聊天等）按宽屏页宽 ~916px + 页下栏（保姆栏）563px。
 * 窗口尺寸变化时不再重排各栏，而是整张画布按
 *   scale = min(窗口宽 / 1920, 窗口高 / 1080)
 * 等比缩放并居中；字号档（--ui-zoom）作为第二因子再乘上去。
 * 主面板禁止拖边改尺寸；全屏（贴顶最大化）时为 1:1。
 */
export const PANEL_DESIGN_WIDTH = 1920;
export const PANEL_DESIGN_HEIGHT = 1080;

export function panelWindowScale(width: number, height: number): number {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return 1;
    }
    return Math.min(width / PANEL_DESIGN_WIDTH, height / PANEL_DESIGN_HEIGHT);
}

type ScaleRoot = {style: {setProperty(name: string, value: string): void}};

export function applyWindowScale(root: ScaleRoot, width: number, height: number): number {
    const scale = panelWindowScale(width, height);
    root.style.setProperty("--window-scale", String(scale));
    return scale;
}

export type WindowScaleTarget = Pick<
    Window,
    "innerWidth" | "innerHeight" | "document" | "addEventListener" | "removeEventListener"
    | "requestAnimationFrame" | "cancelAnimationFrame" | "setTimeout" | "clearTimeout"
>;

export const RESIZE_IDLE_MS = 180;

/** 接上窗口 resize：首帧先算缩放；resize 合并到 rAF；停手 180ms 后撤 is-resizing。 */
export function installWindowScale(target: WindowScaleTarget = window): () => void {
    const root = target.document.documentElement;
    const body = target.document.body;
    let frame = 0;
    let timer = 0;
    const fit = (): void => {
        frame = 0;
        applyWindowScale(root, target.innerWidth, target.innerHeight);
    };
    const onResize = (): void => {
        body.classList.add("is-resizing");
        if (!frame) frame = target.requestAnimationFrame(fit);
        target.clearTimeout(timer);
        timer = target.setTimeout(() => {
            timer = 0;
            if (frame) {
                target.cancelAnimationFrame(frame);
                frame = 0;
            }
            fit();
            body.classList.remove("is-resizing");
        }, RESIZE_IDLE_MS);
    };
    fit();
    target.addEventListener("resize", onResize);
    return () => {
        target.removeEventListener("resize", onResize);
        if (frame) target.cancelAnimationFrame(frame);
        if (timer) target.clearTimeout(timer);
        body.classList.remove("is-resizing");
    };
}

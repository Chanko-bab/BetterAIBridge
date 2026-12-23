/**
 * 面板窗口等比缩放（2026-12-23 恢复）。
 *
 * 设计基准 = 全屏目标图的逻辑版式 1280×720：
 *   - 逻辑版式沿用标准/宽屏页：菜单栏 131、页内容约 901、保姆栏 200；
 *   - 全屏物理尺寸 1920×1080 时整体内容放大 1.5 倍（1280×1.5=1920），
 *     所以菜单栏/保姆栏的物理宽度仍是 196/300，内容字号/头像/控件放大；
 *   - 页内容逻辑宽约 901（≈宽屏页 916 的同一量级），不再把栏宽撑大。
 * 窗口物理尺寸变化时整张画布按
 *   scale = min(窗口宽 / 1920, 窗口高 / 1080) × 1.5
 * 等比缩放并居中；字号档（--ui-zoom）作为附加因子。
 * 主面板禁止拖边改尺寸；全屏（贴顶最大化）时为 1920×1080。
 */
export const PANEL_DESIGN_WIDTH = 1280;
export const PANEL_DESIGN_HEIGHT = 720;
export const PANEL_FULLSCREEN_ZOOM = 1.5;
export const PANEL_FULLSCREEN_WIDTH = 1920;
export const PANEL_FULLSCREEN_HEIGHT = 1080;

export function panelWindowScale(width: number, height: number): number {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return 1;
    }
    return Math.min(width / PANEL_FULLSCREEN_WIDTH, height / PANEL_FULLSCREEN_HEIGHT);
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

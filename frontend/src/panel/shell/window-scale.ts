// #控制面板 · #外壳
/**
 * 面板窗口等比缩放（2026-12-23 恢复）。
 *
 * 设计基准 = 全屏目标图的逻辑版式 1280×720：
 *   - 逻辑版式沿用标准/宽屏页：菜单栏 131、页内容约 901、保姆栏 200；
 *   - 全屏物理尺寸 1920×1080 时整体内容放大 1.5 倍（1280×1.5=1920），
 *     所以菜单栏/保姆栏的物理宽度仍是 196/300，内容字号/头像/控件放大；
 *   - 页内容逻辑宽约 901（≈宽屏页 916 的同一量级），不再把栏宽撑大。
 * 窗口物理尺寸变化时：
 *   - 横向按 scale = 窗口宽 / 1920 × 1.5 等比缩放，保证 1280 逻辑宽度刚好铺满窗口；
 *   - 纵向高度填满窗口（#app 高度 = 窗口高 / 实际缩放），不再上下留白条；
 *   字号档（--ui-zoom）作为附加因子。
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
    // 横向铺满 + 纵向填满：不再用 min-fit 居中产生上下/左右空白（空白不可操作）。
    // height 保留在校验里，避免 0 尺寸把缩放算成 0。
    return width / PANEL_FULLSCREEN_WIDTH;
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

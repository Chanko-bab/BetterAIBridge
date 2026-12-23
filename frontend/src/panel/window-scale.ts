/**
 * 控制面板窗口的等比缩放（task-40）。
 *
 * 只有智能体主控制面板允许手动拖动改尺寸（最小 960×620）；选择器、创建、详情、
 * 下载器、保姆、独立立绘窗都是锁尺寸的小窗，不走这里。
 *
 * 控制面板只按一张「设计画布」排一次版：1180×780（＝标准窗预设，见 window-size.ts）。
 * 窗口被拖动时不去改各栏比例、也不命中窄屏断点，而是整块画布按
 *   scale = min(窗口宽 / 1180, 窗口高 / 780)
 * 等比缩放并居中；字号档（--ui-zoom）作为第二因子再乘上去。
 * 画布在 CSS 里是 fixed 的 1180×780 逻辑尺寸（html.panel-window #app），
 * 所以拖窗口时内部布局不发生任何重排，只改一个 transform。
 */

/** 设计画布尺寸 = 标准窗预设（1180×780）。 */
export const PANEL_DESIGN_WIDTH = 1180;
export const PANEL_DESIGN_HEIGHT = 780;

/**
 * 窗口适配系数：把整张 1180×780 画布完整放进窗口时的最大等比缩放。
 * 宽高比与画布不一致时取较小的一边，多出来的方向由 CSS 居中留白（露出窗口背景）。
 * 非法/非正尺寸退回 1，避免把画布缩成 0。
 */
export function panelWindowScale(width: number, height: number): number {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return 1;
    }
    return Math.min(width / PANEL_DESIGN_WIDTH, height / PANEL_DESIGN_HEIGHT);
}

/** 缩放后画布在窗口里占的视觉尺寸（设计尺寸 × 适配系数；不含字号档）。 */
export function panelVisualSize(width: number, height: number): {width: number; height: number} {
    const scale = panelWindowScale(width, height);
    return {width: PANEL_DESIGN_WIDTH * scale, height: PANEL_DESIGN_HEIGHT * scale};
}

type ScaleRoot = {style: {setProperty(name: string, value: string): void}};

/** 把算好的缩放系数写到根元素自定义属性上（CSS 里 #app 的 transform 读它）。 */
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

/** 拖动结束/停止 resize 后多久撤掉 is-resizing（沿用原来的 180ms）。 */
export const RESIZE_IDLE_MS = 180;

/**
 * 接上窗口 resize：首帧先按当前窗口算好缩放；之后每个 resize 事件
 * - 立刻加 body.is-resizing（CSS 停掉过渡/动画/阴影，只留合成器缩放画布）；
 * - 每帧最多写一次 --window-scale（多次 resize 事件合并到一次 rAF，避免反复触发布局/样式）；
 * - 停手 RESIZE_IDLE_MS 后撤掉 is-resizing，并按最终尺寸再校准一次。
 * 返回卸载函数（测试/重挂载用）。
 */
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

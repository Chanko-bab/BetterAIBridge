// #舞台 · #视图
/**
 * 立绘舞台自己的背景（独立于外观页）。
 *
 * - 数据来自 AppService.StageBackground()：image 为空 = 没有背景（舞台透明/页面底，独立窗完全透明）；
 * - 有图时走 Wails 资产层的 /stage-bg/<slug>/<name>?v=<version>，主窗口与独立窗同源可取；
 * - 和外观页的 /background + --bg-image/--bg-opacity 完全无关；默认不是 bab-bg。
 */
export const STAGE_BG_OPACITY_MIN = 0.3;
export const STAGE_BG_OPACITY_MAX = 1;

export type StageBackgroundState = {
    started: boolean;
    hasImage: boolean;
    image: string;
    opacity: number;
    version: string;
    images: number;
};

const clampOpacity = (value: unknown): number => {
    const n = Number(value);
    if (!Number.isFinite(n)) return 1;
    return Math.max(STAGE_BG_OPACITY_MIN, Math.min(STAGE_BG_OPACITY_MAX, n));
};

/** 后端返回 {hasImage,image,opacity,version,images}；缺省/坏值 → 无背景、浓淡 1。 */
export function normalizeStageBackground(raw: unknown): StageBackgroundState {
    const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const rawImage = typeof value.image === "string" ? value.image.trim() : "";
    const rawVersion = typeof value.version === "string" ? value.version : "";
    const hasImage = value.hasImage === true && rawImage !== "";
    return {
        started: value.started !== false,
        hasImage,
        image: hasImage ? rawImage : "",
        opacity: clampOpacity(value.opacity),
        version: hasImage ? rawVersion : "",
        images: Math.max(0, Math.trunc(Number(value.images) || 0)),
    };
}

/** 舞台背景图 URL（Wails 资产层 /stage-bg/...）；无背景时返回空串。 */
export function stageBackgroundUrl(slug: string, raw: unknown): string {
    const state = normalizeStageBackground(raw);
    if (!state.hasImage) return "";
    return `/stage-bg/${encodeURIComponent(slug)}/${encodeURIComponent(state.image)}?v=${encodeURIComponent(state.version)}`;
}

/** 独立窗/舞台共用的背景绘制值：无背景 → {image:"none", opacity:0}。 */
export function stageBackdropStyle(slug: string, raw: unknown): {image: string; opacity: number} {
    const state = normalizeStageBackground(raw);
    const url = stageBackgroundUrl(slug, state);
    return url ? {image: `url("${url}")`, opacity: state.opacity} : {image: "none", opacity: 0};
}

/** 给 .live2d-page / .l2d-stage 写 CSS 变量（.l2d-bg 消费）；不是外观的根变量。 */
export function stageBackgroundCssVars(slug: string, raw: unknown): {"--stage-bg-image": string; "--stage-bg-opacity": string} {
    const style = stageBackdropStyle(slug, raw);
    return {"--stage-bg-image": style.image, "--stage-bg-opacity": style.opacity > 0 ? String(style.opacity) : "0"};
}

/** 把舞台背景应用到舞台所在页面（CSS 变量只影响 .l2d-bg，不碰 body::after / 外观）。 */
export function applyStageBackground(el: HTMLElement | null | undefined, slug: string, raw: unknown): void {
    if (!el) return;
    const vars = stageBackgroundCssVars(slug, raw);
    el.style.setProperty("--stage-bg-image", vars["--stage-bg-image"]);
    el.style.setProperty("--stage-bg-opacity", vars["--stage-bg-opacity"]);
}

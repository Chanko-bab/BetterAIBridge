/**
 * 独立立绘窗（O-09）的镜像协议。
 *
 * 主窗口里的立绘页是唯一权威 BodyRuntime/CoordRuntime/动态层/语音嘴型所在；
 * 独立窗只接收主窗口广播的「最终显示参数帧」原样写入模型参数，绝不新建 BodyRuntime、
 * 不跑自动机、不拉情绪、不持随机源。两条 WebView 同源，用 BroadcastChannel 直连最省事
 * （不需要每帧走 Go RPC）；Go 只负责开/关窗口、存大小位置、发窗口状态事件。
 */
export const MIRROR_CHANNEL = "bab.live2d.mirror";

export type MirrorView = {scale: number; offsetX: number; offsetY: number};

/** 主运行时某一帧更新/物理/嘴型都算完后的全参数快照。 */
export type MirrorFrame = {
    type: "frame";
    slug: string;
    seq: number;
    /** coreModel 参数下标 → 最终值（与主窗口同一模型，参数顺序一致）。 */
    params: number[];
    view: MirrorView;
};

/** 独立窗刚连上/重载时问一声，发布端回最新一帧（发布端不常驻状态，帧本身持续在广播）。 */
export type MirrorHello = {type: "mirror-hello"; slug: string};

export type MirrorMessage = MirrorFrame | MirrorHello;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** 只收结构完整的帧；参数必须是有限数数组，view 三个数齐全。 */
export function isMirrorFrame(value: unknown, slug?: string): value is MirrorFrame {
    if (!value || typeof value !== "object") return false;
    const frame = value as Partial<MirrorFrame>;
    if (frame.type !== "frame" || typeof frame.slug !== "string") return false;
    if (slug !== undefined && frame.slug !== slug) return false;
    if (!Array.isArray(frame.params) || !frame.params.every(finite)) return false;
    const view = frame.view;
    return !!view && typeof view === "object" && finite(view.scale) && finite(view.offsetX) && finite(view.offsetY);
}

/**
 * 独立窗背景：只认外观页当前选中的图（没有 → 空，不画默认 bab-bg）。
 * 与主窗口同源：内核 /background + 外观 opacity；深色主题同样按 0.35 压暗（与 body::after / .l2d-bg 一致）。
 */
export function mirrorBackdrop(
    appearance: {hasImage?: boolean; opacity?: number; version?: string; theme?: string} | null | undefined,
    kernelPort: number | undefined,
): {url: string; opacity: number} {
    if (!appearance?.hasImage || !kernelPort) return {url: "", opacity: 0};
    const rawOpacity = Number(appearance.opacity);
    const opacity = Number.isFinite(rawOpacity) ? Math.max(0, Math.min(1, rawOpacity)) : 1;
    const theme = appearance.theme || "light";
    let dark = theme === "dark";
    if (theme === "system") {
        try {
            dark = typeof window !== "undefined" && !!window.matchMedia?.("(prefers-color-scheme: dark)").matches;
        } catch {
            dark = false;
        }
    }
    const version = encodeURIComponent(String(appearance.version || ""));
    return {
        url: `http://127.0.0.1:${kernelPort}/background?v=${version}`,
        opacity: dark ? opacity * 0.35 : opacity,
    };
}

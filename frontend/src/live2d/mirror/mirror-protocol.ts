// #舞台 · #镜像窗
/**
 * 独立立绘窗（O-09）的镜像协议。
 *
 * 主窗口里的立绘页是唯一权威 BodyRuntime/CoordRuntime/动态层/语音嘴型所在；
 * 独立窗只接收主窗口经 Go 中转来的「最终显示参数帧」原样写入模型参数，绝不新建
 * BodyRuntime、不跑自动机、不拉情绪、不持随机源。
 *
 * 传输：AppService.PublishLive2DFrame → Go 保存最新帧并广播 Wails 事件 live2d:frame；
 * 独立窗用 Events.On("live2d:frame") + AppService.LatestLive2DFrame 初始拉取/低频轮询。
 * 不再用 BroadcastChannel（真实 Wails 两 WebView2 间不可靠）。
 */
export type MirrorView = {scale: number; offsetX: number; offsetY: number};
/** 捕线造成的整身显示位移，按模型绘制高度归一化（不在 coreModel 参数里）。 */
export type MirrorCapture = {x: number; y: number};

/** 主运行时某一帧更新/物理/嘴型都算完后的全参数快照。 */
export type MirrorFrame = {
    type: "frame";
    slug: string;
    seq: number;
    /** coreModel 参数下标 → 最终值（与主窗口同一模型，参数顺序一致）。 */
    params: number[];
    view: MirrorView;
    /** 旧帧可缺；缺省按 0 偏移排布。 */
    capture?: MirrorCapture;
};

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** 只收结构完整的帧；参数必须是有限数数组，view 三个数齐全。 */
export function isMirrorFrame(value: unknown, slug?: string): value is MirrorFrame {
    if (!value || typeof value !== "object") return false;
    const frame = value as Partial<MirrorFrame>;
    if (frame.type !== "frame" || typeof frame.slug !== "string") return false;
    if (slug !== undefined && frame.slug !== slug) return false;
    if (!Array.isArray(frame.params) || !frame.params.every(finite)) return false;
    const view = frame.view;
    if (!view || typeof view !== "object" || !finite(view.scale) || !finite(view.offsetX) || !finite(view.offsetY)) return false;
    if (frame.capture !== undefined) {
        const capture = frame.capture;
        if (!capture || typeof capture !== "object" || !finite(capture.x) || !finite(capture.y)) return false;
    }
    return true;
}

/**
 * 事件/拉取到的原始数据 → 合法帧：字符串按 JSON 解析，对象直接校验；坏数据返回 null（绝不抛）。
 * Wails 事件可能把 payload 原样给字符串；latest 拉取也是字符串。
 */
export function parseMirrorFrame(raw: unknown, slug?: string): MirrorFrame | null {
    let value: unknown = raw;
    if (typeof raw === "string") {
        if (!raw.trim()) return null;
        try {
            value = JSON.parse(raw);
        } catch {
            return null;
        }
    }
    return isMirrorFrame(value, slug) ? value : null;
}

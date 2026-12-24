// #控制面板 · #立绘
/**
 * 主窗口侧的镜像发布端（O-09 修复）。
 *
 * 只把唯一 Live2DStageHandle 每帧算完的「最终参数快照 + 当前显示设置」序列化后交给
 * AppService.PublishLive2DFrame（Go 中转 → Wails 事件 live2d:frame + 最新帧保存）。
 * 不再用 BroadcastChannel：真实 Wails 两个 WebView2 之间收不到。
 * 一次只允许一帧在途；忙时不再把新帧直接丢掉，而是只保留最新一帧，前一帧一回来立刻续发。
 * 这样既不会无限排队/堆积，也不会在主进程 RPC 稍慢时漏掉动作最后一拍或定格在旧姿态。
 * maxFps 给独立窗限帧（主窗仍按自己的节奏渲染）；30fps 只影响镜像帧发送频率。
 * 独立窗不在时完全不挂 sink（零额外开销）。
 */
import type {MirrorFrame} from "../../live2d/mirror/mirror-protocol";
import type {Live2DStageHandle} from "../../live2d-stage";

export type MirrorPublisherSource = Pick<Live2DStageHandle, "setDisplayFrameSink" | "currentView"> &
    Partial<Pick<Live2DStageHandle, "displayOffset">>;

export type MirrorPublisher = {
    /** 开始从该舞台收帧并发布；重复 attach 同一舞台幂等。 */
    attach(source: MirrorPublisherSource): void;
    /** 停止收帧（独立窗关闭/舞台销毁）。 */
    detach(): void;
    /** 页面销毁时彻底释放 sink。 */
    dispose(): void;
    readonly active: boolean;
    readonly lastSeq: number;
    /** 因已有待发新帧而被覆盖的旧待发帧数（排查/测试用）。 */
    readonly dropped: number;
};

export type MirrorPublisherOptions = {
    slug: string;
    /** 交给 Go 中转：AppService.PublishLive2DFrame(slug, payload)。 */
    publishFrame: (payload: string) => Promise<unknown> | unknown;
    /** 发送失败（只记录/上报，不打断主页面）。 */
    onError?: (message: string) => void;
    /** 独立窗镜像帧上限；不传/<=0 表示不限（旧测试与调试用）。 */
    maxFps?: number;
};

export function createMirrorPublisher(opts: MirrorPublisherOptions): MirrorPublisher {
    let source: MirrorPublisherSource | null = null;
    let seq = 0;
    let dropped = 0;
    let inFlight = false;
    let pending: MirrorFrame | null = null;
    let lastSentAt = -Infinity;
    let throttleTimer: ReturnType<typeof setTimeout> | null = null;
    const maxFps = Number(opts.maxFps || 0);
    const minIntervalMs = maxFps > 0 ? 1000 / maxFps : 0;

    const clearThrottle = () => {
        if (throttleTimer !== null) {
            clearTimeout(throttleTimer);
            throttleTimer = null;
        }
    };

    const send = (frame: MirrorFrame) => {
        inFlight = true;
        lastSentAt = Date.now();
        let sent: Promise<unknown>;
        try {
            sent = Promise.resolve(opts.publishFrame(JSON.stringify(frame)));
        } catch (err) {
            sent = Promise.reject(err);
        }
        void sent.catch((err) => {
            opts.onError?.(`镜像帧发送失败：${String(err)}`);
        }).finally(() => {
            inFlight = false;
            deliver();
        });
    };

    const deliver = () => {
        if (inFlight || !pending) return;
        const wait = minIntervalMs > 0 ? minIntervalMs - (Date.now() - lastSentAt) : 0;
        if (wait > 0) {
            if (throttleTimer === null) {
                throttleTimer = setTimeout(() => {
                    throttleTimer = null;
                    deliver();
                }, Math.ceil(wait));
            }
            return;
        }
        const next = pending;
        pending = null;
        send(next);
    };

    const publish = (params: number[]) => {
        if (!source || !params || params.length === 0) return;
        const view = source.currentView();
        const rawOffset = source.displayOffset?.() || {x: 0, y: 0};
        const capture = {
            x: Number.isFinite(rawOffset.x) ? rawOffset.x : 0,
            y: Number.isFinite(rawOffset.y) ? rawOffset.y : 0,
        };
        const frame: MirrorFrame = {
            type: "frame",
            slug: opts.slug,
            seq: ++seq,
            params,
            view: {scale: view.scale, offsetX: view.offsetX, offsetY: view.offsetY},
            capture,
        };
        if (inFlight || pending) {
            // 仅保留最新完整快照；上一份尚未发出的中间帧被覆盖计数。
            if (pending) dropped += 1;
            pending = frame;
            deliver();
            return;
        }
        pending = frame;
        deliver();
    };

    return {
        attach(next) {
            if (source === next) return;
            if (source) source.setDisplayFrameSink(null);
            pending = null;
            clearThrottle();
            source = next;
            next.setDisplayFrameSink(publish);
        },
        detach() {
            if (source) source.setDisplayFrameSink(null);
            pending = null;
            clearThrottle();
            source = null;
        },
        dispose() {
            if (source) source.setDisplayFrameSink(null);
            pending = null;
            clearThrottle();
            source = null;
        },
        get active() {
            return source !== null;
        },
        get lastSeq() {
            return seq;
        },
        get dropped() {
            return dropped;
        },
    };
}

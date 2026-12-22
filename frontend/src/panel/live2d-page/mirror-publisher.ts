/**
 * 主窗口侧的镜像发布端（O-09 修复）。
 *
 * 只把唯一 Live2DStageHandle 每帧算完的「最终参数快照 + 当前显示设置」序列化后交给
 * AppService.PublishLive2DFrame（Go 中转 → Wails 事件 live2d:frame + 最新帧保存）。
 * 不再用 BroadcastChannel：真实 Wails 两个 WebView2 之间收不到。
 * 一次只允许一帧在途（前帧没返回就跳过本帧，下一帧仍是完整快照），不排队堆积；
 * 独立窗不在时完全不挂 sink（零额外开销）。
 */
import type {MirrorFrame} from "../../live2d/mirror-protocol";
import type {Live2DStageHandle} from "../../live2d-stage";

export type MirrorPublisherSource = Pick<Live2DStageHandle, "setDisplayFrameSink" | "currentView">;

export type MirrorPublisher = {
    /** 开始从该舞台收帧并发布；重复 attach 同一舞台幂等。 */
    attach(source: MirrorPublisherSource): void;
    /** 停止收帧（独立窗关闭/舞台销毁）。 */
    detach(): void;
    /** 页面销毁时彻底释放 sink。 */
    dispose(): void;
    readonly active: boolean;
    readonly lastSeq: number;
    /** 因上一帧还在途而跳过的帧数（排查/测试用）。 */
    readonly dropped: number;
};

export type MirrorPublisherOptions = {
    slug: string;
    /** 交给 Go 中转：AppService.PublishLive2DFrame(slug, payload)。 */
    publishFrame: (payload: string) => Promise<unknown> | unknown;
    /** 发送失败（只记录/上报，不打断主页面）。 */
    onError?: (message: string) => void;
};

export function createMirrorPublisher(opts: MirrorPublisherOptions): MirrorPublisher {
    let source: MirrorPublisherSource | null = null;
    let seq = 0;
    let dropped = 0;
    let inFlight = false;

    const publish = (params: number[]) => {
        if (!source || !params || params.length === 0) return;
        if (inFlight) {
            dropped += 1;
            return;
        }
        const view = source.currentView();
        const frame: MirrorFrame = {
            type: "frame",
            slug: opts.slug,
            seq: ++seq,
            params,
            view: {scale: view.scale, offsetX: view.offsetX, offsetY: view.offsetY},
        };
        inFlight = true;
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
        });
    };

    return {
        attach(next) {
            if (source === next) return;
            if (source) source.setDisplayFrameSink(null);
            source = next;
            next.setDisplayFrameSink(publish);
        },
        detach() {
            if (source) source.setDisplayFrameSink(null);
            source = null;
        },
        dispose() {
            if (source) source.setDisplayFrameSink(null);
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

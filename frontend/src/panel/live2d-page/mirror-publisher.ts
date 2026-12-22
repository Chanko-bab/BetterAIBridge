/**
 * 主窗口侧的镜像发布端（O-09）。
 *
 * 只把唯一 Live2DStageHandle 每帧算完的「最终参数快照 + 当前显示设置」通过
 * BroadcastChannel 广播给独立窗。独立窗不在时完全不挂 sink（零额外开销）；
 * 离开立绘页而独立窗仍开时由 live2d.ts 保持运行时与发布端继续跑。
 */
import {MIRROR_CHANNEL, type MirrorFrame, type MirrorMessage} from "../../live2d/mirror-protocol";
import type {Live2DStageHandle} from "../../live2d-stage";

export type MirrorPublisherSource = Pick<Live2DStageHandle, "setDisplayFrameSink" | "currentView">;

export type MirrorPublisher = {
    /** 开始从该舞台收帧并广播；重复 attach 同一舞台幂等。 */
    attach(source: MirrorPublisherSource): void;
    /** 停止收帧（独立窗关闭/舞台销毁）；保留频道等待下次 attach。 */
    detach(): void;
    /** 页面销毁时彻底关闭频道。 */
    dispose(): void;
    readonly active: boolean;
    readonly lastSeq: number;
};

export function createMirrorPublisher(slug: string): MirrorPublisher {
    let channel: BroadcastChannel | null = null;
    let source: MirrorPublisherSource | null = null;
    let seq = 0;
    let latest: MirrorFrame | null = null;

    const ensureChannel = (): BroadcastChannel | null => {
        if (channel || typeof BroadcastChannel === "undefined") return channel;
        channel = new BroadcastChannel(MIRROR_CHANNEL);
        channel.onmessage = (ev: MessageEvent) => {
            const msg = ev.data as MirrorMessage | null;
            if (msg?.type !== "mirror-hello") return;
            if (msg.slug && msg.slug !== slug) return;
            // 独立窗刚载入/重载：补发最新一帧（不需要等下一拍）。
            if (latest) {
                try {
                    channel?.postMessage(latest);
                } catch {
                    // 帧发不出去不影响主页面
                }
            }
        };
        return channel;
    };

    const publish = (params: number[]) => {
        if (!source || !params || params.length === 0) return;
        const view = source.currentView();
        const frame: MirrorFrame = {
            type: "frame",
            slug,
            seq: ++seq,
            params,
            view: {scale: view.scale, offsetX: view.offsetX, offsetY: view.offsetY},
        };
        latest = frame;
        try {
            ensureChannel()?.postMessage(frame);
        } catch {
            // 广播失败（独立窗已关）不打断唯一运行时
        }
    };

    return {
        attach(next) {
            if (source === next) return;
            if (source) source.setDisplayFrameSink(null);
            source = next;
            latest = null;
            ensureChannel();
            next.setDisplayFrameSink(publish);
        },
        detach() {
            if (source) source.setDisplayFrameSink(null);
            source = null;
            latest = null;
        },
        dispose() {
            if (source) source.setDisplayFrameSink(null);
            source = null;
            latest = null;
            try {
                channel?.close();
            } catch {
                // ignore
            }
            channel = null;
        },
        get active() {
            return source !== null;
        },
        get lastSeq() {
            return seq;
        },
    };
}

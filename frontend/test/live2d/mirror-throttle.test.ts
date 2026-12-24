import {afterEach, describe, expect, it, vi} from "vitest";
import {createMirrorPublisher} from "../../src/panel/live2d/mirror-publisher";

describe("镜像帧限频", () => {
    afterEach(() => vi.useRealTimers());

    it("maxFps 下保留最新帧，按最小间隔发送；忙时覆盖只计 dropped", async () => {
        vi.useFakeTimers();
        let sink: ((params: number[]) => void) | null = null;
        const sent: Array<{seq: number; params: number[]}> = [];
        const publisher = createMirrorPublisher({
            slug: "x",
            maxFps: 20,
            publishFrame: (payload) => {
                const frame = JSON.parse(payload) as {seq: number; params: number[]};
                sent.push({seq: frame.seq, params: frame.params});
                return Promise.resolve();
            },
        });
        publisher.attach({
            setDisplayFrameSink(cb: ((params: number[]) => void) | null) { sink = cb; },
            currentView: () => ({scale: 1, offsetX: 0, offsetY: 0, idleMotion: true}),
        });
        sink!([1]);
        await vi.advanceTimersByTimeAsync(0);
        expect(sent.map((f) => f.seq)).toEqual([1]);
        sink!([2]);
        await vi.advanceTimersByTimeAsync(10);
        sink!([3]);
        expect(sent.map((f) => f.seq)).toEqual([1]);
        expect(publisher.dropped).toBe(1);
        await vi.advanceTimersByTimeAsync(45);
        expect(sent.map((f) => f.seq)).toEqual([1, 3]);
        expect(sent[1].params).toEqual([3]);
        publisher.dispose();
    });

    it("未设置 maxFps 时保持旧行为：立即发送首帧", async () => {
        let sink: ((params: number[]) => void) | null = null;
        const sent: number[] = [];
        const publisher = createMirrorPublisher({
            slug: "x",
            publishFrame: (payload) => {
                sent.push(JSON.parse(payload).seq);
                return Promise.resolve();
            },
        });
        publisher.attach({
            setDisplayFrameSink(cb: ((params: number[]) => void) | null) { sink = cb; },
            currentView: () => ({scale: 1, offsetX: 0, offsetY: 0, idleMotion: true}),
        });
        sink!([1]);
        expect(sent).toEqual([1]);
        publisher.dispose();
    });
});

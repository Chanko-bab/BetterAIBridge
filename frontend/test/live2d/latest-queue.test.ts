import {describe, expect, it} from "vitest";
import {LatestTaskQueue} from "../../src/live2d/mirror/latest-queue";

describe("镜像窗交互单飞合并队列", () => {
    it("上一任务未回来时只保留最新值，不并发、不排队", async () => {
        const calls: number[] = [];
        const resolvers: Array<() => void> = [];
        const queue = new LatestTaskQueue<number>((v) => {
            calls.push(v);
            return new Promise<void>((resolve) => resolvers.push(resolve));
        });
        queue.push(1);
        queue.push(2);
        queue.push(3);
        expect(calls).toEqual([1]);
        expect(queue.busy).toBe(true);
        let flushed = false;
        const f = queue.flush().then(() => { flushed = true; });
        resolvers.shift()!();
        await Promise.resolve();
        await Promise.resolve();
        expect(calls).toEqual([1, 3]);
        expect(flushed).toBe(false);
        resolvers.shift()!();
        await f;
        expect(flushed).toBe(true);
        expect(queue.busy).toBe(false);
    });

    it("单次任务抛错不阻塞后续；队列空闲时 flush 立即 resolve", async () => {
        const calls: number[] = [];
        const errors: unknown[] = [];
        const queue = new LatestTaskQueue<number>((v) => {
            calls.push(v);
            if (v === 1) throw new Error("boom");
        }, (e) => errors.push(e));
        await queue.flush();
        queue.push(1);
        queue.push(2);
        await queue.flush();
        expect(calls).toEqual([1, 2]);
        expect(errors).toHaveLength(1);
    });
});

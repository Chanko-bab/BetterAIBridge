import {afterEach, describe, expect, it, vi} from "vitest";
import {createMotion, type MotionModel} from "../../src/live2d/stage/motion";

function fakeModel() {
    const stops: number[] = [];
    const model: MotionModel = {
        motion: async () => true,
        internalModel: {
            motionManager: {
                motionGroups: {},
                stopAllMotions: () => stops.push(1),
            },
        },
    };
    return {model, stops};
}

describe("旧 motion 停止后立即释放外部前景", () => {
    afterEach(() => vi.useRealTimers());

    it("stop() 立即唤醒 play，不等原时长结束", async () => {
        vi.useFakeTimers();
        const {model} = fakeModel();
        const motion = createMotion({model, engine: {MotionPriority: {FORCE: 1}}});
        let settled: boolean | null = null;
        const playing = motion.play({group: "nod", index: 0}, 5000).then((ok) => {
            settled = ok;
            return ok;
        });
        await vi.advanceTimersByTimeAsync(50);
        expect(settled).toBeNull();
        motion.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(settled).toBe(false);
        expect(await playing).toBe(false);
        expect(motion.isBusy()).toBe(false);
    });

    it("新动作顶掉旧动作时旧 play 立即 false，新 play 正常播完", async () => {
        vi.useFakeTimers();
        const {model} = fakeModel();
        const motion = createMotion({model, engine: {MotionPriority: {FORCE: 1}}});
        const first = motion.play({group: "nod", index: 0}, 5000);
        await vi.advanceTimersByTimeAsync(50);
        const second = motion.play({group: "wave", index: 0}, 1000);
        await vi.advanceTimersByTimeAsync(0);
        await expect(first).resolves.toBe(false);
        await vi.advanceTimersByTimeAsync(1000);
        await expect(second).resolves.toBe(true);
        expect(motion.isBusy()).toBe(false);
    });
});

import {afterEach, describe, expect, it, vi} from "vitest";
import {ActionCueGate, type CueGateCommand} from "../src/emotion-visual/body/action-cue-gate";
import {mouthStartMsForChar} from "../src/live2d/mouth-timeline";

function makeGate() {
    const state = {
        expected: true,
        failed: false,
        playing: false,
        cue: null as {id: string; text: string; durationMs: number} | null,
        currentTimeMs: 0,
    };
    const executed: CueGateCommand[] = [];
    const cancelActive = vi.fn();
    const gate = new ActionCueGate({
        execute: (cmd) => { executed.push(cmd); },
        cancelActive,
        isSpeechExpected: () => state.expected,
        isSpeechFailed: () => state.failed,
        getClock: () => ({playing: state.playing, cue: state.cue, currentTimeMs: state.currentTimeMs}),
        fallbackDelayMs: () => 1500,
        tickMs: 40,
    });
    return {gate, state, executed, cancelActive};
}

describe("动作形音频门控 / 字位触发", () => {
    afterEach(() => vi.useRealTimers());

    it("有朗读时命令早到也不播；音频起播后到锚点字才执行", async () => {
        vi.useFakeTimers();
        const {gate, state, executed} = makeGate();
        try {
            const cue = {id: "v1", text: "我点点头就走", durationMs: 3000};
            const target = mouthStartMsForChar(cue.text, cue.durationMs, 1)!;
            expect(target).not.toBeNull();
            gate.submit({kind: "action", id: "small_nod", source: "active", at: "点点头"});
            await vi.advanceTimersByTimeAsync(2500);
            expect(executed).toHaveLength(0);

            state.playing = true;
            state.cue = cue;
            state.currentTimeMs = 0;
            await vi.advanceTimersByTimeAsync(40);
            expect(executed).toHaveLength(0);

            state.currentTimeMs = target - 80;
            await vi.advanceTimersByTimeAsync(40);
            expect(executed).toHaveLength(0);

            state.currentTimeMs = target;
            await vi.advanceTimersByTimeAsync(40);
            expect(executed).toHaveLength(1);
            expect(executed[0]).toMatchObject({id: "small_nod", at: "点点头"});
        } finally {
            gate.stop();
        }
    });

    it("没有锚点时也绝不在音频起播前执行；起播后音频窗口内执行", async () => {
        vi.useFakeTimers();
        const {gate, state, executed} = makeGate();
        try {
            gate.submit({kind: "action", id: "small_nod", source: "active"});
            await vi.advanceTimersByTimeAsync(5000);
            expect(executed).toHaveLength(0);
            state.playing = true;
            state.cue = {id: "v2", text: "你好", durationMs: 1000};
            await vi.advanceTimersByTimeAsync(40);
            expect(executed).toHaveLength(1);
        } finally {
            gate.stop();
        }
    });

    it("音频在锚点前结束：待播作废，不补到无声期", async () => {
        vi.useFakeTimers();
        const {gate, state, executed, cancelActive} = makeGate();
        try {
            gate.submit({kind: "action", id: "small_nod", source: "active", at: "后面"});
            state.playing = true;
            state.cue = {id: "v3", text: "现在只说前半句", durationMs: 2000};
            state.currentTimeMs = 500;
            await vi.advanceTimersByTimeAsync(80);
            state.playing = false;
            state.currentTimeMs = 0;
            await vi.advanceTimersByTimeAsync(200);
            expect(executed).toHaveLength(0);
            expect(cancelActive).toHaveBeenCalled();
        } finally {
            gate.stop();
        }
    });

    it("音频播放中执行动作；音频结束/打断时取消动作形", async () => {
        vi.useFakeTimers();
        const {gate, state, executed, cancelActive} = makeGate();
        try {
            gate.submit({kind: "action", id: "small_nod", source: "active"});
            state.playing = true;
            state.cue = {id: "v4", text: "你好", durationMs: 1500};
            await vi.advanceTimersByTimeAsync(40);
            expect(executed).toHaveLength(1);
            expect(cancelActive).not.toHaveBeenCalled();
            state.playing = false;
            await vi.advanceTimersByTimeAsync(40);
            expect(cancelActive).toHaveBeenCalledTimes(1);
        } finally {
            gate.stop();
        }
    });

    it("没开朗读才回退随机 1–3 秒", async () => {
        vi.useFakeTimers();
        const {gate, state, executed} = makeGate();
        try {
            state.expected = false;
            gate.submit({kind: "action", id: "small_nod", source: "active", at: "点点头"});
            await vi.advanceTimersByTimeAsync(1499);
            expect(executed).toHaveLength(0);
            await vi.advanceTimersByTimeAsync(1);
            expect(executed).toHaveLength(1);
        } finally {
            gate.stop();
        }
    });

    it("TTS 失败后把等音频的动作切到随机回退", async () => {
        vi.useFakeTimers();
        const {gate, state, executed} = makeGate();
        try {
            gate.submit({kind: "action", id: "small_nod", source: "active", at: "点点头"});
            await vi.advanceTimersByTimeAsync(200);
            expect(executed).toHaveLength(0);
            state.expected = false;
            state.failed = true;
            await vi.advanceTimersByTimeAsync(1560);
            expect(executed).toHaveLength(1);
        } finally {
            gate.stop();
        }
    });

    it("清空立即取消待播动作；空闲 auto 动作在无朗读时即时执行", async () => {
        vi.useFakeTimers();
        const {gate, state, executed} = makeGate();
        try {
            gate.submit({kind: "action", id: "small_nod", source: "active"});
            gate.submit({kind: "action", id: "none", source: "active"});
            state.playing = true;
            state.cue = {id: "v5", text: "你好", durationMs: 1000};
            await vi.advanceTimersByTimeAsync(100);
            expect(executed.map((c) => c.id)).toEqual(["none"]);

            state.playing = false;
            state.expected = false;
            state.failed = false;
            gate.submit({kind: "action", id: "yawn", source: "body-auto"});
            expect(executed.map((c) => c.id)).toEqual(["none", "yawn"]);
        } finally {
            gate.stop();
        }
    });
});

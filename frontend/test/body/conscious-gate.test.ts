import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {ConsciousSpeechGate} from "../../src/emotion-visual/body/conscious/gate";
import type {MouthCue} from "../../src/live2d/mouth/mouth-timeline";

type Cue = MouthCue;

describe("意识机说话段门控", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        // 该模块在浏览器里用 window 定时器；测试环境用同一套 fake timers 顶替。
        vi.stubGlobal("window", globalThis);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    function make(overrides: {request?: (ms: number) => Promise<{triggered: boolean; hasForm: boolean}>} = {}) {
        const state = {
            playing: true,
            cue: {id: "v1", text: "说话", durationMs: 6000, segmentIndex: 0, segmentCount: 1} as Cue,
            currentTimeMs: 0,
            foreground: false,
        };
        const request = vi.fn(overrides.request ?? (async () => ({triggered: true, hasForm: true})));
        const gate = new ConsciousSpeechGate({
            getClock: () => ({playing: state.playing, cue: state.playing ? state.cue : null, currentTimeMs: state.currentTimeMs}),
            isForeground: () => state.foreground,
            request,
            tickMs: 50,
        });
        gate.start();
        return {gate, state, request};
    }

    it("未到第1秒不请求；剩余≤3秒也不请求；到窗口内只请求一次", async () => {
        const {gate, state, request} = make({request: async () => ({triggered: false, hasForm: false})});
        try {
            state.currentTimeMs = 900;
            await vi.advanceTimersByTimeAsync(100);
            expect(request).not.toHaveBeenCalled();
            state.currentTimeMs = 1000;
            await vi.advanceTimersByTimeAsync(60);
            expect(request).toHaveBeenCalledTimes(1);
            expect(request.mock.calls[0][0]).toBe(2000); // remaining 5000 - 3000
            // f/分支不做：本段不再请求
            state.currentTimeMs = 2000;
            await vi.advanceTimersByTimeAsync(200);
            expect(request).toHaveBeenCalledTimes(1);
            state.currentTimeMs = 3100; // 剩余 2900ms，窗口不再有效
            await vi.advanceTimersByTimeAsync(200);
            expect(request).toHaveBeenCalledTimes(1);
        } finally {
            gate.stop();
        }
    });

    it("有自发形时先等它结束；结束后才在窗口内请求", async () => {
        const {gate, state, request} = make({request: async () => ({triggered: false, hasForm: false})});
        try {
            state.foreground = true;
            state.currentTimeMs = 1500;
            await vi.advanceTimersByTimeAsync(200);
            expect(request).not.toHaveBeenCalled();
            state.foreground = false;
            await vi.advanceTimersByTimeAsync(60);
            expect(request).toHaveBeenCalledTimes(1);
        } finally {
            gate.stop();
        }
    });

    it("选到形后等形播完；同一段仍满足窗口时再按同规则请求", async () => {
        let n = 0;
        const {gate, state, request} = make({
            request: async () => {
                n += 1;
                return n === 1 ? {triggered: true, hasForm: true} : {triggered: false, hasForm: false};
            },
        });
        try {
            state.currentTimeMs = 1000;
            await vi.advanceTimersByTimeAsync(60);
            expect(request).toHaveBeenCalledTimes(1);
            state.foreground = true; // 形开始
            state.currentTimeMs = 1600;
            await vi.advanceTimersByTimeAsync(100);
            state.foreground = false; // 形结束
            state.currentTimeMs = 1700;
            await vi.advanceTimersByTimeAsync(200);
            expect(request).toHaveBeenCalledTimes(2);
        } finally {
            gate.stop();
        }
    });

    it("换段后重新允许请求；音频结束清掉待处理", async () => {
        const {gate, state, request} = make({request: async () => ({triggered: false, hasForm: false})});
        try {
            state.currentTimeMs = 1000;
            await vi.advanceTimersByTimeAsync(60);
            expect(request).toHaveBeenCalledTimes(1);
            state.cue = {id: "v2", text: "下一段", durationMs: 6000, segmentIndex: 1, segmentCount: 2};
            state.currentTimeMs = 1000;
            await vi.advanceTimersByTimeAsync(60);
            expect(request).toHaveBeenCalledTimes(2);
            state.playing = false;
            state.currentTimeMs = 0;
            await vi.advanceTimersByTimeAsync(100);
            state.playing = true;
            state.cue = {id: "v3", text: "回来", durationMs: 6000, segmentIndex: 0, segmentCount: 1};
            state.currentTimeMs = 1000;
            await vi.advanceTimersByTimeAsync(60);
            expect(request).toHaveBeenCalledTimes(3);
        } finally {
            gate.stop();
        }
    });
});

import {afterEach, describe, expect, it, vi} from "vitest";
import {ActionCueGate, type ActionCueGateDeps, type CueGateCommand} from "../../src/emotion-visual/body/runtime/action-cue-gate";
import {mouthStartMsForChar} from "../../src/live2d/mouth/mouth-timeline";

type Cue = {id: string; text: string; durationMs: number; segmentIndex?: number; segmentCount?: number};

function makeGate(initialExpected = false, extra: Partial<ActionCueGateDeps> = {}) {
    const state = {
        expected: initialExpected,
        failed: false,
        playing: false,
        cue: null as Cue | null,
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
        ...extra,
    });
    return {gate, state, executed, cancelActive};
}

describe("动作形音频门控 / 每段中段槽", () => {
    afterEach(() => vi.useRealTimers());

    it("有朗读时命令早到也不播；音频起播后到锚点字才执行", async () => {
        vi.useFakeTimers();
        const {gate, state, executed} = makeGate(true);
        try {
            const cue: Cue = {id: "v1", text: "我点点头就走", durationMs: 3000};
            const target = mouthStartMsForChar(cue.text, cue.durationMs, 1)!;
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

    it("没有锚点的主动机不在音频起播前执行，也不落在音头：等该段中点", async () => {
        vi.useFakeTimers();
        const {gate, state, executed} = makeGate(true);
        try {
            gate.submit({kind: "action", id: "small_nod", source: "active"});
            await vi.advanceTimersByTimeAsync(5000);
            expect(executed).toHaveLength(0);
            state.playing = true;
            state.cue = {id: "v2", text: "你好世界", durationMs: 1000};
            state.currentTimeMs = 0;
            await vi.advanceTimersByTimeAsync(40);
            expect(executed).toHaveLength(0);
            const mid = mouthStartMsForChar("你好世界", 1000, 2)!;
            state.currentTimeMs = mid;
            await vi.advanceTimersByTimeAsync(40);
            expect(executed).toHaveLength(1);
        } finally {
            gate.stop();
        }
    });

    it("多段回复：段间 playing=false 不是整轮结束，后段锚点仍能触发（图1 BUG）", async () => {
        vi.useFakeTimers();
        const {gate, state, executed, cancelActive} = makeGate(true);
        try {
            const cue0: Cue = {id: "p1", text: "第一段里说一句。", durationMs: 2000, segmentIndex: 0, segmentCount: 2};
            const cue1: Cue = {id: "p2", text: "后面才说到点点头。", durationMs: 3000, segmentIndex: 1, segmentCount: 2};
            gate.submit({kind: "action", id: "first_act", source: "active", at: "第一段"});
            gate.submit({kind: "action", id: "second_act", source: "active", at: "点点头"});

            state.playing = true;
            state.cue = cue0;
            state.currentTimeMs = 400;
            await vi.advanceTimersByTimeAsync(40);
            expect(executed.map((c) => c.id)).toEqual(["first_act"]);

            // 第 1 段结束 -> 段间 gap；整轮还没结束（expected 仍 true），不得清后段动作/不得取消。
            state.playing = false;
            state.currentTimeMs = 0;
            await vi.advanceTimersByTimeAsync(240);
            expect(cancelActive).not.toHaveBeenCalled();

            state.playing = true;
            state.cue = cue1;
            state.currentTimeMs = mouthStartMsForChar(cue1.text, cue1.durationMs, Array.from(cue1.text.slice(0, cue1.text.indexOf("点点头"))).length)!;
            await vi.advanceTimersByTimeAsync(40);
            expect(executed.map((c) => c.id)).toEqual(["first_act", "second_act"]);
            expect(cancelActive).not.toHaveBeenCalled();

            // 整轮结束：expected=false 才取消音频期间的动作。
            state.playing = false;
            state.expected = false;
            state.currentTimeMs = 0;
            await vi.advanceTimersByTimeAsync(40);
            expect(cancelActive).toHaveBeenCalled();
        } finally {
            gate.stop();
        }
    });

    it("每段最多一个动作；主动机优先于自动机", async () => {
        vi.useFakeTimers();
        const {gate, state, executed} = makeGate(true);
        try {
            state.playing = true;
            state.cue = {id: "v3", text: "你好世界", durationMs: 2000, segmentIndex: 0, segmentCount: 1};
            gate.submit({kind: "action", id: "auto_act", source: "body-auto"});
            gate.submit({kind: "action", id: "spontaneous", source: "active", at: "世界"});
            state.currentTimeMs = 2000;
            await vi.advanceTimersByTimeAsync(40);
            await vi.advanceTimersByTimeAsync(80);
            expect(executed.map((c) => c.id)).toEqual(["spontaneous"]);
        } finally {
            gate.stop();
        }
    });

    it("音频结束/打断：待播作废，动作被取消，不补到无声期", async () => {
        vi.useFakeTimers();
        const {gate, state, executed, cancelActive} = makeGate(true);
        try {
            gate.submit({kind: "action", id: "small_nod", source: "active", at: "点点头"});
            state.playing = true;
            state.cue = {id: "v4", text: "现在只说前半句", durationMs: 2000, segmentIndex: 0, segmentCount: 1};
            state.currentTimeMs = 500;
            await vi.advanceTimersByTimeAsync(80);
            state.playing = false;
            state.expected = false;
            state.currentTimeMs = 0;
            await vi.advanceTimersByTimeAsync(200);
            expect(executed).toHaveLength(0);
            expect(cancelActive).toHaveBeenCalled();
        } finally {
            gate.stop();
        }
    });

    it("自动机在朗读期间补的是段中点，不是音头", async () => {
        vi.useFakeTimers();
        const {gate, state, executed} = makeGate(true);
        try {
            state.playing = true;
            state.cue = {id: "v5", text: "你好世界", durationMs: 2000, segmentIndex: 0, segmentCount: 1};
            state.currentTimeMs = 0;
            gate.submit({kind: "action", id: "yawn", source: "body-auto"});
            await vi.advanceTimersByTimeAsync(80);
            expect(executed).toHaveLength(0);
            state.currentTimeMs = mouthStartMsForChar("你好世界", 2000, 2)!;
            await vi.advanceTimersByTimeAsync(40);
            expect(executed.map((c) => c.id)).toEqual(["yawn"]);
        } finally {
            gate.stop();
        }
    });

    it("没开朗读才回退随机 1–3 秒；空闲 auto 不延迟", async () => {
        vi.useFakeTimers();
        const {gate, state, executed} = makeGate(false);
        try {
            gate.submit({kind: "action", id: "small_nod", source: "active", at: "点点头"});
            await vi.advanceTimersByTimeAsync(1499);
            expect(executed).toHaveLength(0);
            await vi.advanceTimersByTimeAsync(1);
            expect(executed).toHaveLength(1);

            gate.submit({kind: "action", id: "auto_idle", source: "body-auto"});
            expect(executed.map((c) => c.id)).toEqual(["small_nod", "auto_idle"]);
        } finally {
            gate.stop();
        }
    });

    it("TTS 失败后把等音频的动作切到随机回退", async () => {
        vi.useFakeTimers();
        const {gate, state, executed} = makeGate(true);
        try {
            gate.submit({kind: "action", id: "small_nod", source: "active", at: "点点头"});
            await vi.advanceTimersByTimeAsync(200);
            expect(executed).toHaveLength(0);
            state.expected = false;
            state.failed = true;
            await vi.advanceTimersByTimeAsync(1560);
            expect(executed.map((c) => c.id)).toEqual(["small_nod"]);
        } finally {
            gate.stop();
        }
    });

    it("清空立即取消待播动作", async () => {
        vi.useFakeTimers();
        const {gate, state, executed} = makeGate(true);
        try {
            gate.submit({kind: "action", id: "small_nod", source: "active"});
            gate.submit({kind: "action", id: "none", source: "active"});
            state.playing = true;
            state.cue = {id: "v6", text: "你好", durationMs: 1000};
            await vi.advanceTimersByTimeAsync(100);
            expect(executed.map((c) => c.id)).toEqual(["none"]);
        } finally {
            gate.stop();
        }
    });

    it("同形一段播出后，本轮后续段不再播；不同形可继续，轮结束才重置", async () => {
        vi.useFakeTimers();
        const {gate, state, executed} = makeGate(true);
        try {
            const cue0: Cue = {id: "m0", text: "第一段先点点头。", durationMs: 2400, segmentIndex: 0, segmentCount: 2};
            const cue1: Cue = {id: "m1", text: "第二段又点点头。", durationMs: 2400, segmentIndex: 1, segmentCount: 2};
            gate.submit({kind: "action", id: "small_nod", source: "active", at: "第一段"});
            gate.submit({kind: "action", id: "small_nod", source: "active", at: "第二段"});
            gate.submit({kind: "action", id: "nod_deep", source: "active", at: "第二段"});
            state.playing = true;
            state.cue = cue0;
            state.currentTimeMs = 0;
            await vi.advanceTimersByTimeAsync(100);
            expect(executed.map((c) => c.id)).toEqual(["small_nod"]);

            // 段间 gap 不是轮结束：同形的第二条命令已被作废，不同形保留。
            state.playing = false;
            state.cue = null;
            await vi.advanceTimersByTimeAsync(200);
            state.playing = true;
            state.cue = cue1;
            state.currentTimeMs = 3000;
            await vi.advanceTimersByTimeAsync(100);
            expect(executed.map((c) => c.id)).toEqual(["small_nod", "nod_deep"]);

            // 本轮内迟到再提交同形也不执行。
            gate.submit({kind: "action", id: "small_nod", source: "active"});
            await vi.advanceTimersByTimeAsync(100);
            expect(executed.filter((c) => c.id === "small_nod")).toHaveLength(1);

            // 整轮结束再开新一轮：同一形可重新出现。
            state.playing = false;
            state.expected = false;
            await vi.advanceTimersByTimeAsync(100);
            state.expected = true;
            await vi.advanceTimersByTimeAsync(100);
            state.playing = true;
            state.cue = {id: "m2", text: "新一轮又点点头。", durationMs: 2400, segmentIndex: 0, segmentCount: 1};
            state.currentTimeMs = 3000;
            gate.submit({kind: "action", id: "small_nod", source: "active"});
            await vi.advanceTimersByTimeAsync(100);
            expect(executed.filter((c) => c.id === "small_nod")).toHaveLength(2);
        } finally {
            gate.stop();
        }
    });

    it("外部来源（空闲自动/意识机）已播过的同形：门控跳过，不同形补上该段槽", async () => {
        vi.useFakeTimers();
        const played = new Set<string>(["small_nod"]);
        const executed: CueGateCommand[] = [];
        const state = {expected: true, failed: false, playing: true, cue: {id: "e0", text: "你好世界", durationMs: 2000, segmentIndex: 0, segmentCount: 1} as Cue, currentTimeMs: 2000};
        const gate = new ActionCueGate({
            execute: (cmd) => { executed.push(cmd); played.add(cmd.id); },
            cancelActive: vi.fn(),
            isSpeechExpected: () => state.expected,
            isSpeechFailed: () => state.failed,
            getClock: () => ({playing: state.playing, cue: state.cue, currentTimeMs: state.currentTimeMs}),
            fallbackDelayMs: () => 1500,
            tickMs: 40,
            isFormPlayed: (id) => played.has(id),
        });
        try {
            gate.submit({kind: "action", id: "small_nod", source: "body-auto"});
            gate.submit({kind: "action", id: "nod_deep", source: "body-auto"});
            await vi.advanceTimersByTimeAsync(100);
            expect(executed.map((c) => c.id)).toEqual(["nod_deep"]);
        } finally {
            gate.stop();
        }
    });
});

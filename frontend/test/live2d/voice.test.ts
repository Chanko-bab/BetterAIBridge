import { afterEach, describe, expect, it, vi } from "vitest";
import { createVoice } from "../../src/live2d/mouth/voice";
import type { MouthWiring } from "../../src/live2d/stage/session";
import type { MouthCue } from "../../src/live2d/mouth/mouth-timeline";

function fakeAnalyser(amplitude: number) {
    const data = { value: amplitude };
    const analyser = {
        fftSize: 8,
        getFloatTimeDomainData(arr: Float32Array) {
            arr.fill(data.value);
        },
    } as unknown as AnalyserNode;
    return { analyser, data };
}

describe("语音嘴型通道", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("播放结束后下一次 tick 立即写 0 并释放嘴型通道，没有固定静音尾", () => {
        let now = 1000;
        vi.spyOn(performance, "now").mockImplementation(() => now);
        let value = 0;
        const writes: number[] = [];
        const mouth: MouthWiring = {
            ids: ["ParamMouthOpenY"],
            set: (v) => { value = v; writes.push(v); },
            read: () => value,
        };
        const { analyser } = fakeAnalyser(0.1);
        const voice = createVoice(mouth);
        voice.setAnalyser(analyser, true);
        for (let i = 0; i < 8; i += 1) { now += 16; voice.tick(); }
        expect(value).toBeGreaterThan(0.2);

        voice.setAnalyser(null, false);
        writes.length = 0;
        now += 16;
        voice.tick();
        expect(writes).toEqual([0]);

        writes.length = 0;
        now += 16;
        voice.tick();
        expect(writes).toEqual([]);
    });

    it("播放中恒定振幅也产生可见的张合波动", () => {
        let now = 2000;
        vi.spyOn(performance, "now").mockImplementation(() => now);
        let value = 0;
        const writes: number[] = [];
        const mouth: MouthWiring = {
            ids: ["ParamMouthOpenY"],
            set: (v) => { value = v; writes.push(v); },
            read: () => value,
        };
        const { analyser } = fakeAnalyser(0.1);
        const voice = createVoice(mouth);
        voice.setAnalyser(analyser, true);
        for (let i = 0; i < 70; i += 1) { now += 16; voice.tick(); }
        const tail = writes.slice(15);
        expect(Math.max(...tail) - Math.min(...tail)).toBeGreaterThan(0.05);
    });

    it("未播放时 tick 不写嘴型", () => {
        const writes: number[] = [];
        const mouth: MouthWiring = {
            ids: ["ParamMouthOpenY"],
            set: (v) => writes.push(v),
            read: () => 0,
        };
        const voice = createVoice(mouth);
        voice.tick();
        expect(writes).toEqual([]);
    });
});

// 复用文件顶部 fakeAnalyser；新增一个夹具：
function mouthHarness() {
    let value = 0;
    const writes: number[] = [];
    const mouth: MouthWiring = { ids: ["ParamMouthOpenY"], set: (v) => { value = v; writes.push(v); }, read: () => value };
    return { mouth, writes, get value() { return value; } };
}

describe("嘴型文本时间轴与增益分层", () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it("文本模式：能量定幅度、文字定节奏；平台期无平波微振；句末强制归零", () => {
        let now = 1000; vi.spyOn(performance, "now").mockImplementation(() => now);
        const h = mouthHarness();
        const { analyser } = fakeAnalyser(0.1); // target .65
        const voice = createVoice(h.mouth);
        const cue: MouthCue = { id: "voice-test-1", text: "你好。", durationMs: 1000 };
        voice.setAnalyser(analyser, true, cue);
        const values: number[] = [];
        const raws: ReturnType<typeof voice.raw>[] = [];
        for (let i = 1; i <= 50; i += 1) { now += 16; voice.tick(); values.push(h.value); raws.push({ ...voice.raw() }); }
        expect(raws[13].mode).toBe("text");
        expect(raws[13].target).toBeCloseTo(0.65, 3);
        expect(raws[13].gate).toBeCloseTo(1, 3);
        expect(raws[13].desired).toBeCloseTo(0.65 * 0.92, 3);
        expect(values[13]).toBeCloseTo(0.598, 3);
        const plateau = values.slice(7, 14);
        expect(Math.max(...plateau) - Math.min(...plateau)).toBeLessThan(0.005);
        expect(values[43]).toBe(0); // i=44 → t=704ms，已进入 tail（701.75ms 起）
        expect(values.slice(43)).toEqual([0, 0, 0, 0, 0, 0, 0]);
        expect(raws[43]).toMatchObject({ mode: "text", gate: 0, desired: 0, level: 0 });
    });

    it("句中标点停顿：即使 analyser 能量很高也闭嘴，恢复后从闭合再起口", () => {
        let now = 3000; vi.spyOn(performance, "now").mockImplementation(() => now);
        const h = mouthHarness();
        const { analyser } = fakeAnalyser(0.3); // target ≈ .8886
        const voice = createVoice(h.mouth);
        voice.setAnalyser(analyser, true, { id: "voice-test-comma", text: "你好，世界", durationMs: 2000 });
        const values: number[] = [];
        for (let i = 1; i <= 100; i += 1) { now += 16; voice.tick(); values.push(h.value); }
        expect(values[51]).toBe(0); // i=52, t=832ms，逗号 pause [816.33, 1000)
        expect(values[59]).toBe(0); // i=60, t=960ms
        expect(values[88]).toBeGreaterThan(0.02); // i=89, t=1424ms，已回到第三个 open
        const afterResume = values.slice(88, 100);
        expect(Math.max(...afterResume)).toBeGreaterThan(0.7);
        expect(voice.raw().mode).toBe("text");
    });

    it("无 cue / 非法时长回退纯波形：平波微振仍在，mode=wave、gate=0，仅主幅度乘 .92", () => {
        let now = 5000; vi.spyOn(performance, "now").mockImplementation(() => now);
        const h = mouthHarness();
        const { analyser } = fakeAnalyser(0.1);
        const voice = createVoice(h.mouth);
        voice.setAnalyser(analyser, true); // 旧接口，无 cue
        const values: number[] = [];
        const desireds: number[] = [];
        for (let i = 1; i <= 70; i += 1) {
            now += 16; voice.tick();
            values.push(h.value);
            desireds.push(voice.raw().desired);
        }
        const tail = values.slice(20);
        expect(Math.max(...tail) - Math.min(...tail)).toBeGreaterThan(0.05);
        expect(Math.max(...tail)).toBeGreaterThan(0.58); // 旧逻辑峰值应为 .65，不能悄悄回到未校准幅度
        expect(Math.max(...tail)).toBeLessThanOrEqual(0.5981);
        expect(Math.max(...desireds)).toBeCloseTo(0.65 * 0.92, 3); // 用整段最大值，避免受末帧 6.5Hz 相位影响
        expect(voice.raw().mode).toBe("wave");
        expect(voice.raw().gate).toBe(0);

        const h2 = mouthHarness();
        const bad = createVoice(h2.mouth);
        bad.setAnalyser(analyser, true, { id: "voice-test-bad", text: "你好。", durationMs: 0 });
        now += 16; bad.tick();
        expect(bad.raw().mode).toBe("wave");
        const markerOnly = createVoice(h2.mouth);
        markerOnly.setAnalyser(analyser, true, { id: "voice-test-marker", text: "<<act:wave>>", durationMs: 1000 });
        now += 16; markerOnly.tick();
        expect(markerOnly.raw().mode).toBe("wave");
    });

    it("三档增益分清：mainGain 可配 .90；flatSpeechGain 只改平波深度；silentGain 只管静音基线", () => {
        const nowSpy = vi.spyOn(performance, "now");
        // (a) mainGain=.90 文本模式
        let now = 7000; nowSpy.mockImplementation(() => now);
        const h = mouthHarness();
        const { analyser } = fakeAnalyser(0.1);
        const tuned = createVoice(h.mouth, { mainGain: 0.90 });
        tuned.setAnalyser(analyser, true, { id: "voice-test-gain", text: "你好。", durationMs: 1000 });
        for (let i = 1; i <= 15; i += 1) { now += 16; tuned.tick(); }
        expect(h.value).toBeCloseTo(0.65 * 0.90, 3);

        // (b) 平波微振深度：默认 vs flatSpeechGain=.5
        const flatRun = (overrides?: { flatSpeechGain?: number }) => {
            let t0 = 9000; nowSpy.mockImplementation(() => t0);
            const hh = mouthHarness();
            const { analyser: a } = fakeAnalyser(0.1);
            const v = createVoice(hh.mouth, overrides);
            v.setAnalyser(a, true);
            const vals: number[] = [];
            for (let i = 1; i <= 70; i += 1) { t0 += 16; v.tick(); vals.push(hh.value); }
            return vals.slice(20);
        };
        const def = flatRun();
        const half = flatRun({ flatSpeechGain: 0.5 });
        const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
        expect(spread(def)).toBeGreaterThan(0.12); // 实测约 .136（旧逻辑约 .182）
        expect(spread(half)).toBeGreaterThan(0.05);
        expect(spread(half)).toBeLessThan(0.10);
        expect(Math.min(...half)).toBeGreaterThan(Math.min(...def) + 0.06);
        expect(Math.max(...half)).toBeGreaterThan(0.58);
        expect(Math.max(...half)).toBeLessThanOrEqual(0.5981);

        // (c) 静音基线：默认 .10~.28 不被 mainGain 缩放；silentGain=.5 时减半
        const silentRun = (overrides?: { silentGain?: number }) => {
            let t0 = 11000; nowSpy.mockImplementation(() => t0);
            const hh = mouthHarness();
            const { analyser: a } = fakeAnalyser(0);
            const v = createVoice(hh.mouth, overrides);
            v.setAnalyser(a, true);
            const vals: number[] = [];
            for (let i = 1; i <= 70; i += 1) { t0 += 16; v.tick(); vals.push(hh.value); }
            return vals.slice(20);
        };
        const silentDef = silentRun();
        const silentHalf = silentRun({ silentGain: 0.5 });
        // 实测（60fps + RELEASE=.5）：默认 max≈.270、min≈.124；若误乘 mainGain=.92 则为 max≈.249、min≈.114
        expect(Math.max(...silentDef)).toBeGreaterThan(0.26);
        expect(Math.max(...silentDef)).toBeLessThanOrEqual(0.2801);
        expect(Math.min(...silentDef)).toBeGreaterThanOrEqual(0.11);
        expect(Math.min(...silentDef)).toBeLessThanOrEqual(0.15);
        expect(Math.max(...silentHalf)).toBeGreaterThan(0.13);
        expect(Math.max(...silentHalf)).toBeLessThanOrEqual(0.1401);
        expect(Math.min(...silentHalf)).toBeGreaterThanOrEqual(0.045);
        expect(Math.min(...silentHalf)).toBeLessThanOrEqual(0.065);
    });

    it("cue 生命周期：新 id 从闭合重置；同一 id 重放不重置；停止后下一 tick 立即写 0", () => {
        let now = 13000; vi.spyOn(performance, "now").mockImplementation(() => now);
        const h = mouthHarness();
        const { analyser } = fakeAnalyser(0.1);
        const voice = createVoice(h.mouth);
        const cue1: MouthCue = { id: "voice-test-a", text: "你好。", durationMs: 1000 };
        voice.setAnalyser(analyser, true, cue1);
        for (let i = 1; i <= 15; i += 1) { now += 16; voice.tick(); }
        expect(h.value).toBeGreaterThan(0.55);

        // 同一 cue 重放（舞台重挂）：保留相位，不跳回首帧
        voice.setAnalyser(analyser, true, cue1);
        now += 16; voice.tick();
        expect(h.value).toBeGreaterThan(0.5);

        // 新 cue：t 重新起算，从 0 开始起口
        voice.setAnalyser(analyser, true, { id: "voice-test-b", text: "世界。", durationMs: 1200 });
        now += 16; voice.tick();
        expect(h.value).toBeLessThan(0.15);
        expect(voice.raw().gate).toBeGreaterThan(0);
        expect(voice.raw().gate).toBeLessThan(0.2);
        for (let i = 1; i <= 15; i += 1) { now += 16; voice.tick(); }
        expect(h.value).toBeGreaterThan(0.5);

        // 停止/取消：当前帧有值 → 下一 tick 写 0，之后不再写
        voice.setAnalyser(null, false);
        h.writes.length = 0;
        now += 16; voice.tick();
        expect(h.writes).toEqual([0]);
        h.writes.length = 0;
        now += 16; voice.tick();
        expect(h.writes).toEqual([]);
        expect(voice.raw()).toMatchObject({ mode: "wave", gate: 0, desired: 0, target: 0, level: 0 });
    });
});

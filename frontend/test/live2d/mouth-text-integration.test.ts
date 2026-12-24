import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onVoicePlaybackChange, playVoiceBase64, stopVoicePlayback } from "../../src/panel/shared/voice";
import { createVoice } from "../../src/live2d/mouth/voice";
import type { MouthWiring } from "../../src/live2d/stage/session";

class FakeAudio {
    static instances: FakeAudio[] = [];
    duration = 1;
    onplaying: (() => void) | null = null;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onloadedmetadata: (() => void) | null = null;
    play = vi.fn(async () => {});
    pause = vi.fn(() => {});
    constructor(public src: string) { FakeAudio.instances.push(this); }
}

function bootMedia(amplitude = 0.1) {
    FakeAudio.instances = [];
    vi.stubGlobal("Audio", FakeAudio);
    vi.stubGlobal("document", { getElementById: () => null });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const analyser = {
        fftSize: 256,
        frequencyBinCount: 128,
        getFloatTimeDomainData(arr: Float32Array) { arr.fill(amplitude); },
        getByteFrequencyData: vi.fn(),
        connect: vi.fn(),
    };
    vi.stubGlobal("AudioContext", class {
        destination = {};
        createMediaElementSource() { return { connect: vi.fn() }; }
        createAnalyser() { return analyser; }
    });
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:voice-integration");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    return analyser;
}

describe("TTS 文本嘴型集成（播放发布 → 订阅 → 嘴型引擎）", () => {
    beforeEach(() => { bootMedia(0.1); });
    afterEach(() => { stopVoicePlayback(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("聊天段文本经真实播放态进入时间轴：平台 ≈ .598，句末精确 0，结束写 0", async () => {
        let now = 20000; vi.spyOn(performance, "now").mockImplementation(() => now);
        const writes: number[] = []; let value = 0;
        const mouth: MouthWiring = { ids: ["ParamMouthOpenY"], set: (v) => { value = v; writes.push(v); }, read: () => value };
        const voice = createVoice(mouth);
        const unsub = onVoicePlaybackChange((_playing, state) => voice.setAnalyser(state.analyser, state.playing, state.cue));
        const playing = playVoiceBase64(btoa("fake-mp3"), "audio/mpeg", undefined, { text: "你好。", segmentIndex: 0, segmentCount: 1 });
        await Promise.resolve();
        FakeAudio.instances[0].duration = 1.0;
        FakeAudio.instances[0].onplaying?.();
        const values: number[] = [];
        for (let i = 1; i <= 50; i += 1) { now += 16; voice.tick(); values.push(value); }
        expect(values[13]).toBeCloseTo(0.598, 3);
        expect(values[43]).toBe(0);
        expect(values.slice(43)).toEqual([0, 0, 0, 0, 0, 0, 0]);
        expect(voice.raw().mode).toBe("text");
        FakeAudio.instances[0].onended?.();
        await playing;
        writes.length = 0;
        now += 16; voice.tick();
        expect(writes).toEqual([0]);
        writes.length = 0;
        now += 16; voice.tick();
        expect(writes).toEqual([]);
        unsub();
    });

    it("试听/旧调用无文本：真实播放态仍驱动原纯波形平波微振", async () => {
        let now = 30000; vi.spyOn(performance, "now").mockImplementation(() => now);
        const writes: number[] = []; let value = 0;
        const mouth: MouthWiring = { ids: ["ParamMouthOpenY"], set: (v) => { value = v; writes.push(v); }, read: () => value };
        const voice = createVoice(mouth);
        const unsub = onVoicePlaybackChange((_playing, state) => voice.setAnalyser(state.analyser, state.playing, state.cue));
        const playing = playVoiceBase64(btoa("fake-mp3"), "audio/mpeg"); // 无 hint
        await Promise.resolve();
        FakeAudio.instances[0].onplaying?.();
        for (let i = 1; i <= 70; i += 1) { now += 16; voice.tick(); }
        const tail = writes.slice(20);
        expect(Math.max(...tail) - Math.min(...tail)).toBeGreaterThan(0.05);
        expect(voice.raw().mode).toBe("wave");
        FakeAudio.instances[0].onended?.();
        await playing;
        unsub();
    });
});

// 注：测试文件里若 FakeAudio 的 `play` 已 resolve，无需单独断言 onStart；onplaying 由测试手动触发，与现有 voice-playback.test.ts 相同。

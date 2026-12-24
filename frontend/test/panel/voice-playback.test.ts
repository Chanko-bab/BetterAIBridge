import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getVoiceAnalyser, getVoicePlaybackState, onVoicePlaybackChange, playVoiceBase64, setChatSpeakingFallback, stopVoicePlayback } from "../../src/panel/shared/voice";
import type { VoicePlaybackState } from "../../src/panel/shared/voice";

class FakeAudio {
    static instances: FakeAudio[] = [];
    duration = 1;
    onplaying: (() => void) | null = null;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onloadedmetadata: (() => void) | null = null;
    play = vi.fn(async () => {});
    pause = vi.fn(() => {});
    constructor(public src: string) {
        FakeAudio.instances.push(this);
    }
}

describe("面板语音播放态订阅", () => {
    beforeEach(() => {
        FakeAudio.instances = [];
        vi.stubGlobal("Audio", FakeAudio);
        vi.stubGlobal("document", { getElementById: () => null });
        vi.stubGlobal("cancelAnimationFrame", vi.fn());
        vi.stubGlobal("AudioContext", class {
            constructor() { throw new Error("waveform unavailable in test"); }
        });
        vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:voice-test");
        vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    });

    afterEach(() => {
        stopVoicePlayback();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("播放开始和结束时通知订阅者，并在取消订阅后不再通知", async () => {
        const events: boolean[] = [];
        const unsub = onVoicePlaybackChange((playing) => events.push(playing));
        expect(events).toEqual([false]);

        const playing = playVoiceBase64(btoa("fake-mp3"), "audio/mpeg");
        expect(FakeAudio.instances).toHaveLength(1);
        await Promise.resolve();
        FakeAudio.instances[0].onplaying?.();
        expect(events).toEqual([false, true]);

        FakeAudio.instances[0].onended?.();
        await playing;
        expect(events).toEqual([false, true, false]);

        unsub();
        const second = playVoiceBase64(btoa("fake-mp3"), "audio/mpeg");
        await Promise.resolve();
        FakeAudio.instances[1].onplaying?.();
        expect(events).toEqual([false, true, false]);
        stopVoicePlayback();
        await second;
        expect(events).toEqual([false, true, false]);
    });

    it("手动停止播放会通知订阅者回到未播放", async () => {
        const events: boolean[] = [];
        const unsub = onVoicePlaybackChange((playing) => events.push(playing));
        const playing = playVoiceBase64(btoa("fake-mp3"), "audio/mpeg");
        await Promise.resolve();
        FakeAudio.instances[0].onplaying?.();
        expect(events).toEqual([false, true]);

        stopVoicePlayback();
        await playing;
        expect(events).toEqual([false, true, false]);
        expect(FakeAudio.instances[0].pause).toHaveBeenCalled();
        unsub();
    });

    it("聊天 speaking 兜底不再触发播放态", async () => {
        const events: boolean[] = [];
        const unsub = onVoicePlaybackChange((playing) => events.push(playing));
        setChatSpeakingFallback(true);
        expect(events).toEqual([false]);
        setChatSpeakingFallback(false);
        expect(events).toEqual([false]);
        unsub();
    });

    it("真实播放时暴露 analyser，结束或手动停止后立即清空", async () => {
        const analyser = {
            fftSize: 256,
            frequencyBinCount: 128,
            getByteFrequencyData: vi.fn(),
            getFloatTimeDomainData: vi.fn(),
        };
        vi.stubGlobal("AudioContext", class {
            destination = {};
            createMediaElementSource() { return { connect: vi.fn() }; }
            createAnalyser() { return { ...analyser, connect: vi.fn() }; }
        });
        vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
        const playing = playVoiceBase64(btoa("fake-mp3"), "audio/mpeg");
        expect(getVoiceAnalyser()).toBeNull();
        await Promise.resolve();
        FakeAudio.instances[0].onplaying?.();
        expect(getVoiceAnalyser()).not.toBeNull();
        FakeAudio.instances[0].onended?.();
        await playing;
        expect(getVoiceAnalyser()).toBeNull();

        const second = playVoiceBase64(btoa("fake-mp3"), "audio/mpeg");
        await Promise.resolve();
        FakeAudio.instances[1].onplaying?.();
        expect(getVoiceAnalyser()).not.toBeNull();
        stopVoicePlayback();
        await second;
        expect(getVoiceAnalyser()).toBeNull();
    });

    // 在 describe 内追加（可使用现有 beforeEach 的 AudioContext 抛错桩；需要 analyser 的用例自行 stub AudioContext）
    it("带文本提示起播：发布 cue（文本/真实时长/段序）与递增唯一 id；结束后清空", async () => {
        const states: VoicePlaybackState[] = [];
        const unsub = onVoicePlaybackChange((_playing, state) => states.push(state));
        const playing = playVoiceBase64(btoa("fake-mp3"), "audio/mpeg", undefined, { text: "你好，世界。", segmentIndex: 0, segmentCount: 2 });
        await Promise.resolve();
        const audio = FakeAudio.instances[0];
        audio.duration = 2.4;
        audio.onplaying?.();
        const live = getVoicePlaybackState();
        expect(live.playing).toBe(true);
        expect(live.cue).toMatchObject({ text: "你好，世界。", durationMs: 2400, segmentIndex: 0, segmentCount: 2 });
        expect(live.cue?.id).toMatch(/^voice-\d+$/);
        const firstId = live.cue!.id;
        audio.onended?.();
        await playing;
        expect(getVoicePlaybackState()).toEqual({ playing: false, analyser: null, cue: null });
        expect(states[states.length - 1]).toEqual({ playing: false, analyser: null, cue: null });
        unsub();
    });

    it("无文本提示（设置页试听/旧调用）：cue 为 null，交给嘴型层走纯波形回退", async () => {
        const unsub = onVoicePlaybackChange(() => {});
        const playing = playVoiceBase64(btoa("fake-mp3"), "audio/mpeg");
        await Promise.resolve();
        FakeAudio.instances[0].onplaying?.();
        const live = getVoicePlaybackState();
        expect(live.playing).toBe(true);
        expect(live.cue).toBeNull();
        FakeAudio.instances[0].onended?.();
        await playing;
        unsub();
    });

    it("duration 非法/缺失时仍发布 cue 但 durationMs=0，由嘴型层回退；连续两段 id 不同", async () => {
        const unsub = onVoicePlaybackChange(() => {});
        const first = playVoiceBase64(btoa("fake-mp3"), "audio/mpeg", undefined, { text: "第一段", segmentIndex: 0, segmentCount: 2 });
        await Promise.resolve();
        const a1 = FakeAudio.instances[0];
        a1.duration = Number.NaN;
        a1.onplaying?.();
        const firstState = getVoicePlaybackState();
        expect(firstState.cue?.durationMs).toBe(0);
        expect(firstState.cue?.text).toBe("第一段");
        const firstId = firstState.cue!.id;
        a1.onended?.();
        await first;

        const second = playVoiceBase64(btoa("fake-mp3"), "audio/mpeg", undefined, { text: "第二段", segmentIndex: 1, segmentCount: 2 });
        await Promise.resolve();
        const a2 = FakeAudio.instances[1];
        a2.duration = 1.25;
        a2.onplaying?.();
        const secondState = getVoicePlaybackState();
        expect(secondState.cue?.durationMs).toBe(1250);
        expect(secondState.cue?.id).not.toBe(firstId);
        a2.onended?.();
        await second;
        unsub();
    });

    it("手动停止立即清空 analyser 与 cue，第二段不会残留第一段线索", async () => {
        const analyser = { fftSize: 256, frequencyBinCount: 128, getByteFrequencyData: vi.fn(), getFloatTimeDomainData: vi.fn() };
        vi.stubGlobal("AudioContext", class {
            destination = {};
            createMediaElementSource() { return { connect: vi.fn() }; }
            createAnalyser() { return { ...analyser, connect: vi.fn() }; }
        });
        vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
        const seen: VoicePlaybackState[] = [];
        const unsub = onVoicePlaybackChange((_p, s) => seen.push(s));
        const p1 = playVoiceBase64(btoa("fake-mp3"), "audio/mpeg", undefined, { text: "停我", segmentIndex: 0, segmentCount: 1 });
        await Promise.resolve();
        FakeAudio.instances[0].onplaying?.();
        expect(getVoicePlaybackState().cue?.text).toBe("停我");
        stopVoicePlayback();
        await p1;
        const stopped = getVoicePlaybackState();
        expect(stopped.cue).toBeNull();
        expect(stopped.analyser).toBeNull();
        expect(stopped.playing).toBe(false);
        expect(seen[seen.length - 1]).toEqual({ playing: false, analyser: null, cue: null });
        unsub();
    });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getVoiceAnalyser, onVoicePlaybackChange, playVoiceBase64, setChatSpeakingFallback, stopVoicePlayback } from "../src/panel/voice";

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
});

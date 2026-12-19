import { afterEach, describe, expect, it, vi } from "vitest";
import { createVoice } from "../src/live2d/voice";
import type { MouthWiring } from "../src/live2d/session";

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

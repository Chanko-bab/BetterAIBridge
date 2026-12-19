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

    it("播放结束后保留 120ms 静音尾，收口归零后才释放嘴型通道", () => {
        let now = 1000;
        vi.spyOn(performance, "now").mockImplementation(() => now);
        let value = 0;
        const writes: number[] = [];
        const mouth: MouthWiring = {
            ids: ["ParamMouthOpenY"],
            set: (v) => {
                value = v;
                writes.push(v);
            },
            read: () => value,
        };
        const { analyser } = fakeAnalyser(0.1);
        const voice = createVoice(mouth);

        voice.setAnalyser(analyser, true);
        for (let i = 0; i < 12; i += 1) {
            now += 16;
            voice.tick();
        }
        expect(value).toBeGreaterThan(0.2);

        voice.setAnalyser(null, false);
        now += 16;
        voice.tick();
        expect(value).toBeGreaterThan(0);
        expect(voice.level()).toBeGreaterThan(0);

        now += 80;
        voice.tick();
        expect(value).toBeGreaterThan(0);

        now += 40;
        voice.tick();
        expect(value).toBe(0);

        writes.length = 0;
        now += 16;
        voice.tick();
        expect(writes).toEqual([]);
    });

    it("播放中的静音停顿时仍占用嘴型通道，但不会自行释放", () => {
        let now = 2000;
        vi.spyOn(performance, "now").mockImplementation(() => now);
        const writes: number[] = [];
        let value = 0;
        const mouth: MouthWiring = {
            ids: ["ParamMouthOpenY"],
            set: (v) => {
                value = v;
                writes.push(v);
            },
            read: () => value,
        };
        const { analyser, data } = fakeAnalyser(0.1);
        const voice = createVoice(mouth);

        voice.setAnalyser(analyser, true);
        now += 16;
        voice.tick();
        expect(value).toBeGreaterThan(0.2);

        data.value = 0;
        for (let i = 0; i < 20; i += 1) {
            now += 16;
            voice.tick();
        }
        expect(value).toBe(0);
        writes.length = 0;
        now += 16;
        voice.tick();
        expect(writes).toEqual([0]);
    });

    it("嘴型已归零时播放结束，仍保持占用满 120ms 静音尾再释放", () => {
        let now = 3000;
        vi.spyOn(performance, "now").mockImplementation(() => now);
        const writes: number[] = [];
        let value = 0;
        const mouth: MouthWiring = {
            ids: ["ParamMouthOpenY"],
            set: (v) => {
                value = v;
                writes.push(v);
            },
            read: () => value,
        };
        const { analyser } = fakeAnalyser(0);
        const voice = createVoice(mouth);

        voice.setAnalyser(analyser, true);
        for (let i = 0; i < 10; i += 1) {
            now += 16;
            voice.tick();
        }
        expect(value).toBe(0);

        voice.setAnalyser(null, false);
        writes.length = 0;
        now += 16;
        voice.tick();
        expect(writes).toEqual([0]);

        now += 64;
        voice.tick();
        expect(writes).toEqual([0, 0]);

        now += 40;
        voice.tick();
        expect(writes).toEqual([0, 0, 0]);

        writes.length = 0;
        now += 16;
        voice.tick();
        expect(writes).toEqual([]);
    });
});

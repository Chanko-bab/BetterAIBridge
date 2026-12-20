import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../src/emotion-visual/tether/runtime";
import { DynamicsLayer } from "../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../src/emotion-visual/body";
import { createDebugEmotionValues } from "../src/emotion-visual/body/debug-emotion";
import { previewMouthLevel, SPEECH_PREVIEW } from "../src/emotion-visual/body/speech-layer";

function fakeRuntime(): CoordRuntime {
    const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
    return new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
}

function fakeAnalyser(amplitude: number): AnalyserNode {
    return {
        fftSize: 256,
        getFloatTimeDomainData(arr: Float32Array) {
            arr.fill(amplitude);
        },
    } as unknown as AnalyserNode;
}

function geometry(rt: CoordRuntime, line: string, dof: string): number {
    const state = rt.targetState()[line as keyof ReturnType<CoordRuntime["targetState"]>] as Record<string, number> | undefined;
    return state?.[dof] ?? 0;
}

function speakingBody() {
    const rt = fakeRuntime();
    const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms: true });
    const values = createDebugEmotionValues();
    values.joy = 8000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
    return { body, rt };
}

describe("说话双槽", () => {
    it("纯函数预览嘴型在 0.11..0.56 间按 320ms 周期变化", () => {
        const at = (elapsedMs: number) => previewMouthLevel({ elapsedMs } as never);
        expect(SPEECH_PREVIEW).toEqual({ periodMs: 320, minOpen: 0.11, maxOpen: 0.56 });
        expect(at(0)).toBeCloseTo(0.11, 6);
        expect(at(160)).toBeCloseTo(0.56, 6);
        expect(at(80)).toBeCloseTo(0.335, 6);
        expect(at(320)).toBeCloseTo(0.11, 6);
        expect(at(400)).toBeCloseTo(at(80), 8);
        for (const t of [0, 17, 63, 159, 160, 250, 319, 320, 777]) {
            const v = at(t);
            expect(v).toBeGreaterThanOrEqual(0.11 - 1e-9);
            expect(v).toBeLessThanOrEqual(0.56 + 1e-9);
        }
    });

    it("真实 TTS 与调试预览分槽，互不覆盖；source 按 TTS 优先", () => {
        const { body } = speakingBody();
        expect(body.setSpeechActive(true)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "preview" });
        expect(body.previewMouthLevel()).not.toBeNull();

        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "tts" });

        // 停 TTS 不清预览；停预览不清 TTS
        expect(body.setSpeechAudio(null, false)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "preview" });
        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(body.setSpeechActive(false)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "tts", speechOverlay: { templateId: "speech" } });

        expect(body.setSpeechAudio(null, false)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: false, speechSource: "none" });
        expect(body.snapshot().speechOverlay).toBeUndefined();
        expect(body.previewMouthLevel()).toBeNull();
    });
});

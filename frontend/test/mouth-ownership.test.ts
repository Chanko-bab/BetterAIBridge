import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../src/emotion-visual/tether/runtime";
import { DynamicsLayer } from "../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../src/emotion-visual/body";
import { createDebugEmotionValues } from "../src/emotion-visual/body/debug-emotion";
import { resolveMouthWrite } from "../src/emotion-visual/body/speech-layer";

function fakeRuntime(): CoordRuntime {
    const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
    return new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
}

function allAt(amplitude: number): AnalyserNode {
    return {
        fftSize: 256,
        getFloatTimeDomainData(arr: Float32Array) {
            arr.fill(amplitude);
        },
    } as unknown as AnalyserNode;
}

function speakingBody() {
    const rt = fakeRuntime();
    const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms: true, rng: () => 0.5 });
    const values = createDebugEmotionValues();
    values.joy = 8000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
    return { body, rt };
}

describe("嘴型所有权", () => {
    it("固有 owner 为 action；TTS 与预览按 tts > preview 归属", () => {
        const { body } = speakingBody();
        expect(body.mouthOwner()).toBe("action");
        expect(body.previewMouthLevel()).toBeNull();
        expect(body.snapshot().mouthOwner).toBe("action");
        expect(body.debugState().mouthOwner).toBe("action");

        expect(body.setSpeechAudio(allAt(0.4), true)).toBe(true);
        expect(body.mouthOwner()).toBe("tts");
        expect(body.previewMouthLevel()).toBeNull();
        expect(body.snapshot().mouthOwner).toBe("tts");
        expect(body.debugState().mouthOwner).toBe("tts");

        expect(body.setSpeechActive(true)).toBe(true);
        expect(body.mouthOwner()).toBe("tts");

        expect(body.setSpeechAudio(null, false)).toBe(true);
        expect(body.mouthOwner()).toBe("preview");
        const level = body.previewMouthLevel();
        expect(level).not.toBeNull();
        expect(level!).toBeGreaterThanOrEqual(0.11);
        expect(level!).toBeLessThanOrEqual(0.56);
        expect(body.snapshot().mouthOwner).toBe("preview");
        expect(body.snapshot().speechSource).toBe("preview");
        expect(body.debugState().mouthOwner).toBe("preview");

        body.tick(16);
        expect(body.mouthOwner()).toBe("preview");
        expect(body.previewMouthLevel()).not.toBeNull();

        expect(body.setSpeechActive(false)).toBe(true);
        expect(body.mouthOwner()).toBe("action");
        expect(body.previewMouthLevel()).toBeNull();
    });

    it("独显与静态核对：说话时 suppressed，不发声时 action", () => {
        const { body } = speakingBody();
        expect(body.setSpeechActive(true)).toBe(true);
        expect(body.setSoloLayer("posture")).toBe(true);
        expect(body.mouthOwner()).toBe("suppressed");
        expect(body.previewMouthLevel()).toBeNull();
        expect(body.snapshot().mouthOwner).toBe("suppressed");
        expect(body.debugState().mouthOwner).toBe("suppressed");
        body.tick(16);
        expect(body.mouthOwner()).toBe("suppressed");
        expect(body.previewMouthLevel()).toBeNull();

        expect(body.setSoloLayer(null)).toBe(true);
        expect(body.mouthOwner()).toBe("preview");
        expect(body.previewMouthLevel()).not.toBeNull();

        expect(body.setSpeechActive(false)).toBe(true);
        expect(body.mouthOwner()).toBe("action");

        const lower = body.catalog.lowerSpirits!.find((l) => l.emotionId === "disgust" && l.technicalDimension === "expression")!.id;
        expect(body.setLowerSpirit(lower, { priority: 0, staticPose: true })).toBe(true);
        expect(body.snapshot().inspectHold).toBe(true);
        expect(body.mouthOwner()).toBe("action");
        expect(body.previewMouthLevel()).toBeNull();

        expect(body.setSpeechActive(true)).toBe(true);
        expect(body.mouthOwner()).toBe("suppressed");
        expect(body.previewMouthLevel()).toBeNull();
        expect(body.snapshot().mouthOwner).toBe("suppressed");
    });

    it("低态/过渡中说话仍拥有嘴型", () => {
        const { body: low } = speakingBody();
        const values = createDebugEmotionValues();
        for (const key of Object.keys(values) as (keyof typeof values)[]) values[key] = 4900;
        low.setEmotions(values);
        low.setAutoSpirit(true);
        expect(low.snapshot().lowState).toBe(true);
        expect(low.setSpeechAudio(allAt(0.4), true)).toBe(true);
        expect(low.mouthOwner()).toBe("tts");
        expect(low.previewMouthLevel()).toBeNull();
        expect(low.debugState().mouthOwner).toBe("tts");
        low.tick(16);
        expect(low.mouthOwner()).toBe("tts");
        expect(low.setSpeechAudio(null, false)).toBe(true);
        expect(low.setSpeechActive(true)).toBe(true);
        expect(low.mouthOwner()).toBe("preview");
        expect(low.previewMouthLevel()).not.toBeNull();

        const { body: moving } = speakingBody();
        expect(moving.setSpeechAudio(allAt(0.4), true)).toBe(true);
        expect(moving.requestEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(moving.debugState().transition).not.toBeNull();
        expect(moving.mouthOwner()).toBe("tts");
        expect(moving.previewMouthLevel()).toBeNull();
        moving.tick(16);
        expect(moving.debugState().transition).not.toBeNull();
        expect(moving.mouthOwner()).toBe("tts");
    });

    it("resolveMouthWrite：action 不写，suppressed 强制归零，tts/preview 取对应通道并夹到 0..1", () => {
        expect(resolveMouthWrite("tts", 0.7, null)).toBe(0.7);
        expect(resolveMouthWrite("tts", 1.4, 0.2)).toBe(1);
        expect(resolveMouthWrite("tts", -0.3, null)).toBe(0);
        expect(resolveMouthWrite("preview", 0.9, 0.33)).toBe(0.33);
        expect(resolveMouthWrite("preview", 0, null)).toBe(0);
        expect(resolveMouthWrite("suppressed", 0.9, 0.33)).toBe(0);
        expect(resolveMouthWrite("suppressed", 0, null)).toBe(0);
        expect(resolveMouthWrite("action", 0.9, 0.33)).toBeNull();
        expect(resolveMouthWrite("action", 0, null)).toBeNull();
    });
});

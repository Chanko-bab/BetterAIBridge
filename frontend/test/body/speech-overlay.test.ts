import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { cs } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";
import { compileLibraryForm } from "../../src/emotion-visual/body/forms/form-library";
import { createSpeechOverlay, speechOverlayNorms, tickSpeechOverlay } from "../../src/emotion-visual/body/runtime/speech-layer";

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

describe("TTS 说话叠加层", () => {
    it("setSpeechAudio 开启叠加但不占用前景，动作形同时继续推进", () => {
        const { body } = speakingBody();
        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(body.snapshot()).toMatchObject({
            speechActive: true,
            libraryForm: null,
            speechOverlay: { templateId: "speech" },
        });
        expect(body.snapshot().form).not.toBe("lib_speech_speech");

        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.snapshot().libraryForm).toMatchObject({ kind: "action", templateId: "small_nod" });
        const elapsed = body.snapshot().formElapsedMs ?? 0;
        body.tick(320);
        expect(body.snapshot().libraryForm).toMatchObject({ kind: "action", templateId: "small_nod" });
        expect(body.snapshot().formElapsedMs ?? 0).toBeGreaterThan(elapsed);
        expect(body.snapshot().speechActive).toBe(true);
    });

    it("停止音频后叠加归零，不产生退出曲线也不重启说话前景", () => {
        const rt = fakeRuntime();
        const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms: false });
        const base = geometry(rt, "HeadLine", "y");
        expect(body.setSpeechAudio(fakeAnalyser(0.5), true)).toBe(true);
        body.tick(16);
        const during = geometry(rt, "HeadLine", "y");
        expect(Math.abs(during - base)).toBeGreaterThan(0.001);

        expect(body.setSpeechAudio(null, false)).toBe(true);
        expect(body.snapshot().speechActive).toBe(false);
        expect(body.snapshot().speechOverlay).toBeUndefined();
        body.tick(16);
        expect(geometry(rt, "HeadLine", "y")).toBeCloseTo(base, 8);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().form).not.toBe("lib_speech_speech");
    });

    it("同一时刻更高音频包络产生更大叠加，且不包含嘴型线", () => {
        const compiled = compileLibraryForm("speech", "speech", "anime", "joy")!;
        const loud = createSpeechOverlay(compiled, fakeAnalyser(0.5));
        const quiet = createSpeechOverlay(compiled, fakeAnalyser(0.02));
        for (let i = 0; i < 20; i += 1) {
            tickSpeechOverlay(loud, 16);
            tickSpeechOverlay(quiet, 16);
        }
        expect(loud.energy).toBeGreaterThan(quiet.energy);
        loud.elapsedMs = 400;
        quiet.elapsedMs = 400;
        const loudNorms = speechOverlayNorms(loud);
        const quietNorms = speechOverlayNorms(quiet);
        const magnitude = (m: Map<string, number>) =>
            [...m.values()].reduce((sum, v) => sum + Math.abs(v), 0);
        expect(magnitude(loudNorms)).toBeGreaterThan(magnitude(quietNorms));
        expect([...loudNorms.keys()].some((key) => key === "MouthLine" || key.startsWith("MouthLine."))).toBe(false);
    });

    it("调试模拟说话不占前景；独显下说话身体叠加暂停且嘴型 suppressed", () => {
        const { body } = speakingBody();
        expect(body.setSpeechActive(true)).toBe(true);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().speechOverlay?.templateId).toBe("speech");
        expect(body.setSoloLayer("posture")).toBe(true);
        body.tick(16);
        expect(body.snapshot().soloLayer).toBe("posture");
        expect(body.snapshot().speechActive).toBe(true);
        expect(body.snapshot().speechBodyGain).toBe(0);
        expect(body.snapshot().speechSource).toBe("preview");
        expect(body.mouthOwner()).toBe("suppressed");
        expect(body.previewMouthLevel()).toBeNull();
        expect(body.setSoloLayer(null)).toBe(true);
        body.tick(220);
        expect(body.snapshot().speechBodyGain).toBe(1);
        expect(body.mouthOwner()).toBe("preview");
        expect(body.setSpeechActive(false)).toBe(true);
        expect(body.snapshot().speechOverlay).toBeUndefined();
        expect(body.mouthOwner()).toBe("action");
    });

    it("三档说话形在 SpeechOverlay 中按档取不同形状，且都不写 MouthLine", () => {
        const make = (profile: "realistic" | "anime" | "streamer", spirit = "joy") =>
            compileLibraryForm("speech", "speech", profile, spirit)!;
        const at = (compiled: ReturnType<typeof make>, elapsedMs: number, energy = 0.5) => {
            const overlay = createSpeechOverlay(compiled, null);
            overlay.energy = energy;
            overlay.elapsedMs = elapsedMs;
            return speechOverlayNorms(overlay);
        };
        const diff = (a: Map<string, number>, b: Map<string, number>): number => {
            let max = 0;
            for (const [key, value] of a) max = Math.max(max, Math.abs(value - (b.get(key) ?? 0)));
            return max;
        };
        const realistic = make("realistic");
        const anime = make("anime");
        const streamer = make("streamer");
        expect(realistic.speechLoop?.mode).toBe("gesture");
        expect(anime.speechLoop?.mode).toBe("stay");
        expect(streamer.speechLoop?.mode).toBe("stay");
        // 线集保留档位差异：realistic/joy 只有源 speaking 的 7 条线 + 4 捕线；anime/streamer 各 11 + 4。
        const row = (compiled: ReturnType<typeof make>, elapsedMs = 400) => at(compiled, elapsedMs);
        expect(row(realistic).size).toBe(11);
        expect(row(anime).size).toBe(15);
        expect(row(streamer).size).toBe(15);
        for (const norms of [row(realistic), row(anime), row(streamer)]) {
            for (const [key, value] of norms) {
                expect(key === "MouthLine" || key.startsWith("MouthLine.")).toBe(false);
                expect(Number.isFinite(value)).toBe(true);
                expect(Math.abs(value)).toBeLessThanOrEqual(1);
            }
        }
        // 同一时刻三档输出不同（不是同一全局形状 × 档位增益）。
        expect(diff(row(realistic), row(anime))).toBeGreaterThan(0.01);
        expect(diff(row(realistic), row(streamer))).toBeGreaterThan(0.01);
        expect(diff(row(anime), row(streamer))).toBeGreaterThan(0.005);
        // 同一档内不同神各自编译自己的 speaking 曲线。
        expect(diff(row(anime), row(make("anime", "calm")))).toBeGreaterThan(0.005);
        expect(diff(row(realistic), row(make("realistic", "calm")))).toBeGreaterThan(0.005);
    });

    it("循环语义：stay 档循环源 stay 首尾闭合；realistic 在 hold 段回到基线并按周期回绕", () => {
        for (const profile of ["realistic", "anime", "streamer"] as const) {
            for (const spirit of ["joy", "calm", "anger"] as const) {
                const compiled = compileLibraryForm("speech", "speech", profile, spirit)!;
                const cycle = compiled.form.stay!.durationMs!;
                expect(cycle, `${profile}/${spirit}`).toBe(compiled.speechLoop!.cycleMs);
                const at = (elapsedMs: number) => {
                    const overlay = createSpeechOverlay(compiled, null);
                    overlay.energy = 0.5;
                    overlay.elapsedMs = elapsedMs;
                    return speechOverlayNorms(overlay);
                };
                // 循环接缝：t=0 与周期末的输出连续（stay 闭合；gesture 首尾都在基线 0）。
                const start = at(0);
                const end = at(cycle - 0.5);
                for (const [key, value] of start) {
                    expect(Math.abs(value - (end.get(key) ?? 0)), `${profile}/${spirit}/${key} loop seam`).toBeLessThan(0.005);
                }
                // SpeechOverlay 以 elapsedMs % duration 循环：超过周期后与从头采样一致。
                const wrapped = at(cycle + 400);
                const fromZero = at(400);
                for (const [key, value] of fromZero) {
                    expect(wrapped.get(key) ?? 0, `${profile}/${spirit}/${key} wrap`).toBeCloseTo(value, 9);
                }
            }
        }
        // realistic/calm：源完整手势 722ms，之后 hold 到 2000ms；hold 段所有键归零。
        const calm = compileLibraryForm("speech", "speech", "realistic", "calm")!;
        const overlay = createSpeechOverlay(calm, null);
        overlay.energy = 1;
        for (const t of [1000, 1500, 1999]) {
            overlay.elapsedMs = t;
            const norms = speechOverlayNorms(overlay);
            expect(norms.size).toBeGreaterThan(0);
            for (const [key, value] of norms) expect(Math.abs(value), `hold ${t} ${key}`).toBeLessThan(1e-9);
        }
        overlay.elapsedMs = 100;
        expect([...speechOverlayNorms(overlay).values()].some((value) => Math.abs(value) > 0.001)).toBe(true);
    });
});

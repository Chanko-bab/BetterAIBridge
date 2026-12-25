import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { cs } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues, DEBUG_EMOTION_KEYS } from "../../src/emotion-visual/body/shared/debug-emotion";
import { sampleCurve } from "../../src/emotion-visual/body/shared/curve";
import rawLibrary from "../../../tether/form-library.json";
import {
    compileLibraryDynamic,
    compileLibraryForm,
    libraryFormlessConfig,
    listLibraryActions,
    pathDurationMs,
    resolveLibraryVisualSpirit,
    sampleFormlessCurve,
    FORM_LIBRARY_SCHEMA_VERSION,
} from "../../src/emotion-visual/body/forms/form-library";
import { applyFormPath } from "../../src/emotion-visual/body/forms/form-plan";
import { buildManagedDofs } from "../../src/emotion-visual/body/runtime/managed";

function fakeRuntime(): CoordRuntime {
    const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
    return new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
}

function makeBody(profile: "realistic" | "anime" | "streamer" = "realistic"): BodyRuntime {
    const body = new BodyRuntime(fakeRuntime(), { profile, formlessMs: 50, dynamicForms: true });
    const values = createDebugEmotionValues();
    values.joy = 8000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
    return body;
}

function makeBodyWithRuntime(profile: "realistic" | "anime" | "streamer" = "realistic") {
    const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, { profile, formlessMs: 50, dynamicForms: true });
    return { body, rt };
}

function normAt(rt: CoordRuntime, key: string): number {
    const dot = key.indexOf(".");
    const lineId = key.slice(0, dot);
    const dofKey = key.slice(dot + 1);
    const line = cs.lines.find((item) => item.id === lineId);
    const dof = line?.dofs.find((item) => item.key === dofKey);
    if (!dof) throw new Error(`unknown dof: ${key}`);
    const [lo, hi] = dof.range;
    const state = rt.state()[lineId as keyof ReturnType<CoordRuntime["state"]>] as Record<string, number> | undefined;
    return ((state?.[dofKey] ?? 0) - (lo + hi) / 2) / ((hi - lo) / 2);
}

function pathKeys(form: { enter: { path?: Record<string, unknown> }; stay?: { path?: Record<string, unknown> }; exit: { path?: Record<string, unknown> } }): string[] {
    return [...Object.keys(form.enter.path ?? {}), ...Object.keys(form.stay?.path ?? {}), ...Object.keys(form.exit.path ?? {})];
}

describe("三层形库编译", () => {
    it("平静动态形改为三档显式曲线：首尾归零、时长按档位、不再吃旧动态倍率", () => {
        for (const [profile, stayMs] of [["realistic", 26000], ["anime", 20000], ["streamer", 23200]] as const) {
            const compiled = compileLibraryDynamic("calm", profile, "neutral")!;
            const path = compiled.form.stay!.path!;
            expect(compiled.form.stay!.durationMs).toBe(stayMs);
            expect(path["HeadLine.x"]!.length).toBeGreaterThan(100);
            expect(path["HeadLine.y"]!.length).toBeGreaterThan(100);
            expect(path["CaptureLine.x"]!.length).toBeGreaterThan(100);
            expect(path["CaptureLine.tilt"]!.length).toBeGreaterThan(100);
            for (const key of ["HeadLine.x", "HeadLine.y", "CaptureLine.x", "CaptureLine.y", "CaptureLine.depth", "CaptureLine.tilt"]) {
                const curve = path[key]!;
                expect(curve[0]!.value, `${profile}/${key} start`).toBe(0);
                expect(curve.at(-1)!.value, `${profile}/${key} end`).toBe(0);
                expect(Math.max(...curve.map((k) => Math.abs(k.value)))).toBeLessThanOrEqual(0.32);
            }
        }
    });

    it("动态形按神按档取 profileCurves，保留旧动态形 id 与档位性格", () => {
        const calm = compileLibraryDynamic("calm", "realistic", "neutral");
        expect(calm).not.toBeNull();
        expect(calm?.form).toMatchObject({
            id: "natural_flow",
            kind: "dynamic",
            layer: "base",
            default: true,
            mode: "offset",
            basis: "transition",
            enter: { from: { kind: "spirit", id: "neutral" } },
            exit: { to: { kind: "spirit", id: "neutral" } },
            stay: { loop: true },
        });
        expect(calm?.form.motion).toBeUndefined();
        expect(calm?.variation).toEqual({amplitude: [0.95, 1.05], tempo: [0.97, 1.03], hold: [1, 1.05]});

        const joy = compileLibraryDynamic("joy", "realistic", "playful");
        expect(joy?.form.id).toBe("bouncy_sway");
        expect(joy?.form.enter.from).toEqual({ kind: "spirit", id: "playful" });
        expect(joy?.form.exit.to).toEqual({ kind: "spirit", id: "playful" });
        expect(joy?.form.stay?.loop).toBe(true);
        expect(joy?.form.motion).toBeUndefined();
        expect(joy?.form.enter.path?.["HeadLine.x"]?.length).toBeGreaterThan(0);
        expect(joy?.form.exit.path?.["CaptureLine.y"]?.length).toBeGreaterThan(0);

        const anime = compileLibraryDynamic("joy", "anime", "playful")!;
        const realistic = joy!;
        const peak = (form: typeof anime.form) => Math.max(
            ...Object.values(form.stay?.path ?? {}).flatMap((curve) => curve.map((k) => Math.abs(k.value))),
        );
        expect(peak(anime.form)).not.toBeCloseTo(peak(realistic.form), 6);
        expect(peak(anime.form)).toBeGreaterThan(peak(realistic.form));
        expect(anime.form.stay?.durationMs).not.toBe(realistic.form.stay?.durationMs);
        const streamer = compileLibraryDynamic("joy", "streamer", "playful")!;
        expect(peak(streamer.form)).toBeGreaterThan(peak(anime.form));
    });

    it("读取唯一无形模板与档位机制参数", () => {
        const realistic = libraryFormlessConfig("realistic")!;
        const anime = libraryFormlessConfig("anime")!;
        const streamer = libraryFormlessConfig("streamer")!;
        expect(realistic.templateId).toBe("formless.base");
        expect([realistic.enterMs, realistic.stayMs, realistic.exitMs]).toEqual([300, 600, 300]);
        expect(anime.blinkDurationScale).toBeGreaterThan(realistic.blinkDurationScale);
        expect(streamer.verticalCaptureScale).toBe(2);
        expect(streamer.verticalTimeScale).toBeLessThan(1);
    });

    it("读取 form-library/1.1，并按神/档位过滤动作", () => {
        expect(FORM_LIBRARY_SCHEMA_VERSION).toBe("form-library/1.1");
        const actions = listLibraryActions("realistic", "calm");
        expect(actions).toHaveLength(86);
        expect(actions.find((a) => a.id === "small_nod")?.allowed).toBe(true);
        expect(actions.find((a) => a.id === "chin_raise")?.allowed).toBe(false);

        const allowed = compileLibraryForm("action", "small_nod", "realistic", "calm");
        expect(allowed).not.toBeNull();
        expect(allowed?.form).toMatchObject({
            id: "lib_action_small_nod",
            kind: "action",
            mode: "offset",
            basis: "delta",
            enter: { from: { kind: "formless" } },
            exit: { to: { kind: "formless" } },
        });
        expect(allowed?.form.stay?.durationMs).toBeGreaterThan(0);
        expect(pathKeys(allowed!.form).length).toBeGreaterThan(0);
        expect(compileLibraryForm("action", "chin_raise", "realistic", "calm")).toBeNull();
        expect(compileLibraryForm("action", "not-a-template", "realistic", "calm")).toBeNull();
    });

    it("形库支持 visualSpirit 且档位覆盖神要求覆盖模板", () => {
        const compiled = compileLibraryForm("action", "laugh_big", "realistic", "calm", { ignorePolicy: true });
        expect(compiled?.visualSpirit).toBe("joy");

        const validSpirits = new Set(["calm", "joy", "pride"]);
        expect(resolveLibraryVisualSpirit({
            template: "joy",
            requirement: "pride",
            modifier: "calm",
            validSpirits,
        })).toBe("calm");
        expect(resolveLibraryVisualSpirit({
            template: "joy",
            requirement: "pride",
            validSpirits,
        })).toBe("pride");
        expect(resolveLibraryVisualSpirit({
            template: "not_a_spirit",
            validSpirits,
        })).toBe(null);
    });

    it("编译说话形时永不写入嘴型线", () => {
        for (const profile of ["realistic", "anime", "streamer"] as const) {
            const speech = compileLibraryForm("speech", "speech", profile, "calm");
            expect(speech, profile).not.toBeNull();
            expect(speech?.form.kind).toBe("speech");
            expect(speech?.valueModes).toBeUndefined();
            expect(speech?.form.stay?.path?.["HeadLine.y"]?.length).toBeGreaterThan(0);
            expect(pathKeys(speech!.form).length).toBeGreaterThan(0);
            expect(pathKeys(speech!.form).some((key) => key === "MouthLine" || key.startsWith("MouthLine."))).toBe(false);
        }
        // 旧兜底（无神）仍走全局 templates.speech：enter 路径来自 anime/calm.speaking。
        const legacy = compileLibraryForm("speech", "speech", "realistic", null);
        expect(legacy).not.toBeNull();
        expect(legacy?.form.enter.path?.["HeadLine.y"]?.length).toBeGreaterThan(0);
        expect(legacy?.speechLoop).toBeUndefined();
    });

    it("三档说话形取 profile 专属 speaking 曲线：时长/关键帧来自源，旧 gains/timeScales/captureLayers 不生效", () => {
        const raw = rawLibrary as any;
        for (const profile of ["realistic", "anime", "streamer"] as const) {
            for (const spirit of ["joy", "calm", "anger"] as const) {
                const curve = raw.spiritRequirements[spirit].speech.profileCurves[profile];
                const compiled = compileLibraryForm("speech", "speech", profile, spirit);
                expect(compiled, `${profile}/${spirit}`).not.toBeNull();
                expect(compiled!.templateId).toBe("speech");
                expect(compiled!.speechLoop).toEqual(
                    profile === "realistic"
                        ? { mode: "gesture", cycleMs: curve.loop.cycleMs, holdMs: curve.loop.holdMs, sourceMs: curve.durationMs }
                        : { mode: "stay", cycleMs: curve.phases.stay.durationMs, holdMs: 0, sourceMs: curve.durationMs },
                );
                const stay = compiled!.form.stay!;
                expect(stay.loop).toBe(true);
                expect(pathDurationMs(stay.path)).toBe(stay.durationMs);
                if (profile === "realistic") {
                    // one-shot -> 完整手势循环：enter/exit 折进 stay，不拉伸源时长，只补 hold。
                    expect([compiled!.form.enter.how.durationMs, stay.durationMs, compiled!.form.exit.how.durationMs])
                        .toEqual([0, curve.loop.cycleMs, 0]);
                    expect(compiled!.form.enter.path).toBeUndefined();
                    expect(compiled!.form.exit.path).toBeUndefined();
                    expect(compiled!.speechLoop!.holdMs).toBe(curve.loop.cycleMs - curve.durationMs);
                } else {
                    // stay 循环：三段时长全部等于源（没有旧 max(base, base*scale) 托底，也没有旧 gain 倍率）。
                    expect([compiled!.form.enter.how.durationMs, stay.durationMs, compiled!.form.exit.how.durationMs])
                        .toEqual([curve.phases.enter.durationMs, curve.phases.stay.durationMs, curve.phases.exit.durationMs]);
                    // 线与捕线关键帧逐点等于源 stay（不是旧模板 × gain 的结果）。
                    for (const [key, frames] of Object.entries(stay.path!)) {
                        const src = key.startsWith("CaptureLine.")
                            ? curve.capture[key.slice("CaptureLine.".length)].phases.stay.keyframes
                            : curve.lines[key].phases.stay.keyframes;
                        expect(frames.map((k) => [k.atMs, k.value]), `${profile}/${spirit}/${key}`)
                            .toEqual(src.map((k: any) => [k.atMs, k.value]));
                    }
                }
                // 线集 = 源 speaking 的线集（realistic 只有 7/9 条，不补回旧模板多余线）；capture 四通道；无嘴型。
                const expectedKeys = [
                    ...Object.keys(curve.lines),
                    ...Object.keys(curve.capture).map((ch) => `CaptureLine.${ch}`),
                ].sort();
                expect([...new Set(pathKeys(compiled!.form))].sort()).toEqual([...new Set(expectedKeys)].sort());
                expect(expectedKeys.some((key) => key.startsWith("MouthLine"))).toBe(false);
            }
        }
        // 旧 gains 仍留在数据里供旧兜底，但被命中 profileCurves 的编译忽略。
        expect(raw.profileModifiers.realistic.bySpirit.joy.speech.lineGains["HeadLine.y"]).not.toBe(1);
        expect(raw.profileModifiers.streamer.bySpirit.joy.speech.lineGains["HeadLine.y"]).not.toBe(1);
        // 旧 phaseTimeScales<1（anime/joy stay 0.8049）不再被 max(base, base*scale) 托底：新时长就是源 6600。
        expect(raw.spiritRequirements.joy.speech.phaseTimeScales.stay).toBeLessThan(1);
        expect(compileLibraryForm("speech", "speech", "anime", "joy")!.form.stay!.durationMs).toBe(6600);
    });

    it("三档 × 13 神说话形 39 份互不相同，时长/峰值与源曲线一致且落在预算内", () => {
        const raw = rawLibrary as any;
        const profiles = ["realistic", "anime", "streamer"] as const;
        const spirits = [...DEBUG_EMOTION_KEYS, "calm"];
        const signatures = new Set<string>();
        const peaks: Record<string, number[]> = { realistic: [], anime: [], streamer: [] };
        for (const profile of profiles) {
            for (const spirit of spirits) {
                const curve = raw.spiritRequirements[spirit].speech.profileCurves[profile];
                const compiled = compileLibraryForm("speech", "speech", profile, spirit);
                expect(compiled, `${profile}/${spirit}`).not.toBeNull();
                const path = compiled!.form.stay!.path!;
                // 时长与源一致：stay=源 stay；gesture=源全长+hold；总源时长始终等于源记录。
                expect(compiled!.speechLoop!.sourceMs, `${profile}/${spirit} sourceMs`).toBe(curve.durationMs);
                if (curve.loop.mode === "stay") {
                    expect(compiled!.form.stay!.durationMs, `${profile}/${spirit} stay`).toBe(curve.phases.stay.durationMs);
                } else {
                    expect(curve.loop.mode, `${profile}/${spirit} mode`).toBe("gesture");
                    expect(compiled!.form.stay!.durationMs, `${profile}/${spirit} cycle`).toBe(curve.loop.cycleMs);
                    expect(compiled!.speechLoop!.holdMs, `${profile}/${spirit} hold`).toBe(curve.loop.holdMs);
                    expect(curve.loop.cycleMs).toBe(Math.max(2000, curve.durationMs));
                }
                // 形状签名（键 + atMs/value）唯一。
                const sig = JSON.stringify(Object.keys(path).sort().map((key) => [key, path[key].map((f) => [f.atMs, f.value])]));
                expect(signatures.has(sig), `${profile}/${spirit} duplicates another speaking shape`).toBe(false);
                signatures.add(sig);
                // 峰值：非零可见、且不超过 0.65（源最大 0.5183 = streamer/surprise CaptureLine.y）。
                const peak = Math.max(...Object.values(path).flatMap((frames) => frames.map((f) => Math.abs(f.value))));
                peaks[profile].push(peak);
                expect(peak, `${profile}/${spirit} peak`).toBeGreaterThan(0.02);
                expect(peak, `${profile}/${spirit} peak`).toBeLessThanOrEqual(0.65);
                // 首尾：每键 0 起、到循环周期结束，且循环闭合（首尾等值）；嘴型永不出现。
                for (const [key, frames] of Object.entries(path)) {
                    expect(key === "MouthLine" || key.startsWith("MouthLine."), key).toBe(false);
                    expect(frames[0].atMs, `${profile}/${spirit}/${key} start`).toBe(0);
                    expect(frames[frames.length - 1].atMs, `${profile}/${spirit}/${key} end`).toBe(compiled!.form.stay!.durationMs);
                    expect(frames[0].value, `${profile}/${spirit}/${key} loop`).toBeCloseTo(frames[frames.length - 1].value, 9);
                }
            }
        }
        expect(signatures.size).toBe(39);
        expect(peaks.anime.length).toBe(13);
        expect(peaks.realistic.length).toBe(13);
        expect(peaks.streamer.length).toBe(13);
        // 三档节奏逐神有序：realistic 循环 < streamer stay < anime stay（不是同一形状换倍率）。
        const cycle = (profile: "realistic" | "anime" | "streamer", spirit: string) =>
            compileLibraryForm("speech", "speech", profile, spirit)!.form.stay!.durationMs!;
        for (const spirit of spirits) {
            expect(cycle("realistic", spirit), spirit).toBeLessThan(cycle("streamer", spirit));
            expect(cycle("streamer", spirit), spirit).toBeLessThan(cycle("anime", spirit));
        }
    });

    it("realistic 短说话形不直接循环 stay：完整手势 + 基线 hold，源时长不拉伸", () => {
        const raw = rawLibrary as any;
        const curve = raw.spiritRequirements.calm.speech.profileCurves.realistic;
        const compiled = compileLibraryForm("speech", "speech", "realistic", "calm")!;
        const stay = compiled.form.stay!;
        expect(compiled.speechLoop).toEqual({
            mode: "gesture",
            cycleMs: 2000,
            holdMs: curve.loop.cycleMs - curve.durationMs,
            sourceMs: curve.durationMs,
        });
        expect(stay.durationMs).toBe(2000);
        expect(stay.loop).toBe(true);
        // 源 stay 不闭合：直接 282ms 循环会重复过快（约 3.5Hz）；完整手势周期 2000ms（0.5Hz）。
        const srcStay = curve.lines["HeadLine.y"].phases.stay.keyframes;
        expect(Math.abs(srcStay[0].value - srcStay[srcStay.length - 1].value)).toBeGreaterThan(0.01);
        expect(compiled.speechLoop!.holdMs).toBeGreaterThan(0);
        const hy = stay.path!["HeadLine.y"];
        expect(hy[0].value).toBeCloseTo(0, 9);
        expect(hy[hy.length - 1].value).toBeCloseTo(0, 9);
        // 手势按源时长原样排布（不拉伸）：enter 末=源 stay 首（即源 enter 末），stay 末=源 exit 首，exit 末=0。
        const tEnter = curve.phases.enter.durationMs;
        const tStay = curve.phases.stay.durationMs;
        const tExit = curve.phases.exit.durationMs;
        expect(tEnter + tStay + tExit).toBe(curve.durationMs);
        expect(sampleCurve(hy, tEnter)).toBeCloseTo(srcStay[0].value, 9);
        expect(sampleCurve(hy, tEnter + tStay)).toBeCloseTo(curve.lines["HeadLine.y"].phases.exit.keyframes[0].value, 9);
        expect(sampleCurve(hy, tEnter + tStay + tExit)).toBeCloseTo(0, 9);
        // 源手势结束后的 hold 段全部停在基线 0；循环接缝（2000→0）也都在 0。
        for (const key of Object.keys(stay.path!)) {
            expect(sampleCurve(stay.path![key], curve.durationMs + curve.loop.holdMs / 2), `${key} hold`).toBeCloseTo(0, 6);
            expect(sampleCurve(stay.path![key], stay.durationMs - 1), `${key} cycle end`).toBeCloseTo(0, 6);
            expect(sampleCurve(stay.path![key], 0), `${key} cycle start`).toBeCloseTo(0, 6);
        }
        // 逐神：cycle=max(2000, 源全长)；短源补 hold，长源不补。
        for (const spirit of [...DEBUG_EMOTION_KEYS, "calm"]) {
            const c = raw.spiritRequirements[spirit].speech.profileCurves.realistic;
            const got = compileLibraryForm("speech", "speech", "realistic", spirit)!;
            expect(got.speechLoop!.cycleMs, spirit).toBe(Math.max(2000, c.durationMs));
            expect(got.speechLoop!.holdMs, spirit).toBe(Math.max(2000, c.durationMs) - c.durationMs);
            expect(got.form.stay!.durationMs, spirit).toBe(got.speechLoop!.cycleMs);
            const headCurve = got.form.stay!.path!["HeadLine.y"];
            expect(headCurve.length, spirit).toBeGreaterThan(0);
            expect(sampleCurve(headCurve, got.speechLoop!.cycleMs - 1), spirit).toBeCloseTo(0, 6);
        }
    });

    it("无神/低态仍走旧全局 templates.speech 兜底（保留旧 gains 路径兼容）", () => {
        const raw = rawLibrary as any;
        const template = raw.templates.speech;
        for (const profile of ["realistic", "anime", "streamer"] as const) {
            const legacy = compileLibraryForm("speech", "speech", profile, null);
            expect(legacy, profile).not.toBeNull();
            expect(legacy!.speechLoop).toBeUndefined();
            // 旧全局模板：anime/calm.speaking 的 500/8200/560，仍按旧 max(base, base*scale) 语义（无档位压缩）。
            expect([legacy!.form.enter.how.durationMs, legacy!.form.stay!.durationMs, legacy!.form.exit.how.durationMs])
                .toEqual([template.phases.enter.durationMs, template.phases.stay.durationMs, template.phases.exit.durationMs]);
            expect(legacy!.form.stay!.loop).toBeUndefined();
            const expectedKeys = [
                ...Object.keys(template.lines),
                ...Object.keys(template.capture ?? {}).map((ch) => `CaptureLine.${ch}`),
            ].sort();
            expect([...new Set(pathKeys(legacy!.form))].sort()).toEqual([...new Set(expectedKeys)].sort());
        }
    });

    it("头部主导动作仍保留档位差异，但头线加强已直接落到三档编译结果", () => {
        const realistic = compileLibraryForm("action", "small_nod", "realistic", "calm")!;
        const anime = compileLibraryForm("action", "small_nod", "anime", "calm")!;
        const streamer = compileLibraryForm("action", "small_nod", "streamer", "calm")!;
        const durations = (f: typeof anime) =>
            [f.form.enter.how.durationMs, f.form.stay?.durationMs, f.form.exit.how.durationMs];
        expect(durations(realistic)).toEqual([340, 1200, 320]);
        expect(durations(anime)).toEqual([340, 1200, 320]);
        expect(durations(streamer)).toEqual([340, 1200, 320]);
        const headPeak = (f: typeof anime) => Math.max(
            0,
            ...Object.entries(f.form.enter.path ?? {})
                .filter(([key]) => key === "HeadLine.y")
                .flatMap(([, curve]) => curve.map((k) => Math.abs(k.value))),
        );
        expect(headPeak(realistic)).toBeCloseTo(0.55, 4);
        expect(headPeak(anime)).toBeCloseTo(0.55, 4);
        expect(streamer.form.enter.path).toBeDefined();
    });

    it("形相位不被缩短，路径末关键帧与实际相位时长对齐", () => {
        const compiled = compileLibraryForm("action", "chin_raise", "anime", "confident", { ignorePolicy: true })!;
        expect(compiled.form.enter.how.durationMs).toBe(380);
        expect(compiled.form.stay?.durationMs).toBe(1200);
        expect(compiled.form.exit.how.durationMs).toBe(360);
        expect(pathDurationMs(compiled.form.enter.path)).toBe(380);
        expect(pathDurationMs(compiled.form.stay?.path)).toBe(1200);
        expect(pathDurationMs(compiled.form.exit.path)).toBe(360);
        const anger = compileLibraryForm("action", "chin_raise", "anime", "anger", { ignorePolicy: true })!;
        expect(anger.form.enter.how.durationMs).toBe(380);
        expect(anger.form.stay?.durationMs).toBe(1200);
        expect(anger.form.exit.how.durationMs).toBe(360);
        // 动态形已重写为纯 ambient 动态层（2026-12-25）：全神同档同时长，
        // 不再有逐神的表演事件时长（旧稿 anger/anime 700/9000/700 已失效）。
        const dynamic = compileLibraryDynamic("anger", "anime", "anger")!;
        expect(dynamic.form.enter.how.durationMs).toBe(600);
        expect(dynamic.form.stay?.durationMs).toBe(20000);
        expect(dynamic.form.exit.how.durationMs).toBe(650);
        expect(pathDurationMs(dynamic.form.enter.path)).toBe(600);
    });

    it("主播档说话形直接取源多通道复合曲线（不再按 captureLayers 二次叠合）", () => {
        const raw = rawLibrary as any;
        const curve = raw.spiritRequirements.joy.speech.profileCurves.streamer;
        const streamer = compileLibraryForm("speech", "speech", "streamer", "joy")!;
        const realistic = compileLibraryForm("speech", "speech", "realistic", "joy")!;
        const stayY = streamer.form.stay?.path?.["CaptureLine.y"] ?? [];
        const stayYReal = realistic.form.stay?.path?.["CaptureLine.y"] ?? [];
        // 源 streamer/joy CaptureLine.y stay = 33 个复合关键帧（x/depth/tilt = 25）；不再扩成 90+ 采样点。
        expect(stayY.length).toBe(33);
        expect(stayY.length).toBeGreaterThan(stayYReal.length);
        expect(curve.capture.y.phases.stay.keyframes.length).toBe(33);
        expect(stayY.map((k) => [k.atMs, k.value]))
            .toEqual(curve.capture.y.phases.stay.keyframes.map((k: any) => [k.atMs, k.value]));
        expect(stayY[0]?.value).toBeCloseTo(0.16, 5);
        expect(Math.max(...stayY.map((k) => k.value))).toBeGreaterThan(0.4);
        const depth = streamer.form.stay?.path?.["CaptureLine.depth"] ?? [];
        expect(depth.length).toBe(25);
        expect(depth[0]?.value).toBeCloseTo(0.17, 5);
        expect(streamer.form.enter.path?.["CaptureLine.y"]?.length).toBe(10);
        expect(streamer.form.exit.path?.["CaptureLine.y"]?.length).toBe(10);
        expect(streamer.form.stay?.path?.["CaptureLine.x"]?.length).toBe(25);
        // 旧的 captureLayers 仍在数据里（旧兜底），但编译结果不再使用（源复合曲线已含多层）。
        const legacyLayers = raw.profileModifiers.streamer.bySpirit.joy.speech.captureLayers;
        expect(Object.keys(legacyLayers).sort()).toEqual(["depth", "tilt", "x", "y"]);
        for (const key of ["CaptureLine.x", "CaptureLine.y", "CaptureLine.depth", "CaptureLine.tilt"]) {
            for (const k of streamer.form.stay?.path?.[key] ?? []) {
                expect(Math.abs(k.value)).toBeLessThanOrEqual(1);
            }
        }
    });

    it("主播档动作形在库存主曲线上叠加呼吸与弹跳层", () => {
        const streamer = compileLibraryForm("action", "small_nod", "streamer", "joy")!;
        const anime = compileLibraryForm("action", "small_nod", "anime", "joy")!;
        const streamerY = streamer.form.stay?.path?.["CaptureLine.y"] ?? [];
        const animeY = anime.form.stay?.path?.["CaptureLine.y"] ?? [];
        expect(streamerY.length).toBeGreaterThan(animeY.length);
        expect(streamerY.length).toBeGreaterThanOrEqual(90);
        expect(Math.min(...streamerY.map((k) => k.value))).toBeLessThan(Math.min(...animeY.map((k) => k.value)));
        expect(streamer.form.enter.path?.["CaptureLine.y"]?.length).toBeGreaterThan(20);
        expect(streamer.form.exit.path?.["CaptureLine.y"]?.length).toBeGreaterThan(20);
    });

    it("调试入口可以忽略神的动作策略，86 个可见动作全部可编译", () => {
        expect(compileLibraryForm("action", "chin_raise", "realistic", "calm", { ignorePolicy: true })).not.toBeNull();
        const actions = listLibraryActions("realistic", "calm", { ignorePolicy: true });
        expect(actions).toHaveLength(86);
        expect(actions.every((a) => a.allowed)).toBe(true);
    });

    it("点头、摇头、歪头组的主轴峰值与停留达到加强目标", () => {
        const targets: Array<[string, string, number, number]> = [
            ["small_nod", "HeadLine.y", 0.55, 1200],
            ["nod_deep", "HeadLine.y", 0.68, 1200],
            ["shake_head_light", "HeadLine.x", 0.55, 1300],
            ["shake_head_firm", "HeadLine.x", 0.70, 1300],
            ["tilt_head_left", "HeadLine.x", 0.55, 1200],
            ["tilt_head_right", "HeadLine.x", 0.55, 1200],
            ["tilt_and_wink", "HeadLine.x", 0.55, 1200],
        ];
        for (const [actionId, key, peak, stayMs] of targets) {
            for (const profile of ["realistic", "anime", "streamer"] as const) {
                const compiled = compileLibraryForm("action", actionId, profile, "calm", { ignorePolicy: true })!;
                expect(compiled.form.stay?.durationMs).toBe(stayMs);
                const values = (["enter", "stay", "exit"] as const).flatMap((phase) =>
                    (compiled.form[phase]?.path?.[key] ?? []).map((k) => Math.abs(k.value)),
                );
                expect(Math.max(0, ...values)).toBeCloseTo(peak, 3);
                // 退出必须完整归零，不能靠额外混合掩盖断点。
                const exitCurve = compiled.form.exit.path?.[key] ?? [];
                expect(exitCurve[exitCurve.length - 1]?.value).toBeCloseTo(0, 6);
            }
        }
    });
});

describe("BodyRuntime 形库前景形", () => {
    it("允许动作接管前景，结束后挂回默认动态形", () => {
        const body = makeBody();
        const actions = body.libraryActionList();
        const allowed = actions.find((a) => a.allowed)!;
        const denied = actions.find((a) => !a.allowed)!;
        expect(body.enterLibraryAction(denied.id, { priority: 0 })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "library_unavailable" });

        expect(body.enterLibraryAction(allowed.id, { priority: 0 })).toBe(true);
        expect(body.snapshot()).toMatchObject({
            form: `lib_action_${allowed.id}`,
            formKind: "action",
            formPhase: "enter",
            libraryForm: { templateId: allowed.id, kind: "action" },
            emotionSpirit: "joy",
        });

        body.tick(20_000);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().formKind).toBe("dynamic");
        expect(body.snapshot().emotionSpirit).toBe("joy");
    });

    it("说话叠加与动作同时播放；停止说话不清掉动作，动作结束自行归位", () => {
        const body = makeBody();
        const allowed = body.libraryActionList().find((a) => a.allowed)!;
        expect(body.enterLibraryAction(allowed.id, { priority: 0 })).toBe(true);
        expect(body.setSpeechActive(true)).toBe(true);
        expect(body.snapshot().libraryForm?.kind).toBe("action");
        expect(body.snapshot().speechActive).toBe(true);
        expect(body.snapshot().speechOverlay?.templateId).toBe("speech");

        body.tick(300);
        expect(body.snapshot().libraryForm?.kind).toBe("action");
        expect(body.snapshot().speechOverlay?.templateId).toBe("speech");
        body.tick(20_000);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().form).not.toBe("lib_speech_speech");
        expect(body.snapshot().speechActive).toBe(true);

        expect(body.setSpeechActive(false)).toBe(true);
        body.tick(20_000);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().speechActive).toBe(false);
        expect(body.snapshot().speechOverlay).toBeUndefined();
        expect(body.snapshot().formKind).toBe("dynamic");
    });

    it("逻辑神请求在前景形期间延后，结束后再执行换神", () => {
        const body = makeBody();
        const allowed = body.libraryActionList().find((a) => a.allowed)!;
        expect(body.enterLibraryAction(allowed.id, { priority: 0 })).toBe(true);
        expect(body.requestEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(body.snapshot().libraryForm?.kind).toBe("action");
        expect(body.snapshot().emotionSpirit).toBe("joy");

        body.tick(20_000);
        expect(body.snapshot().libraryForm).toBeNull();
        body.tick(5_000);
        expect(body.snapshot().emotionSpirit).toBe("love");
        expect(body.snapshot().libraryForm).toBeNull();
    });

    it("前景形期间拒绝独显；普通形请求不硬切而入队等待，自动来源被拒绝", () => {
        const body = makeBody();
        const allowed = body.libraryActionList().find((a) => a.allowed)!;
        expect(body.enterLibraryAction(allowed.id, { priority: 0 })).toBe(true);
        expect(body.setSoloLayer("posture")).toBe(false);
        // 新语义：yawn 是 action alias；action 播放中普通 enterForm 不再被拒绝/硬切，而是接受并入队。
        // fixture 对齐：joy+拟真档策略下 yawn 默认不允许（与 priority-queue 测试一致用 ignorePolicy 放开），
        // 这样断言的是“前景占用时入队”而非策略拒绝。
        expect(body.enterForm("yawn", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.snapshot().libraryForm?.kind).toBe("action");
        expect(body.snapshot().libraryForm?.templateId).toBe(allowed.id);
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "yawn", priority: 0, source: "manual" }),
        ]);
        // 自动来源的形请求在前景形期间被拒绝：foreground_busy，且不积压。
        expect(body.enterForm("yawn", { priority: 2, source: "auto", ignorePolicy: true })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "foreground_busy" });
        expect((body.debugState().pendingQueue as unknown[]).length).toBe(1);
    });

    it("显式动作形套固定 7500 头线上限（0.40），小点头仍能带动头线上下", () => {
        const rt = fakeRuntime();
        const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms: true });
        body.setEmotions(createDebugEmotionValues());
        body.setAutoSpirit(false);
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.debugState().headBudget?.factor).toBeCloseTo(0, 6);

        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.debugState().headBudget?.factor).toBeCloseTo(0.40, 6);
        expect(body.debugState().headBudget?.degrees).toEqual({x: 12, y: 8});
        const ys: number[] = [];
        for (let i = 0; i < 160; i += 1) {
            body.tick(16);
            rt.tick(0.016);
            ys.push(rt.debugDynamics()?.values["HeadLine.y"] ?? 0);
        }
        expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.15);
        expect(Math.max(...ys.map((v) => Math.abs(v)))).toBeLessThanOrEqual(0.40 + 1e-5);
    });

    it("调试动作选择可绕过神策略直接进入前景", () => {
        const body = makeBody();
        expect(body.setEmotionSpirit("calm", { priority: 0 })).toBe(true);
        expect(body.libraryActionList().find((a) => a.id === "chin_raise")?.allowed).toBe(false);
        expect(body.libraryActionList({ ignorePolicy: true }).every((a) => a.allowed)).toBe(true);
        expect(body.enterLibraryAction("chin_raise", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.snapshot().libraryForm?.templateId).toBe("chin_raise");
    });

    it("载入通用无形曲线与 nearEyeMs，并保持三档机制值", () => {
        const cfg = libraryFormlessConfig("anime")!;
        expect(cfg.nearEyeMs).toBe(260);
        expect(cfg.blinkDurationScale).toBe(1.6);
        expect(sampleFormlessCurve(cfg.curves.head, 0)).toBe(0);
        expect(sampleFormlessCurve(cfg.curves.head, 1)).toBe(1);
        expect(sampleFormlessCurve(cfg.curves.captureNear, 0.5)).toBeCloseTo(0.12, 6);
        expect(sampleFormlessCurve(cfg.curves.captureFar, 0.25)).toBeCloseTo(1, 6);
        expect(sampleFormlessCurve(cfg.curves.captureFar, 0.45)).toBeCloseTo(0.8, 6);
    });

    it("calm 动态形在 10000 情绪值下头线具有可见峰峰值", () => {
        const { body, rt } = makeBodyWithRuntime("realistic");
        const values = createDebugEmotionValues();
        values.joy = 10000;
        body.setEmotions(values);
        body.setAutoSpirit(false);
        expect(body.setEmotionSpirit("calm", { priority: 0 })).toBe(true);
        let minY = Infinity;
        let maxY = -Infinity;
        for (let i = 0; i < 400; i += 1) {
            body.tick(16);
            rt.tick(0.016);
            const y = normAt(rt, "HeadLine.y");
            minY = Math.min(minY, y);
            maxY = Math.max(maxY, y);
        }
        expect(maxY - minY).toBeGreaterThanOrEqual(0.02);
    });
});

describe("嘴型绝对口径（valueModes）", () => {
    it("编译声明：yawn / laugh_big 的 MouthLine.open 标为 absolute，其余形不声明", () => {
        for (const id of ["yawn", "laugh_big"]) {
            for (const profile of ["realistic", "anime", "streamer"] as const) {
                const compiled = compileLibraryForm("action", id, profile, "joy", { ignorePolicy: true });
                expect(compiled, `${profile}/${id}`).not.toBeNull();
                expect(compiled!.valueModes).toEqual({ "MouthLine.open": "absolute" });
                for (const path of [compiled!.form.enter.path, compiled!.form.stay?.path, compiled!.form.exit.path]) {
                    expect(path?.["MouthLine.open"]?.length ?? 0).toBeGreaterThan(0);
                }
            }
        }
        const nod = compileLibraryForm("action", "small_nod", "anime", "joy", { ignorePolicy: true });
        expect(nod).not.toBeNull();
        expect(nod!.valueModes).toBeUndefined();
        const speech = compileLibraryForm("speech", "speech", "anime", "joy");
        expect(speech).not.toBeNull();
        expect(speech!.valueModes).toBeUndefined();
        // 数据文件未被改写：两模板的 enter 首帧仍为 -1（闭），stay 峰值 0.86 / 0.8。
        const raw = rawLibrary as any;
        expect(raw.templates.actions.yawn.lines["MouthLine.open"].phases.enter.keyframes[0].value).toBe(-1);
        expect(raw.templates.actions.laugh_big.lines["MouthLine.open"].phases.enter.keyframes[0].value).toBe(-1);
    });

    it("applyFormPath：absolute 忽略 rest=-1 基线输出 clamp(value)；offset 保持累加", () => {
        const managed = buildManagedDofs().list;
        expect(managed.some((m) => m.key === "MouthLine.open")).toBe(true);
        const modes = { "MouthLine.open": "absolute" as const };
        const path = {
            "MouthLine.open": [{ atMs: 0, value: 0.86 }],
            "HeadLine.x": [{ atMs: 0, value: 0.3 }],
        };
        // 混合：嘴型 absolute → 0.86（不是 -1+0.86=-0.14）；头线未声明 → 旧 offset 口径累加。
        const norms = new Map<string, number>([["MouthLine.open", -1], ["HeadLine.x", 0.2]]);
        applyFormPath(norms, managed, path, "offset", 1, 0, undefined, undefined, modes);
        expect(norms.get("MouthLine.open")).toBeCloseTo(0.86, 8);
        expect(norms.get("HeadLine.x")).toBeCloseTo(0.5, 8);
        // 无 valueModes：旧口径不变（rest -1 叠 0.86 → -0.14）。
        const legacy = new Map<string, number>([["MouthLine.open", -1]]);
        applyFormPath(legacy, managed, { "MouthLine.open": [{ atMs: 0, value: 0.86 }] }, "offset", 1, 0);
        expect(legacy.get("MouthLine.open")).toBeCloseTo(-0.14, 8);
        // absolute 仍限幅到 [-1, 1]。
        const over = new Map<string, number>([["MouthLine.open", -1]]);
        applyFormPath(over, managed, { "MouthLine.open": [{ atMs: 0, value: 1.4 }] }, "offset", 1, 0, undefined, undefined, modes);
        expect(over.get("MouthLine.open")).toBe(1);
        // 走绝对口径后，旧 offset 目标被覆盖（不残留 rest）。
        const again = new Map<string, number>([["MouthLine.open", 0.4]]);
        applyFormPath(again, managed, { "MouthLine.open": [{ atMs: 0, value: 0.2 }] }, "offset", 1, 0, undefined, undefined, modes);
        expect(again.get("MouthLine.open")).toBeCloseTo(0.2, 8);
    });
});

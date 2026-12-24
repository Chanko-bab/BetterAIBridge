import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { cs } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";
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
    it("平静动态形使用 31.5s 曲线捕线且幅度/接缝不回归", () => {
        const raw = rawLibrary as any;
        const base = raw.templates.dynamic.legacyCurves.stay.path as Record<string, { value: number }[]>;
        const range = (ks: { value: number }[]) =>
            Math.max(...ks.map((k) => k.value)) - Math.min(...ks.map((k) => k.value));
        for (const [profile, stayMs] of [["realistic", 36225], ["anime", 31500]] as const) {
            const compiled = compileLibraryDynamic("calm", profile, "neutral")!;
            const path = compiled.form.stay!.path!;
            expect(compiled.form.stay!.durationMs).toBe(stayMs);
            const x = path["CaptureLine.x"]!;
            const y = path["CaptureLine.y"]!;
            const tilt = path["CaptureLine.tilt"]!;
            expect(x.length).toBeGreaterThanOrEqual(33);
            expect(tilt.length).toBeGreaterThanOrEqual(33);
            expect(x.at(-1)!.value).toBeCloseTo(x[0]!.value, 6);
            expect(y.at(-1)!.value).toBeCloseTo(y[0]!.value, 6);
            expect(tilt.at(-1)!.value).toBeCloseTo(tilt[0]!.value, 6);
            const captureGains = (raw.profileModifiers[profile].dynamic?.captureGains ?? {}) as Record<string, number>;
            for (const key of ["CaptureLine.x", "CaptureLine.y", "CaptureLine.depth", "CaptureLine.tilt"]) {
                const gain = captureGains[key.replace("CaptureLine.", "")] ?? 1;
                expect(range(path[key]!) / gain).toBeCloseTo(range(base[key]), 2);
            }
            expect(path["HeadLine.x"]!.length).toBe(25);
            const xPeak = x.reduce((a, b) => (b.value > a.value ? b : a));
            const yPeak = y.reduce((a, b) => (b.value > a.value ? b : a));
            expect(Math.abs(xPeak.atMs - yPeak.atMs)).toBeGreaterThan(500);
        }
    });

    it("唯一动态模板按神曲线覆盖 + 档位修饰编译，并保留旧动态形 id", () => {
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
        expect(calm?.form.motion).toEqual({
            pathScale: { head: 0.2, capture: 0.25, body: 0.75 },
            chainGain: 1,
        });

        const joy = compileLibraryDynamic("joy", "realistic", "playful");
        expect(joy?.form.id).toBe("bouncy_sway");
        expect(joy?.form.enter.from).toEqual({ kind: "spirit", id: "playful" });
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
        expect(anime.form.stay?.durationMs).not.toBe(realistic.form.stay?.durationMs);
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

    it("读取 form-library/1.0，并按神/档位过滤动作", () => {
        expect(FORM_LIBRARY_SCHEMA_VERSION).toBe("form-library/1.0");
        const actions = listLibraryActions("realistic", "calm");
        expect(actions).toHaveLength(78);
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
        const speech = compileLibraryForm("speech", "speech", "realistic", "calm");
        expect(speech).not.toBeNull();
        expect(speech?.form.kind).toBe("speech");
        expect(speech?.form.enter.path?.["HeadLine.y"]?.length).toBeGreaterThan(0);
        expect(pathKeys(speech!.form).some((key) => key === "MouthLine" || key.startsWith("MouthLine."))).toBe(false);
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
        const dynamic = compileLibraryDynamic("anger", "anime", "anger")!;
        expect(dynamic.form.enter.how.durationMs).toBe(750);
        expect(dynamic.form.stay?.durationMs).toBe(8500);
        expect(dynamic.form.exit.how.durationMs).toBe(750);
        expect(pathDurationMs(dynamic.form.enter.path)).toBe(750);
    });

    it("主播档说话形按 captureLayers 叠合多通道捕线", () => {
        const streamer = compileLibraryForm("speech", "speech", "streamer", "joy")!;
        const realistic = compileLibraryForm("speech", "speech", "realistic", "joy")!;
        const stayY = streamer.form.stay?.path?.["CaptureLine.y"] ?? [];
        const stayYReal = realistic.form.stay?.path?.["CaptureLine.y"] ?? [];
        expect(stayY.length).toBeGreaterThan(stayYReal.length);
        expect(stayY.length).toBeGreaterThanOrEqual(90);
        expect(stayY[0]?.value).toBeCloseTo(0.16, 5);
        expect(Math.max(...stayY.map((k) => k.value))).toBeGreaterThan(0.4);
        const depth = streamer.form.stay?.path?.["CaptureLine.depth"] ?? [];
        expect(depth.length).toBeGreaterThanOrEqual(90);
        expect(depth[0]?.value).toBeCloseTo(0.17, 5);
        expect(streamer.form.enter.path?.["CaptureLine.y"]?.length).toBeGreaterThan(20);
        expect(streamer.form.exit.path?.["CaptureLine.y"]?.length).toBeGreaterThan(20);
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

    it("调试入口可以忽略神的动作策略，78 个动作全部可编译", () => {
        expect(compileLibraryForm("action", "chin_raise", "realistic", "calm", { ignorePolicy: true })).not.toBeNull();
        const actions = listLibraryActions("realistic", "calm", { ignorePolicy: true });
        expect(actions).toHaveLength(78);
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

    it("显式动作形不受 p 头线预算截断，小点头能带动头线上下", () => {
        const rt = fakeRuntime();
        const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms: true });
        body.setEmotions(createDebugEmotionValues());
        body.setAutoSpirit(false);
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.debugState().headBudget?.factor).toBeCloseTo(0, 6);

        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.debugState().headBudget).toBeNull();
        const ys: number[] = [];
        for (let i = 0; i < 160; i += 1) {
            body.tick(16);
            rt.tick(0.016);
            ys.push(rt.debugDynamics()?.values["HeadLine.y"] ?? 0);
        }
        expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.15);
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

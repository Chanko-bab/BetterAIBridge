import { afterEach, describe, expect, it, vi } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../src/emotion-visual/tether/runtime";
import { DynamicsLayer } from "../src/emotion-visual/tether/dynamics";
import {
    BodyRuntime,
    DEBUG_ACTION_OPTIONS,
    bodyCatalog,
    type BodyCatalog,
} from "../src/emotion-visual/body";
import { applyBodyCommand } from "../src/emotion-visual/body/bridge";
import { createDebugEmotionValues } from "../src/emotion-visual/body/debug-emotion";
import {
    applyDebugLegacySpirit,
    speechPreviewButtonState,
} from "../src/emotion-visual/debug/body-debug";

function fakeHost(): RuntimeHost {
    return { hasParam: () => true, writeParam: () => undefined };
}

function allAt(v: number) {
    const values = createDebugEmotionValues();
    for (const key of Object.keys(values) as Array<keyof typeof values>) values[key] = v;
    return values;
}

function fakeAnalyser(amplitude: number): AnalyserNode {
    return {
        frequencyBinCount: 1024,
        getByteTimeDomainData: (arr: Uint8Array) => {
            const v = Math.max(0, Math.min(255, Math.round(128 + amplitude * 127)));
            arr.fill(v);
        },
    } as unknown as AnalyserNode;
}

const catalog: BodyCatalog = {
    ...bodyCatalog,
    forms: [
        ...bodyCatalog.forms,
        {
            id: "wave3", label: "三段挥手", mode: "absolute",
            enter: {
                from: { kind: "spirit", id: "playful" },
                how: { type: "curve", durationMs: 100 },
                path: { "HeadLine.y": [{ atMs: 0, value: 0 }, { atMs: 100, value: 0.8 }] },
            },
            stay: {
                path: { "HeadLine.y": [{ atMs: 0, value: 0.8 }, { atMs: 200, value: 0.2 }] },
                durationMs: 200,
                loop: false,
            },
            exit: { to: { kind: "spirit", id: "playful" }, how: { type: "spring", durationMs: 50 } },
        },
    ],
};

function makeBody(
    options: { initialSpirit?: string; initialSpiritPriority?: number; dynamicForms?: boolean } = {},
): { body: BodyRuntime; rt: CoordRuntime } {
    const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, {
        catalog,
        profile: "anime",
        formlessMs: 50,
        dynamicForms: options.dynamicForms ?? false,
        rng: () => 0.5,
        initialSpirit: options.initialSpirit ?? "playful",
        initialSpiritPriority: options.initialSpiritPriority ?? 0,
    });
    rt.tick(0);
    return { body, rt };
}

function step(body: BodyRuntime, rt: CoordRuntime, ms: number): void {
    body.tick(ms);
    rt.tick(0);
}

/** 与 body-static-inspect 相同：完整范围 + 自动选神 + 动态形，再用 staticPose 下位神进入静态提线核对。 */
function staticHoldBody(): { body: BodyRuntime; rt: CoordRuntime } {
    const values = allAt(5000);
    const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
    rt.setDynamicsEnabled(false);
    const body = new BodyRuntime(rt, {
        profile: "anime",
        formlessMs: 50,
        initialSpirit: "calm",
        emotions: values,
        autoSpirit: true,
        dynamicForms: true,
        rng: () => 0.5,
    });
    rt.tick(0);
    step(body, rt, 100);
    expect(body.setLowerSpirit("disgust_pose_NW_C", { priority: 0, staticPose: true })).toBe(true);
    step(body, rt, 300);
    expect(body.snapshot().inspectHold).toBe(true);
    return { body, rt };
}

function settleSpirit(body: BodyRuntime, rt: CoordRuntime): void {
    let guard = 0;
    while ((body.debugState().transition || body.snapshot().formless) && guard++ < 400) step(body, rt, 16);
    expect(guard).toBeLessThan(400);
}

function beginEmotionTransition(body: BodyRuntime, rt: CoordRuntime): void {
    expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
    settleSpirit(body, rt);
    expect(body.snapshot().emotionSpirit).toBe("joy");
    expect(body.requestEmotionSpirit("calm", { priority: 0 })).toBe(true);
    expect(body.debugState().transition).not.toBeNull();
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("F1 静态提线核对：inspectHold 只在请求真正立即执行时释放", () => {
    it("被拒绝、无效目标、自动拒绝与同神 no-op 都不释放 inspectHold", () => {
        const { body } = staticHoldBody();
        expect(body.requestSpirit("no_such_spirit", { priority: 0 })).toBe(false);
        expect(body.snapshot().inspectHold).toBe(true);
        expect(body.requestEmotionSpirit("no_such_emotion", { priority: 0 })).toBe(false);
        expect(body.snapshot().inspectHold).toBe(true);
        expect(body.enterLibraryAction("no_such_action", { priority: 0 })).toBe(false);
        expect(body.snapshot().inspectHold).toBe(true);
        expect(body.enterForm("no_such_form", { priority: 0 })).toBe(false);
        expect(body.snapshot().inspectHold).toBe(true);
        // 自动请求被静态核对所设基底优先级（0）拒绝：不得先释放核对。
        expect(body.requestEmotionSpirit("joy", { priority: 2, source: "auto" })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "priority", source: "auto" });
        expect(body.snapshot().inspectHold).toBe(true);
        expect(body.requestSpirit("playful", { priority: 2, source: "auto" })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "priority", source: "auto" });
        expect(body.snapshot().inspectHold).toBe(true);
        // 当前情绪神已是 disgust：同神请求 no-op，不算执行。
        expect(body.requestEmotionSpirit("disgust", { priority: 0 })).toBe(true);
        expect(body.snapshot().inspectHold).toBe(true);
        expect(body.snapshot().form).toBeNull();
    });

    it("手动请求通过门禁并真正开始换神/换风格时释放 inspectHold", () => {
        const emotion = staticHoldBody();
        expect(emotion.body.requestEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(emotion.body.snapshot().inspectHold).toBe(false);
        expect(emotion.body.debugState().transition ?? emotion.body.snapshot().formless).toBeTruthy();

        const spirit = staticHoldBody();
        expect(spirit.body.requestSpirit("playful", { priority: 0 })).toBe(true);
        expect(spirit.body.snapshot().inspectHold).toBe(false);
        expect(spirit.body.snapshot().formless).toBe(true);
    });
});

describe("F2 桥接不再拦截换神过渡中的非换神指令", () => {
    type BridgeStage = Parameters<typeof applyBodyCommand>[0];
    function stageOf(body: BodyRuntime): BridgeStage {
        return { body: () => body, setDynamicsProfile: () => undefined } as unknown as BridgeStage;
    }

    it("手动动作在换神过渡中经桥接入队并返回 ok，不提前启动", () => {
        const { body, rt } = makeBody();
        beginEmotionTransition(body, rt);
        const stage = stageOf(body);
        const r = applyBodyCommand(stage, { kind: "action", id: "yawn", priority: 0 });
        expect(r).toEqual({ ok: true });
        expect(body.debugState().transition).not.toBeNull();
        expect(body.snapshot().libraryForm ?? null).toBeNull();
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "yawn", priority: 0, source: "manual" }),
        ]);
        expect(body.debugState().lastReject).toBeNull();
    });

    it("debug allowPreempt 动作在换神过渡中抢占过渡并立即启动", () => {
        const { body, rt } = makeBody();
        beginEmotionTransition(body, rt);
        const stage = stageOf(body);
        const r = applyBodyCommand(stage, {
            kind: "action", id: "small_nod", priority: 0, source: "debug", allowPreempt: true,
        });
        expect(r.ok).toBe(true);
        expect(r.event?.id).toContain("small_nod");
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod", kind: "action" });
        expect(body.debugState().transition).toBeNull();
        expect(body.snapshot().formless).toBe(false);
        expect(body.debugState().pendingQueue).toEqual([]);
    });

    it("过渡中的说话与表情指令不再被 body_busy_transition 拦截", () => {
        const { body, rt } = makeBody();
        beginEmotionTransition(body, rt);
        const stage = stageOf(body);
        expect(applyBodyCommand(stage, { kind: "speech", id: "on", priority: 0 })).toEqual({ ok: true });
        expect(body.snapshot().speechSource).toBe("preview");
        expect(body.snapshot().mouthOwner).toBe("preview");
        const faceId = body.catalog.faces[0].id;
        expect(applyBodyCommand(stage, { kind: "face", id: faceId, priority: 0 })).toEqual({ ok: true });
        expect(body.snapshot().face).toBe(faceId);
        // 过渡本身未被破坏。
        expect(body.debugState().transition).not.toBeNull();
        expect(body.debugState().lastReject).toBeNull();
    });

    it("自动请求在更强/手动在途过渡中被拒 transition_in_progress 且不入队（runtime 层；桥不映射 auto 来源）", () => {
        const { body, rt } = makeBody();
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.requestEmotionSpirit("calm", { priority: 0, source: "manual" })).toBe(true);
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "calm" });

        // 自动情绪神请求 p2 > 在途 p0：拒绝且不覆盖、不入队。
        expect(body.requestEmotionSpirit("love", { priority: 2, source: "auto" })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({
            code: "transition_in_progress",
            priority: 2,
            source: "auto",
        });
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "calm" });
        expect(body.debugState().pendingQueue).toEqual([]);

        // 自动风格神请求 p2 同样被拒。
        expect(body.requestSpirit("playful", { priority: 2, source: "auto" })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({
            code: "transition_in_progress",
            priority: 2,
            source: "auto",
        });
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "calm" });
        expect(body.debugState().pendingQueue).toEqual([]);

        // 自动请求 priority <= 在途优先级时允许重定向（在途变强），不会抢占手动/更强目标。
        expect(body.requestEmotionSpirit("love", { priority: 0, source: "auto" })).toBe(true);
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "love" });
        expect(body.requestEmotionSpirit("pride", { priority: 3, source: "auto" })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "transition_in_progress", priority: 3, source: "auto" });
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "love" });
        rt.tick(0);
    });
});

describe("F3 低态出队不静默丢弃剩余队列", () => {
    it("低态接管时逐项记录 superseded 并清空待执行队列", () => {
        const { body, rt } = makeBody();
        body.setAutoSpirit(true);
        for (let i = 0; i < 120; i += 1) step(body, rt, 50);
        expect(body.snapshot().emotionSpirit).toBe("calm");
        expect(body.enterLibraryAction("small_nod", { ...DEBUG_ACTION_OPTIONS })).toBe(true);
        body.setEmotions(allAt(4900));
        expect(body.enterLibraryAction("bounce", { priority: 3, ignorePolicy: true })).toBe(true);
        expect(body.requestEmotionSpirit("joy", { priority: 3 })).toBe(true);
        expect(body.debugState().pendingQueue.map((q) => `${q.kind}:${q.id ?? ""}#${q.priority}`)).toEqual([
            "low:#2",
            "action:bounce#3",
            "emotion:joy#3",
        ]);
        const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => undefined);
        let guard = 0;
        while (!body.snapshot().lowState && guard++ < 600) step(body, rt, 16);
        expect(body.snapshot().lowState).toBe(true);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.debugState().pendingQueue).toEqual([]);
        const superseded = debugSpy.mock.calls
            .filter((call) => call[0] === "[body] reject")
            .map((call) => call[1] as Record<string, unknown>)
            .filter((entry) => entry.code === "superseded");
        expect(superseded.map((entry) => entry.id)).toEqual(["bounce", "joy"]);
        expect(superseded.map((entry) => [entry.priority, entry.source])).toEqual([[3, "manual"], [3, "manual"]]);
        expect(body.debugState().lastReject).toMatchObject({ code: "superseded", priority: 3, source: "manual" });
    });
});

describe("F4 低态经多次动作后仍恢复低态", () => {
    it("低态 → 动作 A → 队列动作 B：A 结束启动 B，B 结束后回到低态", () => {
        const { body, rt } = makeBody();
        body.setAutoSpirit(true);
        body.setEmotions(allAt(4900));
        for (let i = 0; i < 120; i += 1) step(body, rt, 50);
        expect(body.snapshot().lowState).toBe(true);
        expect(body.enterLibraryAction("small_nod", { ...DEBUG_ACTION_OPTIONS })).toBe(true);
        expect(body.snapshot().lowState).toBe(false);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod" });
        expect(body.enterLibraryAction("bounce", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "bounce", priority: 0, source: "manual" }),
        ]);
        let guard = 0;
        while (!body.snapshot().lowState && guard++ < 600) step(body, rt, 16);
        expect(guard).toBeLessThan(600);
        expect(body.snapshot().lowState).toBe(true);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(body.snapshot().spirit).toBe("neutral");
        expect(body.snapshot().emotionSpirit ?? null).toBeNull();
        expect(body.lastShapeStart()).toMatchObject({ kind: "action", id: "bounce" });
    });

    it("低态 → 动作 A → 队列 B → debug 抢占为 C：C 结束后执行 B，链尾仍回到低态", () => {
        const { body, rt } = makeBody();
        body.setAutoSpirit(true);
        body.setEmotions(allAt(4900));
        for (let i = 0; i < 120; i += 1) step(body, rt, 50);
        expect(body.snapshot().lowState).toBe(true);
        expect(body.enterLibraryAction("small_nod", { ...DEBUG_ACTION_OPTIONS })).toBe(true);
        expect(body.enterLibraryAction("bounce", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.enterLibraryAction("yawn", { ...DEBUG_ACTION_OPTIONS })).toBe(true);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "yawn" });
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "bounce", priority: 0, source: "manual" }),
        ]);
        let guard = 0;
        while (!body.snapshot().lowState && guard++ < 800) step(body, rt, 16);
        expect(guard).toBeLessThan(800);
        expect(body.snapshot().lowState).toBe(true);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(body.lastShapeStart()).toMatchObject({ kind: "action", id: "bounce" });
    });

    it("低态 → 动作 A → 队列中的情绪神 joy：基底意图真正执行后不恢复低态", () => {
        const { body, rt } = makeBody();
        body.setAutoSpirit(true);
        body.setEmotions(allAt(4900));
        for (let i = 0; i < 120; i += 1) step(body, rt, 50);
        expect(body.snapshot().lowState).toBe(true);
        expect(body.enterLibraryAction("small_nod", { ...DEBUG_ACTION_OPTIONS })).toBe(true);
        expect(body.requestEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "emotion", id: "joy", priority: 0, source: "manual" }),
        ]);
        let guard = 0;
        while ((body.debugState().pendingQueue.length > 0 || body.debugState().transition || body.snapshot().formless) && guard++ < 800) {
            step(body, rt, 16);
        }
        expect(guard).toBeLessThan(800);
        expect(body.snapshot().lowState).toBe(false);
        expect(body.snapshot().emotionSpirit).toBe("joy");
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(body.lastShapeStart()).toMatchObject({ kind: "action", id: "small_nod" });
    });
});

describe("F5 动作可用性按逻辑神判定，说话仍按视觉覆盖神编译", () => {
    it("pride 的 laugh_big（visualSpirit=joy）覆盖期间：动作策略按 pride，说话键仍按 joy", () => {
        const { body, rt } = makeBody();
        expect(body.setEmotionSpirit("pride", { priority: 0 })).toBe(true);
        expect(body.enterLibraryAction("laugh_big", { ...DEBUG_ACTION_OPTIONS })).toBe(true);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "laugh_big" });
        expect(body.snapshot().emotionSpirit).toBe("pride");
        expect(body.debugState().visualEmotionSpirit).toBe("joy");

        // 动作清单按逻辑神 pride：chin_raise 允许，flinch（仅 joy 允许）不允许。
        const actions = body.libraryActionList();
        expect(actions.find((a) => a.id === "chin_raise")?.allowed).toBe(true);
        expect(actions.find((a) => a.id === "flinch")?.allowed).toBe(false);

        // chin_raise 正常入队，不被误判为策略不允许。
        expect(body.enterLibraryAction("chin_raise", { priority: 0 })).toBe(true);
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "chin_raise", priority: 0, source: "manual" }),
        ]);
        // flinch 在 pride 下不允许：立即拒绝，不误入队后再失败。
        expect(body.enterLibraryAction("flinch", { priority: 0 })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "library_unavailable" });
        expect(body.debugState().pendingQueue.map((q) => q.id)).toEqual(["chin_raise"]);

        // 说话叠加仍使用视觉覆盖神 joy 编译。
        expect(body.setSpeechActive(true)).toBe(true);
        expect(body.debugState().speechCompileKey).toBe("speech|anime|joy");
        expect(body.snapshot().speechSource).toBe("preview");

        let guard = 0;
        while (body.snapshot().libraryForm?.templateId === "laugh_big" && guard++ < 800) step(body, rt, 16);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "chin_raise" });
        // 覆盖随 laugh_big 结束清除：说话叠加重编译回逻辑神 pride，预览槽保持开启。
        expect(body.debugState().visualEmotionSpirit).toBe("pride");
        expect(body.debugState().speechCompileKey).toBe("speech|anime|pride");
        expect(body.snapshot().speechSlots).toEqual({ tts: false, preview: true });
        expect(body.snapshot().speechSource).toBe("preview");
        expect(body.debugState().lastReject).toBeNull();
        expect(body.setSpeechActive(false)).toBe(true);
        guard = 0;
        while (body.snapshot().libraryForm !== null && guard++ < 1200) step(body, rt, 16);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().emotionSpirit).toBe("pride");
        expect(body.debugState().visualEmotionSpirit).toBe("pride");
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(body.lastShapeStart()).toMatchObject({ kind: "action", id: "chin_raise" });
    });
});

describe("F7 独显中动作请求优先报 solo", () => {
    it("独显中不存在或策略不允许的动作都返回 false 并记录 solo，而非 library_unavailable", () => {
        const { body } = makeBody();
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.setSoloLayer("posture")).toBe(true);
        expect(body.enterLibraryAction("no_such_action", { priority: 0 })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "solo" });
        // chin_raise 在 joy 下策略不允许；独显仍应先报 solo。
        expect(body.enterLibraryAction("chin_raise", { priority: 0 })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "solo" });
        expect(body.enterLibraryAction("chin_raise", { ...DEBUG_ACTION_OPTIONS })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "solo" });
        expect(body.snapshot().soloLayer).toBe("posture");
        expect(body.snapshot().libraryForm).toBeNull();
    });
});

describe("F6/F8 调试面板：独立说话预览槽与旧风格神直接强切", () => {
    it("F6 快照暴露独立 tts/preview 槽；TTS 活跃时仍可只开关预览槽，嘴型随 TTS 优先", () => {
        const { body } = makeBody();
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.snapshot().speechSlots).toEqual({ tts: false, preview: false });
        expect(body.setSpeechActive(true)).toBe(true);
        expect(body.snapshot().speechSlots).toEqual({ tts: false, preview: true });
        expect(body.snapshot().speechSource).toBe("preview");
        const preview = speechPreviewButtonState(body.snapshot());
        expect(preview).toMatchObject({ previewing: true, nextActive: false });
        expect(preview.label).toContain("停止预览说话");

        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(body.snapshot().speechSlots).toEqual({ tts: true, preview: true });
        expect(body.snapshot().speechSource).toBe("tts");
        expect(body.snapshot().mouthOwner).toBe("tts");
        const both = speechPreviewButtonState(body.snapshot());
        // TTS 活跃时预览槽仍开：再点按钮应只关预览槽。
        expect(both).toMatchObject({ previewing: true, nextActive: false });
        expect(both.note).toContain("TTS");
        expect(body.setSpeechActive(both.nextActive)).toBe(true);
        expect(body.snapshot().speechSlots).toEqual({ tts: true, preview: false });
        expect(body.snapshot().speechSource).toBe("tts");
        expect(body.snapshot().mouthOwner).toBe("tts");

        const ttsOnly = speechPreviewButtonState(body.snapshot());
        // TTS 活跃且预览关：按钮仍显示可开启预览，不被 TTS 掩盖。
        expect(ttsOnly).toMatchObject({ previewing: false, nextActive: true });
        expect(ttsOnly.label).toContain("预览说话");
        expect(body.setSpeechActive(ttsOnly.nextActive)).toBe(true);
        expect(body.snapshot().speechSlots).toEqual({ tts: true, preview: true });
        expect(body.snapshot().speechSource).toBe("tts");

        expect(body.setSpeechAudio(fakeAnalyser(0.4), false)).toBe(true);
        expect(body.snapshot().speechSlots).toEqual({ tts: false, preview: true });
        expect(body.snapshot().speechSource).toBe("preview");
        expect(body.snapshot().mouthOwner).toBe("preview");
        expect(body.setSpeechActive(false)).toBe(true);
        expect(body.snapshot().speechSlots).toEqual({ tts: false, preview: false });
        expect(body.snapshot().speechSource).toBe("none");
        expect(body.snapshot().mouthOwner).not.toBe("preview");
    });

    it("F8 旧风格库按钮始终直接强切：清前景、落座目标风格、清队列并清脸", () => {
        const { body } = makeBody();
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.setFace("soft_smile")).toBe(true);
        expect(body.enterLibraryAction("small_nod", { ...DEBUG_ACTION_OPTIONS })).toBe(true);
        expect(body.requestEmotionSpirit("calm", { priority: 0 })).toBe(true);
        expect(body.debugState().pendingQueue.length).toBe(1);
        expect(applyDebugLegacySpirit(body, "arrogant")).toBe(true);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().emotionSpirit ?? null).toBeNull();
        expect(body.snapshot().spirit).toBe("arrogant");
        expect(body.snapshot().face).toBeNull();
        expect(body.snapshot().formless).toBe(false);
        expect(body.debugState().pendingQueue).toEqual([]);
    });
});

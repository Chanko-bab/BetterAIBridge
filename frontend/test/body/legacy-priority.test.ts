import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime, bodyCatalog } from "../../src/emotion-visual/body";
import type { BodyCatalog } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";

function fakeHost(): { host: RuntimeHost; values: Map<string, number> } {
    const values = new Map<string, number>();
    return {
        values,
        host: { hasParam: () => true, writeParam: (id, value) => { values.set(id, value); } },
    };
}

function allAt(v: number) {
    const values = createDebugEmotionValues();
    for (const key of Object.keys(values) as (keyof typeof values)[]) values[key] = v;
    return values;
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
            exit: {
                to: { kind: "spirit", id: "arrogant" },
                how: { type: "curve", durationMs: 100 },
                path: { "HeadLine.y": [{ atMs: 0, value: 0.2 }, { atMs: 100, value: -0.6 }] },
            },
        },
        {
            id: "loop3", label: "循环三段", mode: "offset",
            enter: { from: { kind: "formless" }, how: { type: "cut" } },
            stay: {
                path: { "HeadLine.x": [{ atMs: 0, value: 0.1 }, { atMs: 100, value: 0.3 }] },
                durationMs: 100,
                loop: true,
            },
            exit: { to: { kind: "formless" }, how: { type: "spring", durationMs: 50 } },
        },
        {
            id: "enter3", label: "无形进入形", mode: "offset",
            enter: { from: { kind: "formless" }, how: { type: "cut" } },
            stay: {
                path: { "HeadLine.x": [{ atMs: 0, value: 0.2 }, { atMs: 100, value: 0.2 }] },
                durationMs: 100,
                loop: false,
            },
            exit: { to: { kind: "spirit", id: "arrogant" }, how: { type: "spring", durationMs: 50 } },
        },
        {
            id: "leave3", label: "离开到无形", mode: "offset",
            enter: { from: { kind: "spirit", id: "playful" }, how: { type: "cut" } },
            stay: {
                path: { "HeadLine.y": [{ atMs: 0, value: 0.1 }, { atMs: 100, value: 0.2 }] },
                durationMs: 100,
                loop: false,
            },
            exit: {
                to: { kind: "formless" },
                how: { type: "curve", durationMs: 50 },
                path: { "HeadLine.y": [{ atMs: 0, value: 0.2 }, { atMs: 50, value: 0 }] },
            },
        },
    ],
};

function setup(options: { formlessMs?: number } = {}): { body: BodyRuntime; rt: CoordRuntime } {
    const { host } = fakeHost();
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    // dynamicForms:false 让初始不挂动态形：legacy 三相位/无形路径与 form-three-phase 夹具保持同一可判定时序。
    const body = new BodyRuntime(rt, {
        catalog,
        initialSpirit: "playful",
        initialSpiritPriority: 0,
        profile: "anime",
        dynamicForms: false,
        rng: () => 0.5,
        ...options,
    });
    return { body, rt };
}

function step(body: BodyRuntime, rt: CoordRuntime, ms: number): void {
    body.tick(ms);
    rt.tick(0);
}

describe("legacy 三相位、alias 与过渡优先级", () => {
    it("动作期间手动换神只入队不提前收形；动作 exit 后才换神", () => {
        const { body, rt } = setup();
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.requestEmotionSpirit("calm", { priority: 0 })).toBe(true);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod" });
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "emotion", id: "calm", priority: 0, source: "manual" }),
        ]);
        let guard = 0;
        while (body.snapshot().libraryForm?.templateId === "small_nod" && guard++ < 600) step(body, rt, 16);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().emotionSpirit).not.toBe("calm"); // 动作刚结束，尚未落定换神
        for (let i = 0; i < 160; i += 1) step(body, rt, 50);
        expect(body.snapshot().emotionSpirit).toBe("calm");
        expect(body.snapshot().formless).toBe(false);
        expect(body.debugState().pendingQueue).toEqual([]);
    });

    it("legacy 三相位形期间换神/情绪入队并触发优雅 exit；旧形 exit 完成后才处理队列", () => {
        const { body, rt } = setup({ formlessMs: 220 });
        expect(body.enterForm("wave3", { priority: 0 })).toBe(true);
        expect(body.snapshot().formPhase).toBe("enter");
        step(body, rt, 50);
        expect(body.snapshot().formPhase).toBe("enter");
        step(body, rt, 50);
        expect(body.snapshot().formPhase).toBe("stay");
        step(body, rt, 50);
        expect(body.snapshot().formPhase).toBe("stay");
        expect(body.requestEmotionSpirit("calm", { priority: 0 })).toBe(true);
        expect(body.snapshot().formPhase).toBe("exit");
        expect(body.snapshot().form).toBe("wave3");
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "emotion", id: "calm", priority: 0, source: "manual" }),
        ]);
        // 优雅 exit：不立即收形，队列在 exit 期间保持
        step(body, rt, 50);
        expect(body.snapshot().form).toBe("wave3");
        expect(body.snapshot().formPhase).toBe("exit");
        expect(body.debugState().pendingQueue).toHaveLength(1);
        step(body, rt, 50);
        expect(body.snapshot().form).not.toBe("wave3");
        expect(body.debugState().pendingQueue).toEqual([]);
        for (let i = 0; i < 160; i += 1) step(body, rt, 50);
        expect(body.snapshot().emotionSpirit).toBe("calm");
        expect(body.snapshot().formless).toBe(false);
    });

    it("动作期间 enterForm(legacy 三相位 id) 入队，不硬切、不丢；A 结束后按队列入场", () => {
        const { body, rt } = setup();
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.enterForm("wave3", { priority: 0 })).toBe(true);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod" });
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "legacyForm", id: "wave3", priority: 0, source: "manual" }),
        ]);
        let guard = 0;
        while (body.snapshot().libraryForm?.templateId === "small_nod" && guard++ < 600) step(body, rt, 16);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().form).toBe("wave3");
        expect(body.snapshot().formPhase).toBe("enter");
        expect(body.debugState().pendingQueue).toEqual([]);
    });

    it("enterForm alias：action→enterLibraryAction 排队；emotion→requestEmotionSpirit 排队；alias 空态直接可用", () => {
        // 空态直接：natural_flow → calm（emotion alias）
        {
            const { body, rt } = setup();
            expect(body.enterForm("natural_flow", { priority: 0 })).toBe(true);
            for (let i = 0; i < 120; i += 1) step(body, rt, 50);
            expect(body.snapshot().emotionSpirit).toBe("calm");
            expect(body.snapshot().formless).toBe(false);
        }
        // 繁忙（动作中）：两个 alias 都只入队
        const { body, rt } = setup();
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.enterForm("natural_flow", { priority: 0 })).toBe(true);
        expect(body.enterForm("look_away", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod" });
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "emotion", id: "calm", priority: 0, source: "manual" }),
            expect.objectContaining({ kind: "action", id: "glance_left", priority: 0, source: "manual", ignorePolicy: true }),
        ]);
        let guard = 0;
        while (body.snapshot().libraryForm?.templateId === "small_nod" && guard++ < 600) step(body, rt, 16);
        expect(body.snapshot().libraryForm).toBeNull();
        let guard2 = 0;
        while (body.snapshot().libraryForm?.templateId !== "glance_left" && guard2++ < 240) step(body, rt, 50);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "glance_left" });
        expect(body.debugState().pendingQueue).toEqual([]);
    });

    it("formless 在途：手动换神重定向 pendingSwitch，自动 p2 不覆盖手动 p0（transition_in_progress）；最终落定手动目标", () => {
        const { body, rt } = setup({ formlessMs: 220 });
        expect(body.requestSpirit("arrogant", { priority: 0 })).toBe(true);
        expect(body.snapshot().formless).toBe(true);
        expect(body.snapshot().switchTo).toBe("arrogant");
        expect(body.debugState().pendingSwitch).toMatchObject({ targetSpiritId: "arrogant", targetStyleId: "arrogant", priority: 0 });
        step(body, rt, 50);
        expect(body.requestSpirit("neutral", { priority: 0 })).toBe(true);
        expect(body.snapshot().formless).toBe(true);
        expect(body.snapshot().switchTo).toBe("neutral");
        expect(body.debugState().pendingSwitch).toMatchObject({ targetSpiritId: "neutral", targetStyleId: "neutral", priority: 0 });
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(body.requestEmotionSpirit("love", { priority: 2, source: "auto" })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "transition_in_progress" });
        expect(body.snapshot().formless).toBe(true);
        expect(body.debugState().pendingSwitch).toMatchObject({ targetSpiritId: "neutral", priority: 0 });
        // 手动重定向不重置无形计时：50 + 160 = 210 仍在无形，再 10ms 结束
        step(body, rt, 160);
        expect(body.snapshot().formless).toBe(true);
        step(body, rt, 10);
        expect(body.snapshot().spirit).toBe("neutral");
        expect(body.snapshot().formless).toBe(false);
        expect(body.debugState().spiritPriority).toBe(0);
    });

    it("过渡在途：手动可重定向目标；自动 p2 不覆盖手动 p0；debug+allowPreempt 可立即结束过渡开始新目标", () => {
        const { body, rt } = setup({ formlessMs: 220 });
        expect(body.requestEmotionSpirit("calm", { priority: 0 })).toBe(true);
        expect(body.debugState().transition).not.toBeNull();
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "calm" });
        // 手动重定向：最后一次手动生效
        expect(body.requestEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "love" });
        // 自动 p2 弱于在途手动 p0：拒绝 transition_in_progress，不覆盖
        expect(body.requestEmotionSpirit("pride", { priority: 2, source: "auto" })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "transition_in_progress" });
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "love" });
        expect(body.debugState().pendingQueue).toEqual([]);
        // debug + allowPreempt：立即结束过渡并开始新目标
        expect(body.requestEmotionSpirit("joy", { priority: 0, source: "debug", allowPreempt: true })).toBe(true);
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "joy" });
        expect(body.debugState().lastReject).toBeNull();
        for (let i = 0; i < 120; i += 1) step(body, rt, 50);
        expect(body.snapshot().emotionSpirit).toBe("joy");
        expect(body.snapshot().formless).toBe(false);
    });

    it("待切换队列不被覆盖：动作入队不写 pendingSwitch；formless 期间 pendingSwitch 保持，队列里的动作等过渡结束再泵送", () => {
        const { body, rt } = setup({ formlessMs: 220 });
        expect(body.requestSpirit("arrogant", { priority: 0 })).toBe(true);
        const pendingBefore = body.debugState().pendingSwitch;
        expect(pendingBefore).toMatchObject({ targetSpiritId: "arrogant", priority: 0 });
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.debugState().pendingSwitch).toEqual(pendingBefore);
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "small_nod", priority: 0, source: "manual" }),
        ]);
        expect(body.snapshot().formless).toBe(true);
        step(body, rt, 100);
        expect(body.debugState().pendingSwitch).toEqual(pendingBefore);
        expect(body.debugState().pendingQueue).toEqual([expect.objectContaining({ kind: "action", id: "small_nod" })]);
        step(body, rt, 130);
        expect(body.snapshot().formless).toBe(false);
        expect(body.snapshot().spirit).toBe("arrogant");
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod" });
    });

    it("低态：library 动作期间自动低态入队不立刻切低态；动作结束后进低态；手动 setEmotionSpirit 立即退低态并清队列", () => {
        const { body, rt } = setup();
        body.setAutoSpirit(true); // priority=2；默认 5000 → calm
        for (let i = 0; i < 120; i += 1) step(body, rt, 50);
        expect(body.snapshot().emotionSpirit).toBe("calm");
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        body.setEmotions(allAt(4900)); // < 5000 → 低态
        expect(body.snapshot().lowState).toBe(false);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod" });
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "low", priority: 2, source: "auto" }),
        ]);
        let guard = 0;
        while (body.snapshot().libraryForm?.templateId === "small_nod" && guard++ < 600) step(body, rt, 16);
        expect(body.snapshot().libraryForm).toBeNull();
        for (let i = 0; i < 20; i += 1) step(body, rt, 50);
        expect(body.snapshot().lowState).toBe(true);
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.snapshot().lowState).toBe(false);
        expect(body.snapshot().emotionSpirit).toBe("joy");
        expect(body.debugState().pendingQueue).toEqual([]);
    });
});

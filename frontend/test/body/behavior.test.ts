import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime, bodyCatalog } from "../../src/emotion-visual/body";
import {
    computeBehaviorProfile,
    resolveEmotionSpirit,
    resolveNaturalSpirit,
    resolveStreamerSpirit,
    rollLowerSpirit,
    EmotionSelector,
} from "../../src/emotion-visual/body/forms/behavior";
import { IdleLayer } from "../../src/emotion-visual/body/forms/idle-layer";
import { CaseRuntime } from "../../src/emotion-visual/body/forms/case-runtime";
import { resolveCase } from "../../src/emotion-visual/body/forms/case-plan";
import { createDebugEmotionValues, type DebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";

function values(overrides: Partial<DebugEmotionValues> = {}): DebugEmotionValues {
    return { ...createDebugEmotionValues(), ...overrides };
}

function allAt(value: number): DebugEmotionValues {
    const base = createDebugEmotionValues();
    for (const key of Object.keys(base) as (keyof DebugEmotionValues)[]) base[key] = value;
    return base;
}

function fakeHost(): { host: RuntimeHost; values: Map<string, number> } {
    const written = new Map<string, number>();
    return {
        values: written,
        host: { hasParam: () => true, writeParam: (id, value) => { written.set(id, value); } },
    };
}

function createRuntime(catalog = bodyCatalog, options: ConstructorParameters<typeof BodyRuntime>[1] = {}): {
    body: BodyRuntime;
    rt: CoordRuntime;
} {
    const { host } = fakeHost();
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, { catalog, initialSpirit: "neutral", profile: "anime", ...options });
    return { body, rt };
}

describe("情绪行为潜变量", () => {
    it("自然档按 5000/7000 阈值严格选神，没有滞回", () => {
        expect(resolveNaturalSpirit(values({ joy: 6999 }), null)).toMatchObject({ kind: "calm", spiritId: "calm" });
        expect(resolveNaturalSpirit(values({ joy: 7000 }), null)).toMatchObject({ kind: "emotion", spiritId: "joy" });
        expect(resolveNaturalSpirit(values({ joy: 5000 }), null)).toMatchObject({ kind: "calm", spiritId: "calm" });
        expect(resolveNaturalSpirit(allAt(4999), null)).toMatchObject({ kind: "low", spiritId: null });
        // 平票保留当前情绪；没有当前时按固定键顺序。
        expect(resolveNaturalSpirit(values({ joy: 7200, love: 7200 }), "love").spiritId).toBe("love");
        expect(resolveNaturalSpirit(values({ joy: 7200, love: 7200 }), null).spiritId).toBe("joy");
        expect(resolveNaturalSpirit(values({ joy: 7500 }), null).spiritId).toBe("joy");
    });

    it("主播档按 applied 正跃迁选神，无正跃迁不选 calm，全低才低态", () => {
        expect(resolveStreamerSpirit(values({ love: 5200 }), { love: 3 }, null)).toMatchObject({ spiritId: "love", kind: "emotion" });
        expect(resolveStreamerSpirit(values({ joy: 6500, love: 6000 }), null, null)).toMatchObject({ spiritId: "joy", kind: "emotion" });
        expect(resolveStreamerSpirit(allAt(4900), null, null)).toMatchObject({ kind: "low", spiritId: null });
        // 正跃迁优先级高于“当前值最大”；平票保留当前情绪。
        expect(resolveStreamerSpirit(values({ joy: 9000, love: 5500 }), { love: 2 }, null).spiritId).toBe("love");
        expect(resolveStreamerSpirit(values({ joy: 9000, love: 9000 }), { joy: 2, love: 2 }, "love").spiritId).toBe("love");
    });

    it("下位抽签按 70/15/15 选类，缺失类按剩余权重归一", () => {
        const stacks = [
            { id: "s1", emotionId: "joy", postureId: "p1", expressionId: "e1" },
            { id: "s2", emotionId: "joy", postureId: "p2", expressionId: "e1" },
            { id: "s3", emotionId: "joy", postureId: "p1", expressionId: "e2" },
            { id: "s4", emotionId: "joy", postureId: "p2", expressionId: "e2" },
        ];
        const lowers = [
            { id: "p1", emotionId: "joy", technicalDimension: "posture" },
            { id: "p2", emotionId: "joy", technicalDimension: "posture" },
            { id: "e1", emotionId: "joy", technicalDimension: "expression" },
            { id: "e2", emotionId: "joy", technicalDimension: "expression" },
        ];
        const seq = (values: number[]) => { let i = 0; return () => values[i++] ?? 0; };
        expect(rollLowerSpirit("joy", stacks, lowers, {}, seq([0.0, 0.0]))).toEqual({
            kind: "stack", stackId: "s1", postureId: "p1", expressionId: "e1",
        });
        expect(rollLowerSpirit("joy", stacks, lowers, {}, seq([0.70, 0.0]))).toMatchObject({
            kind: "posture", postureId: "p1", expressionId: "e1",
        });
        expect(rollLowerSpirit("joy", stacks, lowers, {}, seq([0.85, 0.0]))).toMatchObject({
            kind: "expression", postureId: "p1", expressionId: "e1",
        });
        // 无叠加神时只剩 15/15 → 归一为各 50%；0.25 落在姿态类。
        const normalized = rollLowerSpirit("joy", [], lowers, {}, seq([0.25, 0.0]))!;
        expect(normalized.kind).toBe("posture");
        expect(normalized.postureId).toBe("p1");
    });

    it("类内每轮排除上一次抽中的条目，跨类保留记忆", () => {
        const stacks = [
            { id: "s1", emotionId: "joy", postureId: "p1", expressionId: "e1" },
            { id: "s2", emotionId: "joy", postureId: "p2", expressionId: "e1" },
            { id: "s3", emotionId: "joy", postureId: "p1", expressionId: "e2" },
        ];
        const lowers = [
            { id: "p1", emotionId: "joy", technicalDimension: "posture" },
            { id: "p2", emotionId: "joy", technicalDimension: "posture" },
            { id: "e1", emotionId: "joy", technicalDimension: "expression" },
            { id: "e2", emotionId: "joy", technicalDimension: "expression" },
        ];
        const seq = (values: number[]) => { let i = 0; return () => values[i++] ?? 0; };
        const memory = {};

        const first = rollLowerSpirit("joy", stacks, lowers, {}, seq([0.0, 0.0]), memory)!;
        expect(first.stackId).toBe("s1");
        // 下一次叠加类排除 s1，只剩 s2/s3；0 取到 s2。
        const second = rollLowerSpirit("joy", stacks, lowers, {}, seq([0.0, 0.0]), memory)!;
        expect(second.stackId).toBe("s2");
        // 再下一次只排除刚抽中的 s2，所以 s1 可重新抽到。
        const third = rollLowerSpirit("joy", stacks, lowers, {}, seq([0.0, 0.0]), memory)!;
        expect(third.stackId).toBe("s1");

        // 插入一次姿态抽取不会清掉叠加类的记忆（记忆仍是 s1）。
        const posture = rollLowerSpirit("joy", stacks, lowers, {}, seq([0.75, 0.0]), memory)!;
        expect(posture).toMatchObject({ kind: "posture", postureId: "p1" });
        const again = rollLowerSpirit("joy", stacks, lowers, {}, seq([0.0, 0.0]), memory)!;
        expect(again.stackId).toBe("s2");
    });

    it("单候选类抽中后下一轮退出、再下一轮恢复；姿态和表情互不吞槽", () => {
        const stacks = [{ id: "s1", emotionId: "joy", postureId: "p1", expressionId: "e1" }];
        const lowers = [
            { id: "p1", emotionId: "joy", technicalDimension: "posture" },
            { id: "p2", emotionId: "joy", technicalDimension: "posture" },
            { id: "e1", emotionId: "joy", technicalDimension: "expression" },
            { id: "e2", emotionId: "joy", technicalDimension: "expression" },
        ];
        const seq = (values: number[]) => { let i = 0; return () => values[i++] ?? 0; };
        const memory = {};
        expect(rollLowerSpirit("joy", stacks, lowers, {}, seq([0.0, 0.0]), memory)).toMatchObject({
            kind: "stack", stackId: "s1",
        });
        // 下一轮叠加类耗尽，退出到姿态类（此时归一权重仅姿态/表情）。
        expect(rollLowerSpirit("joy", stacks, lowers, {}, seq([0.0, 0.0]), memory)).toMatchObject({
            kind: "posture", postureId: "p1", expressionId: "e1",
        });
        // 再下一轮叠加类恢复可选。
        expect(rollLowerSpirit("joy", stacks, lowers, {}, seq([0.0, 0.0]), memory)).toMatchObject({
            kind: "stack", stackId: "s1",
        });

        // 抽取某一类时，另一槽保持当前值；组合不存在时 stackId 为 null。
        const current = { postureId: "p2", expressionId: "e2" };
        const onlyPosture = rollLowerSpirit("joy", stacks, lowers, current, seq([0.75, 0.0]))!;
        expect(onlyPosture).toMatchObject({
            kind: "posture", postureId: "p1", expressionId: "e2", stackId: null,
        });
        const onlyExpression = rollLowerSpirit("joy", stacks, lowers, current, seq([0.85, 0.5]))!;
        expect(onlyExpression).toMatchObject({
            kind: "expression", postureId: "p2", expressionId: "e2", stackId: null,
        });
        const unmatched = rollLowerSpirit(
            "joy",
            [],
            lowers,
            current,
            seq([0.5, 1.0]),
        )!;
        expect(unmatched.kind).toBe("expression");
        expect(unmatched.expressionId).toBe("e2");
        expect(unmatched.stackId).toBeNull();
    });

    it("中点基线没有偏移，并给出连续幅度基线", () => {
        const p = computeBehaviorProfile(values());
        expect(p.energy).toBeCloseTo(0, 6);
        expect(p.tension).toBeCloseTo(0, 6);
        expect(p.warmth).toBeCloseTo(0, 6);
        expect(p.low).toBeCloseTo(0, 6);
        expect(p.dominance).toBeCloseTo(0, 6);
        expect(p.ampGain).toBeCloseTo(0.625, 6);
        expect(p.primaryValue).toBe(5000);
    });

    it("喜悦提高能量与亲近，恐惧提高紧张并降低主导感", () => {
        const joy = computeBehaviorProfile(values({ joy: 10000 }));
        expect(joy.energy).toBeGreaterThan(0);
        expect(joy.warmth).toBeGreaterThan(0);
        expect(joy.ampGain).toBeCloseTo(1, 6);
        const fear = computeBehaviorProfile(values({ fear: 10000 }));
        expect(fear.tension).toBeGreaterThan(0);
        expect(fear.dominance).toBeLessThan(0);
        expect(fear.idleAmp).toBeLessThan(joy.idleAmp + 0.6);
    });

    it("按推荐表选主神，并允许伴随情绪改选", () => {
        expect(resolveEmotionSpirit(bodyCatalog.spirits, values({ joy: 9000, love: 8500 }))?.spiritId).toBe("intimate");
        expect(resolveEmotionSpirit(bodyCatalog.spirits, values({ joy: 9000, pride: 8500 }))?.spiritId).toBe("confident");
        expect(resolveEmotionSpirit(bodyCatalog.spirits, values({ joy: 9000 }))?.spiritId).toBe("playful");
        expect(resolveEmotionSpirit(bodyCatalog.spirits, values({ fear: 9000, surprise: 8500 }))?.spiritId).toBe("alert");
        expect(resolveEmotionSpirit(bodyCatalog.spirits, values({ confusion: 9000, sadness: 8500 }))?.spiritId).toBe("blank");
        expect(resolveEmotionSpirit(bodyCatalog.spirits, values())).toBeNull();
    });

    it("领先阈值与保持窗口抑制来回切换", () => {
        const selector = new EmotionSelector();
        const joy = values({ joy: 9000 });
        expect(selector.update(joy, bodyCatalog.spirits, "neutral", 0)).toBeNull();
        expect(selector.update(joy, bodyCatalog.spirits, "neutral", 499)).toBeNull();
        expect(selector.update(joy, bodyCatalog.spirits, "neutral", 500)).toBe("playful");
        expect(selector.update(joy, bodyCatalog.spirits, "playful", 600)).toBeNull();

        const close = values({ joy: 5300, love: 5200 });
        expect(selector.update(close, bodyCatalog.spirits, "neutral", 1000)).toBeNull();
        expect(selector.update(close, bodyCatalog.spirits, "neutral", 2000)).toBeNull();

        const love = values({ joy: 8000, love: 9500 });
        expect(selector.update(love, bodyCatalog.spirits, "playful", 2500)).toBeNull();
        expect(selector.update(love, bodyCatalog.spirits, "playful", 3000)).toBe("intimate");
    });
});

describe("IdleLayer 微动与同神漂移", () => {
    it("微动持续变化且受 idleAmp 缩放", () => {
        const idle = new IdleLayer({ seed: 7, startMs: 999999 });
        const base = computeBehaviorProfile(values());
        const joy = computeBehaviorProfile(values({ joy: 10000 }));
        const a = idle.advance(400);
        const low = idle.micro(base, "confident");
        const high = idle.micro(joy, "confident");
        expect(Object.keys(low)).toEqual(expect.arrayContaining(["HeadLine.x", "HeadLine.y", "EyeLine.x", "EyeLine.y"]));
        for (const value of Object.values(low)) expect(Number.isFinite(value)).toBe(true);
        expect(Math.abs(high["HeadLine.x"])).toBeGreaterThan(Math.abs(low["HeadLine.x"]));
        const before = a["HeadLine.x"];
        idle.advance(700);
        expect(idle.micro(base, "confident")["HeadLine.x"]).not.toBe(before);
    });

    it("漂移只在相邻同神姿态中选，确定性种子可重放", () => {
        const spirit = bodyCatalog.spirits.find((g) => g.id === "confident")!;
        const profile = computeBehaviorProfile(values());
        const idle = new IdleLayer({ seed: 11, startMs: 1000, minIntervalMs: 1000, maxIntervalMs: 1000, transitionMs: 500, drift: true });
        expect(idle.maybeDrift(spirit, "pose_N_NE", profile)).toBeNull();
        idle.advance(1000);
        const first = idle.maybeDrift(spirit, "pose_N_NE", profile);
        expect(first).not.toBeNull();
        expect(first!.caseId).not.toBe("pose_N_NE");
        expect(spirit.cases!.some((c) => c.id === first!.caseId && c.dimension === "posture")).toBe(true);
        const again = new IdleLayer({ seed: 11, startMs: 1000, minIntervalMs: 1000, maxIntervalMs: 1000, transitionMs: 500, drift: true });
        again.advance(1000);
        expect(again.maybeDrift(spirit, "pose_N_NE", profile)).toEqual(first);
    });

    it("姿态间漂移默认关闭，只有显式开启才返回目标", () => {
        const spirit = bodyCatalog.spirits.find((g) => g.id === "confident")!;
        const profile = computeBehaviorProfile(values());
        const idle = new IdleLayer({ seed: 11, startMs: 0, minIntervalMs: 1000, maxIntervalMs: 1000, transitionMs: 500 });
        idle.advance(1000);
        expect(idle.maybeDrift(spirit, "pose_N_NE", profile)).toBeNull();
    });
});

describe("身体运行时接入", () => {
    it("CaseRuntime 接收 idle 偏移叠加，不污染过渡目标", () => {
        let written: Record<string, number> = {};
        const rt = new CaseRuntime({ readActualNorm: () => 0, write: (v) => { written = v; } });
        rt.setPlan({ "HeadLine.x": { value: 0.2, durationMs: 0 } });
        rt.apply({ "HeadLine.x": 0.05 });
        expect(written["HeadLine.x"]).toBeCloseTo(0.25, 6);
        expect(rt.values()["HeadLine.x"]).toBeCloseTo(0.2, 6);
    });

    it("设置情绪后使用统一情绪幅度，并可通过自动选神切换", () => {
        const { body } = createRuntime(bodyCatalog, { formlessMs: 100, dynamicForms: false });
        const baseline = createDebugEmotionValues();
        body.setEmotions(baseline);
        expect(body.snapshot().scale).toBeCloseTo(0.625 * 1.15, 5);
        body.setEmotions(values({ joy: 10000 }));
        expect(body.snapshot().scale).toBeCloseTo(1.15, 5);
        body.setAutoSpirit(true);
        expect(body.snapshot().spirit).toBe("formless");
        expect(body.snapshot().style).toBe("formless");
        expect(body.snapshot().switchTo).toBe("joy");
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "joy" });
        body.tick(500);
        expect(body.debugState().transition).toMatchObject({ elapsedMs: 500 });
        body.tick(1000);
        expect(body.snapshot().spirit).toBe("joy");
        expect(body.snapshot().style).toBe("playful");
        expect(body.debugState().transition).toBeNull();
    });

    it("下位神 case 头线目标随情绪 p 缩放，而不是绕过情绪固定满幅", () => {
        const { body } = createRuntime(bodyCatalog, { formlessMs: 100, dynamicForms: false });
        const confident = bodyCatalog.spirits.find((g) => g.id === "confident")!;
        const resolved = resolveCase(confident)!;
        const [key, target] = Object.entries(resolved.targets)
            .find(([key, value]) => key.startsWith("HeadLine.") && Math.abs(value) > 0.2)!;

        body.setEmotions(createDebugEmotionValues());
        body.setSpirit("confident", { priority: 0 });
        body.tick(300);
        const low = (body.debugState().caseState as { values: Record<string, number> }).values[key];
        expect(low).toBeCloseTo(0, 5);

        body.setEmotions(values({ joy: 10000 }));
        body.tick(300);
        const high = (body.debugState().caseState as { values: Record<string, number> }).values[key];
        expect(high).toBeCloseTo(target * 0.80, 5);
        expect(Math.abs(high)).toBeGreaterThan(Math.abs(low));
    });

    it("BodyRuntime 不再叠加 IdleLayer 微动与姿态漂移（交给动态层）", () => {
        const { body } = createRuntime(bodyCatalog, {
            initialSpirit: "confident",
            idle: { seed: 3, startMs: 1000, minIntervalMs: 1000, maxIntervalMs: 1000, transitionMs: 500, drift: true },
        });
        body.tick(1000);
        const during = body.snapshot();
        expect(during.spirit).toBe("confident");
        expect(during.drift).toBeUndefined();
        expect(body.debugState().idle).toBeNull();
    });

    it("情绪行为画像会同步到 CoordRuntime 的动力学 mods", () => {
        const joy = createRuntime(bodyCatalog);
        joy.body.setEmotions(values({ joy: 10000 }));
        const fear = createRuntime(bodyCatalog);
        fear.body.setEmotions(values({ fear: 10000 }));
        for (let i = 0; i < 30; i++) {
            joy.body.tick(16);
            joy.rt.tick(1 / 60);
            fear.body.tick(16);
            fear.rt.tick(1 / 60);
        }
        const a = joy.rt.debugDynamics()?.drivers;
        const b = fear.rt.debugDynamics()?.drivers;
        expect(a && b).toBeTruthy();
        expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
    });

    it("手动 setSpirit 进入覆盖，策略结果变化后才释放", () => {
        const { body } = createRuntime(bodyCatalog, { formlessMs: 50 });
        body.setEmotions(values({ joy: 9000 }));
        body.setAutoSpirit(true);
        // 新语义：set* 写 basePriority = clampPriority(priority ?? 0)。此处用显式 p2 表示
        // “手动覆盖只到 p2”，策略变化后的自动选神（auto p2）仍可接管；p0 手动直写会压住 auto p2。
        body.setSpirit("neutral", { priority: 2 });
        body.tick(2000);
        expect(body.snapshot().spirit).toBe("neutral");
        expect(body.debugState().autoSpirit).toBe(true);
        expect(body.debugState().manualOverride).toBe(true);
        expect(body.debugState().policyBaseline?.spiritId).toBe("joy");

        body.setEmotions(values({ joy: 5000 }));
        body.tick(1500);
        expect(body.snapshot().spirit).toBe("calm");
        expect(body.debugState().manualOverride).toBe(false);
    });

    it("默认动态形下自动选神通过换神过渡直接接管", () => {
        const { body } = createRuntime(bodyCatalog, { formlessMs: 100 });
        body.setEmotions(values({ joy: 10000 }));
        body.setAutoSpirit(true);
        expect(body.snapshot().formKind).toBeUndefined();
        expect(body.snapshot().switchTo).toBe("joy");
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "joy" });
        expect(body.snapshot().form).toBeNull();
        body.tick(600);
        expect(body.debugState().transition).not.toBeNull();
        body.tick(1000);
        expect(body.snapshot().spirit).toBe("joy");
        expect(body.snapshot().style).toBe("playful");
        expect(body.snapshot().form).toBe("bouncy_sway");
        expect(body.snapshot().formKind).toBe("dynamic");
        expect(body.debugState().transition).toBeNull();
    });

    it("低态进入后自动选神仍能以自动优先级接管回情绪神/平静神", () => {
        const { body } = createRuntime(bodyCatalog, { formlessMs: 100 });
        body.setEmotions(allAt(4900));
        body.setAutoSpirit(true);
        expect(body.debugState().lowState).toBe(true);
        expect(body.snapshot().spirit).toBe("neutral");

        body.setEmotions(values({ joy: 6999 }));
        body.tick(600);
        body.tick(1000);
        expect(body.snapshot().spirit).toBe("calm");
        expect(body.debugState().lowState).toBe(false);

        body.setEmotions(values({ joy: 7000 }));
        body.tick(600);
        body.tick(1000);
        expect(body.snapshot().spirit).toBe("joy");
        expect(body.snapshot().style).toBe("playful");
    });

    it("主播档启用后的初始无正变化轮按最大值选情绪神，不落到 calm", () => {
        const { body } = createRuntime(bodyCatalog, { formlessMs: 100 });
        body.setEmotions(values({ love: 6500 }));
        body.setProfile("streamer");
        body.setAutoSpirit(true);
        expect(body.snapshot().switchTo).toBe("love");
        body.tick(600);
        body.tick(1000);
        expect(body.snapshot().spirit).toBe("love");
        // 主播档固定 neutral 演员基座；love 只切换情绪/下位/动态/动作，不换演员基座。
        expect(body.snapshot().style).toBe("neutral");
        expect(body.snapshot().lowerSpirits?.some((id) => id.startsWith("love_"))).toBe(true);
    });

    it("主播档固定 neutral 演员基座：切神只换情绪层，切出主播档恢复该神的 baseStyle", () => {
        const { body } = createRuntime(bodyCatalog, { formlessMs: 100, profile: "anime" });
        body.setProfile("streamer");
        body.setEmotionSpirit("joy", { priority: 0 });
        expect(body.snapshot()).toMatchObject({ spirit: "joy", style: "neutral", emotionSpirit: "joy" });
        expect(body.snapshot().lowerSpirits?.some((id) => id.startsWith("joy_"))).toBe(true);
        // 主播档下切神：情绪神换、下位换，但演员基座仍是 neutral。
        body.setEmotionSpirit("love", { priority: 0 });
        expect(body.snapshot()).toMatchObject({ spirit: "love", style: "neutral", emotionSpirit: "love" });
        expect(body.snapshot().lowerSpirits?.some((id) => id.startsWith("love_"))).toBe(true);
        // 切出主播档：恢复普通档的神 baseStyle（love → intimate），不保留 neutral。
        body.setProfile("anime");
        expect(body.snapshot()).toMatchObject({ spirit: "love", style: "intimate", emotionSpirit: "love" });
    });

    it("主播档固定基座后，神仍由情绪突变（applied changes）切换", () => {
        const { body } = createRuntime(bodyCatalog, { formlessMs: 100, profile: "streamer" });
        body.setEmotions(values({ joy: 6500 }));
        body.setAutoSpirit(true);
        body.tick(600);
        body.tick(1000);
        expect(body.snapshot()).toMatchObject({ spirit: "joy", style: "neutral" });
        expect(body.setBrainEval(1, { love: 3 })).toBe(true);
        body.setEmotions(values({ joy: 6500, love: 7000 }));
        body.tick(600);
        body.tick(1000);
        expect(body.snapshot()).toMatchObject({ spirit: "love", style: "neutral", emotionSpirit: "love" });
        expect(body.snapshot().lowerSpirits?.some((id) => id.startsWith("love_"))).toBe(true);
    });

    it("调试手动选神后重新开启自动选神，可按当前情绪值切神", () => {
        const { body } = createRuntime(bodyCatalog, { formlessMs: 100, dynamicForms: false });
        body.setAutoSpirit(false);
        body.setEmotions(values({ joy: 10000 }));
        expect(body.setEmotionSpirit("calm", { priority: 0 })).toBe(true);
        body.setAutoSpirit(true);
        expect(body.snapshot().switchTo).toBe("joy");
        body.tick(600);
        body.tick(1000);
        expect(body.snapshot().spirit).toBe("joy");
    });

    it("自动已开启时调试手动选神后拖高情绪，自动选神仍能接管", () => {
        const { body } = createRuntime(bodyCatalog, { formlessMs: 100, dynamicForms: false });
        body.setEmotions(createDebugEmotionValues());
        body.setAutoSpirit(true);
        expect(body.setEmotionSpirit("calm", { priority: 0 })).toBe(true);
        body.setEmotions(values({ joy: 10000 }));
        body.setAutoSpirit(true);
        expect(body.snapshot().switchTo).toBe("joy");
        body.tick(600);
        body.tick(1000);
        expect(body.snapshot().spirit).toBe("joy");
    });
});

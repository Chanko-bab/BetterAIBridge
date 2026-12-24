import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import {
    BodyRuntime,
    bodyCatalog,
    defaultLowerIds,
    resolveEmotionSelection,
    resolveVisualEmotionSpirit,
    validateBodyCatalog,
} from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";
import type { BodyCatalog, BodyDebugRestore, LowerSpiritSpec } from "../../src/emotion-visual/body";
import { fillCatalogMaps, fillEmotionMaps } from "../../src/emotion-visual/body/catalog/catalog-maps";
import { applyBodyCommand, buildBodySnapshot, buildBodyVocabulary } from "../../src/emotion-visual/body/runtime/bridge";
import type { Live2DStageHandle } from "../../src/live2d/stage/types";

function fakeHost(): RuntimeHost {
    return { hasParam: () => true, writeParam: () => undefined };
}

function catalogMaps(catalog: BodyCatalog = bodyCatalog) {
    const spirits = new Map();
    const forms = new Map();
    const faces = new Map();
    const emotions = new Map();
    const lowers = new Map();
    const stacks = new Map();
    fillCatalogMaps(spirits, forms, faces, catalog);
    fillEmotionMaps(emotions, lowers, stacks, catalog);
    return { spirits, forms, faces, emotions, lowers };
}

function newBody(options: ConstructorParameters<typeof BodyRuntime>[1] = {}) {
    const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms: false, ...options });
    return { body, rt };
}

const EMOTION_IDS = [
    "joy", "love", "pride", "anger", "anxiety", "fear", "sadness",
    "shame", "disgust", "envy", "surprise", "confusion", "calm",
];

describe("情绪神目录与迁移覆盖", () => {
    it("13 个情绪神、61 条下位神、58 个叠加神与参数 case，并保留旧 12 风格与 32 形", () => {
        expect(validateBodyCatalog(bodyCatalog)).toEqual([]);
        expect(bodyCatalog.emotionSpirits?.map((e) => e.id)).toEqual(EMOTION_IDS);
        expect(bodyCatalog.lowerSpirits).toHaveLength(61);
        expect(bodyCatalog.spirits).toHaveLength(12);
        expect(bodyCatalog.forms).toHaveLength(32);
        expect(bodyCatalog.stackSpirits).toHaveLength(58);
        const caseCount = bodyCatalog.spirits.reduce((n, g) => n + (g.cases?.length ?? 0), 0);
        expect(caseCount).toBe(66);
        expect(bodyCatalog.lowerSpirits?.filter((l) => l.provenance === "directory")).toHaveLength(52);
        expect(bodyCatalog.lowerSpirits?.filter((l) => l.provenance === "authored").map((l) => l.id)).toEqual([
            "anger_expr_anger", "fear_expr_fear", "surprise_expr_surprise", "envy_expr_envy", "shame_expr_shame",
            "anger_pose_N_NE", "fear_pose_E_S", "envy_pose_NE_C", "surprise_pose_C_NE",
        ]);
        const counts: Record<string, number> = {};
        for (const lower of bodyCatalog.lowerSpirits ?? []) counts[lower.emotionId] = (counts[lower.emotionId] ?? 0) + 1;
        expect(counts).toEqual({
            joy: 8, love: 3, pride: 4, anger: 2, anxiety: 8, fear: 6,
            sadness: 7, shame: 4, disgust: 9, envy: 2, surprise: 2, confusion: 4, calm: 2,
        });
    });

    it("平静只保留中心姿态和中性表情，转归与转形的条目落到正确归属", () => {
        const calm = bodyCatalog.emotionSpirits!.find((e) => e.id === "calm")!;
        expect(calm.lowerSpirits).toEqual(["calm_pose_C_C", "calm_expr_neutral"]);
        expect(bodyCatalog.lowerSpirits!.some((l) => l.id === "calm_pose_C_NE")).toBe(false);
        expect(bodyCatalog.lowerSpirits!.some((l) => l.id === "calm_expr_lazy")).toBe(false);
        expect(bodyCatalog.lowerSpirits!.some((l) => l.id === "calm_expr_focused")).toBe(false);

        const fear = bodyCatalog.emotionSpirits!.find((e) => e.id === "fear")!;
        for (const id of ["fear_pose_S_E", "fear_pose_S_SE", "fear_pose_S_SW", "fear_pose_S_W"]) {
            const lower = bodyCatalog.lowerSpirits!.find((l) => l.id === id);
            expect(lower, id).toBeTruthy();
            expect(fear.lowerSpirits).toContain(id);
            expect(lower!.technicalDimension).toBe("posture");
            expect(lower!.label.startsWith("恐惧·")).toBe(true);
        }
        const sadness = bodyCatalog.emotionSpirits!.find((e) => e.id === "sadness")!;
        const sadLow = bodyCatalog.lowerSpirits!.find((l) => l.id === "sadness_pose_C_S");
        expect(sadLow).toBeTruthy();
        expect(sadLow!.label.startsWith("悲伤·")).toBe(true);
        expect(sadLow!.technicalDimension).toBe("posture");
        expect(sadness.lowerSpirits).toContain("sadness_pose_C_S");
    });

    it("每个默认基座/动态形/默认表情与下位神引用一致，且无重复 case 覆盖", () => {
        const { spirits, forms, lowers } = catalogMaps();
        for (const emotion of bodyCatalog.emotionSpirits ?? []) {
            expect(spirits.has(emotion.baseStyle), `${emotion.id} baseStyle`).toBe(true);
            const dynamic = forms.get(emotion.defaultDynamic);
            expect(dynamic?.kind, `${emotion.id} defaultDynamic`).toBe("dynamic");
            expect(dynamic?.enter?.from, `${emotion.id} dynamic from`).toMatchObject({
                kind: "spirit", id: emotion.baseStyle,
            });
            const expr = lowers.get(emotion.defaultExpression);
            expect(expr, `${emotion.id} defaultExpression`).toBeTruthy();
            expect(expr!.emotionId).toBe(emotion.id);
            expect(expr!.technicalDimension).toBe("expression");
            expect(expr!.styleId).toBe(emotion.baseStyle);
            expect(emotion.lowerSpirits).toContain(emotion.defaultExpression);
            const posture = lowers.get(emotion.defaultPosture);
            expect(posture, `${emotion.id} defaultPosture`).toBeTruthy();
            expect(posture!.emotionId).toBe(emotion.id);
            expect(posture!.technicalDimension).toBe("posture");
            expect(posture!.styleId).toBe(emotion.baseStyle);
            expect(emotion.lowerSpirits).toContain(emotion.defaultPosture);
        }
        for (const lower of bodyCatalog.lowerSpirits ?? []) {
            const spirit = spirits.get(lower.styleId);
            const resolved = spirit?.cases?.find((c) => c.id === lower.caseId);
            expect(resolved, `${lower.id} case`).toBeTruthy();
            expect(resolved!.dimension).toBe(lower.technicalDimension);
            const owner = bodyCatalog.emotionSpirits?.find((e) => e.id === lower.emotionId);
            expect(owner?.lowerSpirits, `${lower.id} listed in emotion`).toContain(lower.id);
        }
        const listed = new Set(bodyCatalog.emotionSpirits?.flatMap((e) => e.lowerSpirits) ?? []);
        expect(listed.size).toBe(61);
        expect(bodyCatalog.lowerSpirits?.every((l) => listed.has(l.id))).toBe(true);
    });

    it("同一 (styleId, caseId) 允许第二个 lowerSpirit 解读，不复制参数", () => {
        const multi = structuredClone(bodyCatalog);
        const source = multi.lowerSpirits!.find((l) => l.id === "joy_expr_playful")!;
        expect(source).toBeTruthy();
        multi.lowerSpirits!.push({
            ...source, id: "joy_expr_playful_2", label: "喜悦·二次解读",
            aliases: ["二次解读别名"],
        });
        multi.emotionSpirits!.find((e) => e.id === "joy")!.lowerSpirits.push("joy_expr_playful_2");
        expect(validateBodyCatalog(multi)).toEqual([]);
        const maps = catalogMaps(multi);
        const owner = multi.emotionSpirits!.find((e) => e.id === "joy")!;
        const first = resolveEmotionSelection(maps.spirits, maps.lowers, owner, { expression: "joy_expr_playful" });
        const second = resolveEmotionSelection(maps.spirits, maps.lowers, owner, { expression: "joy_expr_playful_2" });
        expect(first?.styleId).toBe(second?.styleId);
        expect(first?.cases).toEqual(second?.cases);
    });

    it("混源条目保留来源字段；维度以技术为准，无 MouthLine.open", () => {
        const { spirits, lowers } = catalogMaps();
        const joy = lowers.get("joy_expr_pleasing");
        expect(joy).toMatchObject({
            emotionId: "joy", styleId: "pleasing", caseId: "expr_pleasing",
            visualDimension: "expression", technicalDimension: "expression",
        });
        const selection = resolveEmotionSelection(
            spirits,
            lowers,
            bodyCatalog.emotionSpirits!.find((e) => e.id === "joy")!,
            { expression: joy!.id },
        );
        expect(selection?.styleId).toBe("playful");
        expect(selection?.cases.map((c) => `${c.spiritId}/${c.caseId}`)).toEqual(["pleasing/expr_pleasing"]);
        const disliked = lowers.get("disgust_pose_N_NE");
        expect(disliked).toMatchObject({ styleId: "confident", caseId: "pose_N_NE" });
        const tired = lowers.get("sadness_pose_SW_SW");
        expect(tired).toMatchObject({
            emotionId: "sadness", styleId: "tired", caseId: "pose_SW_SW",
            visualDimension: "posture", technicalDimension: "posture",
        });
        for (const id of ["anger_expr_anger", "fear_expr_fear", "surprise_expr_surprise", "envy_expr_envy", "shame_expr_shame"]) {
            const lower = lowers.get(id) as LowerSpiritSpec;
            expect(lower.provenance).toBe("authored");
            expect(lower.visualDimension).toBe("expression");
            expect(lower.technicalDimension).toBe("expression");
            const resolved = resolveEmotionSelection(
                spirits, lowers,
                bodyCatalog.emotionSpirits!.find((e) => e.id === lower.emotionId)!,
                { expression: lower.id },
            );
            const targets = resolved?.cases.flatMap((c) => Object.keys(c.targets)) ?? [];
            expect(targets.length).toBeGreaterThan(0);
            expect(targets.every((key) => /^(BrowLine|SmileEyeLine|MouthCornerLine|FaceRedLine)\./.test(key))).toBe(true);
            expect(targets.some((key) => key.startsWith("MouthLine."))).toBe(false);
        }
    });

    it("自动选神主路径返回情绪 ID，低情绪落到 calm", () => {
        expect(resolveVisualEmotionSpirit(createDebugEmotionValues())).toMatchObject({ spiritId: "calm" });
        const joyful = createDebugEmotionValues();
        joyful.joy = 9000;
        expect(resolveVisualEmotionSpirit(joyful).spiritId).toBe("joy");
        const afraid = createDebugEmotionValues();
        afraid.fear = 9000;
        afraid.surprise = 8500;
        expect(resolveVisualEmotionSpirit(afraid).spiritId).toBe("fear");
    });
});

describe("情绪神运行层", () => {
    it("情绪默认态、表情下位神与双槽混源", () => {
        const { body } = newBody({ initialSpirit: "joy", rng: () => 0.9 });
        expect(body.snapshot()).toMatchObject({
            spirit: "joy", style: "playful", emotionSpirit: "joy",
            lowerSpirits: ["joy_pose_NE_NE", "joy_expr_playful"],
        });
        expect(body.snapshot().activeSpirits?.map((c) => `${c.dimension}:${c.spiritId}/${c.caseId}`)).toEqual([
            "posture:playful/pose_NE_NE",
            "expression:playful/expr_playful",
        ]);

        expect(body.setLowerSpirit("joy_expr_pleasing", { priority: 0 })).toBe(true);
        expect(body.snapshot()).toMatchObject({
            spirit: "joy", style: "playful", emotionSpirit: "joy",
            lowerSpirits: ["joy_pose_NE_NE", "joy_expr_pleasing"],
        });

        expect(body.setLowerSpirit("joy_pose_N_NW", { priority: 0 })).toBe(true);
        expect(body.snapshot()).toMatchObject({
            spirit: "joy", style: "playful", emotionSpirit: "joy",
            lowerSpirits: ["joy_pose_N_NW", "joy_expr_pleasing"],
        });
        expect(body.snapshot().activeSpirits?.map((c) => `${c.dimension}:${c.spiritId}/${c.caseId}`)).toEqual([
            "posture:playful/pose_N_NW",
            "expression:pleasing/expr_pleasing",
        ]);

        expect(body.setLowerSpirit("sadness_pose_SW_SW", { priority: 0 })).toBe(true);
        expect(body.snapshot()).toMatchObject({
            spirit: "sadness", style: "tired", emotionSpirit: "sadness",
            lowerSpirits: ["sadness_pose_SW_SW", "sadness_expr_tired"],
        });
        expect(body.snapshot().activeSpirits?.map((c) => `${c.dimension}:${c.spiritId}/${c.caseId}`)).toEqual([
            "posture:tired/pose_SW_SW",
            "expression:tired/expr_tired",
        ]);
    });

    it("空情绪神默认表情补写生效，清槽与全局脸恢复", () => {
        const { body } = newBody({ initialSpirit: "anger", rng: () => 0.9 });
        expect(body.snapshot()).toMatchObject({
            spirit: "anger", style: "confident", emotionSpirit: "anger",
            lowerSpirits: ["anger_pose_N_NE", "anger_expr_anger"],
        });
        body.tick(300);
        const values = (body.debugState().caseState as { values: Record<string, number> }).values;
        expect(values["BrowLine.L"]).toBeCloseTo(-0.28, 5);
        expect(values["MouthCornerLine.corner"]).toBeCloseTo(-0.38, 5);
        expect(values["FaceRedLine.red"]).toBeCloseTo(0.10, 5);

        expect(body.setEmotionSpirit("shame", { priority: 0 })).toBe(true);
        expect(body.snapshot().lowerSpirits).toEqual(["shame_pose_SE_C", "shame_expr_shame"]);
        body.tick(300);
        const shamed = (body.debugState().caseState as { values: Record<string, number> }).values;
        expect(shamed["FaceRedLine.red"]).toBeCloseTo(0.35, 5);
        expect(body.setFace("blush")).toBe(true);
        expect(body.snapshot().face).toBe("blush");

        expect(body.clearLowerSpirit("expression")).toBe(true);
        expect(body.snapshot()).toMatchObject({
            spirit: "shame", style: "pleasing", emotionSpirit: "shame", face: "blush",
        });
        expect(body.snapshot().lowerSpirits).toEqual(["shame_pose_SE_C"]);
    });

    it("requestEmotionSpirit 经过无形并由旧风格调用保持兼容", () => {
        const { body } = newBody({ initialSpirit: "confident" });
        expect(body.snapshot()).toMatchObject({ spirit: "confident", style: "confident" });
        expect(body.snapshot().emotionSpirit).toBeUndefined();
        expect(body.setSpirit("confident", { priority: 0 })).toBe(true);
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.snapshot()).toMatchObject({ spirit: "joy", style: "playful", emotionSpirit: "joy" });

        const { body: legacy } = newBody();
        expect(legacy.snapshot().spirit).toBe("neutral");
        expect(legacy.setEmotionSpirit("fear", { priority: 0 })).toBe(true);
        const before = legacy.snapshot();
        expect(before.emotionSpirit).toBe("fear");
        expect(legacy.requestEmotionSpirit("calm", { priority: 0 })).toBe(true);
        expect(legacy.snapshot()).toMatchObject({
            spirit: "formless", style: "formless", switchTo: "calm", formless: false,
        });
        legacy.tick(120);
        expect(legacy.snapshot().spirit).toBe("formless");
        expect(legacy.snapshot().switchTo).toBe("calm");
        legacy.tick(1600);
        expect(legacy.snapshot()).toMatchObject({
            spirit: "calm", style: "neutral", emotionSpirit: "calm",
            lowerSpirits: ["calm_pose_C_C", "calm_expr_neutral"],
        });
    });

    it("debugRestore 恢复情绪神、下位神和旧姿势 entry 状态", () => {
        const { body } = newBody({ initialSpirit: "joy", rng: () => 0.9 });
        body.setLowerSpirit("joy_pose_NE_NE", { priority: 0 });
        const saved: BodyDebugRestore = {
            spirit: "joy", style: "playful", emotionSpirit: "joy",
            lowerSpirits: ["joy_pose_NE_NE", "joy_expr_pleasing"], spiritPriority: 0,
            activeSpirits: body.snapshot().activeSpirits, form: null, face: null,
        };
        body.setEmotionSpirit("anger", { priority: 0 });
        expect(body.snapshot().emotionSpirit).toBe("anger");
        expect(body.debugRestore(saved)).toBe(true);
        expect(body.snapshot()).toMatchObject({
            spirit: "joy", style: "playful", emotionSpirit: "joy",
            lowerSpirits: ["joy_pose_NE_NE", "joy_expr_pleasing"],
        });
        expect(body.snapshot().activeSpirits).toHaveLength(2);
    });
});

describe("情绪神桥与词表", () => {
    it("词表暴露 13 情绪神、旧风格和下位神，快照携带情绪/风格字段", () => {
        const { body } = newBody({ initialSpirit: "joy", rng: () => 0.9 });
        const stage = {
            body: () => body,
            capabilities: () => ({ params: {}, expressions: [], motions: [] }),
            expressions: () => [],
            setDynamicsProfile: () => undefined,
        } as unknown as Live2DStageHandle;
        const vocab = buildBodyVocabulary(stage);
        expect(vocab.spirits).toHaveLength(13);
        expect(vocab.spirits.map((g) => g.id)).toEqual(EMOTION_IDS);
        expect(vocab.styles).toHaveLength(12);
        expect(vocab.lowerSpirits).toHaveLength(61);
        expect(vocab.lowerSpirits.find((l) => l.id === "joy_expr_pleasing")?.label).toBe("喜悦·抬眼陪笑的表情");
        expect(buildBodySnapshot(stage)).toMatchObject({
            spirit: "joy", style: "playful", emotionSpirit: "joy",
            lowerSpirits: ["joy_pose_NE_NE", "joy_expr_playful"],
        });
        const result = applyBodyCommand(stage, { kind: "lower", id: "joy_expr_pleasing" });
        expect(result.ok).toBe(true);
        expect(body.snapshot()).toMatchObject({
            style: "playful", lowerSpirits: ["joy_pose_NE_NE", "joy_expr_pleasing"],
        });
        const emotion = applyBodyCommand(stage, { kind: "spirit", id: "calm" });
        expect(emotion.ok).toBe(true);
        expect(body.snapshot()).toMatchObject({
            spirit: "formless", style: "formless", switchTo: "calm", formless: false,
        });
        body.tick(1600);
        expect(body.snapshot()).toMatchObject({
            spirit: "calm", style: "neutral", emotionSpirit: "calm",
            lowerSpirits: ["calm_pose_C_C", "calm_expr_neutral"],
        });
    });
});

describe("分层与叠加神", () => {
    it("目录维度以技术为准，叠加神只引用同情绪的合法姿态/表情", () => {
        const sad = bodyCatalog.lowerSpirits!.find((l) => l.id === "sadness_pose_SW_SW")!;
        expect(sad.visualDimension).toBe("posture");
        expect(sad.technicalDimension).toBe("posture");
        expect(sad.label.endsWith("姿态")).toBe(true);
        expect(bodyCatalog.lowerSpirits!.every((l) => l.visualDimension === l.technicalDimension)).toBe(true);

        const stacks = bodyCatalog.stackSpirits ?? [];
        expect(stacks).toHaveLength(58);
        for (const stack of stacks) {
            const p = bodyCatalog.lowerSpirits!.find((l) => l.id === stack.postureId);
            const e = bodyCatalog.lowerSpirits!.find((l) => l.id === stack.expressionId);
            expect(p?.technicalDimension).toBe("posture");
            expect(e?.technicalDimension).toBe("expression");
            expect(p?.emotionId).toBe(stack.emotionId);
            expect(e?.emotionId).toBe(stack.emotionId);
        }
    });

    it("叠加神显式组合姿态×表情，不套默认姿态、表情旧脸或动态形", () => {
        const { body } = newBody({ initialSpirit: "joy" });
        expect(body.setStackSpirit("joy_stack_pose_W_N_expr_pleasing", { priority: 0 })).toBe(true);
        body.tick(1000);
        expect(body.snapshot()).toMatchObject({
            spirit: "neutral", style: "neutral", stackSpirit: "joy_stack_pose_W_N_expr_pleasing",
        });
        expect(body.snapshot().emotionSpirit).toBeUndefined();
        expect(body.snapshot().lowerSpirits).toBeUndefined();
        expect(body.snapshot().activeSpirits).toEqual([
            { spiritId: "playful", caseId: "pose_W_N", dimension: "posture" },
            { spiritId: "pleasing", caseId: "expr_pleasing", dimension: "expression" },
        ]);
        const values = (body.debugState().caseState as { values: Record<string, number> }).values;
        expect(values["MouthCornerLine.corner"]).toBeCloseTo(0.32, 5);
        expect(values["HeadLine.x"]).toBeDefined();
        expect(values["LeftEyeLine.y"]).toBeUndefined();
        expect(values["MouthLine.open"]).toBeUndefined();
    });

    it("独显表情只保留表情 case，姿态线回落静止；退出独显恢复", () => {
        const { body } = newBody({ initialSpirit: "joy", rng: () => 0.9 });
        body.tick(1000);
        expect(body.setSoloLayer("expression")).toBe(true);
        body.tick(1000);
        expect(body.snapshot().soloLayer).toBe("expression");
        expect(body.debugState().soloLayer).toBe("expression");
        let values = (body.debugState().caseState as { values: Record<string, number> }).values;
        expect(values["MouthCornerLine.corner"]).toBeCloseTo(0.48, 5);
        expect(values["HeadLine.x"]).toBeUndefined();
        expect(values["HeadLine.y"]).toBeUndefined();

        expect(body.setSoloLayer(null)).toBe(true);
        body.tick(1000);
        expect(body.snapshot().soloLayer).toBeUndefined();
        values = (body.debugState().caseState as { values: Record<string, number> }).values;
        expect(values["HeadLine.x"]).toBeDefined();
        expect(values["MouthCornerLine.corner"]).toBeCloseTo(0.48, 5);
    });
});

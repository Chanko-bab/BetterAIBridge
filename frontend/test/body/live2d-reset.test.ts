import {describe, expect, it} from "vitest";
import {CoordRuntime, restGeometry, type RuntimeHost} from "../../src/emotion-visual/tether/runtime/runtime";
import {DynamicsLayer} from "../../src/emotion-visual/tether/dynamics";
import {cs} from "../../src/emotion-visual/tether/core/coordinateSystem";
import {BodyRuntime, bodyCatalog} from "../../src/emotion-visual/body";
import {applyBodyCommand} from "../../src/emotion-visual/body/runtime/bridge";
import {createDebugEmotionValues, type DebugEmotionValues} from "../../src/emotion-visual/body/shared/debug-emotion";
import {applyEmotionFeed, parseEmotionState} from "../../src/panel/live2d/emotion-feed";
import {resetTetherToRest, type TetherResetStage} from "../../src/panel/live2d/tether-reset";

const host: RuntimeHost = {hasParam: () => true, writeParam: () => undefined};

function emotionValues(over: Partial<DebugEmotionValues> = {}): DebugEmotionValues {
    return {...createDebugEmotionValues(), ...over};
}

function makeBody() {
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, {
        catalog: bodyCatalog,
        profile: "anime",
        formlessMs: 20,
        dynamicForms: false,
        rng: () => 0.5,
        initialSpirit: "neutral",
    });
    rt.tick(0);
    return {rt, body};
}

function step(body: BodyRuntime, rt: CoordRuntime, ms = 16): void {
    body.tick(ms);
    rt.tick(0);
}

function settle(body: BodyRuntime, rt: CoordRuntime, done: () => boolean, guard = 400): void {
    let n = 0;
    while (!done() && n++ < guard) step(body, rt);
    expect(n).toBeLessThan(guard);
}

function expectAtRest(rt: CoordRuntime): void {
    const targets = rt.targetState();
    for (const line of cs.lines) {
        for (const dof of line.dofs) {
            expect(targets[line.id]?.[dof.key], `${line.id}.${dof.key}`).toBeCloseTo(
                restGeometry(line.id, dof.key, dof.range),
                6,
            );
        }
    }
}

describe("全部归正（脱离调试托管，独立可用）", () => {
    it("无舞台时返回 false；有舞台时先归中性基线再把全部 DOF 钉回静止值", () => {
        expect(resetTetherToRest(null)).toBe(false);
        const {rt, body} = makeBody();
        // 先让身体处于有偏移的状态（一个带 targets 的神）。
        expect(body.setSpirit("arrogant", {priority: 0})).toBe(true);
        step(body, rt, 400);
        expect(rt.targetState().HeadLine?.y ?? 0).not.toBeCloseTo(restGeometry("HeadLine", "y", [-30, 30]), 6);

        const stage: TetherResetStage = {
            body: () => body,
            setTetherDof: (lineId, dofKey, value) => rt.setDof(lineId as never, dofKey, value),
        };
        expect(resetTetherToRest(stage)).toBe(true);
        expect(body.snapshot().takeover).toBe("none");
        expect(body.snapshot().spirit).toBe("neutral");
        expect(body.snapshot().emotionSpirit ?? null).toBeNull();
        expectAtRest(rt);
    });

    it("自动选神运行中：清情绪神/前景形/脸后归正；同一情绪继续喂也保持中性，策略真正变化才重新接管", () => {
        const {rt, body} = makeBody();
        const joy = emotionValues({joy: 9000});
        // 页面首拍：自动选神被开启，随后落到 joy 情绪神。
        expect(applyEmotionFeed(body, {values: joy})).toBe(true);
        expect(body.snapshot().autoSpirit).toBe(true);
        settle(body, rt, () => body.snapshot().emotionSpirit === "joy");
        expect(body.snapshot().spirit).toBe("joy");
        expect(body.snapshot().takeover).toBe("none");

        // 同时叠加前景形与全局脸，归正要一并清掉。
        expect(body.setFace("soft_smile")).toBe(true);
        expect(body.enterLibraryAction("small_nod", {priority: 0, ignorePolicy: true})).toBe(true);
        expect(body.snapshot().face).toBe("soft_smile");
        expect(body.snapshot().libraryForm).toMatchObject({templateId: "small_nod"});

        const stage: TetherResetStage = {
            body: () => body,
            setTetherDof: (lineId, dofKey, value) => rt.setDof(lineId as never, dofKey, value),
        };
        // 归正不靠调试抽屉：不 setPaused / setTakeover，只走身体运行时与几何。
        expect(resetTetherToRest(stage)).toBe(true);
        expect(body.snapshot().takeover).toBe("none");
        expect(body.snapshot().emotionSpirit ?? null).toBeNull();
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().face).toBeNull();
        expect(body.snapshot().spirit).toBe("neutral");
        expect(body.snapshot().manualOverride).toBe(true);
        expectAtRest(rt);

        // 自动运行继续：同一情绪每拍都喂，旧 joy 神也不能把归正结果顶回去。
        for (let i = 0; i < 40; i += 1) {
            expect(applyEmotionFeed(body, {values: joy})).toBe(true);
            step(body, rt);
        }
        expect(body.snapshot().autoSpirit).toBe(true);
        expect(body.snapshot().manualOverride).toBe(true);
        expect(body.snapshot().emotionSpirit ?? null).toBeNull();
        expect(body.snapshot().spirit).toBe("neutral");
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().face).toBeNull();
        expectAtRest(rt);

        // 情绪策略真正换神（anger 更高）时才恢复自动接管。
        const anger = emotionValues({anger: 9500});
        expect(applyEmotionFeed(body, {values: anger})).toBe(true);
        settle(body, rt, () => body.snapshot().emotionSpirit === "anger");
        expect(body.snapshot().spirit).toBe("anger");
        expect(body.snapshot().manualOverride).toBe(false);
    });

    it("没有开启自动选神时归正也生效；归正后不会误开自动选神", () => {
        const {rt, body} = makeBody();
        expect(body.snapshot().autoSpirit).toBe(false);
        expect(body.setSpirit("arrogant", {priority: 0})).toBe(true);
        const stage: TetherResetStage = {
            body: () => body,
            setTetherDof: (lineId, dofKey, value) => rt.setDof(lineId as never, dofKey, value),
        };
        expect(resetTetherToRest(stage)).toBe(true);
        expect(body.snapshot().autoSpirit).toBe(false);
        expect(body.snapshot().spirit).toBe("neutral");
        expectAtRest(rt);
    });
});

describe("情绪输入：自动选神只在尚未开启时启用（避免每拍清掉归正/手动覆盖）", () => {
    it("parseEmotionState：12 条情绪齐全且有限才收，否则跳过本拍", () => {
        const ok = parseEmotionState({values: emotionValues({joy: 7000}), brainEval: {seq: 3, changes: {joy: 2}}});
        expect(ok?.values.joy).toBe(7000);
        expect(ok?.brainEval).toEqual({seq: 3, changes: {joy: 2}});
        expect(parseEmotionState(null)).toBeNull();
        expect(parseEmotionState({})).toBeNull();
        expect(parseEmotionState({values: {joy: 7000}})).toBeNull();
        expect(parseEmotionState({values: {...emotionValues(), fear: Number.NaN}})).toBeNull();
        expect(parseEmotionState({values: {...emotionValues(), joy: "bad"}})).toBeNull();
    });

    it("首次喂情绪开启自动选神；之后同一情绪不会把归正后的手动覆盖清掉", () => {
        const {rt, body} = makeBody();
        const joy = emotionValues({joy: 9000});
        expect(body.snapshot().autoSpirit).toBe(false);
        expect(applyEmotionFeed(body, {values: joy})).toBe(true);
        expect(body.snapshot().autoSpirit).toBe(true);
        settle(body, rt, () => body.snapshot().emotionSpirit === "joy");

        const stage: TetherResetStage = {
            body: () => body,
            setTetherDof: (lineId, dofKey, value) => rt.setDof(lineId as never, dofKey, value),
        };
        expect(resetTetherToRest(stage)).toBe(true);
        expect(body.snapshot().manualOverride).toBe(true);

        // 模拟新实现：自动选神已开就不再 setAutoSpirit(true)；喂同一情绪后覆盖仍然有效。
        for (let i = 0; i < 5; i += 1) {
            applyEmotionFeed(body, {values: joy});
            step(body, rt);
            expect(body.snapshot().emotionSpirit ?? null).toBeNull();
            expect(body.snapshot().manualOverride).toBe(true);
        }
        // 反证：若仍照旧每拍 setAutoSpirit(true)，下一拍就会重开自动策略并覆盖归正。
        body.setAutoSpirit(true);
        expect(body.snapshot().manualOverride).toBe(false);
        settle(body, rt, () => body.snapshot().emotionSpirit === "joy");
    });

    it("坏快照/缺值不改变当前自动选神与归正状态", () => {
        const {rt, body} = makeBody();
        applyEmotionFeed(body, {values: emotionValues({joy: 9000})});
        settle(body, rt, () => body.snapshot().emotionSpirit === "joy");
        const stage: TetherResetStage = {
            body: () => body,
            setTetherDof: (lineId, dofKey, value) => rt.setDof(lineId as never, dofKey, value),
        };
        resetTetherToRest(stage);
        expect(applyEmotionFeed(body, {values: {joy: 9000}})).toBe(false);
        expect(applyEmotionFeed(body, null)).toBe(false);
        for (let i = 0; i < 5; i += 1) step(body, rt);
        expect(body.snapshot().spirit).toBe("neutral");
        expect(body.snapshot().emotionSpirit ?? null).toBeNull();
        expectAtRest(rt);
    });

    it("桥接手动命令仍按“覆盖”语义保留到策略变化；策略变化后自动选神能恢复接管，不永久锁死", () => {
        const {rt, body} = makeBody();
        const joy = emotionValues({joy: 9000});
        applyEmotionFeed(body, {values: joy});
        settle(body, rt, () => body.snapshot().emotionSpirit === "joy");

        const stage = {body: () => body, setDynamicsProfile: () => undefined} as unknown as Parameters<typeof applyBodyCommand>[0];
        expect(applyBodyCommand(stage, {kind: "spirit", id: "arrogant", priority: 0})).toEqual({ok: true});
        expect(body.snapshot().spirit).toBe("arrogant");
        expect(body.snapshot().manualOverride).toBe(true);
        // 同一情绪继续喂：手动风格神作为覆盖保留（不再被旧的“每拍 setAutoSpirit”立刻顶掉）。
        for (let i = 0; i < 10; i += 1) {
            expect(applyEmotionFeed(body, {values: joy})).toBe(true);
            step(body, rt);
        }
        expect(body.snapshot().spirit).toBe("arrogant");

        // 情绪策略真正变化：允许自动请求，优先级足够；即使中间优先级暂时不够，也会在释放覆盖后恢复接管。
        const anger = emotionValues({anger: 9500});
        for (let i = 0; i < 5; i += 1) {
            applyEmotionFeed(body, {values: anger});
            step(body, rt);
        }
        settle(body, rt, () => body.snapshot().emotionSpirit === "anger");
        expect(body.snapshot().spirit).toBe("anger");
        expect(body.snapshot().manualOverride).toBe(false);
        expect(body.snapshot().autoSpirit).toBe(true);
    });
});

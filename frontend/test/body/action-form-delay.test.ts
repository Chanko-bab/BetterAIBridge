import {afterEach, describe, expect, it, vi} from "vitest";
import {CoordRuntime, type RuntimeHost} from "../../src/emotion-visual/tether/runtime/runtime";
import {DynamicsLayer} from "../../src/emotion-visual/tether/dynamics";
import {BodyRuntime, type BodyAssetPort} from "../../src/emotion-visual/body";
import {BodyBridge} from "../../src/emotion-visual/body/runtime/bridge";
import {
    ACTION_FORM_DELAY_MAX_MS,
    ACTION_FORM_DELAY_MIN_MS,
    actionFormDelayMs,
    isDelayedActionFormCommand,
} from "../../src/emotion-visual/body/runtime/action-delay";
import type {Live2DStageHandle} from "../../src/live2d/stage/types";

function fakeStage() {
    const port: BodyAssetPort = {
        hasExpression: () => false,
        hasMotion: () => false,
        showExpression: () => undefined,
        playMotion: () => Promise.resolve(true),
        stopMotion: () => undefined,
    };
    const host: RuntimeHost = {hasParam: () => true, writeParam: () => undefined};
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, {assets: port, dynamicForms: false});
    const stage = {
        body: () => body,
        capabilities: () => ({params: {}, expressions: [], motions: []}),
        expressions: () => [],
        setDynamicsProfile: () => undefined,
    } as unknown as Live2DStageHandle;
    return {stage, body};
}

describe("动作形延迟 1–3 秒", () => {
    afterEach(() => vi.useRealTimers());

    it("随机范围落在 1000..3000ms，端点可达", () => {
        expect(actionFormDelayMs(() => 0)).toBe(ACTION_FORM_DELAY_MIN_MS);
        expect(actionFormDelayMs(() => 0.5)).toBe(2000);
        expect(actionFormDelayMs(() => 1)).toBe(ACTION_FORM_DELAY_MAX_MS);
        expect(actionFormDelayMs(() => Number.NaN)).toBe(ACTION_FORM_DELAY_MIN_MS);
        for (let i = 0; i < 200; i++) {
            const d = actionFormDelayMs();
            expect(d).toBeGreaterThanOrEqual(1000);
            expect(d).toBeLessThanOrEqual(3000);
        }
    });

    it("只延迟可执行的 kind=action；说话/换神/取消不延迟", () => {
        expect(isDelayedActionFormCommand({kind: "action", id: "small_nod"})).toBe(true);
        expect(isDelayedActionFormCommand({kind: "action", id: "none"})).toBe(false);
        expect(isDelayedActionFormCommand({kind: "speech", id: "on"})).toBe(false);
        expect(isDelayedActionFormCommand({kind: "spirit", id: "joy"})).toBe(false);
        expect(isDelayedActionFormCommand({kind: "form", id: "stand_tall"})).toBe(false);
    });

    it("指令到达不立刻播；到点后才进入动作形", async () => {
        vi.useFakeTimers();
        const {stage, body} = fakeStage();
        const bridge = new BodyBridge({
            stage,
            baseURL: () => "",
            pollMs: 999999,
            actionFormDelay: () => 1500,
        });
        try {
            const accepted = await bridge.handleCommand({kind: "action", id: "small_nod", priority: 0, source: "active"});
            expect(accepted).toBe(true);
            expect(body.snapshot().libraryForm).toBeFalsy();
            await vi.advanceTimersByTimeAsync(1499);
            expect(body.snapshot().libraryForm).toBeFalsy();
            await vi.advanceTimersByTimeAsync(1);
            expect(body.snapshot().libraryForm?.templateId).toBe("small_nod");
        } finally {
            bridge.stop();
        }
    });

    it("朗读开启/有 TTS 时延迟为 0：动作形实时执行，由说话通道让位（不按随机秒）", async () => {
        vi.useFakeTimers();
        const {stage, body} = fakeStage();
        const bridge = new BodyBridge({
            stage,
            baseURL: () => "",
            pollMs: 999999,
            actionFormDelay: () => 0,
        });
        try {
            expect(await bridge.handleCommand({kind: "action", id: "small_nod", priority: 0, source: "active"})).toBe(true);
            expect(body.snapshot().libraryForm?.templateId).toBe("small_nod");
        } finally {
            bridge.stop();
        }
    });

    it("新动作形覆盖旧待播；清空会取消还没播的动作形", async () => {
        vi.useFakeTimers();
        const first = fakeStage();
        const firstBridge = new BodyBridge({
            stage: first.stage,
            baseURL: () => "",
            pollMs: 999999,
            actionFormDelay: () => 1000,
        });
        try {
            await firstBridge.handleCommand({kind: "action", id: "small_nod", priority: 0});
            await firstBridge.handleCommand({kind: "action", id: "yawn", priority: 0});
            await vi.advanceTimersByTimeAsync(1000);
            expect(first.body.snapshot().libraryForm?.templateId).toBe("yawn");
        } finally {
            firstBridge.stop();
        }
        const second = fakeStage();
        const secondBridge = new BodyBridge({
            stage: second.stage,
            baseURL: () => "",
            pollMs: 999999,
            actionFormDelay: () => 1000,
        });
        try {
            await secondBridge.handleCommand({kind: "action", id: "small_nod", priority: 0});
            await vi.advanceTimersByTimeAsync(500);
            await secondBridge.handleCommand({kind: "action", id: "none", priority: 0});
            await vi.advanceTimersByTimeAsync(2000);
            expect(second.body.snapshot().libraryForm).toBeFalsy();
        } finally {
            secondBridge.stop();
        }
    });
});

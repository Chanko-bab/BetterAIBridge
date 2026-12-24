import { afterEach, describe, expect, it, vi } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import {
    BodyRuntime,
    DEBUG_ACTION_OPTIONS,
    DEBUG_BASE_OPTIONS,
    bodyCatalog,
    type BodyCatalog,
    type BodyAssetPort,
} from "../../src/emotion-visual/body";
import { applyBodyCommand } from "../../src/emotion-visual/body/runtime/bridge";
import type { Live2DStageHandle } from "../../src/live2d/stage/types";

function fakeHost(): RuntimeHost {
    return { hasParam: () => true, writeParam: () => undefined };
}

function fakeAnalyser(amplitude: number): AnalyserNode {
    return {
        fftSize: 256,
        getFloatTimeDomainData(arr: Float32Array) {
            arr.fill(amplitude);
        },
    } as unknown as AnalyserNode;
}

const legacyCatalog: BodyCatalog = {
    ...bodyCatalog,
    forms: [
        ...bodyCatalog.forms,
        {
            id: "wave3",
            label: "三段挥手",
            mode: "absolute",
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
                to: { kind: "spirit", id: "playful" },
                how: { type: "curve", durationMs: 100 },
                path: { "HeadLine.y": [{ atMs: 100, value: -0.6 }] },
            },
        },
    ],
};

function fakeStage(options: { catalog?: BodyCatalog; initialSpirit?: string; dynamicForms?: boolean } = {}) {
    const port: BodyAssetPort = {
        hasExpression: () => false,
        hasMotion: () => false,
        showExpression: () => undefined,
        playMotion: () => Promise.resolve(false),
        stopMotion: () => undefined,
    };
    const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, {
        assets: port,
        dynamicForms: options.dynamicForms ?? false,
        ...(options.catalog ? { catalog: options.catalog } : {}),
        ...(options.initialSpirit ? { initialSpirit: options.initialSpirit } : {}),
    });
    const stage = {
        body: () => body,
        capabilities: () => ({ params: {}, expressions: [], motions: [] }),
        expressions: () => [],
        setDynamicsProfile: () => undefined,
    } as unknown as Live2DStageHandle;
    return { stage, body };
}

describe("Go bridge 透传优先级来源与调试抢占", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("手动 Go 动作在前景播放中入队而不是被拒：返回 ok、当前动作不变、队列含 yawn", () => {
        const { stage, body } = fakeStage();
        expect(applyBodyCommand(stage, { kind: "action", id: "small_nod", priority: 0 })).toMatchObject({ ok: true });
        expect(body.snapshot().libraryForm?.templateId).toBe("small_nod");

        const queued = applyBodyCommand(stage, { kind: "action", id: "yawn", priority: 0 });
        expect(queued.ok).toBe(true);
        expect(queued.event).toBeUndefined();
        expect(body.snapshot().libraryForm?.templateId).toBe("small_nod");
        expect(body.snapshot().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "yawn", priority: 0, source: "manual" }),
        ]);
        expect(body.debugState().lastReject).toBeNull();
    });

    it("只有 source:'debug' + allowPreempt 才抢占当前动作并记录 [body] preempt；其余允许抢占的入队", () => {
        const spy = vi.spyOn(console, "debug").mockImplementation(() => undefined);
        const { stage, body } = fakeStage();
        expect(applyBodyCommand(stage, { kind: "action", id: "small_nod", priority: 0 }).ok).toBe(true);

        // 非 debug 的 allowPreempt 无效：照常入队
        expect(applyBodyCommand(stage, { kind: "action", id: "yawn", priority: 0, allowPreempt: true }).ok).toBe(true);
        expect(body.snapshot().libraryForm?.templateId).toBe("small_nod");
        expect(body.snapshot().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "yawn", source: "manual" }),
        ]);

        // debug + allowPreempt：立即替换当前动作，队列保留（不清队列）
        const preempted = applyBodyCommand(stage, {
            kind: "action",
            id: "laugh_big",
            priority: 0,
            source: "debug",
            allowPreempt: true,
        });
        expect(preempted.ok).toBe(true);
        expect(preempted.event?.id).toBe("action:laugh_big");
        expect(body.snapshot().libraryForm?.templateId).toBe("laugh_big");
        expect(body.snapshot().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "yawn", source: "manual" }),
        ]);
        const preemptLog = spy.mock.calls.find(([label]) => label === "[body] preempt");
        expect(preemptLog).toBeTruthy();
        expect(preemptLog?.[1]).toMatchObject({ by: "debug", id: "laugh_big", replaced: "small_nod", queued: 1 });
    });

    it("legacy 形在动作中由手动 Go 命令入队为 legacyForm（返回 ok、当前仍 A、无同形事件）", () => {
        const { stage, body } = fakeStage({ catalog: legacyCatalog, initialSpirit: "playful", dynamicForms: false });
        expect(applyBodyCommand(stage, { kind: "action", id: "small_nod", priority: 0 }).ok).toBe(true);
        const queued = applyBodyCommand(stage, { kind: "form", id: "wave3", priority: 0 });
        expect(queued).toEqual({ ok: true });
        expect(body.snapshot().libraryForm?.templateId).toBe("small_nod");
        expect(body.snapshot().pendingQueue).toEqual([
            expect.objectContaining({ kind: "legacyForm", id: "wave3", priority: 0, source: "manual" }),
        ]);

        // debug 来源的强制 legacy 形：抢占当前动作直接启动，队列保留
        const forced = applyBodyCommand(stage, {
            kind: "form",
            id: "wave3",
            priority: 0,
            source: "debug",
            allowPreempt: true,
        });
        expect(forced.ok).toBe(true);
        expect(forced.event).toBeTruthy();
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().form).toBe("wave3");
        expect(body.snapshot().pendingQueue).toEqual([
            expect.objectContaining({ kind: "legacyForm", id: "wave3", priority: 0, source: "manual" }),
        ]);
    });

    it("speech 命令继续只动预览槽：不触碰已开启的 TTS 槽，关闭预览后 TTS 仍为 tts", () => {
        const { stage, body } = fakeStage();
        // 预览槽单独开启：只动预览槽，owner 为 preview
        expect(applyBodyCommand(stage, { kind: "speech", id: "on", priority: 0 }).ok).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechSource: "preview", speechActive: true });
        expect(body.previewMouthLevel()).not.toBeNull();

        // 开启 TTS：不清预览槽，但 TTS 优先（owner 变 tts）
        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechSource: "tts", speechActive: true });
        expect(body.previewMouthLevel()).toBeNull();

        // 关闭预览只关预览槽，TTS 槽不受影响
        expect(applyBodyCommand(stage, { kind: "speech", id: "off", priority: 0 }).ok).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechSource: "tts", speechActive: true });
        expect(body.previewMouthLevel()).toBeNull();
        expect(body.snapshot().speechOverlay?.templateId).toBe("speech");

        // 关掉 TTS 后彻底静音
        expect(body.setSpeechAudio(null, false)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechSource: "none", speechActive: false });

        // 反向：TTS 已开时再开预览不动 TTS 槽；关 TTS 后预览仍在（互不清槽）
        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(applyBodyCommand(stage, { kind: "speech", id: "on", priority: 0 }).ok).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechSource: "tts", speechActive: true });
        expect(body.setSpeechAudio(null, false)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechSource: "preview", speechActive: true });
        expect(body.previewMouthLevel()).not.toBeNull();
        expect(applyBodyCommand(stage, { kind: "speech", id: "off", priority: 0 }).ok).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechSource: "none", speechActive: false });
    });

    it("调试常量形状：动作/强制 legacy 形带 ignorePolicy，换神/情绪不带", () => {
        expect(DEBUG_ACTION_OPTIONS).toEqual({ priority: 0, source: "debug", allowPreempt: true, ignorePolicy: true });
        expect(DEBUG_BASE_OPTIONS).toEqual({ priority: 0, source: "debug", allowPreempt: true });
    });

    it("所有拒绝统一经 recordReject 记录 lastReject 与 [body] reject 日志", () => {
        const spy = vi.spyOn(console, "debug").mockImplementation(() => undefined);
        const { body } = fakeStage();
        expect(body.setSoloLayer("posture")).toBe(true);
        expect(body.enterLibraryAction("yawn", { ...DEBUG_ACTION_OPTIONS })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({
            code: "solo",
            priority: 0,
            source: "debug",
            reason: expect.any(String),
        });
        const rejectLog = spy.mock.calls.find(([label]) => label === "[body] reject");
        expect(rejectLog).toBeTruthy();
        expect(rejectLog?.[1]).toMatchObject({ code: "solo", reason: expect.any(String) });
    });

    it("go 来源非 debug 的换神请求按手动请求处理（低优先级不改状态并报 emotion_switch_rejected）", () => {
        const { stage, body } = fakeStage();
        const rejected = applyBodyCommand(stage, { kind: "spirit", id: "joy", priority: 3, source: "go" });
        expect(rejected).toMatchObject({ ok: false, code: "emotion_switch_rejected" });
        expect(body.snapshot().spirit).toBe("neutral");
        expect(body.debugState().lastReject).toMatchObject({ code: "emotion_switch_rejected" });
        expect(body.snapshot().pendingQueue).toEqual([]);
    });

    it("debug 来源换神可抢占当前前景并保留队列；非 debug 的 allowPreempt 只入队", () => {
        const { stage, body } = fakeStage();
        expect(applyBodyCommand(stage, { kind: "action", id: "small_nod", priority: 0 }).ok).toBe(true);
        // 非 debug 的 allowPreempt 无效：情绪神请求只入队，当前动作不变
        expect(applyBodyCommand(stage, { kind: "spirit", id: "calm", priority: 0, allowPreempt: true })).toEqual({ ok: true });
        expect(body.snapshot().libraryForm?.templateId).toBe("small_nod");
        expect(body.snapshot().pendingQueue).toEqual([
            expect.objectContaining({ kind: "emotion", id: "calm", priority: 0, source: "manual" }),
        ]);

        // debug + allowPreempt：立即抢占当前动作并启动换神过渡，队列保留
        const preempted = applyBodyCommand(stage, {
            kind: "spirit",
            id: "joy",
            priority: 0,
            source: "debug",
            allowPreempt: true,
        });
        expect(preempted).toEqual({ ok: true });
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "joy" });
        expect(body.debugState().lastReject).toBeNull();
        expect(body.snapshot().pendingQueue).toEqual([
            expect.objectContaining({ kind: "emotion", id: "calm", priority: 0, source: "manual" }),
        ]);
    });
});

function beginEmotionTransition(body: BodyRuntime): void {
    expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
    expect(body.requestEmotionSpirit("calm", { priority: 0, source: "manual" })).toBe(true);
    expect(body.debugState().transition).toMatchObject({ targetEmotionId: "calm" });
}

describe("桥接过渡中动作与说话不再被过渡门禁拦截", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("手动动作在过渡中经桥接入队并返回 ok，不提前启动", () => {
        const { stage, body } = fakeStage();
        beginEmotionTransition(body);
        const r = applyBodyCommand(stage, { kind: "action", id: "yawn", priority: 0 });
        expect(r).toEqual({ ok: true });
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "calm" });
        expect(body.snapshot().libraryForm ?? null).toBeNull();
        expect(body.snapshot().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "yawn", priority: 0, source: "manual" }),
        ]);
        expect(body.debugState().lastReject).toBeNull();
    });

    it("debug allowPreempt 动作在过渡中抢占并启动：替换在途过渡、保留队列", () => {
        const spy = vi.spyOn(console, "debug").mockImplementation(() => undefined);
        const { stage, body } = fakeStage();
        beginEmotionTransition(body);
        expect(applyBodyCommand(stage, { kind: "action", id: "yawn", priority: 0 })).toEqual({ ok: true });
        const preempted = applyBodyCommand(stage, {
            kind: "action",
            id: "laugh_big",
            priority: 0,
            source: "debug",
            allowPreempt: true,
        });
        expect(preempted.ok).toBe(true);
        expect(preempted.event?.id).toBe("action:laugh_big");
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "laugh_big", kind: "action" });
        expect(body.debugState().transition).toBeNull();
        expect(body.snapshot().formless).toBe(false);
        expect(body.snapshot().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "yawn", priority: 0, source: "manual" }),
        ]);
        const preemptLog = spy.mock.calls.find(([label]) => label === "[body] preempt");
        expect(preemptLog?.[1]).toMatchObject({ by: "debug", id: "laugh_big", replaced: "calm", queued: 1 });
    });

    it("过渡中说话、表情与下位神指令经桥接按各自语义生效，不被 body_busy_transition 拦截", () => {
        const spy = vi.spyOn(console, "debug").mockImplementation(() => undefined);
        const { stage, body } = fakeStage();
        beginEmotionTransition(body);
        expect(applyBodyCommand(stage, { kind: "speech", id: "on", priority: 0 })).toEqual({ ok: true });
        expect(body.snapshot().speechSource).toBe("preview");
        expect(body.snapshot().mouthOwner).toBe("preview");
        const faceId = body.catalog.faces[0].id;
        expect(applyBodyCommand(stage, { kind: "face", id: faceId, priority: 0 })).toEqual({ ok: true });
        expect(body.snapshot().face).toBe(faceId);
        // 说话/脸不破坏过渡本身。
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "calm" });
        expect(body.debugState().lastReject).toBeNull();

        const lower = body.catalog.lowerSpirits?.find((l) => l.technicalDimension === "posture");
        expect(lower).toBeTruthy();
        expect(applyBodyCommand(stage, { kind: "lower", id: lower!.id, priority: 0 })).toEqual({ ok: true });
        expect(body.snapshot().lowerSpirits).toContain(lower!.id);
        const codes = spy.mock.calls
            .filter(([label]) => label === "[body] reject")
            .map((call) => (call[1] as Record<string, unknown>).code);
        expect(codes).not.toContain("body_busy_transition");
    });
});

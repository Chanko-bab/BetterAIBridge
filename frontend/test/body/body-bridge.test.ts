import { describe, expect, it, vi } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime, type BodyAssetPort } from "../../src/emotion-visual/body";
import {
    BodyBridge,
    applyBodyCommand,
    buildBodySnapshot,
    buildBodyVocabulary,
} from "../../src/emotion-visual/body/runtime/bridge";
import type { Live2DStageHandle } from "../../src/live2d/stage/types";

function fakeHost(): RuntimeHost {
    return { hasParam: () => true, writeParam: () => undefined };
}

function fakeAssets(expressions: string[], motions: string[]) {
    const played: string[] = [];
    let stops = 0;
    const port: BodyAssetPort = {
        hasExpression: (id) => expressions.includes(id),
        hasMotion: (id) => motions.includes(id),
        showExpression: () => undefined,
        playMotion: (id) => {
            played.push(id);
            return Promise.resolve(true);
        },
        stopMotion: () => { stops += 1; },
    };
    return { port, played, stops: () => stops };
}

function fakeStage(options: { dynamicForms?: boolean } = {}) {
    const assets = fakeAssets(["smile", "watermark"], ["wave:0"]);
    const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, { assets: assets.port, dynamicForms: options.dynamicForms ?? false });
    const setDynamicsProfile = vi.fn((profile: "realistic" | "anime" | "streamer") => {
        body.setProfile(profile);
    });
    const stage = {
        body: () => body,
        capabilities: () => ({
            params: {},
            expressions: [
                { id: "smile", level: "exp", source: "test" },
                { id: "watermark", level: "exp", source: "test", utility: true },
            ],
            motions: [{ id: "wave:0", group: "wave", index: 0, count: 1 }],
        }),
        expressions: () => [
            { id: "smile", label: "微笑", params: [] },
            { id: "watermark", label: "水印", utility: true },
        ],
        setDynamicsProfile,
    } as unknown as Live2DStageHandle;
    return { stage, body, assets, setDynamicsProfile };
}

describe("身体词汇表与快照", () => {
    it("词汇表来自目录与能力：排除 utility 表情，动作标 once，形带 from/to 神", () => {
        const { stage } = fakeStage();
        const vocab = buildBodyVocabulary(stage);
        expect(vocab.spirits.map((g) => g.id)).toHaveLength(13);
        expect(vocab.spirits.slice(0, 2).map((g) => g.id)).toEqual(["joy", "love"]);
        expect(vocab.spirits.at(-1)?.id).toBe("calm");
        expect(vocab.styles.map((g) => g.id)).toHaveLength(12);
        expect(vocab.styles.slice(0, 2).map((g) => g.id)).toEqual(["neutral", "confident"]);
        expect(vocab.lowerSpirits).toHaveLength(61);
        expect(vocab.forms.find((f) => f.id === "look_away")).toMatchObject({
            fromSpirit: "neutral",
            toSpirit: "confident",
            label: "移开视线",
            legacy: true,
        });
        expect(vocab.faces.map((f) => f.id)).toEqual(["soft_smile", "blush"]);
        expect(vocab.assets).toEqual([
            { kind: "expr", id: "smile", label: "微笑", play: "toggle" },
            { kind: "motion", id: "wave:0", label: "wave:0", play: "once" },
        ]);
    });

    it("默认动态形不进入桥词汇，快照隐藏自动动态形", () => {
        const { stage, body } = fakeStage({ dynamicForms: true });
        const vocab = buildBodyVocabulary(stage);
        expect(vocab.forms).toHaveLength(20);
        expect(vocab.forms.some((f) => f.id === "natural_flow")).toBe(false);
        const snap = buildBodySnapshot(stage);
        expect(snap.form).toBe("");
        expect(snap.formElapsedMs).toBeUndefined();
        expect(body.debugState().formKind).toBe("dynamic");
        expect(body.debugState().form).toBe("natural_flow");
    });

    it("快照的空表单/脸转成空串，字段名与 Go BodySnapshot 对齐", () => {
        const { stage } = fakeStage();
        const snap = buildBodySnapshot(stage);
        expect(snap).toMatchObject({
            spirit: "neutral",
            form: "",
            face: "",
            profile: "anime",
            expressionAsset: "",
        });
        expect(Array.isArray(snap.degradedAssets)).toBe(true);
        expect(typeof snap.scale).toBe("number");
    });
});

describe("身体命令应用", () => {
    it("形库动作与说话进入词表并可通过命令进入/结束", () => {
        const { stage, body } = fakeStage();
        const vocab = buildBodyVocabulary(stage);
        // neutral 下旧 78 个动作按 available 门禁去掉 14 个 unavailable；新动作默认按神 opt-in，neutral 无资格。
        expect(vocab.actions).toHaveLength(64);
        expect(vocab.actions.find((a) => a.id === "small_nod")?.label).toContain("轻点头");
        expect(vocab.speech.map((s) => s.id)).toEqual(["on", "off"]);

        const action = applyBodyCommand(stage, { kind: "action", id: "small_nod", priority: 0 });
        expect(action.ok).toBe(true);
        expect(body.snapshot().form).toBe("lib_action_small_nod");
        expect(applyBodyCommand(stage, { kind: "action", id: "none", priority: 0 }).ok).toBe(true);
        body.tick(1200);
        expect(body.snapshot().form).toBeNull();

        const speech = applyBodyCommand(stage, { kind: "speech", id: "on", priority: 0 });
        expect(speech.ok).toBe(true);
        expect(body.snapshot().form).not.toBe("lib_speech_speech");
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().speechOverlay?.templateId).toBe("speech");
        expect(applyBodyCommand(stage, { kind: "speech", id: "off", priority: 0 }).ok).toBe(true);
        body.tick(1200);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().speechOverlay).toBeUndefined();
    });

    it("只有形返回具体行为事件；神/脸/自带表情/动作/档位只执行、不产生身体日志事件", async () => {
        const { stage, body, setDynamicsProfile, assets } = fakeStage();
        const spirit = applyBodyCommand(stage, { kind: "spirit", id: "confident", priority: 2 });
        expect(spirit.ok).toBe(true);
        expect(spirit.event).toBeUndefined();
        expect(body.snapshot().spirit).toBe("confident");

        const form = applyBodyCommand(stage, { kind: "form", id: "stand_tall", priority: 2 });
        expect(form.ok).toBe(true);
        expect(form.event?.id).toBe("action:stand_tall");
        expect(form.event?.label).toBe("自信地挺直了身子。");

        const face = applyBodyCommand(stage, { kind: "face", id: "blush", priority: 2 });
        expect(face.ok).toBe(true);
        expect(face.event).toBeUndefined();
        expect(body.snapshot().face).toBe("blush");

        const expr = applyBodyCommand(stage, { kind: "expr", id: "smile", priority: 2 });
        expect(expr.ok).toBe(true);
        expect(expr.event).toBeUndefined();
        expect(body.snapshot().expressionAsset).toBe("smile");

        const exprOff = applyBodyCommand(stage, { kind: "expr", id: "none", priority: 2 });
        expect(exprOff.ok).toBe(true);
        expect(exprOff.event).toBeUndefined();
        expect(body.snapshot().expressionAsset).toBeNull();

        const motion = applyBodyCommand(stage, { kind: "motion", id: "wave:0", priority: 2 });
        expect(motion.ok).toBe(true);
        expect(motion.event).toBeUndefined();
        expect(assets.played).toContain("wave:0");

        const profile = applyBodyCommand(stage, { kind: "profile", id: "realistic", priority: 2 });
        expect(profile.ok).toBe(true);
        expect(profile.event).toBeUndefined();
        expect(setDynamicsProfile).toHaveBeenCalledWith("realistic");
        expect(body.snapshot().profile).toBe("realistic");
    });

    it("未知 id 与低优先级 request 被拒绝且不改状态；set* 直接入口生效", () => {
        const { stage, body } = fakeStage();
        expect(applyBodyCommand(stage, { kind: "spirit", id: "ghost", priority: 0 }).ok).toBe(false);
        // 新语义：风格神走 set*（直接强入口，无基底门禁）；情绪神走 requestEmotionSpirit（基底门禁）。
        // 默认 basePriority=2，自动/低优先级的 P3 换神请求被拒且不改状态。
        expect(applyBodyCommand(stage, { kind: "spirit", id: "joy", priority: 3 }).ok).toBe(false);
        expect(body.snapshot().spirit).toBe("neutral");
        expect(body.debugState().lastReject?.code).toBe("emotion_switch_rejected");
        expect(applyBodyCommand(stage, { kind: "face", id: "soft_smile", priority: 0 }).ok).toBe(true);
        // set* 直接入口：即使带 P0 也立即落座（写 basePriority=0）。
        expect(applyBodyCommand(stage, { kind: "spirit", id: "confident", priority: 0 }).ok).toBe(true);
        expect(body.snapshot().spirit).toBe("confident");
        // 当前基底优先级为 0：情绪神 request P2 过不了基底门禁，不改状态。
        expect(applyBodyCommand(stage, { kind: "spirit", id: "love", priority: 2 }).ok).toBe(false);
        expect(body.snapshot().spirit).toBe("confident");
        expect(body.debugState().lastReject?.code).toBe("emotion_switch_rejected");
        expect(body.snapshot().face).toBe("soft_smile");
    });

    it("清空形/脸在无对应状态时是无害 no-op", () => {
        const { stage } = fakeStage();
        expect(applyBodyCommand(stage, { kind: "form", id: "none", priority: 0 })).toEqual({ ok: true });
        expect(applyBodyCommand(stage, { kind: "face", id: "none", priority: 0 })).toEqual({ ok: true });
    });
});

describe("BodyBridge 上报", () => {
    it("启动即时上报；命令附加事件；无变化轮询不重复 POST", async () => {
        const { stage, body } = fakeStage();
        const calls: Array<{ url: string; payload: Record<string, unknown> }> = [];
        const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            calls.push({ url: String(url), payload: JSON.parse(String(init?.body || "{}")) });
            return { ok: true, status: 200 } as Response;
        }) as unknown as typeof fetch;
        const bridge = new BodyBridge({
            stage,
            baseURL: () => "http://127.0.0.1:1234/",
            fetchImpl,
            pollMs: 100000,
        });
        try {
            await bridge.flush(true);
            expect(calls).toHaveLength(1);
            expect(calls[0].url).toBe("http://127.0.0.1:1234/body/report");
            expect(calls[0].payload.event).toBeUndefined();
            const first = calls[0].payload as { snapshot: Record<string, unknown>; vocabulary: Record<string, unknown> };
            expect(first.snapshot.spirit).toBe("neutral");
            expect(first.snapshot.form).toBe("");
            expect(Array.isArray((first.vocabulary as { assets?: unknown[] }).assets)).toBe(true);

            expect(await bridge.handleCommand({ kind: "spirit", id: "confident", priority: 0, source: "active" })).toBe(true);
            expect(calls).toHaveLength(2);
            // 换神只同步状态，不产生 [身体] 事件
            expect(calls[1].payload.event).toBeUndefined();
            expect((calls[1].payload.snapshot as { spirit: string }).spirit).toBe("confident");
            // 命令后快照变了，最后一次 key 已记录
            await bridge.flush(false);
            expect(calls).toHaveLength(2);

            expect(await bridge.handleCommand({ kind: "form", id: "stand_tall", priority: 0 })).toBe(true);
            expect(body.snapshot().form).toBe("lib_action_stand_tall");
            expect(calls).toHaveLength(3);
            expect(calls[2].payload.event).toEqual({ id: "action:stand_tall", label: "自信地挺直了身子。" });
            body.tick(1700);
            expect(body.snapshot().form).toBeNull();
            // 自然完成：只同步快照，不补任何“换神/收起”类事件
            await bridge.flush(false);
            expect(calls).toHaveLength(4);
            expect(calls[3].payload.event).toBeUndefined();
            expect((calls[3].payload.snapshot as { spirit: string }).spirit).toBe("confident");
            expect((calls[3].payload.snapshot as { form: string }).form).toBe("");
            const labels = calls.map((c) => String((c.payload.event as { label?: string } | undefined)?.label ?? ""));
            for (const label of labels) {
                expect(label).not.toMatch(/换成|神情|姿态|换了个|收起了|做出|上线了/);
            }
        } finally {
            bridge.stop();
        }
    });

    it("HTTP 失败不抛出，回调 onError，下次轮询可重试", async () => {
        const { stage } = fakeStage();
        let attempts = 0;
        const fetchImpl = vi.fn(async () => {
            attempts += 1;
            return { ok: attempts > 1, status: attempts > 1 ? 200 : 500 } as Response;
        }) as unknown as typeof fetch;
        const errors: unknown[] = [];
        const bridge = new BodyBridge({
            stage,
            baseURL: () => "http://127.0.0.1:1234",
            fetchImpl,
            onError: (err) => errors.push(err),
        });
        try {
            await bridge.flush(true);
            expect(errors).toHaveLength(1);
            await bridge.flush(false);
            expect(attempts).toBe(2);
            expect(errors).toHaveLength(1);
        } finally {
            bridge.stop();
        }
    });

    it("调试预览 suspend 期间忽略命令与上报，resume 后强制同步", async () => {
        const { stage, body } = fakeStage();
        const calls: unknown[] = [];
        const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
            calls.push(JSON.parse(String(init?.body || "{}")));
            return { ok: true, status: 200 } as Response;
        }) as unknown as typeof fetch;
        const bridge = new BodyBridge({
            stage,
            baseURL: () => "http://127.0.0.1:1234",
            fetchImpl,
            pollMs: 100000,
        });
        try {
            bridge.suspend();
            expect(await bridge.handleCommand({ kind: "spirit", id: "confident", priority: 0, source: "active" })).toBe(false);
            await bridge.flush(true);
            expect(calls).toHaveLength(0);
            expect(body.snapshot().spirit).toBe("neutral");

            body.setSpirit("confident", { priority: 0 });
            bridge.resume();
            await vi.waitFor(() => expect(calls).toHaveLength(1));
            expect((calls[0] as { snapshot: { spirit: string } }).snapshot.spirit).toBe("confident");
        } finally {
            bridge.stop();
        }
    });
});

describe("术语兼容", () => {
    it("入站旧 god 命令仍执行，状态规范为 spirit", () => {
        const { stage, body } = fakeStage();
        expect(applyBodyCommand(stage, { kind: "god", id: "confident", priority: 0 }).ok).toBe(true);
        expect(body.snapshot().spirit).toBe("confident");
    });
});

import { describe, expect, it, vi } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { BodyBridge } from "../../src/emotion-visual/body/runtime/bridge";
import {
    ACTION_LOG_PHRASES,
    registerActionLogPhrases,
    shapeEvent,
    shapePhrase,
} from "../../src/emotion-visual/body/runtime/action-log";
import type { Live2DStageHandle } from "../../src/live2d/stage/types";

type RuntimeOptions = NonNullable<ConstructorParameters<typeof BodyRuntime>[1]>;

function fakeHost(): RuntimeHost {
    return { hasParam: () => true, writeParam: () => undefined };
}

function fakeStage(options: RuntimeOptions = {}) {
    const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, { dynamicForms: options.dynamicForms ?? false, ...options });
    const stage = {
        body: () => body,
        capabilities: () => ({ params: {}, expressions: [], motions: [] }),
        expressions: () => [],
        setDynamicsProfile: (profile: "realistic" | "anime" | "streamer") => body.setProfile(profile),
    } as unknown as Live2DStageHandle;
    return { stage, body };
}

interface RecordedCall {
    url: string;
    payload: Record<string, any>;
}

function recordingBridge(stage: Live2DStageHandle, options: { failAttempts?: number[] } = {}) {
    const calls: RecordedCall[] = [];
    const errors: unknown[] = [];
    const failed = new Set(options.failAttempts ?? []);
    let attempts = 0;
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        attempts += 1;
        calls.push({ url: String(url), payload: JSON.parse(String(init?.body || "{}")) });
        if (failed.has(attempts)) return { ok: false, status: 500 } as Response;
        return { ok: true, status: 200 } as Response;
    }) as unknown as typeof fetch;
    const bridge = new BodyBridge({
        stage,
        baseURL: () => "http://127.0.0.1:1234/",
        fetchImpl,
        pollMs: 100000,
        onError: (err) => errors.push(err),
    });
    return { bridge, calls, errors };
}

describe("形日志文案", () => {
    it("形库全部 86 个可见动作都有自然、具体、以句号结尾且不超长的行为短句", () => {
        const { body } = fakeStage();
        const actions = body.libraryActionList({ ignorePolicy: true });
        expect(actions).toHaveLength(86);
        for (const action of actions) {
            const phrase = ACTION_LOG_PHRASES[action.id];
            expect(phrase, `缺少形日志文案：${action.id}（${action.label}）`).toBeDefined();
            for (const text of [phrase.text, ...Object.values(phrase.tones ?? {})]) {
                expect(text.endsWith("。"), `${action.id}: ${text}`).toBe(true);
                expect([...text].length, `${action.id}: ${text}`).toBeLessThanOrEqual(24);
                expect(text, `${action.id}: ${text}`).not.toMatch(
                    /做出|摆出|换了个|状态|神情|上线|收起了|姿态|的动作|[（）()]/,
                );
            }
        }
    });

    it("按动作语义与当前情绪/风格取句：高兴地点头、失落地垂头，视觉情绪优先", () => {
        expect(shapeEvent({ kind: "action", id: "small_nod", label: "轻点头（应和）", emotionId: "joy" })).toEqual({
            id: "action:small_nod",
            label: "高兴地点了点头。",
        });
        expect(
            shapeEvent({ kind: "action", id: "float_down", label: "低落下沉（失落）", emotionId: "sadness", styleId: "sadness" }),
        ).toEqual({ id: "action:float_down", label: "失落地垂头。" });
        expect(shapePhrase({ kind: "action", id: "small_nod", label: "轻点头", emotionId: "joy" })).toBe(
            "高兴地点了点头。",
        );
        // 完全无情绪语境时仍是具体的动作句
        expect(shapePhrase({ kind: "action", id: "small_nod", label: "轻点头（应和）" })).toBe("轻轻点了点头。");
        // visualSpirit（模板视觉覆盖）优先于逻辑情绪与风格
        expect(
            shapePhrase({ kind: "action", id: "small_nod", label: "轻点头", visualSpirit: "sadness", emotionId: "joy" }),
        ).toBe("闷闷地点了点头。");
        // 未登记 tone 的情绪回退到默认具体句
        expect(shapePhrase({ kind: "action", id: "float_down", label: "低落下沉", emotionId: "anger" })).toBe(
            "整个人往下沉了沉。",
        );
    });

    it("未登记的新形用数据里的具体名称/说明首句兜底，并可通过注册表扩展", () => {
        expect(shapeEvent({ kind: "action", id: "pat_head", label: "摸摸头（温柔）" })).toEqual({
            id: "action:pat_head",
            label: "摸摸头。",
        });
        expect(shapeEvent({ kind: "action", id: "clap_once", label: "拍手", summary: "轻轻拍了拍手，随后停下。" })).toEqual({
            id: "action:clap_once",
            label: "轻轻拍了拍手。",
        });
        expect(shapeEvent({ kind: "form", id: "legacy_wave", label: "挥了挥手" })).toEqual({
            id: "form:legacy_wave",
            label: "挥了挥手。",
        });
        registerActionLogPhrases({ custom_pat: { text: "抬手摸了摸头。" } });
        expect(shapePhrase({ kind: "action", id: "custom_pat", label: "摸摸头" })).toBe("抬手摸了摸头。");
    });
});

describe("形日志只在形实际发生时产生", () => {
    it.each([
        {
            label: "喜悦自动点头",
            initialSpirit: "joy",
            autoActionIds: ["small_nod"],
            expected: { id: "action:small_nod", label: "高兴地点了点头。" },
        },
        {
            label: "失落自动垂头",
            initialSpirit: "sadness",
            autoActionIds: ["float_down"],
            expected: { id: "action:float_down", label: "失落地垂头。" },
        },
    ])("自动动作：$label 实际播放时只记一条具体形日志，播完不补状态事件", async ({ initialSpirit, autoActionIds, expected }) => {
        const { stage, body } = fakeStage({
            initialSpirit,
            autoActionIds,
            autoActionIntervalMs: [0, 0],
            rng: () => 0.01,
            dynamicForms: true,
        });
        const { bridge, calls } = recordingBridge(stage);
        try {
            await bridge.flush(true);
            expect(calls).toHaveLength(1);
            expect(calls[0].payload.event).toBeUndefined();
            expect(body.libraryForegroundSnapshot()).toBeNull();

            body.tick(10);
            expect(body.libraryForegroundSnapshot()?.templateId).toBe(expected.id.replace("action:", ""));
            await bridge.flush(false);
            expect(calls).toHaveLength(2);
            expect(calls[1].payload.event).toEqual(expected);
            expect(calls[1].payload.snapshot.form).toBe(`lib_action_${expected.id.replace("action:", "")}`);

            // 播放中轮询不重复
            await bridge.flush(false);
            expect(calls).toHaveLength(2);

            // 自然播完：回到动态形，只同步快照，不产生“换神/收起”类事件
            body.tick(10000);
            expect(body.libraryForegroundSnapshot()).toBeNull();
            await bridge.flush(false);
            expect(calls).toHaveLength(3);
            expect(calls[2].payload.event).toBeUndefined();
            expect(calls[2].payload.snapshot.form).toBe("");
            expect(calls.map((c) => c.payload.event?.label).filter(Boolean)).toEqual([expected.label]);
        } finally {
            bridge.stop();
        }
    });

    it("平静自动动作到点实际发生才记一句，定时器空转和动作结束都不刷日志", async () => {
        const { stage, body } = fakeStage({
            initialSpirit: "calm",
            calmActionIds: ["blink_soft"],
            calmActionIntervalMs: [0, 0],
            rng: () => 0.01,
            dynamicForms: true,
        });
        const { bridge, calls } = recordingBridge(stage);
        try {
            await bridge.flush(true);
            expect(calls).toHaveLength(1);
            // 未到点（间隔调大）时长时间轮询不产生任何事件
            await bridge.flush(false);
            expect(calls).toHaveLength(1);

            body.tick(10);
            expect(body.libraryForegroundSnapshot()?.templateId).toBe("blink_soft");
            await bridge.flush(false);
            expect(calls).toHaveLength(2);
            expect(calls[1].payload.event).toEqual({ id: "action:blink_soft", label: "安稳地慢慢眨了眨眼。" });

            body.tick(10000);
            expect(body.libraryForegroundSnapshot()).toBeNull();
            await bridge.flush(false);
            expect(calls).toHaveLength(3);
            expect(calls[2].payload.event).toBeUndefined();
            expect(calls.map((c) => c.payload.event?.label).filter(Boolean)).toEqual(["安稳地慢慢眨了眨眼。"]);
        } finally {
            bridge.stop();
        }
    });

    it("同一上报窗口重叠/切换只记最新实际开始的形；取消、清空、自然结束都不记日志", async () => {
        const { stage, body } = fakeStage();
        const { bridge, calls } = recordingBridge(stage);
        try {
            await bridge.flush(true);
            expect(calls).toHaveLength(1);

            // 两个形在同一个上报窗口内先后启动（后一个为调试强制形，按新语义立即顶替前者）：只记最终真正留下的最新形
            expect(body.enterLibraryAction("small_nod", { priority: 0 })).toBe(true);
            expect(body.enterLibraryAction("nod_and_smile", { priority: 0, source: "debug", allowPreempt: true })).toBe(true);
            await bridge.flush(false);
            expect(calls).toHaveLength(2);
            expect(calls[1].payload.event).toEqual({ id: "action:nod_and_smile", label: "笑着点了点头。" });
            expect(calls[1].payload.snapshot.form).toBe("lib_action_nod_and_smile");

            // 取消：无事件，只同步退出后的快照
            expect(body.cancelLibraryForeground()).toBe(true);
            await bridge.flush(false);
            expect(calls).toHaveLength(2);
            body.tick(10000);
            expect(body.libraryForegroundSnapshot()).toBeNull();
            await bridge.flush(false);
            expect(calls).toHaveLength(3);
            expect(calls[2].payload.event).toBeUndefined();
            expect(calls[2].payload.snapshot.form).toBe("");

            // 重新进入并自然结束：开始时记最新形，结束时不再补事件
            expect(body.enterLibraryAction("glance_left", { priority: 0 })).toBe(true);
            await bridge.flush(false);
            expect(calls).toHaveLength(4);
            expect(calls[3].payload.event).toEqual({ id: "action:glance_left", label: "向左边瞥了一眼。" });
            body.tick(10000);
            expect(body.libraryForegroundSnapshot()).toBeNull();
            await bridge.flush(false);
            expect(calls).toHaveLength(5);
            expect(calls[4].payload.event).toBeUndefined();
            expect(calls[4].payload.snapshot.form).toBe("");
        } finally {
            bridge.stop();
        }
    });

    it("换神/风格/情绪回落/脸/表情/档位等状态变化只同步快照，轮询永不产生身体事件", async () => {
        const { stage, body } = fakeStage();
        const { bridge, calls } = recordingBridge(stage);
        try {
            await bridge.flush(true);
            expect(calls).toHaveLength(1);

            // 风格神 → 情绪神 joy → 回落到 calm：覆盖“每分钟换成平静（状态）的神情”
            expect(body.setSpirit("confident", { priority: 0 })).toBe(true);
            await bridge.flush(false);
            expect(calls).toHaveLength(2);
            expect((calls[1].payload.snapshot as { spirit: string }).spirit).toBe("confident");

            expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
            await bridge.flush(false);
            body.tick(1000);
            await bridge.flush(false);
            expect((calls.at(-1)!.payload.snapshot as { spirit: string }).spirit).toBe("joy");

            expect(body.setEmotionSpirit("calm", { priority: 0 })).toBe(true);
            await bridge.flush(false);
            body.tick(1000);
            await bridge.flush(false);
            expect((calls.at(-1)!.payload.snapshot as { spirit: string }).spirit).toBe("calm");

            // 脸、自带表情、档位、说话、下位神/清空命令：都只同步，不发事件
            expect(await bridge.handleCommand({ kind: "face", id: "soft_smile", priority: 0 })).toBe(true);
            expect(await bridge.handleCommand({ kind: "expr", id: "none", priority: 0 })).toBe(true);
            expect(await bridge.handleCommand({ kind: "profile", id: "realistic", priority: 0 })).toBe(true);
            expect(await bridge.handleCommand({ kind: "speech", id: "on", priority: 0 })).toBe(true);
            expect(await bridge.handleCommand({ kind: "speech", id: "off", priority: 0 })).toBe(true);
            expect(await bridge.handleCommand({ kind: "form", id: "none", priority: 0 })).toBe(true);
            expect(await bridge.handleCommand({ kind: "action", id: "none", priority: 0 })).toBe(true);

            // 静止轮询不再上报
            const settled = calls.length;
            await bridge.flush(false);
            await bridge.flush(false);
            expect(calls).toHaveLength(settled);

            // 全程没有任何一条身体事件；快照状态确实在变
            expect(calls.slice(1).every((c) => c.payload.event === undefined)).toBe(true);
            expect((calls.at(-1)!.payload.snapshot as { profile: string }).profile).toBe("realistic");
            expect(calls.some((c) => /换成|神情|姿态|换了个|收起了|上线了/.test(String(c.payload.event?.label ?? "")))).toBe(false);
        } finally {
            bridge.stop();
        }
    });

    it("上报在途时新形开始不丢失：第一次上报完成后补报最新形", async () => {
        const { stage, body } = fakeStage();
        const calls: RecordedCall[] = [];
        let release!: (r: Response) => void;
        const fetchImpl = vi.fn((url: string | URL | Request, init?: RequestInit) => {
            calls.push({ url: String(url), payload: JSON.parse(String(init?.body || "{}")) });
            return new Promise<Response>((resolve) => {
                release = resolve;
            });
        }) as unknown as typeof fetch;
        const bridge = new BodyBridge({
            stage,
            baseURL: () => "http://127.0.0.1:1234/",
            fetchImpl,
            pollMs: 100000,
        });
        try {
            const first = bridge.handleCommand({ kind: "form", id: "stand_tall", priority: 0 });
            await vi.waitFor(() => expect(calls).toHaveLength(1));
            expect(calls[0].payload.event).toEqual({ id: "action:stand_tall", label: "挺直身子站好了。" });

            // 第一次 POST 尚未返回时，调试强制形顶替开始（普通请求按新语义入队，不硬切当前形）；
            // 通过一次非强制 flush 登记补报，待第一次上报完成后只补报最新实际开始的形。
            expect(body.enterLibraryAction("small_nod", { priority: 0, source: "debug", allowPreempt: true })).toBe(true);
            const second = bridge.flush(false);
            await vi.waitFor(() => expect(body.libraryForegroundSnapshot()?.templateId).toBe("small_nod"));
            release({ ok: true, status: 200 } as Response);
            await first;
            await second;

            await vi.waitFor(() => expect(calls).toHaveLength(2));
            expect(calls[1].payload.event).toEqual({ id: "action:small_nod", label: "轻轻点了点头。" });
            expect(calls[1].payload.snapshot.form).toBe("lib_action_small_nod");
        } finally {
            bridge.stop();
        }
    });

    it("POST 失败时保留最新形事件，下次轮询重试且不重复；无新变化后不再发", async () => {
        const { stage, body } = fakeStage();
        const { bridge, calls, errors } = recordingBridge(stage, { failAttempts: [1, 3] });
        try {
            await bridge.flush(true);
            expect(calls).toHaveLength(1);
            expect(errors).toHaveLength(1);

            // 初始快照重试成功（无事件）
            await bridge.flush(false);
            expect(calls).toHaveLength(2);
            expect(calls[1].payload.event).toBeUndefined();
            expect(errors).toHaveLength(1);

            // 真实形开始，但这次 POST 失败 → 事件留待重试
            expect(await bridge.handleCommand({ kind: "form", id: "stand_tall", priority: 0 })).toBe(true);
            expect(calls).toHaveLength(3);
            expect(calls[2].payload.event).toEqual({ id: "action:stand_tall", label: "挺直身子站好了。" });
            expect(errors).toHaveLength(2);

            await bridge.flush(false);
            expect(calls).toHaveLength(4);
            expect(calls[3].payload.event).toEqual({ id: "action:stand_tall", label: "挺直身子站好了。" });
            expect(errors).toHaveLength(2);

            // 成功后清空重试事件，无变化轮询不再重复发送
            await bridge.flush(false);
            expect(calls).toHaveLength(4);
            expect(calls.filter((c) => c.payload.event?.id === "action:stand_tall")).toHaveLength(2);
        } finally {
            bridge.stop();
        }
    });

    it("调试预览 suspend 期间发生的形不补记；resume 只同步快照", async () => {
        const { stage, body } = fakeStage();
        const { bridge, calls } = recordingBridge(stage);
        try {
            await bridge.flush(true);
            expect(calls).toHaveLength(1);

            bridge.suspend();
            expect(body.enterLibraryAction("small_nod", { priority: 0 })).toBe(true);
            await bridge.flush(false);
            expect(calls).toHaveLength(1);

            bridge.resume();
            await vi.waitFor(() => expect(calls).toHaveLength(2));
            expect(calls[1].payload.event).toBeUndefined();
            expect(calls[1].payload.snapshot.form).toBe("lib_action_small_nod");

            // 预览结束后正常播放中的形也不因轮询补事件；自然结束后只同步
            body.tick(10000);
            await bridge.flush(false);
            expect(calls).toHaveLength(3);
            expect(calls[2].payload.event).toBeUndefined();
            expect(calls.some((c) => c.payload.event !== undefined)).toBe(false);
        } finally {
            bridge.stop();
        }
    });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime, bodyCatalog, type BodyCatalog } from "../../src/emotion-visual/body";
import { listLibraryActions } from "../../src/emotion-visual/body/forms/form-library";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";

function fakeRuntime(): CoordRuntime {
    const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
    return new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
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
                to: { kind: "spirit", id: "arrogant" },
                how: { type: "curve", durationMs: 100 },
                path: { "HeadLine.y": [{ atMs: 0, value: 0.2 }, { atMs: 100, value: -0.6 }] },
            },
        },
    ],
};

function joyBody(options: { profile?: "anime" | "realistic" | "streamer"; catalog?: BodyCatalog } = {}) {
    const rt = fakeRuntime();
    const body = new BodyRuntime(rt, {
        profile: options.profile ?? "anime",
        formlessMs: 50,
        dynamicForms: true,
        rng: () => 0.5,
        ...(options.catalog ? { catalog: options.catalog } : {}),
    });
    const values = createDebugEmotionValues();
    values.joy = 8000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
    body.tick(2000);
    expect(body.debugState().transition).toBeNull();
    return { body, rt };
}

describe("优先级契约：拒绝码、队列日志与策略拒绝续跑（spec §10 矩阵补充）", () => {
    let logged: Array<{ label: string; args: unknown[] }>;

    beforeEach(() => {
        logged = [];
        vi.spyOn(console, "debug").mockImplementation((label: unknown, ...args: unknown[]) => {
            logged.push({ label: String(label), args });
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    const entries = (label: string) => logged.filter((entry) => entry.label === label);

    it("优先级不足的手动换神被拒为 priority：情绪神与风格神都记录 priority/source 并写 [body] reject 日志", () => {
        const rt = fakeRuntime();
        // 初始为风格神 neutral 且基底 priority=2，无过渡/无形在途，直接命中基底门禁。
        const body = new BodyRuntime(rt, {
            initialSpirit: "neutral",
            initialSpiritPriority: 2,
            profile: "anime",
            dynamicForms: false,
            rng: () => 0.5,
        });
        expect(body.debugState().spiritPriority).toBe(2);
        expect(body.debugState().formless).toBe(false);
        expect(body.debugState().transition).toBeNull();

        // 情绪神 p3 > 基底 2：拒绝 priority，不改状态、不入队。
        expect(body.requestEmotionSpirit("love", { priority: 3, source: "manual" })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "priority", priority: 3, source: "manual" });
        expect(body.debugState().emotionSpirit).toBeNull();
        expect(body.snapshot().emotionSpirit).toBeUndefined();
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(body.debugState().transition).toBeNull();
        expect(entries("[body] reject").at(-1)?.args[0]).toMatchObject({
            code: "priority",
            priority: 3,
            source: "manual",
            reason: expect.any(String),
        });

        // 风格神 p3 > 基底 2：拒绝 priority，不改状态、不入队。
        expect(body.requestSpirit("confident", { priority: 3, source: "manual" })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "priority", priority: 3, source: "manual" });
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(body.debugState().transition).toBeNull();
        expect(body.debugState().emotionSpirit).toBeNull();
        expect(entries("[body] reject")).toHaveLength(2);
    });

    it("过渡在途：自动动作与自动 legacy 形被拒为 busy 且不入队，手动动作只入队不打断过渡", () => {
        const { body } = joyBody({ catalog: legacyCatalog });
        // 空闲时手动换神走 requestEmotionSpirit（request* 才会走向过渡，setEmotionSpirit 为直接强入口）。
        expect(body.requestEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(body.debugState().transition).not.toBeNull();

        // 自动动作：busy，不入队
        expect(body.enterLibraryAction("small_nod", { priority: 0, source: "auto", ignorePolicy: true })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "busy", priority: 0, source: "auto" });
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(entries("[body] reject").at(-1)?.args[0]).toMatchObject({ code: "busy", reason: expect.any(String) });

        // 自动 legacy 三相位形：同样 busy，不入队
        expect(body.enterForm("wave3", { priority: 0, source: "auto" })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "busy", priority: 0, source: "auto" });
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(entries("[body] reject").at(-1)?.args[0]).toMatchObject({ code: "busy", reason: expect.any(String) });

        // 手动动作：入队返回 true，不抢占/不打断过渡，也不写 pendingSwitch
        expect(body.enterLibraryAction("yawn", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "yawn", priority: 0, source: "manual" }),
        ]);
        expect(body.debugState().transition).not.toBeNull();
        expect(body.debugState().pendingSwitch).toBeNull();
        expect(entries("[body] enqueue")).toHaveLength(1);
        expect(entries("[body] enqueue")[0].args[0]).toMatchObject({ kind: "action", id: "yawn", priority: 0, source: "manual" });
    });

    it("队列日志：入队写 [body] enqueue、泵送出队写 [body] dequeue、取消写 [body] clear-queue 并清空队列", () => {
        const { body } = joyBody();
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.enterLibraryAction("yawn", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.enterLibraryAction("laugh_big", { priority: 1, ignorePolicy: true })).toBe(true);

        const enqueues = entries("[body] enqueue");
        expect(enqueues).toHaveLength(2);
        expect(enqueues[0].args[0]).toMatchObject({ kind: "action", id: "yawn", priority: 0, source: "manual" });
        expect(enqueues[1].args[0]).toMatchObject({ kind: "action", id: "laugh_big", priority: 1, source: "manual" });
        expect(typeof (enqueues[0].args[0] as { seq?: unknown }).seq).toBe("number");

        // 动作 A 自然结束：泵送按 (priority, seq) 出队 yawn，写 dequeue 日志。
        let guard = 0;
        while (body.snapshot().libraryForm?.templateId === "small_nod" && guard++ < 500) body.tick(16);
        expect(body.snapshot().libraryForm?.templateId).toBe("yawn");
        const dequeues = entries("[body] dequeue");
        expect(dequeues.length).toBeGreaterThanOrEqual(1);
        expect(dequeues[0].args[0]).toMatchObject({ kind: "action", id: "yawn", priority: 0, source: "manual" });
        expect(typeof (dequeues[0].args[0] as { seq?: unknown }).seq).toBe("number");

        // yawn 播放中再排一项，然后取消：清空队列并写 clear-queue 日志。
        expect(body.enterLibraryAction("hop_joy", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.debugState().pendingQueue.length).toBeGreaterThan(0);
        expect(body.cancelLibraryForeground()).toBe(true);
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(body.snapshot().libraryForm?.templateId).toBe("yawn"); // 当前形优雅退出，不硬切
        const cleared = entries("[body] clear-queue").at(-1);
        expect(cleared?.args[0]).toMatchObject({ reason: "cancel-library", count: 2 });
    });

    it("被策略拒绝的队列动作记录 library_unavailable 后继续泵送后续项", () => {
        // 找一个“平静允许、喜悦不允许”的真实动作，以及对应档位。
        const profiles = ["anime", "realistic", "streamer"] as const;
        let picked: { profile: (typeof profiles)[number]; onlyCalm: string } | null = null;
        for (const profile of profiles) {
            const calmAllowed = listLibraryActions(profile, "calm").filter((a) => a.allowed).map((a) => a.id);
            const joyAllowed = new Set(listLibraryActions(profile, "joy").filter((a) => a.allowed).map((a) => a.id));
            const onlyCalm = calmAllowed.find((id) => !joyAllowed.has(id));
            if (onlyCalm) {
                picked = { profile, onlyCalm };
                break;
            }
        }
        expect(picked).not.toBeNull();
        if (!picked) return;

        const { body } = joyBody({ profile: picked.profile });
        // 先强切到 calm（joy 已在播，new setEmotionSpirit 会直接重定向落定）。
        expect(body.setEmotionSpirit("calm", { priority: 0 })).toBe(true);
        body.tick(3000);
        expect(body.debugState().transition).toBeNull();
        expect(body.snapshot().emotionSpirit).toBe("calm");

        // 前景动作 A 播放（逻辑神保持 calm）。
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        // X：calm 下允许、joy 下不允许（入队时按当前逻辑神 calm 编译通过）。
        expect(body.enterLibraryAction(picked.onlyCalm, { priority: 2 })).toBe(true);
        // 手动换神 joy(p0)：优先级更高，先出队开始过渡。
        expect(body.requestEmotionSpirit("joy", { priority: 0 })).toBe(true);
        // Y：忽略策略的后续动作（p2，排在 X 之后）。
        expect(body.enterLibraryAction("small_nod", { priority: 2, ignorePolicy: true })).toBe(true);
        expect(body.snapshot().libraryForm?.templateId).toBe("small_nod");
        expect(body.debugState().pendingQueue).toHaveLength(3);

        // 等 A 结束 → joy 过渡开始 → 落定后泵送：X 在 joy 下编译失败记 library_unavailable，继续启动 Y。
        let guard = 0;
        while (body.debugState().transition === null && guard++ < 500) body.tick(16);
        expect(body.debugState().transition).not.toBeNull();
        while ((body.debugState().transition !== null || body.snapshot().libraryForm?.templateId !== "small_nod") && guard++ < 3000) {
            body.tick(16);
        }
        expect(body.snapshot().libraryForm?.templateId).toBe("small_nod");
        expect(body.snapshot().emotionSpirit).toBe("joy");
        expect(body.debugState().pendingQueue).toEqual([]);
        // X 的拒绝已记录（随后 Y 成功启动会 clearReject，故以日志为准）。
        expect(entries("[body] reject").some((entry) => {
            const payload = entry.args[0] as { code?: string; priority?: number };
            return payload.code === "library_unavailable" && payload.priority === 2;
        })).toBe(true);
        // 出队顺序：joy(p0) → X(p2) → Y(p2)。
        expect(entries("[body] dequeue").map((entry) => {
            const payload = entry.args[0] as { kind?: string; id?: string };
            return `${payload.kind}:${payload.id}`;
        })).toEqual(expect.arrayContaining(["emotion:joy", `action:${picked.onlyCalm}`, "action:small_nod"]));
        expect(body.debugState().lastReject).toBeNull();
    });
});

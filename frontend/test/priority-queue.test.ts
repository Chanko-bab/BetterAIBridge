import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../src/emotion-visual/tether/runtime";
import { DynamicsLayer } from "../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../src/emotion-visual/body";
import { createDebugEmotionValues } from "../src/emotion-visual/body/debug-emotion";

function fakeRuntime(): CoordRuntime {
    const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
    return new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
}

function speakingBody() {
    const rt = fakeRuntime();
    const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms: true, rng: () => 0.5 });
    const values = createDebugEmotionValues();
    values.joy = 8000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
    return { body, rt };
}

describe("前景形队列与显式抢占", () => {
    beforeEach(() => {
        vi.spyOn(console, "debug").mockImplementation(() => {});
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("动作播放期间同/低优先级动作入队不硬切，A 自然 exit 后按 (priority, seq) 播放 B", () => {
        const { body } = speakingBody();
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.enterLibraryAction("yawn", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.enterLibraryAction("laugh_big", { priority: 1, ignorePolicy: true })).toBe(true);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod" });
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "yawn", priority: 0, source: "manual" }),
            expect.objectContaining({ kind: "action", id: "laugh_big", priority: 1, source: "manual" }),
        ]);
        // A 继续推进；直到 A 结束前不会切到 B
        body.tick(100);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod" });
        let guard = 0;
        while (body.snapshot().libraryForm?.templateId === "small_nod" && guard++ < 500) body.tick(16);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "yawn" }); // p0 先于 p1
        expect(body.debugState().pendingQueue).toEqual([expect.objectContaining({ kind: "action", id: "laugh_big" })]);
        while (body.snapshot().libraryForm?.templateId === "yawn" && guard++ < 1000) body.tick(16);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "laugh_big" });
        expect(body.debugState().pendingQueue).toEqual([]);
    });

    it("自动动作在前景忙时被拒绝且不入队（即使 p2 更弱）；auto 永不抢占", () => {
        const { body } = speakingBody();
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.enterLibraryAction("yawn", { priority: 2, source: "auto", ignorePolicy: true })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "foreground_busy" });
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod" });
    });

    it("只有 debug + allowPreempt 才可抢占当前动作；抢占不清空已排队的动作；非 debug 的 allowPreempt 无效", () => {
        const { body } = speakingBody();
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.enterLibraryAction("yawn", { priority: 0, ignorePolicy: true })).toBe(true);
        // manual + allowPreempt 无效：照常入队
        expect(body.enterLibraryAction("laugh_big", { priority: 0, allowPreempt: true, ignorePolicy: true })).toBe(true);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod" });
        expect(body.debugState().pendingQueue).toHaveLength(2);
        // debug + allowPreempt 立即替换，队列保留
        expect(body.enterLibraryAction("laugh_big", { priority: 0, source: "debug", allowPreempt: true, ignorePolicy: true })).toBe(true);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "laugh_big" });
        expect(body.debugState().pendingQueue).toEqual([
            expect.objectContaining({ kind: "action", id: "yawn" }),
            expect.objectContaining({ kind: "action", id: "laugh_big" }),
        ]);
        const preemptLog = (console.debug as unknown as { mock: { calls: unknown[][] } }).mock.calls
            .some((args) => args[0] === "[body] preempt");
        expect(preemptLog).toBe(true);
    });

    it("solo 下任何动作（含 debug 抢占）都被拒绝为 solo；动作中进入独显被拒；静态核对不触发队列抢占", () => {
        const { body } = speakingBody();
        expect(body.setSoloLayer("posture")).toBe(true);
        expect(body.enterLibraryAction("yawn", { priority: 0, source: "debug", allowPreempt: true, ignorePolicy: true })).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "solo" });
        expect(body.setSoloLayer(null)).toBe(true);
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.setSoloLayer("posture")).toBe(false); // 既有门禁：前景形中不可进独显
    });

    it("setEmotionSpirit 立即取消动作并清空队列；cancelLibraryForeground 清空队列并让动作优雅退出", () => {
        const { body } = speakingBody();
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.enterLibraryAction("yawn", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.setEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.debugState().pendingQueue).toEqual([]);
        expect(body.snapshot().emotionSpirit).toBe("love");

        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.enterLibraryAction("yawn", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.cancelLibraryForeground()).toBe(true);
        expect(body.debugState().pendingQueue).toEqual([]); // 取消立即清空积压（不执行 yawn）
        let guard = 0;
        while (body.snapshot().libraryForm && guard++ < 1000) body.tick(16);
        expect(body.snapshot().libraryForm).toBeNull();
        // 现有取消语义：library 前景形走既有 forcedExit 优雅退出，exit 完成后归位默认动态形
        // （不是 null，也不得残留 lib_action_* 或执行已清空的 yawn）。
        expect(body.snapshot().form).not.toMatch(/^lib_action_/);
        expect(body.snapshot().formKind).toBe("dynamic");
        expect(body.debugState().pendingQueue).toEqual([]);
    });

    it("队列去重与重入保护：同一请求重复入队只保留一项；泵送期间不被递归触发", () => {
        const { body } = speakingBody();
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.enterLibraryAction("yawn", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.enterLibraryAction("yawn", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.debugState().pendingQueue).toEqual([expect.objectContaining({ kind: "action", id: "yawn" })]);
        let guard = 0;
        while (body.snapshot().libraryForm?.templateId === "small_nod" && guard++ < 500) body.tick(16);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "yawn" });
        let guard2 = 0;
        while (body.snapshot().libraryForm && guard2++ < 1000) body.tick(16);
        expect(body.snapshot().libraryForm).toBeNull();
    });
});

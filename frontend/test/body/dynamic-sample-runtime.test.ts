import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { listDynamicModes } from "../../src/emotion-visual/body/runtime/dynamic-logic";

function makeRuntime(): {rt: CoordRuntime; body: (options: Record<string, unknown>) => BodyRuntime} {
    const host: RuntimeHost = {hasParam: () => true, writeParam: () => undefined};
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer(undefined, {seed: 1}));
    return {
        rt,
        body: (options) => new BodyRuntime(rt, {
            initialSpirit: "joy",
            profile: "anime",
            dynamicForms: true,
            formlessMs: 50,
            ...options,
        } as never),
    };
}

describe("BodyRuntime 动态逻辑调度（不复播同一动作）", () => {
    it("挂载走按神动态逻辑：dynamicMode 带模式/理由/阶段，旧的 dynamicSample/dynamicCycle 不再使用", () => {
        const {body: make} = makeRuntime();
        const b = make({});
        const snap = b.snapshot();
        expect(snap.formKind).toBe("dynamic");
        expect(snap.dynamicMode).toMatchObject({ spiritId: "joy", layerPhase: "enter" });
        expect(snap.dynamicMode!.modeId).toBeTruthy();
        expect(snap.dynamicMode!.reason).toBeTruthy();
        expect(snap.dynamicSample).toBeNull();
        expect(snap.dynamicCycle).toBeNull();
        expect(b.debugState().dynamicSample).toBeNull();
        expect(b.debugState().dynamicCycle).toBeNull();
    });

    it("连续 60s：模式序列按逻辑切换、不立即重复、不固定循环；form 仍是动态 legacy id", () => {
        const {body: make} = makeRuntime();
        const b = make({});
        const modesBySpirit = new Map(listDynamicModes("joy").map((m) => [m.modeId, m]));
        const seq: string[] = [];
        for (let i = 0; i < 300; i += 1) {
            b.tick(200);
            const mode = b.snapshot().dynamicMode?.modeId;
            if (mode && mode !== seq[seq.length - 1]) seq.push(mode);
        }
        expect(seq.length).toBeGreaterThan(3);
        for (let i = 1; i < seq.length; i += 1) expect(seq[i]).not.toBe(seq[i - 1]);
        for (const id of seq) expect(modesBySpirit.has(id), id).toBe(true);
        // 不是固定 2 周期/固定 3 周期；至少出现 3 种不同模式。
        expect(new Set(seq).size).toBeGreaterThanOrEqual(3);
        expect(b.snapshot().formKind).toBe("dynamic");
    });

    it("动作结束后不回到原动态循环，而是按逻辑取下一段动态模式", () => {
        const {body: make} = makeRuntime();
        const b = make({});
        const before = b.snapshot().dynamicMode!.modeId;
        expect(b.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        for (let i = 0; i < 50 && b.snapshot().libraryForm; i += 1) b.tick(200);
        const after = b.snapshot();
        expect(after.libraryForm).toBeNull();
        expect(after.formKind).toBe("dynamic");
        expect(after.dynamicMode).toMatchObject({ spiritId: "joy" });
        expect(after.dynamicMode!.modeId).not.toBe(before);
    });

    it("换神后挂目标神的动态逻辑 entry；切档保留同一模式语义只改质感", () => {
        const {body: make} = makeRuntime();
        const b = make({profile: "anime"});
        expect(b.setEmotionSpirit("sadness", { priority: 0 })).toBe(true);
        for (let i = 0; i < 30 && b.snapshot().formless; i += 1) b.tick(100);
        const sad = b.snapshot();
        expect(sad.dynamicMode).toMatchObject({ spiritId: "sadness", layerPhase: "enter" });
        expect(sad.formKind).toBe("dynamic");
        // 切档不换神、不换动态模式语义；只改幅度/时长质感。
        expect(b.setProfile("realistic")).toBe(true);
        expect(b.snapshot().dynamicMode).toMatchObject({ spiritId: "sadness" });
        expect(b.snapshot().formKind).toBe("dynamic");
    });

    it("主播档动态逻辑固定为演员逻辑，不随情绪神切换", () => {
        const {body: make} = makeRuntime();
        const b = make({ profile: "streamer" });
        expect(b.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        for (let i = 0; i < 70 && b.snapshot().formless; i += 1) b.tick(100);
        const joy = b.snapshot();
        expect(joy.dynamicMode).toMatchObject({ spiritId: "calm" });
        expect(b.setEmotionSpirit("sadness", { priority: 0 })).toBe(true);
        for (let i = 0; i < 70 && b.snapshot().formless; i += 1) b.tick(100);
        expect(b.snapshot().dynamicMode).toMatchObject({ spiritId: "calm" });
        expect(b.snapshot().formKind).toBe("dynamic");
    });
});

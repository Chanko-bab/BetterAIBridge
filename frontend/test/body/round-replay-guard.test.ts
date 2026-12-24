import {describe, expect, it} from "vitest";
import {CoordRuntime, type RuntimeHost} from "../../src/emotion-visual/tether/runtime/runtime";
import {DynamicsLayer} from "../../src/emotion-visual/tether/dynamics";
import {BodyRuntime} from "../../src/emotion-visual/body";

function fakeHost(): RuntimeHost {
    return {hasParam: () => true, writeParam: () => undefined};
}

function makeBody(options: ConstructorParameters<typeof BodyRuntime>[1] = {}) {
    const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, {
        initialSpirit: "joy",
        profile: "anime",
        dynamicForms: false,
        autoActionIds: [],
        autoActionIntervalMs: [100000, 100000],
        rng: () => 0.5,
        ...options,
    });
    return body;
}

describe("本轮形去重：同一前景形一轮只播一次", () => {
    it("动作形：本轮第二次同 ID 被拒绝（round_replay），换形可播，轮结束清空", () => {
        const body = makeBody();
        body.beginActionRound();
        expect(body.enterLibraryAction("small_nod", {priority: 0, ignorePolicy: true})).toBe(true);
        expect(body.actionPlayedThisRound("small_nod")).toBe(true);
        body.tick(5000);
        expect(body.snapshot().libraryForm).toBeNull();

        expect(body.enterLibraryAction("small_nod", {priority: 0, ignorePolicy: true})).toBe(false);
        expect(body.debugState().lastReject?.code).toBe("round_replay");
        expect(body.enterLibraryAction("nod_deep", {priority: 0, ignorePolicy: true})).toBe(true);
        expect(body.actionPlayedThisRound("nod_deep")).toBe(true);
        body.tick(5000);

        body.endActionRound();
        body.beginActionRound();
        expect(body.enterLibraryAction("small_nod", {priority: 0, ignorePolicy: true})).toBe(true);
    });

    it("空闲自动动作（tick 自动调度）在本轮不重播已播形；轮结束后恢复", () => {
        const body = makeBody({autoActionIds: ["small_nod"], autoActionIntervalMs: [1000, 1000]});
        body.tick(100);
        body.beginActionRound();
        expect(body.enterLibraryAction("small_nod", {priority: 0, ignorePolicy: true})).toBe(true);
        body.tick(5000);
        expect(body.snapshot().libraryForm).toBeNull();
        body.tick(1000);
        // 自动调度到了也不得重播本轮已播形。
        expect(body.snapshot().libraryForm?.templateId).not.toBe("small_nod");
        body.endActionRound();
        body.tick(1000);
        expect(body.snapshot().libraryForm?.templateId).toBe("small_nod");
    });

    it("旧形名经 action 别名同样按本轮已播集合拦截", () => {
        const body = makeBody();
        body.beginActionRound();
        const first = body.enterForm("look_away", {priority: 0, ignorePolicy: true});
        expect(first).toBe(true);
        expect(body.actionPlayedThisRound("glance_left")).toBe(true);
        body.tick(5000);
        expect(body.enterForm("look_away", {priority: 0, ignorePolicy: true})).toBe(false);
        expect(body.debugState().lastReject?.code).toBe("round_replay");
    });
});

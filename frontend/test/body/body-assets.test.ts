import { describe, expect, it, vi } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime, loadBodyCatalog, validateBodyCatalog, type BodyAssetPort, type BodyCatalog } from "../../src/emotion-visual/body";
import { createExpression } from "../../src/live2d/stage/expression";
import { createBodyAssetPort } from "../../src/emotion-visual/body/runtime/assets";
import { motionCapabilities, parseMotionId } from "../../src/live2d/stage/motion";
import type { ExpressionSpec } from "../../src/live2d/stage/types";

function fakeHost(): RuntimeHost {
    return {
        hasParam: () => true,
        writeParam: () => undefined,
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (err?: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

function fakeAssets(expressions: string[], motions: string[]) {
    const shown: Array<string | null> = [];
    const played: string[] = [];
    let stops = 0;
    const pending = deferred<boolean>();
    const port: BodyAssetPort = {
        hasExpression: (id) => expressions.includes(id),
        hasMotion: (id) => motions.includes(id),
        showExpression: (id) => { shown.push(id); },
        playMotion: (id) => { played.push(id); return pending.promise; },
        stopMotion: () => { stops += 1; },
    };
    return { port, shown, played, stops: () => stops, pending };
}

function assetCatalog(): BodyCatalog {
    return {
        version: 1,
        spirits: [
            { id: "g1", label: "一", targets: {}, expressionAsset: "smile" },
            { id: "g2", label: "二", targets: {}, expressionAsset: "sad" },
            { id: "g3", label: "三", targets: {} },
        ],
        forms: [
            {
                id: "ef", label: "表情形", enter: { fromSpirit: "g1", how: { type: "spring" } },
                exit: { toSpirit: "g1", how: { type: "spring" } }, durationMs: 1000,
                curves: { "HeadLine.y": [{ atMs: 0, value: 0.1 }] },
                asset: { kind: "engineExpr", id: "happy", play: "toggle" },
            },
            {
                id: "mf", label: "动作形", enter: { fromSpirit: "g1", how: { type: "spring" } },
                exit: { toSpirit: "g2", how: { type: "spring" } }, durationMs: 5000,
                curves: { "HeadLine.y": [{ atMs: 0, value: 0.1 }] },
                asset: { kind: "engineMotion", id: "wave:0", play: "once" },
            },
        ],
        faces: [
            { id: "fa", label: "资产脸", targets: {}, asset: { kind: "engineExpr", id: "happy", play: "toggle" } },
            { id: "fb", label: "普通脸", targets: { "MouthCornerLine.corner": 0.3 } },
        ],
    };
}

describe("身体资产目录", () => {
    it("接受带资产的形与空 targets 的资产脸，拒绝不匹配的 kind/play", () => {
        expect(validateBodyCatalog(assetCatalog())).toEqual([]);
        const bad = structuredClone(assetCatalog()) as BodyCatalog;
        bad.forms[1].asset = { kind: "engineMotion", id: "wave:0", play: "toggle" };
        expect(validateBodyCatalog(bad).some((e) => e.includes("play"))).toBe(true);

        const badFace = structuredClone(assetCatalog()) as BodyCatalog;
        badFace.faces[0].asset = { kind: "engineMotion", id: "wave:0", play: "once" };
        expect(validateBodyCatalog(badFace).some((e) => e.includes("engineExpr"))).toBe(true);

        const noTargets = structuredClone(assetCatalog()) as BodyCatalog & { faces: Array<Record<string, unknown>> };
        delete noTargets.faces[1].targets;
        expect(validateBodyCatalog(noTargets).length).toBeGreaterThan(0);
    });
});

describe("BodyRuntime 资产通道", () => {
    it("神的 expressionAsset 是 toggle：切神替换、无资产清掉，持续保持不重复调用", () => {
        const assets = fakeAssets(["smile", "sad"], []);
        const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, { catalog: assetCatalog(), initialSpirit: "g1", assets: assets.port });
        expect(body.snapshot().expressionAsset).toBe("smile");
        body.tick(100);
        expect(assets.shown).toEqual(["smile"]);
        body.setSpirit("g2");
        expect(assets.shown).toEqual(["smile", "sad"]);
        expect(body.snapshot().expressionAsset).toBe("sad");
        body.setSpirit("g3");
        expect(assets.shown).toEqual(["smile", "sad", null]);
        expect(body.snapshot().expressionAsset).toBeNull();
    });

    it("资产表情脸覆盖神表情，切换回普通过脸恢复神表情，setFace(null) 清掉", () => {
        const assets = fakeAssets(["smile", "sad", "happy"], []);
        const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, { catalog: assetCatalog(), initialSpirit: "g1", assets: assets.port });
        expect(assets.shown).toEqual(["smile"]);
        body.setFace("fa");
        expect(body.snapshot().expressionAsset).toBe("happy");
        body.setFace("fb");
        expect(body.snapshot().expressionAsset).toBe("smile");
        body.setFace("fa");
        body.setFace(null);
        expect(body.snapshot().expressionAsset).toBe("smile");
    });

    it("形自带表情只在形期间生效，形结束恢复，且不重复调用", () => {
        const assets = fakeAssets(["smile", "happy"], []);
        const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, { catalog: assetCatalog(), initialSpirit: "g1", assets: assets.port });
        expect(body.enterForm("ef")).toBe(true);
        expect(assets.shown).toEqual(["smile", "happy"]);
        body.tick(999);
        expect(assets.shown).toEqual(["smile", "happy"]);
        body.tick(1);
        expect(assets.shown).toEqual(["smile", "happy", "smile"]);
        expect(body.snapshot().form).toBeNull();
    });

    it("形自带 motion 是 once：进入时播放，播完触发退出并进入 exit.toSpirit", async () => {
        const assets = fakeAssets(["smile", "sad"], ["wave:0"]);
        const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, { catalog: assetCatalog(), initialSpirit: "g1", assets: assets.port });
        expect(body.enterForm("mf")).toBe(true);
        expect(assets.played).toEqual(["wave:0"]);
        assets.pending.resolve(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().spirit).toBe("g2");
        expect(body.snapshot().expressionAsset).toBe("sad");
    });

    it("缺资源时降级：不报错、不调用资产通道，形按 durationMs 正常走完", () => {
        const assets = fakeAssets([], []);
        const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, { catalog: assetCatalog(), initialSpirit: "g1", assets: assets.port });
        expect(body.snapshot().expressionAsset).toBeNull();
        expect(body.snapshot().degradedAssets).toContain("expr:smile");
        expect(body.enterForm("mf")).toBe(true);
        expect(assets.played).toEqual([]);
        expect(body.snapshot().degradedAssets).toContain("motion:wave:0");
        body.tick(5000);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().spirit).toBe("g2");
    });

    it("motion 被取消/抢占时调用 stop，旧 Promise 不再完成新形", async () => {
        const assets = fakeAssets(["smile", "sad"], ["wave:0"]);
        const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, { catalog: assetCatalog(), initialSpirit: "g1", assets: assets.port });
        expect(body.enterForm("mf")).toBe(true);
        expect(body.cancelForm()).toBe(true);
        expect(assets.stops()).toBe(1);
        expect(body.snapshot().spirit).toBe("g2");
        assets.pending.resolve(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().spirit).toBe("g2");
    });
});

describe("表情通道冲突矩阵", () => {
    function fakeExpr() {
        const values = new Map<number, number>();
        const masked = new Set<number>();
        return {
            values, masked,
            deps: {
                specs: [] as ExpressionSpec[],
                base: "",
                paramIndex: (id: string) => ({ ParamCheek: 0, ParamAngleX: 1, ParamBodyAngleZ: 2, ParamMouthForm: 3, ParamEyeLOpen: 4 } as Record<string, number>)[id] ?? -1,
                read: (idx: number) => values.get(idx) ?? 0,
                write: (idx: number, value: number) => { values.set(idx, value); },
                mask: (idx: number) => { masked.add(idx); },
            },
        };
    }

    it("表情不得写 ParamCheek、头/身主基线和肢体/呼吸；只写面部参数", () => {
        const f = fakeExpr();
        f.deps.specs = [{
            id: "bad", label: "坏表情",
            params: [
                { id: "ParamCheek", value: 0.8, blend: "Add" },
                { id: "ParamAngleX", value: 20, blend: "Add" },
                { id: "ParamBodyAngleZ", value: 10, blend: "Add" },
                { id: "ParamMouthForm", value: 0.5, blend: "Add" },
                { id: "ParamEyeLOpen", value: 0.2, blend: "Add" },
            ],
        }];
        const expr = createExpression(f.deps);
        expr.set("bad", 1, 60);
        (expr as unknown as { tick: () => void }).tick();
        expect(f.masked.has(0)).toBe(false);
        expect(f.masked.has(1)).toBe(false);
        expect(f.masked.has(2)).toBe(false);
        expect(f.masked.has(3)).toBe(true);
        expect(f.masked.has(4)).toBe(true);
    });
});

describe("身体资产端口", () => {
    it("皮套自带表情走 engine 层通道，不覆盖语义表情", () => {
        const setExpression = vi.fn();
        const setEngineExpression = vi.fn();
        const port = createBodyAssetPort({
            expressions: () => [{ id: "happy" }],
            motions: () => [],
            setExpression,
            setEngineExpression,
            playMotion: () => Promise.resolve(true),
            stopMotion: () => undefined,
        });
        port.showExpression("happy");
        expect(setEngineExpression).toHaveBeenCalledWith("happy", 1, 220);
        expect(setExpression).not.toHaveBeenCalled();
        port.showExpression(null);
        expect(setEngineExpression).toHaveBeenCalledWith("happy", 0, 180);
    });
});

describe("动作能力报告", () => {
    it("列出非 Idle 动作组，排除 Idle；id 解析支持 group:index 与裸 group", () => {
        const model = {
            internalModel: { motionManager: { motionGroups: { Idle: [{}, {}], TapBody: [{}, {}, {}], Empty: [] } } },
            motion: async () => true,
        };
        const caps = motionCapabilities(model);
        expect(caps.map((x) => x.id)).toEqual(["TapBody:0", "TapBody:1", "TapBody:2"]);
        expect(parseMotionId("TapBody:2")).toEqual({ group: "TapBody", index: 2 });
        expect(parseMotionId("TapBody")).toEqual({ group: "TapBody", index: 0 });
        expect(parseMotionId("TapBody:abc")).toBeNull();
    });
});

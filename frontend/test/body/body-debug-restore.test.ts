import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime, type BodyCatalog } from "../../src/emotion-visual/body";

const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };

const catalog: BodyCatalog = {
    version: 1,
    spirits: [
        { id: "g1", label: "一", targets: { "HeadLine.y": 0.4 } },
        { id: "g2", label: "二", targets: { "HeadLine.y": -0.4 } },
    ],
    forms: [
        {
            id: "off", label: "偏", mode: "offset",
            enter: { fromSpirit: "g1", how: { type: "spring" } },
            exit: { toSpirit: "g1", how: { type: "spring" } },
            durationMs: 1000,
            curves: { "HeadLine.y": [{ atMs: 0, value: 0.2 }, { atMs: 1000, value: 0.2 }] },
        },
    ],
    faces: [
        { id: "f1", label: "脸", targets: { "FaceRedLine.red": 0.5 } },
    ],
};

describe("调试预览恢复", () => {
    it("关闭调试后恢复原神、原优先级、原形与脸", () => {
        const runtime = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(runtime, { catalog, initialSpirit: "g1" });
        body.setSpirit("g1", { priority: 0 });
        expect(body.enterForm("off", { priority: 0 })).toBe(true);
        const saved = {
            spirit: "g1", spiritPriority: 0, form: "off", formPriority: 0, face: null,
        };

        expect(body.setSpirit("g2", { priority: 0 })).toBe(true);
        body.setFace("f1");
        expect(body.snapshot().spirit).toBe("g2");
        expect(body.snapshot().face).toBe("f1");

        expect(body.debugRestore(saved)).toBe(true);
        expect(body.snapshot().spirit).toBe("g1");
        expect(body.snapshot().form).toBe("off");
        expect(body.snapshot().face).toBeNull();
        // set* 是直接强入口：不再受基底 priority 门禁，写入 basePriority 后立即落座
        expect(body.setSpirit("g2", { priority: 2 })).toBe(true);
        body.tick(1001);
        expect(body.snapshot().spirit).toBe("g2");
        expect(body.debugState().spiritPriority).toBe(2);
        // 再次恢复仍能还原原神、原形与原优先级
        expect(body.debugRestore(saved)).toBe(true);
        expect(body.snapshot().spirit).toBe("g1");
        expect(body.snapshot().form).toBe("off");
        expect(body.debugState().spiritPriority).toBe(0);
    });
});

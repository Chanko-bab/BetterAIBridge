import { afterEach, describe, expect, it, vi } from "vitest";
import { createExpression } from "../../src/live2d/stage/expression";
import type { ExpressionSpec } from "../../src/live2d/stage/types";

function setup() {
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const values = new Map<number, number>();
    const masked = new Set<number>();
    const specs: ExpressionSpec[] = [
        {
            id: "face",
            label: "脸",
            params: [{ id: "ParamMouthForm", value: 0.5, blend: "Add" }],
        },
        {
            id: "engine",
            label: "引擎表情",
            params: [{ id: "ParamEyeLOpen", value: 0.4, blend: "Add" }],
        },
    ];
    const expr = createExpression({
        specs,
        base: "",
        paramIndex: (id) =>
            ({ ParamMouthForm: 0, ParamEyeLOpen: 1 } as Record<string, number>)[id] ?? -1,
        // 真实引擎每帧从模型当前值读取；测试固定基线 0，避免把上一帧写入叠加进来。
        read: () => 0,
        write: (idx, value) => {
            values.set(idx, value);
        },
        mask: (idx) => {
            masked.add(idx);
        },
    });
    const advance = (ms: number) => {
        now += ms;
        expr.tick();
    };
    return { expr, values, masked, advance };
}

describe("表情层优先级", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("引擎表情激活时暂时压过语义表情；清除后语义表情恢复", () => {
        const { expr, values, masked, advance } = setup();
        expr.set("face", 1, 60);
        for (let i = 0; i < 8; i += 1) advance(50);
        expect(values.get(0)).toBeCloseTo(0.5, 2);

        values.clear();
        masked.clear();
        expr.set("engine", 1, 60, "engine");
        expect(expr.active()).toBe("engine");
        for (let i = 0; i < 8; i += 1) advance(50);
        expect(masked.has(1)).toBe(true);
        expect(masked.has(0)).toBe(false);
        expect(values.has(0)).toBe(false);

        expr.set("engine", 0, 60, "engine");
        for (let i = 0; i < 20; i += 1) advance(50);
        expect(expr.active()).toBe("face");
        expect(values.get(0)).toBeCloseTo(0.5, 2);
    });

    it("设置引擎表情不清空语义表情目标；语义表情切换会清掉旧语义目标", () => {
        const { expr } = setup();
        expr.set("face", 1, 60);
        expr.set("engine", 1, 60, "engine");
        expect(expr.debug().find((item) => item.id === "face")?.target).toBeGreaterThan(0.5);
        expect(expr.debug().find((item) => item.id === "engine")?.target).toBe(1);

        expr.set("face", 1, 60);
        expect(expr.debug().find((item) => item.id === "engine")?.target).toBe(0);
    });

    it("O-06：旧「表情强度」配置已删，全局权重固定 1（只保留表情自身 weight）", () => {
        vi.spyOn(performance, "now").mockImplementation(() => 1000);
        const expr = createExpression({
            specs: [
                {id: "plain", label: "普通", params: [{id: "ParamMouthForm", value: 0.5, blend: "Add"}]},
                {id: "half", label: "半权", weight: 0.5, params: [{id: "ParamMouthForm", value: 0.5, blend: "Add"}]},
            ],
            base: "",
            paramIndex: () => 0,
            read: () => 0,
            write: () => undefined,
            mask: () => undefined,
        });
        expr.set("plain", 1, 60);
        expect(expr.debug().find((item) => item.id === "plain")?.target).toBe(1);
        expr.set("half", 1, 60);
        expect(expr.debug().find((item) => item.id === "half")?.target).toBe(0.5);
        // 显式调用 weight 参数仍生效；不存在隐藏的全局「表情强度」乘数。
        expr.set("plain", 0.5, 60);
        expect(expr.debug().find((item) => item.id === "plain")?.target).toBe(0.5);
    });
});

import { describe, expect, it } from "vitest";
import {
    DEBUG_EMOTION_KEYS,
    createDebugEmotionValues,
    projectEmotionSpirit,
} from "../../src/emotion-visual/body/shared/debug-emotion";
import type { SpiritSpec } from "../../src/emotion-visual/body/shared/types";

const spirits: SpiritSpec[] = [
    { id: "neutral", label: "自然", targets: {}, emotion: [] },
    { id: "g1", label: "甲", targets: {}, emotion: ["joy"] },
    { id: "g2", label: "乙", targets: {}, emotion: ["fear", "anger"] },
];

describe("调试情绪投影", () => {
    it("应有 12 条情绪，初始全部在中点", () => {
        expect(DEBUG_EMOTION_KEYS).toHaveLength(12);
        const values = createDebugEmotionValues();
        expect(Object.values(values)).toEqual(Array(12).fill(5000));
    });

    it("全部居中时回自然", () => {
        expect(projectEmotionSpirit(spirits, createDebugEmotionValues())).toBe("neutral");
    });

    it("选择高于中点幅度最大的关联情绪对应的神", () => {
        const values = createDebugEmotionValues();
        values.joy = 6000;
        values.fear = 8000;
        expect(projectEmotionSpirit(spirits, values)).toBe("g2");
        values.joy = 9000;
        expect(projectEmotionSpirit(spirits, values)).toBe("g1");
    });

    it("无神关联情绪时回自然", () => {
        expect(projectEmotionSpirit([spirits[0]], createDebugEmotionValues())).toBe("neutral");
    });
});

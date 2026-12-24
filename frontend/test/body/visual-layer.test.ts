import { describe, expect, it } from "vitest";
import { bodyCatalog } from "../../src/emotion-visual/body";
import {
    EYE_ORDER,
    HEAD_LAYOUT,
    buildPostureVisualGroups,
    expressionLineLabels,
    parsePoseCase,
    postureVisualCount,
} from "../../src/emotion-visual/body/runtime/visual-layer";

describe("调试抽屉视觉层姿态分组", () => {
    const lowers = bodyCatalog.lowerSpirits ?? [];

    it("只把 visualDimension=posture 放进眼线→头线 3×3 矩阵", () => {
        const groups = buildPostureVisualGroups(lowers);
        expect(groups.map((group) => group.eye)).toEqual([...EYE_ORDER]);
        expect(postureVisualCount(lowers)).toBe(46);
        // 清理后姿态下位神按 (头,眼) 去重后落在 43 个格子；多解读条目共用格子。
        expect(groups.reduce((sum, group) => sum + group.count, 0)).toBe(43);
        for (const group of groups) {
            expect(group.cells.map((cell) => cell.head)).toEqual([...HEAD_LAYOUT]);
            for (const cell of group.cells) {
                if (!cell.lower) continue;
                expect(cell.lower.visualDimension).toBe("posture");
                expect(parsePoseCase(cell.lower.caseId)).toEqual({ head: cell.head, eye: group.eye });
            }
        }
        const nw = groups.find((group) => group.eye === "NW")!;
        expect(nw.cells.find((cell) => cell.head === "N")?.lower?.id).toBe("joy_pose_N_NW");
        expect(() => parsePoseCase("pose_X_X")).not.toThrow();
        expect(parsePoseCase("pose_X_X")).toBeNull();
    });

    it("表情下位神按 case 目标提取参与提线", () => {
        const playful = lowers.find((lower) => lower.id === "joy_expr_playful")!;
        expect(expressionLineLabels(playful, bodyCatalog)).toEqual(["双眉线", "笑眼线", "嘴型线"]);
        const neutral = lowers.find((lower) => lower.id === "calm_expr_neutral")!;
        expect(expressionLineLabels(neutral, bodyCatalog)).toEqual([]);
    });
});

import { describe, expect, it } from "vitest";
import { retimePath } from "../src/emotion-visual/body/form-plan";
import type { FormPath } from "../src/emotion-visual/body/types";

describe("形时间重采样", () => {
    it("retimePath 将关键帧时间缩放到实际相位时长并保留值", () => {
        const path: FormPath = {
            "HeadLine.y": [
                { atMs: 0, value: 0 },
                { atMs: 100, value: 0.8 },
                { atMs: 200, value: 0 },
            ],
        };
        const retimed = retimePath(path, 360)!;
        expect(retimed["HeadLine.y"].map((k) => k.atMs)).toEqual([0, 180, 360]);
        expect(retimed["HeadLine.y"].map((k) => k.value)).toEqual([0, 0.8, 0]);
    });
});

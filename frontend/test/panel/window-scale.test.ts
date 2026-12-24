import {describe, expect, it} from "vitest";
import {PANEL_DESIGN_HEIGHT, PANEL_DESIGN_WIDTH, PANEL_FULLSCREEN_ZOOM, panelWindowScale} from "../../src/panel/shell/window-scale";

describe("全屏基准窗口等比缩放", () => {
    it("设计基准为 1280×720 逻辑画布，全屏 1.5 倍到 1920×1080", () => {
        expect([PANEL_DESIGN_WIDTH, PANEL_DESIGN_HEIGHT]).toEqual([1280, 720]);
        expect(PANEL_FULLSCREEN_ZOOM).toBe(1.5);
        expect(PANEL_DESIGN_WIDTH * PANEL_FULLSCREEN_ZOOM).toBe(1920);
        expect(PANEL_DESIGN_HEIGHT * PANEL_FULLSCREEN_ZOOM).toBe(1080);
    });

    it("全屏 1:1；不同窗口尺寸按同一比例缩放不重排", () => {
        expect(panelWindowScale(1920, 1080)).toBe(1);
        expect(panelWindowScale(1180, 780)).toBeCloseTo(1180 / 1920, 8);
        expect(panelWindowScale(1440, 900)).toBeCloseTo(1440 / 1920, 8);
        expect(panelWindowScale(2560, 1440)).toBeCloseTo(2560 / 1920, 8);
        // 16:10/非16:9窗口：按宽缩放并填满高度，不做 min-fit 居中留白。
        expect(panelWindowScale(1920, 900)).toBe(1);
        expect(panelWindowScale(1440, 900)).toBeCloseTo(0.75, 8);
        expect(panelWindowScale(0, 0)).toBe(1);
    });
});

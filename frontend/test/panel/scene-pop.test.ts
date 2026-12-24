import {describe, expect, it} from "vitest";
import {placeScenePop} from "../../src/panel/settings/scene";

// 场景历史气泡的位置只由这个纯函数决定（浏览器里 left/top 即视口坐标）。
// 这里钉住“贴按钮、下方放不下翻上方、横纵都不出窗”三条约束；
// zoom / page-in 动画下不漂移由「气泡挂在 <html> 下」保证，见 scene.ts 注释。
const pop = {width: 132, height: 58};

describe("场景历史气泡定位", () => {
    it("默认贴在按钮下方 6px，并与按钮左缘对齐", () => {
        const pos = placeScenePop({left: 287, top: 543, bottom: 562}, pop, {width: 1180, height: 780});
        expect(pos).toEqual({left: 287, top: 568, placement: "below"});
    });

    it("靠右缘时向左收，右侧留 8px，不出窗", () => {
        const pos = placeScenePop({left: 1100, top: 100, bottom: 120}, pop, {width: 1180, height: 780});
        expect(pos.left).toBe(1180 - 8 - 132);
        expect(pos.left + pop.width).toBeLessThanOrEqual(1180 - 8);
        expect(pos.placement).toBe("below");
    });

    it("靠左缘时向右收，左侧留 8px", () => {
        const pos = placeScenePop({left: 2, top: 100, bottom: 120}, pop, {width: 1180, height: 780});
        expect(pos.left).toBe(8);
    });

    it("下方放不下时翻到按钮上方", () => {
        const pos = placeScenePop({left: 287, top: 610, bottom: 630}, pop, {width: 1180, height: 650});
        expect(pos.placement).toBe("above");
        expect(pos.top).toBe(610 - 6 - 58);
        expect(pos.top).toBeGreaterThanOrEqual(8);
        expect(pos.top + pop.height).toBeLessThanOrEqual(650 - 8);
    });

    it("上下都放不下时选空间更大的一侧，并整体夹在视口内", () => {
        const viewport = {width: 400, height: 100};
        const pos = placeScenePop({left: 120, top: 60, bottom: 80}, pop, viewport);
        // 上方 52px 空间 > 下方 12px：翻到上方并贴住上边距。
        expect(pos.placement).toBe("above");
        expect(pos.top).toBe(8);
        expect(pos.top).toBeGreaterThanOrEqual(8);
        expect(pos.top + pop.height).toBeLessThanOrEqual(viewport.height - 8);
    });

    it("气泡比视口还高时也只从视口上边距开始，不会跑到窗口外", () => {
        const viewport = {width: 400, height: 120};
        const tall = {width: 132, height: 200};
        const pos = placeScenePop({left: 120, top: 40, bottom: 60}, tall, viewport);
        expect(pos.top).toBe(8);
        expect(pos.left).toBeGreaterThanOrEqual(8);
        expect(pos.left + tall.width).toBeLessThanOrEqual(viewport.width - 8);
    });

    it("视口比气泡还窄时从左 8px 开始；实际宽度由 CSS max-width 兜底", () => {
        const pos = placeScenePop({left: 30, top: 10, bottom: 30}, {width: 260, height: 40}, {width: 200, height: 200});
        expect(pos.left).toBe(8);
    });
});

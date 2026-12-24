import {describe, expect, it} from "vitest";
import {
    MIN_WINDOW_SIZE,
    WINDOW_PRESETS,
    findWindowPreset,
    fitWindowToScreen,
    formatWindowSize,
    normalizeWindowedSize,
    normalizeWindowedRect,
    pickWorkArea,
    STANDARD_WINDOW_SIZE,
    windowedTargetSize,
} from "../../src/panel/shell/window-size";

const work = (x: number, y: number, width: number, height: number) => ({x, y, width, height});

describe("窗口尺寸预设", () => {
    it("三个预设的尺寸固定为紧凑/标准/宽屏", () => {
        expect(WINDOW_PRESETS.map((p) => [p.id, p.width, p.height])).toEqual([
            ["compact", 960, 620],
            ["standard", 1180, 780],
            ["wide", 1440, 900],
            ["fullscreen", 1920, 1080],
        ]);
    });

    it("按实际尺寸匹配预设并格式化显示", () => {
        expect(findWindowPreset(1180, 780)?.id).toBe("standard");
        expect(findWindowPreset(1200, 800)).toBeUndefined();
        expect(formatWindowSize(960, 620)).toBe("960 × 620");
    });
});

describe("窗口化恢复：标准 / 上一次非全屏大小", () => {
    it("没有有效上次大小时回标准", () => {
        expect(windowedTargetSize(null)).toEqual(STANDARD_WINDOW_SIZE);
        expect(windowedTargetSize({width: 100, height: 100})).toEqual(STANDARD_WINDOW_SIZE);
    });

    it("紧凑/标准/宽屏可作为上次非全屏大小；整屏/最大化历史尺寸被丢弃", () => {
        expect(normalizeWindowedSize({width: 960, height: 620})).toEqual({width: 960, height: 620});
        expect(normalizeWindowedSize({width: 1440, height: 900})).toEqual({width: 1440, height: 900});
        expect(normalizeWindowedSize({width: 1920, height: 1080})).toBeNull();
        expect(normalizeWindowedSize({width: 1920, height: 1040})).toBeNull();
        expect(windowedTargetSize({width: 1920, height: 1040})).toEqual(STANDARD_WINDOW_SIZE);
    });

    it("窗口化位置随上次非全屏记忆；旧的无位置记录仍保留大小", () => {
        expect(normalizeWindowedRect({x: 320, y: 140, width: 1180, height: 780}))
            .toEqual({x: 320, y: 140, width: 1180, height: 780});
        expect(normalizeWindowedRect({width: 1440, height: 900})).toEqual({width: 1440, height: 900});
        expect(normalizeWindowedRect({x: 5, y: 5, width: 1920, height: 1040})).toBeNull();
    });
});

describe("窗口落位", () => {
    it("放得下时保持左上角不动", () => {
        const current = {x: 120, y: 80, width: 1180, height: 780};
        const result = fitWindowToScreen(current, {width: 960, height: 620}, [work(0, 0, 1920, 1040)]);
        expect(result).toEqual({x: 120, y: 80, width: 960, height: 620});
    });

    it("贴右边/下边时只平移必要的距离", () => {
        const current = {x: 1000, y: 700, width: 960, height: 620};
        const result = fitWindowToScreen(current, {width: 1180, height: 780}, [work(0, 0, 1920, 1040)]);
        expect(result).toEqual({x: 740, y: 260, width: 1180, height: 780});
    });

    it("屏幕放不下预设时压到工作区大小，仍不低于最小尺寸", () => {
        const current = {x: 0, y: 0, width: 1180, height: 780};
        const small = fitWindowToScreen(current, {width: 1440, height: 900}, [work(0, 0, 1366, 728)]);
        expect(small.width).toBe(1366);
        expect(small.height).toBe(728);

        const tiny = fitWindowToScreen(current, {width: 1440, height: 900}, [work(0, 0, 800, 500)]);
        expect(tiny.width).toBe(MIN_WINDOW_SIZE.width);
        expect(tiny.height).toBe(MIN_WINDOW_SIZE.height);
    });

    it("优先选择重叠面积最大的屏幕，支持负坐标副屏", () => {
        const current = {x: -1700, y: 100, width: 1180, height: 780};
        const screens = [work(0, 0, 1920, 1040), work(-1920, 0, 1920, 1040)];
        expect(pickWorkArea(screens, current)).toEqual(screens[1]);
        const result = fitWindowToScreen(current, {width: 1440, height: 900}, screens);
        expect(result).toEqual({x: -1700, y: 100, width: 1440, height: 900});
    });

    it("窗口完全在屏幕外时选最近的屏幕并把它拉回可见范围", () => {
        const current = {x: 3000, y: -500, width: 960, height: 620};
        const screens = [work(0, 0, 1920, 1040), work(1920, 0, 1920, 1040)];
        const result = fitWindowToScreen(current, {width: 960, height: 620}, screens);
        expect(result.x).toBeLessThanOrEqual(1920 + 1920 - 960);
        expect(result.y).toBeGreaterThanOrEqual(0);
    });

    it("没有屏幕信息时保留当前位置，尺寸仍不低于下限", () => {
        const current = {x: 42, y: 24, width: 1180, height: 780};
        const result = fitWindowToScreen(current, {width: 300, height: 200}, []);
        expect(result).toEqual({x: 42, y: 24, width: 960, height: 620});
    });
});

import {describe, expect, it} from "vitest";
import {
    PANEL_DESIGN_HEIGHT,
    PANEL_DESIGN_WIDTH,
    RESIZE_IDLE_MS,
    applyWindowScale,
    installWindowScale,
    panelVisualSize,
    panelWindowScale,
    type WindowScaleTarget,
} from "../src/panel/window-scale";

// 控制面板窗口等比缩放：拖窗口时不重排结构，只改一个 scale。
// 纯函数覆盖 960×620 / 1180×780 / 1440×900 三个预设与任意宽高比；install 覆盖
// resize 合并到 rAF、is-resizing 生命周期与卸装。

describe("控制面板设计画布与适配系数", () => {
    it("设计画布就是标准窗预设 1180×780", () => {
        expect([PANEL_DESIGN_WIDTH, PANEL_DESIGN_HEIGHT]).toEqual([1180, 780]);
    });

    it("三个窗口预设：紧凑缩到 ~0.795，标准=1，宽屏放大到 ~1.154", () => {
        expect(panelWindowScale(960, 620)).toBeCloseTo(620 / 780, 10);
        expect(panelWindowScale(1180, 780)).toBe(1);
        expect(panelWindowScale(1440, 900)).toBeCloseTo(900 / 780, 10);
    });

    it("取宽高里更紧的一边：宽高比不等于画布时也不裁切、不变形", () => {
        // 宽扁窗口：受高度限制
        expect(panelWindowScale(1300, 650)).toBeCloseTo(650 / 780, 10);
        // 窄高窗口：受宽度限制
        expect(panelWindowScale(1000, 1400)).toBeCloseTo(1000 / 1180, 10);
        const cases: [number, number][] = [[960, 620], [1000, 700], [1180, 780], [1440, 900], [1920, 1080], [1000, 1600], [4000, 900]];
        for (const [w, h] of cases) {
            const visual = panelVisualSize(w, h);
            expect(visual.width).toBeLessThanOrEqual(w + 1e-6);
            expect(visual.height).toBeLessThanOrEqual(h + 1e-6);
            expect(visual.width / visual.height).toBeCloseTo(1180 / 780, 9);
            // 至少一边贴满：把画布尽量放大，不留无谓空白
            expect(Math.abs(visual.width - w) < 1e-6 || Math.abs(visual.height - h) < 1e-6).toBe(true);
        }
    });

    it("任意窗口尺寸下内部布局宽度不变（只缩放，不重排）", () => {
        // 布局宽度是 1180px 设计像素（除以字号档），与窗口宽无关；缩放只发生在 transform。
        const logical = (uiZoom: number) => ({w: PANEL_DESIGN_WIDTH / uiZoom, h: PANEL_DESIGN_HEIGHT / uiZoom});
        expect(logical(1)).toEqual({w: 1180, h: 780});
        expect(logical(1.2).w).toBeCloseTo(1180 / 1.2, 10);
        // 视觉尺寸始终是「窗口适配系数 × 1180×780」，字号档只改变内部逻辑宽度，不改变窗口占位。
        for (const [w, h] of [[960, 620], [1180, 780], [1440, 900]]) {
            const scaled = panelVisualSize(w, h);
            const zoom = 1.2;
            const visualAt120 = {w: (PANEL_DESIGN_WIDTH / zoom) * (panelWindowScale(w, h) * zoom), h: (PANEL_DESIGN_HEIGHT / zoom) * (panelWindowScale(w, h) * zoom)};
            expect(visualAt120.w).toBeCloseTo(scaled.width, 9);
            expect(visualAt120.h).toBeCloseTo(scaled.height, 9);
        }
    });

    it("非法/非正尺寸退回 1，不把画布缩成 0", () => {
        expect(panelWindowScale(0, 620)).toBe(1);
        expect(panelWindowScale(960, 0)).toBe(1);
        expect(panelWindowScale(Number.NaN, 620)).toBe(1);
        expect(panelWindowScale(-10, 620)).toBe(1);
    });

    it("applyWindowScale 把系数写到 --window-scale 自定义属性", () => {
        const props = new Map<string, string>();
        const root = {style: {setProperty: (name: string, value: string) => void props.set(name, value)}};
        const scale = applyWindowScale(root, 960, 620);
        expect(scale).toBeCloseTo(620 / 780, 10);
        expect(props.get("--window-scale")).toBe(String(scale));
        applyWindowScale(root, 1180, 780);
        expect(props.get("--window-scale")).toBe("1");
    });
});

type FakeWindow = {
    target: WindowScaleTarget;
    props: Map<string, string>;
    classes: Set<string>;
    innerWidth: number;
    innerHeight: number;
    frameCount: () => number;
    pendingFrames: () => number;
    pendingTimers: () => number;
    fireResize: () => void;
    flushFrame: () => void;
    flushTimers: () => void;
    resizeListeners: () => number;
};

function fakeWindow(width: number, height: number): FakeWindow {
    const props = new Map<string, string>();
    const classes = new Set<string>();
    const listeners = new Map<string, Set<() => void>>();
    const frames = new Map<number, FrameRequestCallback>();
    const timers = new Map<number, () => void>();
    let nextId = 1;
    let frameCount = 0;
    const state = {innerWidth: width, innerHeight: height};
    const target = {
        get innerWidth() { return state.innerWidth; },
        get innerHeight() { return state.innerHeight; },
        document: {
            documentElement: {style: {setProperty: (name: string, value: string) => void props.set(name, value)}},
            body: {
                classList: {
                    add: (name: string) => void classes.add(name),
                    remove: (name: string) => void classes.delete(name),
                    contains: (name: string) => classes.has(name),
                },
            },
        },
        addEventListener: (type: string, fn: () => void) => {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type)!.add(fn);
        },
        removeEventListener: (type: string, fn: () => void) => {
            listeners.get(type)?.delete(fn);
        },
        requestAnimationFrame: (cb: FrameRequestCallback) => {
            const id = nextId++;
            frameCount += 1;
            frames.set(id, cb);
            return id;
        },
        cancelAnimationFrame: (id: number) => void frames.delete(id),
        setTimeout: (fn: () => void, _ms: number) => {
            const id = nextId++;
            timers.set(id, fn);
            return id;
        },
        clearTimeout: (id: number) => void timers.delete(id),
    };
    return {
        target: target as unknown as WindowScaleTarget,
        props,
        classes,
        get innerWidth() { return state.innerWidth; },
        set innerWidth(value: number) { state.innerWidth = value; },
        get innerHeight() { return state.innerHeight; },
        set innerHeight(value: number) { state.innerHeight = value; },
        frameCount: () => frameCount,
        pendingFrames: () => frames.size,
        pendingTimers: () => timers.size,
        fireResize: () => {
            for (const fn of [...(listeners.get("resize") || [])]) fn();
        },
        flushFrame: () => {
            const batch = [...frames.values()];
            frames.clear();
            for (const cb of batch) cb(16);
        },
        flushTimers: () => {
            const batch = [...timers.values()];
            timers.clear();
            for (const fn of batch) fn();
        },
        resizeListeners: () => listeners.get("resize")?.size ?? 0,
    };
}

describe("installWindowScale：resize 合并与拖动降载", () => {
    it("首次挂载立即按当前窗口算好系数，不等到第一次 resize", () => {
        const win = fakeWindow(960, 620);
        const dispose = installWindowScale(win.target);
        expect(win.props.get("--window-scale")).toBeCloseTo(620 / 780, 10);
        expect(win.classes.has("is-resizing")).toBe(false);
        dispose();
    });

    it("resize 时立刻标 is-resizing；多个事件合并成一帧；松手 180ms 后撤掉标记并校准", () => {
        const win = fakeWindow(1180, 780);
        const dispose = installWindowScale(win.target);
        expect(win.props.get("--window-scale")).toBe("1");

        win.innerWidth = 960;
        win.innerHeight = 620;
        win.fireResize();
        win.innerWidth = 1000;
        win.innerHeight = 700;
        win.fireResize();
        win.innerWidth = 1440;
        win.innerHeight = 900;
        win.fireResize();

        // 三次 resize 事件只排一帧、只写一次样式；is-resizing 已挂上。
        expect(win.frameCount()).toBe(1);
        expect(win.classes.has("is-resizing")).toBe(true);
        expect(win.props.get("--window-scale")).toBe("1");

        win.flushFrame();
        expect(win.props.get("--window-scale")).toBeCloseTo(900 / 780, 10);
        expect(win.classes.has("is-resizing")).toBe(true);

        win.flushTimers();
        expect(win.classes.has("is-resizing")).toBe(false);
        expect(win.props.get("--window-scale")).toBeCloseTo(900 / 780, 10);
        dispose();
    });

    it("松手计时到点时若 rAF 还没跑，按最终尺寸补算并清理挂起帧", () => {
        const win = fakeWindow(1180, 780);
        const dispose = installWindowScale(win.target);
        win.innerWidth = 960;
        win.innerHeight = 620;
        win.fireResize();
        expect(win.pendingFrames()).toBe(1);
        win.flushTimers(); // 计时器先到（例如窗口被最小化/拖动结束时）
        expect(win.props.get("--window-scale")).toBeCloseTo(620 / 780, 10);
        expect(win.pendingFrames()).toBe(0);
        expect(win.pendingTimers()).toBe(0);
        expect(win.classes.has("is-resizing")).toBe(false);
        dispose();
    });

    it("卸装会移除 resize 监听并清掉挂起帧/计时器", () => {
        const win = fakeWindow(1180, 780);
        const dispose = installWindowScale(win.target);
        expect(win.resizeListeners()).toBe(1);
        win.innerWidth = 960;
        win.innerHeight = 620;
        win.fireResize();
        dispose();
        expect(win.resizeListeners()).toBe(0);
        expect(win.pendingFrames()).toBe(0);
        expect(win.pendingTimers()).toBe(0);
        expect(win.classes.has("is-resizing")).toBe(false);
    });

    it("拖动停止阈值沿用 180ms，足够合并连续 resize、又不至于松手后长时间停动画", () => {
        expect(RESIZE_IDLE_MS).toBe(180);
    });
});

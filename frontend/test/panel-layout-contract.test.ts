import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

// task-40 布局三件的契约测试：直接读 style.css / shell.ts / live2d.ts 源码。
// 真正渲染出来的几何（品牌左缘 = 内容左缘、24px 栏距、960/1180/1440 缩放）由
// Playwright 实测（见交付报告）；这里锁住不可回退的 token、规则与两栏结构。

const frontendRoot = fileURLToPath(new URL("..", import.meta.url));
const css = readFileSync(join(frontendRoot, "public", "style.css"), "utf8");
const src = (rel: string) => readFileSync(join(frontendRoot, "src", rel), "utf8");
const shellSrc = src("panel/shell.ts");
const chromeSrc = src("panel/chrome.ts");
const live2dSrc = src("panel/live2d.ts");
const cssTail = css.slice(css.indexOf("2026-12-23 布局三件"));

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function ruleBodies(selector: string, text = css): string[] {
    const re = new RegExp(escapeRe(selector) + "\\s*\\{([^}]*)\\}", "g");
    return [...text.matchAll(re)].map((m) => m[1]);
}
function lastRule(selector: string, text = css): string {
    const bodies = ruleBodies(selector, text);
    return bodies[bodies.length - 1] || "";
}
const num = (name: string): number => {
    const m = css.match(new RegExp(escapeRe(name) + "\\s*:\\s*(\\d+)px"));
    if (!m) throw new Error(`missing ${name}`);
    return Number(m[1]);
};

describe("统一栏距 token 与主内容左墙", () => {
    it(":root 定义 24px 栏距、主区留白、侧栏宽与左墙 = 侧栏 + 留白", () => {
        expect(num("--gap-rail")).toBe(24);
        expect(num("--page-gutter")).toBe(24);
        expect(num("--side-width")).toBe(196);
        expect(css).toMatch(/--content-left:\s*calc\(var\(--side-width\)\s*\+\s*var\(--page-gutter\)\);/);
        // 24 与选择页卡行、创建页纸面两栏原有的间距一致（不是另造一套刻度）。
        expect(css).toMatch(/\.agent-row\s*\{[^}]*gap:\s*24px/);
        expect(css).toMatch(/column-gap:\s*24px/);
    });

    it("品牌左缘锚定主内容左边界：标题栏左内边距 = --content-left，主区左留白 = --page-gutter", () => {
        expect(lastRule(".panel-shell > .winbar")).toMatch(/padding-left:\s*var\(--content-left\)/);
        expect(lastRule(".panel-main")).toMatch(/padding:\s*20px var\(--page-gutter\) 24px/);
        expect(lastRule(".panel-main.chat-mode")).toMatch(/padding:\s*14px var\(--page-gutter\) 18px/);
        // 墙 = 196 + 24；主区内容左缘也 = 196 + 24，二者共用同一组 token。
        const side = num("--side-width");
        const gutter = num("--page-gutter");
        expect(side + gutter).toBe(220);
        expect(cssTail).toMatch(/墙\s*=\s*主内容左边界/);
    });

    it("品牌与内容同一条排法：从墙向右排，长名在墙内省略，不越墙、不挤窗口按钮", () => {
        const brand = lastRule(".panel-shell > .winbar .winbar-brand");
        expect(brand).toMatch(/min-width:\s*0/);
        expect(brand).toMatch(/max-width:\s*100%/);
        expect(brand).toMatch(/overflow:\s*hidden/);
        expect(brand).toMatch(/text-overflow:\s*ellipsis/);
        // 品牌在墙右边，不存在会把它拉回墙左的负偏移（负 margin / translate / 负 left）。
        expect(brand).not.toMatch(/margin-left:\s*-/);
        expect(brand).not.toMatch(/transform:\s*translateX\(-/);
        expect(lastRule(".panel-shell > .winbar .winbar-actions")).toMatch(/flex:\s*0 0 auto/);
        // 标题槽仍是绝对 50% 居中（原有规则保持），窗口按钮仍靠右。
        expect(css).toMatch(/\.winbar-center\s*\{[^}]*position:\s*absolute;[^}]*left:\s*50%/);
        expect(css).toMatch(/\.winbar-actions\s*\{[^}]*margin-left:\s*auto/);
    });

    it("默认 BAB 与自定义场景名走同一品牌槽；改场景后 title 跟随同步", () => {
        expect(shellSrc).toContain('paintBrand("BAB")');
        expect(shellSrc).toContain("AppService.Scene()");
        expect(shellSrc).toMatch(/sceneName\s*&&\s*sceneName\s*!==\s*"BAB"\s*\?\s*sceneName\s*:\s*"BetterAIBridge"/);
        expect(shellSrc).toContain("MutationObserver");
        expect(chromeSrc).toContain("export function paintBrand");
        expect(chromeSrc).toMatch(/brand\.title\s*=\s*text/);
    });

    it("主栏与卡片/表单统一使用 --gap-rail（不再各自 12/14/16/18/20）", () => {
        for (const selector of [".chat-stage", ".live2d-page", ".panel-head"]) {
            expect(lastRule(selector), selector).toMatch(/gap:\s*var\(--gap-rail\)/);
        }
        expect(cssTail).toContain(".detail-pair, .emo-cols, .archive-top { gap: var(--gap-rail); }");
        expect(cssTail).toContain(".bg-row { gap: var(--gap-rail); }");
        expect(lastRule(".agent-row, .agent-grid")).toMatch(/gap:\s*var\(--gap-rail\)/);
        for (const decl of [
            ".card + .card { margin-top: var(--gap-rail); }",
            ".pab-list, .service-grid, .module-list, .detail-stack, .mem-cards,",
            ".gallery-grid, .mode-grid, .theme-grid, .window-grid, .audit-grid { gap: var(--gap-rail); }",
            ".pab-list > .card + .card, .service-grid > .card + .card { margin-top: 0; }",
            ".pab-toolbar { margin-bottom: var(--gap-rail); }",
            ".pab-list + .gate-overview { margin-top: var(--gap-rail); }",
            ".form-grid, .kv-grid, .profile-facts, .voice-grid, .paper-grid, .create-more-grid {",
            "column-gap: var(--gap-rail);",
            ".wizard-fields.two { column-gap: var(--gap-rail); row-gap: 10px; }",
        ]) {
            expect(cssTail, decl).toContain(decl);
        }
        // 主栏：聊天 / 立绘的列间距各自落在同一条 token 上。
        expect(cssTail).toContain(".chat-stage { gap: var(--gap-rail); }");
        expect(cssTail).toContain(".live2d-page { gap: var(--gap-rail); }");
    });

    it("立绘页内容仍只有「舞台栏 + 操控栏」两栏；全局导航是导航不是第三栏", () => {
        const grid = ruleBodies(".live2d-page").join("\n");
        expect(grid).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s+300px/);
        // 两栏之外不再加第三列轨道（列数 = 2 个轨道）。
        expect(grid.match(/grid-template-columns:[^;]*/g)).toHaveLength(1);
        const start = live2dSrc.indexOf('<section class="live2d-page">');
        const end = live2dSrc.indexOf("</section>`;", start);
        expect(start).toBeGreaterThan(-1);
        const template = live2dSrc.slice(start, end);
        expect(template).toMatch(/<section class="live2d-page">\s*<div class="l2d-stage">[\s\S]*?<\/div>\s*<aside class="l2d-side">[\s\S]*?<\/aside>\s*$/);
        expect(template.match(/class="l2d-stage"/g)).toHaveLength(1);
        expect(template.match(/class="l2d-side"/g)).toHaveLength(1);
        // 全局导航是 .panel-body 的 196px 一列（.panel-side），不属于 .live2d-page。
        expect(ruleBodies(".panel-body").join("\n")).toMatch(/grid-template-columns:\s*196px minmax\(0,\s*1fr\)/);
        expect(cssTail).not.toMatch(/\.live2d-page\s*\{[^}]*grid-template-columns/);
    });

    it("24px 栏距在最小逻辑宽度（120% 字号 = 983px）下仍不挤爆两栏/两列表单", () => {
        const design = num("--panel-design-width");
        const side = num("--side-width");
        const gutter = num("--page-gutter");
        const gap = num("--gap-rail");
        const maxFontZoom = 1.2; // 外观页字号档上限
        const minLogical = design / maxFontZoom;
        const mainInner = minLogical - side - gutter * 2;
        const live2dRail = Number((ruleBodies(".live2d-page").join("\n").match(/minmax\(0,\s*1fr\)\s+(\d+)px/) || [])[1]);
        const chatGrid = ruleBodies(".chat-stage").filter((body) => /grid-template-columns:\s*minmax/.test(body)).pop() || "";
        const chatRail = Number((chatGrid.match(/minmax\(0,\s*1fr\)\s+(\d+)px/) || [])[1]);
        expect(live2dRail).toBe(300);
        expect(chatRail).toBe(300);
        // 两栏：主栏 = 剩余宽度；立绘舞台 / 聊天栏都分到 > 300px，不会溢出。
        expect(mainInner - gap - live2dRail).toBeGreaterThan(300);
        expect(mainInner - gap - chatRail).toBeGreaterThan(300);
        // 两列表单/卡片网格：每列仍 > 300px。
        expect((mainInner - gap) / 2).toBeGreaterThan(300);
        // 最小窗（960×620）下画布逻辑宽度仍是 1180（不换断点重排），不是 960 - 边。
        expect(minLogical).toBeCloseTo(983.333, 2);
    });
});

describe("窗口等比缩放（固定画布 + transform）", () => {
    it("固定 1180×780 设计画布，transform 乘 window-scale × ui-zoom", () => {
        expect(num("--panel-design-width")).toBe(1180);
        expect(num("--panel-design-height")).toBe(780);
        const app = lastRule("html.panel-window #app");
        expect(app).toMatch(/zoom:\s*1;/);
        expect(app).toMatch(/width:\s*calc\(var\(--panel-design-width\)\s*\/\s*var\(--ui-zoom,\s*1\)\)/);
        expect(app).toMatch(/height:\s*calc\(var\(--panel-design-height\)\s*\/\s*var\(--ui-zoom,\s*1\)\)/);
        expect(app).toMatch(/transform:\s*scale\(calc\(var\(--window-scale,\s*1\)\s*\*\s*var\(--ui-zoom,\s*1\)\)\)/);
        expect(app).toMatch(/transform-origin:\s*center center/);
        expect(css).toMatch(/--window-scale:\s*1;/);
    });

    it("画布居中于窗口：body 用 flex 居中，多余方向露出窗口背景而不是拉伸各栏", () => {
        const body = lastRule("html.panel-window body");
        expect(body).toMatch(/display:\s*flex/);
        expect(body).toMatch(/align-items:\s*center/);
        expect(body).toMatch(/justify-content:\s*center/);
        expect(lastRule("html.panel-window .panel-shell")).toMatch(/height:\s*100%/);
    });

    it("拖窗口期间只改画布 transform，并停过渡/动画、按需提升为合成层", () => {
        expect(cssTail).toContain("body.is-resizing #app { will-change: transform; }");
        expect(css).toMatch(/body\.is-resizing \*,\s*body\.is-resizing \*::before,\s*body\.is-resizing \*::after\s*\{[^}]*transition:\s*none !important;[^}]*animation:\s*none !important/);
    });

    it("挂在 body/html 下的浮层跟随同一 --window-scale（弹层/选择器/场景气泡）", () => {
        expect(cssTail).toMatch(/html\.panel-window body > \.modal-backdrop > \.modal\s*\{[^}]*transform:\s*scale\(var\(--window-scale,\s*1\)\)/);
        expect(cssTail).toMatch(/html\.panel-window > \.scene-pop\s*\{[^}]*transform:\s*scale\(var\(--window-scale,\s*1\)\)[^}]*transform-origin:\s*top left/);
        expect(cssTail).toMatch(/html\.panel-window body > \.sel-pop\s*\{[^}]*transform:\s*scale\(var\(--window-scale,\s*1\)\)[^}]*transform-origin:\s*top right/);
        expect(cssTail).toMatch(/html\.panel-window body > \.toast\.show\s*\{\s*transform:\s*scale\(var\(--window-scale,\s*1\)\)/);
        expect(cssTail).toMatch(/html\.panel-window body > \.detail-overlay\.show > \.detail-sheet\s*\{[^}]*transform:\s*scale\(var\(--window-scale,\s*1\)\)/);
        // 弹层上限换算回设计像素：宽屏放大后也不顶出窗口。
        expect(cssTail).toMatch(/html\.panel-window body > \.modal-backdrop > \.modal\s*\{[^}]*max-height:\s*calc\(\(100vh - 40px\) \/ var\(--window-scale,\s*1\)\)/);
        expect(cssTail).toMatch(/html\.panel-window body > \.detail-overlay > \.detail-sheet\s*\{[^}]*max-height:\s*calc\(\(100vh - 64px\) \/ var\(--window-scale,\s*1\)\)/);
    });

    it("只有控制面板外壳启用画布与缩放：shell.ts 挂 panel-window 并 installWindowScale", () => {
        expect(shellSrc).toContain('document.documentElement.classList.add("panel-window")');
        expect(shellSrc).toContain("installWindowScale()");
        // 旧的 180ms resize 定时器逻辑搬到 window-scale.ts，shell 里不再重复一份。
        expect(shellSrc).not.toContain("resizeTimer");
        expect(shellSrc).not.toContain('window.addEventListener("resize"');
        // 其它窗口（选择器/创建/详情/保姆等）不调用 installWindowScale、不挂 panel-window。
        for (const rel of ["panel/router.ts", "selector/cards.ts", "selector/create.ts", "selector/detail.ts", "main.ts"]) {
            const text = src(rel);
            expect(text, rel).not.toContain("installWindowScale");
            expect(text, rel).not.toContain('classList.add("panel-window")');
        }
    });
});

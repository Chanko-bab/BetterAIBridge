import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

// 2026-12-23 布局修订契约：菜单栏贴窗口左侧、菜单页向右拉伸；场景标签在菜单栏顶部，
// 不在菜单页/标题栏左墙。栏距统一 24px。几何由真实面板验收，这里锁 CSS/DOM 规则。
const frontendRoot = fileURLToPath(new URL("..", import.meta.url));
const css = readFileSync(join(frontendRoot, "public", "style.css"), "utf8");
const src = (rel: string) => readFileSync(join(frontendRoot, "src", rel), "utf8");
const shellSrc = src("panel/shell.ts");
const chromeSrc = src("panel/chrome.ts");
const live2dSrc = src("panel/live2d.ts");
const cssTail = css.slice(css.indexOf("2026-12-23 布局修订"));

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

describe("菜单栏贴左 / 菜单页向右拉伸", () => {
    it("面板沿用全窗口 flex/grid 布局，不再有 panel-window 固定画布或 transform 缩放", () => {
        expect(css).not.toContain("html.panel-window");
        expect(css).not.toContain("--panel-design-width");
        expect(css).not.toContain("--panel-design-height");
        expect(css).not.toContain("--window-scale");
        expect(css).not.toContain("--content-left");
        expect(shellSrc).not.toContain("panel-window");
        expect(shellSrc).not.toContain("installWindowScale");
        // 基础规则：#app 填满视口（按字号档换算），菜单栏 / 菜单页的 grid 取满宽。
        expect(css).toMatch(/#app\s*\{[^}]*width:\s*calc\(100vw\s*\/\s*var\(--ui-zoom\)\)/);
        expect(css).toMatch(/#app\s*\{[^}]*height:\s*calc\(100vh\s*\/\s*var\(--ui-zoom\)\)/);
        expect(lastRule(".panel-shell")).toMatch(/display:\s*grid/);
        expect(lastRule(".panel-shell")).toMatch(/grid-template-columns:\s*var\(--side-width\)\s+minmax\(0,\s*1fr\)/);
        expect(lastRule(".panel-shell")).toMatch(/grid-template-rows:\s*44px\s+minmax\(0,\s*1fr\)/);
        expect(lastRule(".panel-body")).toMatch(/display:\s*contents/);
    });

    it("菜单栏贴左并贯穿全高（左上角也是菜单栏）；标题栏只在右侧菜单页上方，菜单页吃满剩余宽度", () => {
        // 紧凑窗的 @media 也会写 .panel-side（只收 padding），所以按规则集合找布局声明。
        expect(ruleBodies(".panel-side").some((b) => /grid-column:\s*1/.test(b))).toBe(true);
        expect(ruleBodies(".panel-side").some((b) => /grid-row:\s*1\s*\/\s*span\s*2/.test(b))).toBe(true);
        expect(lastRule(".panel-shell > .winbar")).toMatch(/grid-column:\s*2/);
        expect(lastRule(".panel-shell > .winbar")).toMatch(/grid-row:\s*1/);
        expect(lastRule(".panel-main")).toMatch(/grid-column:\s*2/);
        expect(lastRule(".panel-main")).toMatch(/grid-row:\s*2/);
        expect(lastRule(".panel-main")).toMatch(/min-width:\s*0/);
        // 不把整张画布居中：没有 body 的 flex center / align-items center 规则。
        expect(cssTail).not.toMatch(/html\.panel-window\s+body/);
    });

    it("拖动时仍停过渡/动画/阴影（shell.ts 的 180ms is-resizing 收尾）", () => {
        expect(shellSrc).toContain('window.addEventListener("resize"');
        expect(shellSrc).toContain('document.body.classList.add("is-resizing")');
        expect(shellSrc).toContain('document.body.classList.remove("is-resizing")');
        expect(css).toMatch(/body\.is-resizing \*,\s*body\.is-resizing \*::before,\s*body\.is-resizing \*::after\s*\{[^}]*transition:\s*none !important;[^}]*animation:\s*none !important/);
    });
});

describe("场景标签在菜单栏上，不在菜单页 / 标题栏左墙", () => {
    it("shell 把 winbar-brand 放进左侧 .menu-scene；标题栏不渲染品牌", () => {
        expect(shellSrc).toContain('<div class="menu-scene"');
        expect(shellSrc).toMatch(/<div class="menu-scene">\s*<span class="winbar-brand">BetterAIBridge<\/span>/);
        expect(shellSrc).not.toContain("menu-scene-cap");
        expect(shellSrc.indexOf('class="menu-scene"')).toBeGreaterThan(-1);
        expect(shellSrc.indexOf('class="menu-scene"')).toBeLessThan(shellSrc.indexOf('class="panel-agent"'));
        expect(shellSrc).toContain('titlebarMarkup("", "", "")');
        expect(shellSrc).not.toContain("titlebarMarkup(\"\", \"\", '<span class=\"winbar-brand\">");
        // 场景标签仍在菜单栏的 aside 内，位于 panel-main 之前。
        const asideStart = shellSrc.indexOf('<aside class="panel-side menu-bar">');
        const mainStart = shellSrc.indexOf('<main class="panel-main">');
        const sceneAt = shellSrc.indexOf('class="menu-scene"');
        expect(asideStart).toBeGreaterThan(-1);
        expect(sceneAt).toBeGreaterThan(asideStart);
        expect(sceneAt).toBeLessThan(mainStart);
    });

    it("场景标签样式：在菜单栏顶部，长名在菜单栏内省略，悬停 title 可看全名", () => {
        expect(ruleBodies(".menu-scene").some((b) => /display:\s*flex/.test(b))).toBe(true);
        expect(ruleBodies(".menu-scene").some((b) => /padding:\s*0 12px/.test(b))).toBe(true);
        const brand = lastRule(".menu-scene .winbar-brand");
        expect(brand).toMatch(/min-width:\s*0/);
        expect(brand).toMatch(/max-width:\s*100%/);
        expect(brand).toMatch(/overflow:\s*hidden/);
        expect(brand).toMatch(/text-overflow:\s*ellipsis/);
        expect(brand).toMatch(/white-space:\s*nowrap/);
        // 标题栏不再预留主内容左墙给品牌。
        expect(lastRule(".panel-shell > .winbar")).not.toMatch(/padding-left:\s*var\(--content-left\)/);
        expect(cssTail).not.toMatch(/标题栏品牌区/);
    });

    it("默认 BAB 与自定义场景名仍走同一品牌槽；改场景后 title 跟随同步", () => {
        expect(shellSrc).toContain('paintBrand("BAB")');
        expect(shellSrc).toContain("AppService.Scene()");
        expect(shellSrc).toMatch(/sceneName\s*&&\s*sceneName\s*!==\s*"BAB"\s*\?\s*sceneName\s*:\s*"BetterAIBridge"/);
        expect(shellSrc).toContain("MutationObserver");
        expect(chromeSrc).toContain("export function paintBrand");
        expect(chromeSrc).toMatch(/brand\.title\s*=\s*text/);
    });
});

describe("统一栏距 token 与两栏结构保持", () => {
    it(":root 定义 24px 栏距、主区留白、侧栏宽", () => {
        expect(num("--gap-rail")).toBe(24);
        expect(num("--page-gutter")).toBe(24);
        expect(num("--side-width")).toBe(196);
        expect(css).toMatch(/\.agent-row\s*\{[^}]*gap:\s*24px/);
        expect(css).toMatch(/column-gap:\s*24px/);
    });

    it("主栏与卡片/表单统一使用 --gap-rail", () => {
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
        expect(cssTail).toContain(".chat-stage { gap: var(--gap-rail); }");
        expect(cssTail).toContain(".live2d-page { gap: var(--gap-rail); }");
    });

    it("立绘页内容仍只有「舞台栏 + 操控栏」两栏；全局导航不是内容栏", () => {
        const grid = ruleBodies(".live2d-page").join("\n");
        expect(grid).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s+300px/);
        expect(grid.match(/grid-template-columns:[^;]*/g)).toHaveLength(1);
        const start = live2dSrc.indexOf('<section class="live2d-page">');
        const end = live2dSrc.indexOf("</section>`;", start);
        expect(start).toBeGreaterThan(-1);
        const template = live2dSrc.slice(start, end);
        expect(template).toMatch(/<section class="live2d-page">\s*<div class="l2d-stage">[\s\S]*?<\/div>\s*<aside class="l2d-side">[\s\S]*?<\/aside>\s*$/);
        expect(template.match(/class="l2d-stage"/g)).toHaveLength(1);
        expect(template.match(/class="l2d-side"/g)).toHaveLength(1);
        expect(lastRule(".panel-shell")).toMatch(/grid-template-columns:\s*var\(--side-width\)\s+minmax\(0,\s*1fr\)/);
        expect(cssTail).not.toMatch(/\.live2d-page\s*\{[^}]*grid-template-columns/);
    });

    it("24px 栏距在 1180 逻辑宽 / 120% 字号下仍不挤爆两栏与两列表单", () => {
        const design = 1180;
        const side = num("--side-width");
        const gutter = num("--page-gutter");
        const gap = num("--gap-rail");
        const maxFontZoom = 1.2;
        const minLogical = design / maxFontZoom;
        const mainInner = minLogical - side - gutter * 2;
        const live2dRail = Number((ruleBodies(".live2d-page").join("\n").match(/minmax\(0,\s*1fr\)\s+(\d+)px/) || [])[1]);
        const chatGrid = ruleBodies(".chat-stage").filter((body) => /grid-template-columns:\s*minmax/.test(body)).pop() || "";
        const chatRail = Number((chatGrid.match(/minmax\(0,\s*1fr\)\s+(\d+)px/) || [])[1]);
        expect(live2dRail).toBe(300);
        expect(chatRail).toBe(300);
        expect(mainInner - gap - live2dRail).toBeGreaterThan(300);
        expect(mainInner - gap - chatRail).toBeGreaterThan(300);
        expect((mainInner - gap) / 2).toBeGreaterThan(300);
    });
});

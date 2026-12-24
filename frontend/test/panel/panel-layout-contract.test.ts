import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

// 2026-12-23 布局修订契约：菜单栏贴窗口左侧、菜单页向右拉伸；场景标签在菜单栏顶部，
// 不在菜单页/标题栏左墙。栏距统一 24px。几何由真实面板验收，这里锁 CSS/DOM 规则。
const frontendRoot = fileURLToPath(new URL("../..", import.meta.url));
const css = readFileSync(join(frontendRoot, "public", "style.css"), "utf8");
const src = (rel: string) => readFileSync(join(frontendRoot, "src", rel), "utf8");
const shellSrc = src("panel/shell/shell.ts");
const chromeSrc = src("panel/shell/chrome.ts");
const live2dSrc = src("panel/live2d/page.ts");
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
    it("面板以 1280×720 为逻辑画布，全屏 ×1.5 到 1920×1080，窗口尺寸变化时整张画布等比缩放", () => {
        // 2026-12-23 用户口径：以全屏目标排版为基准，禁止拖边改大小，其它比例从该基准等比缩放。
        expect(css).toContain("html.panel-window");
        expect(css).toContain("--panel-design-width: 1280px");
        expect(css).toContain("--panel-design-height: 720px");
        expect(css).toContain("--fullscreen-zoom: 1.5");
        expect(css).toContain("--window-scale");
        expect(shellSrc).toContain("panel-window");
        expect(shellSrc).toContain("installWindowScale");
        expect(css).toMatch(/html\.panel-window #app\s*\{[^}]*width:\s*calc\(100vw \/ var\(--window-scale, 1\) \/ var\(--fullscreen-zoom, 1\.5\) \/ var\(--ui-zoom, 1\)\)[^}]*height:\s*calc\(100vh \/ var\(--window-scale, 1\) \/ var\(--fullscreen-zoom, 1\.5\) \/ var\(--ui-zoom, 1\)\)[^}]*transform:\s*scale\(calc\(var\(--window-scale, 1\) \* var\(--fullscreen-zoom, 1\.5\) \* var\(--ui-zoom, 1\)\)\)/);
        // 全屏物理栏宽：菜单栏 131×1.5≈196；聊天页吃满（约 1352）；保姆栏 200×1.5=300。
        expect(css).toMatch(/html\.panel-window\s*\{[^}]*--side-width:\s*131px/);
        expect(css).toMatch(/html\.panel-window \.chat-stage\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) 200px/);
        expect(css).toMatch(/\.panel-shell\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column/);
        expect(ruleBodies(".panel-body").join("\n")).toMatch(/display:\s*grid/);
        expect(lastRule(".panel-body")).toMatch(/grid-template-columns:\s*var\(--side-width\)\s+minmax\(0,\s*1fr\)/);
    });

    it("外栏横跨整窗；菜单栏在左、菜单页向右吃满剩余宽度", () => {
        expect(lastRule(".panel-body")).toMatch(/display:\s*grid/);
        expect(lastRule(".panel-body")).toMatch(/grid-template-columns:\s*var\(--side-width\)\s+minmax\(0,\s*1fr\)/);
        expect(lastRule(".panel-body")).toMatch(/width:\s*100%/);
        expect(ruleBodies(".panel-side").some((b) => /min-height:\s*0/.test(b))).toBe(true);
        expect(ruleBodies(".panel-main").some((b) => /min-width:\s*0/.test(b))).toBe(true);
        // 外栏 / 菜单栏 / 菜单页三者不再做成整窗 grid 或 display:contents。
        expect(cssTail).not.toMatch(/\.panel-shell\s*\{[^}]*grid-template-columns/);
        expect(cssTail).not.toContain(".panel-body { display: contents; }");
        // 画布按窗口系数居中；窗口尺寸只缩放不重排。
        expect(cssTail).toMatch(/html\.panel-window\s+body\s*\{[^}]*align-items:\s*center/);
    });

    it("拖动时仍停过渡/动画/阴影（shell.ts 的 180ms is-resizing 收尾）", () => {
        expect(shellSrc).toContain('window.addEventListener("resize"');
        expect(shellSrc).toContain('document.body.classList.add("is-resizing")');
        expect(shellSrc).toContain('document.body.classList.remove("is-resizing")');
        expect(css).toMatch(/body\.is-resizing \*,\s*body\.is-resizing \*::before,\s*body\.is-resizing \*::after\s*\{[^}]*transition:\s*none !important;[^}]*animation:\s*none !important/);
    });
});

describe("场景标签在菜单栏上，不在菜单页 / 标题栏左墙", () => {
    it("外栏左侧 .winbar-left 渲染场景内容；不出现“场景”二字标签，也不放进菜单页/侧栏", () => {
        expect(shellSrc).toContain("titlebarMarkup(\"\", \"\", '<span class=\"winbar-brand\">BetterAIBridge</span>', {windowControls: true})");
        expect(shellSrc).not.toContain("menu-scene");
        expect(shellSrc).not.toContain(">场景<");
        // 品牌不在菜单栏 aside 内，也不在 <main> 里。
        const asideStart = shellSrc.indexOf('<aside class="panel-side menu-bar">');
        const mainStart = shellSrc.indexOf('<main class="panel-main">');
        const brandAt = shellSrc.indexOf('<span class="winbar-brand">BetterAIBridge</span>');
        expect(brandAt).toBeGreaterThan(-1);
        expect(brandAt).toBeLessThan(asideStart);
        expect(brandAt).toBeLessThan(mainStart);
    });

    it("场景槽位宽=菜单栏宽；短名居中，超出不省略而从最左墙向右溢出（同主页卡片行 safe center）", () => {
        const left = lastRule(".panel-shell > .winbar .winbar-left");
        expect(left).toMatch(/flex:\s*0 0 var\(--side-width\)/);
        expect(left).toMatch(/width:\s*var\(--side-width\)/);
        expect(left).toMatch(/justify-content:\s*flex-start/);
        expect(left).toMatch(/overflow:\s*visible/);
        const brand = lastRule(".panel-shell > .winbar .winbar-brand");
        expect(brand).toMatch(/white-space:\s*nowrap/);
        expect(brand).toMatch(/overflow:\s*visible/);
        expect(brand).toMatch(/text-overflow:\s*clip/);
        expect(brand).not.toMatch(/text-overflow:\s*ellipsis/);
        expect(brand).toMatch(/max-width:\s*none/);
        // 外栏从窗口最左起，不再给品牌加主内容左墙缩进。
        expect(lastRule(".panel-shell > .winbar")).toMatch(/padding-left:\s*0/);
        // 与选择页卡片行同一种安全居中排法。
        expect(css).toMatch(/\.agent-row\s*\{[^}]*justify-content:\s*safe center/);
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
        expect(ruleBodies(".panel-body").join("\n")).toMatch(/grid-template-columns:\s*196px minmax\(0,\s*1fr\)/);
        expect(cssTail).not.toMatch(/\.live2d-page\s*\{[^}]*grid-template-columns/);
    });

    it("24px 栏距在 1180 逻辑宽 / 120% 字号下仍不挤爆两栏与两列表单", () => {
        const design = 1280;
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
        expect(chatRail).toBe(200);
        expect(mainInner - gap - live2dRail).toBeGreaterThan(300);
        expect(mainInner - gap - chatRail).toBeGreaterThan(300);
        expect((mainInner - gap) / 2).toBeGreaterThan(300);
    });
});

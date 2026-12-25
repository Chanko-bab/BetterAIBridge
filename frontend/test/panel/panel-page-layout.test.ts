import {describe, expect, it} from "vitest";
import {buildModulePageHtml, compactAdvancedSlots, defaultPageSlots, fixedInfoHtml, resolvedPageSlots} from "../../src/panel/module/page_layout";
import type {ModuleView} from "../../src/panel/shell/types";

const view = (patch: Partial<ModuleView> = {}): ModuleView => ({
    id: "demo",
    name: "演示桥",
    version: "0.1.0",
    app: "0.7.0",
    appOk: true,
    author: {name: "桥作者", avatar: "author.png"},
    description: "一座演示桥",
    class: "bound",
    mode: "exclusive",
    registration: "approval",
    dir: "C:/demo",
    running: false,
    ...patch,
});

const ids = (m: ModuleView): string[] => resolvedPageSlots(m);

describe("模组页栏布局（桥模型）", () => {
    it("没声明 page 时是轻量默认：功能/配置为核心，日志/调试在高级集合", () => {
        const m = view();
        expect(ids(m)).toEqual(defaultPageSlots);
        expect(ids(m).slice(0, 2)).toEqual(["functions", "config"]);
        expect(compactAdvancedSlots.has("log")).toBe(true);
        expect(compactAdvancedSlots.has("functions")).toBe(false);
    });

    it("第一栏永远是宿主固定信息，含作者头像、版本和适用 BAB", () => {
        const m = view({authorAvatarData: "data:image/png;base64,AAAA"});
        const layout = buildModulePageHtml(m, []);
        expect(layout.identity).toContain('data-testid="module-fixed-info"');
        expect(layout.identity).toContain("桥作者");
        expect(layout.identity).toContain("data:image/png;base64,AAAA");
        expect(layout.identity).toContain("适用 BAB");
        expect(layout.identity).toContain("0.7.0");
        expect(layout.sections.map((s) => s.id)).not.toContain("binding");
        // 作者不能把固定栏当普通 slot 隐藏或挪走。
        expect(fixedInfoHtml(view({page: [{slot: "binding", hidden: true}]}))).toContain("module-fixed-info");
    });

    it("声明 page 是精确 allowlist：保持顺序、去重、不再补默认栏", () => {
        const m = view({page: [{slot: "log"}, {slot: "functions"}, {slot: "log"}]});
        expect(ids(m)).toEqual(["log", "functions"]);
        const layout = buildModulePageHtml(m, []);
        expect(layout.identity).toContain("module-fixed-info");
        expect(layout.sections.map((s) => s.id)).toEqual(["log", "functions"]);
    });

    it("identity/binding 不进作者栏，hidden 不渲染也不补回", () => {
        const m = view({page: [{slot: "identity"}, {slot: "binding"}, {slot: "config", hidden: true}, {slot: "functions"}]});
        expect(ids(m)).toEqual(["functions"]);
        expect(ids(m)).not.toContain("config");
    });

    it("视图栏：html 进入无脚本 srcdoc，iframe 按 key 寻址且有 sandbox/高度", () => {
        const html = view({
            views: [{key: "board", title: "看板", height: "tall"}],
            page: [{slot: "view", key: "board"}],
        });
        const htmlLayout = buildModulePageHtml(html, [], {board: "<b>42</b>"});
        const board = htmlLayout.sections.find((s) => s.id === "view-board");
        expect(board?.html).toContain("看板");
        // 原文只在属性中，浏览器会解码进 sandbox="" 的 srcdoc iframe；不能成为宿主 DOM。
        expect(board?.html).toContain('srcdoc="&lt;b&gt;42&lt;/b&gt;"');
        expect(board?.html).toContain('sandbox=""');
        expect(board?.html).toContain("view-height-tall");
        expect(board?.html).not.toContain('<div class="view-html"');
        expect(board?.html).toContain("data-view-refresh=\"board\"");

        const frame = view({
            port: 12345,
            running: true,
            views: [{key: "web", title: "网页", kind: "iframe", height: "fill"}],
            page: [{slot: "view-web"}],
        });
        const frameLayout = buildModulePageHtml(frame, []);
        const frameHtml = frameLayout.sections.find((s) => s.id === "view-web")?.html || "";
        expect(frameHtml).toContain('data-src="http://127.0.0.1:12345/?view=web"');
        expect(frameHtml).toContain('sandbox="allow-scripts allow-same-origin allow-forms"');
        expect(frameHtml).toContain("view-height-fill");
        expect(frameHtml).toContain("data-view-status=\"web\"");
        expect(frameHtml).toContain("data-view-retry=\"web\"");
        expect(frameHtml).not.toContain('loading="lazy"');
        // 不在模板里直接赋 src；必须由 views.ts 在可视后连续两帧延迟赋值。
        expect(frameHtml).not.toMatch(/<iframe[^>]*\ssrc=/);
    });

    it("运行时加的栏接在最后，带名字和移除按钮", () => {
        const m = view({page: [{slot: "functions"}]});
        const layout = buildModulePageHtml(m, [{id: "slot-1", title: "我的便签"}]);
        const last = layout.sections[layout.sections.length - 1];
        expect(last.id).toBe("slot-1");
        expect(last.html).toContain("我的便签");
        expect(last.html).toContain('data-remove-slot="slot-1"');
    });

    it("声明了不存在视图时给出可见提示，而不是空白", () => {
        const m = view({page: [{slot: "view", key: "ghost"}]});
        const section = buildModulePageHtml(m, []).sections.find((s) => s.id === "view-ghost");
        expect(section?.html).toContain("清单里没有这个视图");
    });
});

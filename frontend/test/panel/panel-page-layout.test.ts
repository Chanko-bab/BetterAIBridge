import {describe, expect, it} from "vitest";
import {buildModulePageHtml, defaultPageSlots, resolvedPageSlots} from "../../src/panel/module/page_layout";
import type {ModuleView} from "../../src/panel/shell/types";

const view = (patch: Partial<ModuleView> = {}): ModuleView => ({
    id: "demo",
    name: "演示",
    version: "0.1.0",
    class: "bound",
    mode: "exclusive",
    registration: "approval",
    dir: "C:/demo",
    running: false,
    ...patch,
});

const ids = (m: ModuleView): string[] => resolvedPageSlots(m);

// 栏顺序和过滤错了，用户会看不到自己的栏、或者看到重复/幽灵栏。
describe("模组页栏布局", () => {
    it("没声明 page 时按默认顺序补齐，信息卡在 binding 栏", () => {
        const m = view();
        expect(ids(m)).toEqual(defaultPageSlots);
        const layout = buildModulePageHtml(m, []);
        expect(layout.identity).toBe("");
        expect(layout.sections[0].id).toBe("binding");
        expect(layout.sections[0].html).toContain("信息");
        expect(layout.sections.map((s) => s.id)).toContain("functions");
    });

    it("声明顺序优先、去重，默认栏补在后面", () => {
        const m = view({page: [{slot: "log"}, {slot: "functions"}, {slot: "log"}]});
        expect(ids(m).slice(0, 3)).toEqual(["log", "functions", "binding"]);
        expect(ids(m).filter((s) => s === "log")).toHaveLength(1);
    });

    it("identity 栏被丢弃，hidden 栏只占位不上页", () => {
        const m = view({page: [{slot: "identity"}, {slot: "config", hidden: true}]});
        expect(ids(m)).not.toContain("identity");
        expect(ids(m)).not.toContain("config");
        expect(buildModulePageHtml(m, []).sections.map((s) => s.id)).not.toContain("config");
    });

    it("视图栏：html 注入内容，iframe 用端口做地址", () => {
        const html = view({
            views: [{key: "board", title: "看板"}],
            page: [{slot: "view", key: "board"}],
        });
        const htmlLayout = buildModulePageHtml(html, [], {board: "<b>42</b>"});
        const board = htmlLayout.sections.find((s) => s.id === "view-board");
        expect(board?.html).toContain("看板");
        expect(board?.html).toContain("<b>42</b>");

        const frame = view({
            port: 12345,
            running: true,
            views: [{key: "web", title: "网页", kind: "iframe"}],
            page: [{slot: "view-web"}],
        });
        const frameLayout = buildModulePageHtml(frame, []);
        expect(frameLayout.sections.find((s) => s.id === "view-web")?.html)
            .toContain("http://127.0.0.1:12345/");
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

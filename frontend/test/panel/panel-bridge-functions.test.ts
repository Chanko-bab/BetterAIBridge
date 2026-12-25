import {describe, expect, it} from "vitest";
import {functionRowHtml} from "../../src/panel/module/function_row";
import type {ModuleFunctionRow, ModuleView} from "../../src/panel/shell/types";

const moduleView = (patch: Partial<ModuleView> = {}): ModuleView => ({
    id: "bridge-demo",
    name: "演示桥",
    version: "1.0.0",
    class: "bound",
    mode: "exclusive",
    dir: "C:/demo",
    running: true,
    sources: [{key: "invites", name: "收到的邀请"}],
    ...patch,
});

const row = (patch: Partial<ModuleFunctionRow> = {}): ModuleFunctionRow => ({
    id: "invites:g1",
    kind: "invites",
    local: "g1",
    name: "一个会话",
    status: "pending",
    origin: "source",
    source: "invites",
    permissions: {context: false, memory: false, emotion: false, actions: false},
    declared: {key: "invites", name: "收到的邀请", description: "来源说明", agentPrompt: "来源提示"},
    ...patch,
});

describe("桥模型功能行", () => {
    it("来源新增的功能显示待批准与批准/拒绝", () => {
        const html = functionRowHtml(row(), moduleView());
        expect(html).toContain("待你批准");
        expect(html).toContain("来自「收到的邀请」");
        expect(html).toContain(">批准</button>");
        expect(html).toContain(">拒绝</button>");
    });

    it("固定功能标明固定，且对象只显示昵称不泄露内部字段", () => {
        const html = functionRowHtml(row({
            id: "profile:fixed", kind: "profile", origin: "fixed", status: "active", name: "我的资料",
            objects: [{id: "secret-internal-id", display: "小明", hostRef: "agent:xiaolan", role: "manager"}],
        }), moduleView());
        expect(html).toContain("固定功能");
        expect(html).toContain("小明");
        expect(html).not.toContain("secret-internal-id");
        expect(html).not.toContain("agent:xiaolan");
        expect(html).not.toContain("manager");
    });
});

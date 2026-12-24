import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const api = vi.hoisted(() => ({
    cards: [] as unknown[],
    fail: false,
    calls: 0,
    pending: null as null | Promise<unknown>,
}));

vi.mock("../../bindings/betteraibridge", () => ({
    AppService: {
        RelationCards: () => {
            api.calls += 1;
            if (api.pending) return api.pending;
            if (api.fail) return Promise.reject(new Error("读取失败"));
            return Promise.resolve(api.cards);
        },
    },
}));

import {
    relationBarHtml,
    relationBarsHtml,
    relationEmptyHtml,
    relationKindLabel,
    relationPositionLabel,
    relationSlicesOf,
    renderRelationsPage,
    type RelationCardView,
    type RelationSliceView,
} from "../../src/panel/relations/page";

const frontendRoot = fileURLToPath(new URL("../..", import.meta.url));
const relationsSrc = readFileSync(join(frontendRoot, "src", "panel", "relations", "page.ts"), "utf8");
const css = readFileSync(join(frontendRoot, "public", "relations-v2.css"), "utf8");

function slice(over: Partial<RelationSliceView> = {}): RelationSliceView {
    return {
        module: "BAB", instance: "chat", function: "对话",
        relation: "主人", feel: "亲近",
        facts: [{k: "喜欢", v: "咖啡"}],
        lastSeenAt: "2026-12-23T10:00:00+08:00",
        ...over,
    };
}

function card(over: Partial<RelationCardView> = {}): RelationCardView {
    return {
        id: "user:owner", display: "库容", kind: "user",
        slices: [slice()],
        ...over,
    };
}

describe("关系网 v2 · 位置标签与旧数据派生", () => {
    it("位置标签：[模组][功能] 优先，旧数据兜底", () => {
        expect(relationPositionLabel(slice())).toBe("[BAB][对话]");
        expect(relationPositionLabel({module: "QQ", instance: "群聊:g1", function: "群聊:g1"})).toBe("[QQ][群聊:g1]");
        expect(relationPositionLabel({module: "pbab", instance: "msg:1"})).toBe("[pbab][msg:1]");
        expect(relationPositionLabel({})).toBe("[旧数据]");
    });

    it("旧卡无 slices 时按 origin 派生；无可用 origin 归旧数据一片", () => {
        const withOrigin: RelationCardView = {
            id: "user:owner", display: "库容", kind: "user",
            origin: [{module: "QQ", instance: "群聊:g1"}, {module: "QQ", instance: "群聊:g1"}],
            relation: "主人", facts: [{k: "喜欢", v: "咖啡"}], lastSeenAt: "2026-12-13T05:00:00+08:00",
        };
        const slices = relationSlicesOf(withOrigin);
        expect(slices).toHaveLength(1);
        expect(relationPositionLabel(slices[0])).toBe("[QQ][群聊:g1]");
        expect(slices[0].relation).toBe("主人");
        expect(slices[0].facts).toEqual([{k: "喜欢", v: "咖啡"}]);

        const noOrigin = relationSlicesOf({id: "user:owner", display: "库容", kind: "user", relation: "主人"});
        expect(noOrigin).toHaveLength(1);
        expect(relationPositionLabel(noOrigin[0])).toBe("[旧数据]");
    });
});

describe("关系网 v2 · 一对象一栏、栏内位置片卡横排", () => {
    it("一个对象只有一条通栏；两个位置各一张片卡，都在这一栏里", () => {
        const html = relationBarHtml(card({
            slices: [
                slice(),
                slice({module: "QQ", instance: "群聊:g1", function: "群聊:g1", relation: "群里的熟人", feel: "放松", facts: [{k: "群昵称", v: "阿库"}], lastSeenAt: "2026-12-22T10:00:00+08:00"}),
            ],
        }));
        expect((html.match(/<section class="rel2-bar"/g) || []).length).toBe(1);
        expect((html.match(/class="rel2-slice"/g) || []).length).toBe(2);
        for (const want of ["库容", "用户", "[BAB][对话]", "[QQ][群聊:g1]", "主人", "群里的熟人", "喜欢：咖啡", "群昵称：阿库", "2 个位置", "最近见到 2026-12-23"]) {
            expect(html).toContain(want);
        }
        // 只读：没有任何编辑/删除/新建控件。
        expect(html).not.toMatch(/<(button|input|textarea|select)\b/);
        expect(html).not.toContain("contenteditable");
    });

    it("多个对象 → 多条通栏，按传入顺序上下堆叠；同名对象各一栏", () => {
        const cards: RelationCardView[] = [
            card(),
            card({id: "third:qq:g1:小明", display: "小明", kind: "third", slices: [slice({module: "QQ", instance: "群聊:g1", function: "群聊:g1", relation: "同学"})]}),
            card({id: "third:qq:g1:小明2", display: "小明", kind: "third", slices: [slice({module: "QQ", instance: "群聊:g1", function: "群聊:g1", relation: "另一个同学"})]}),
        ];
        const html = relationBarsHtml(cards);
        expect((html.match(/<section class="rel2-bar"/g) || []).length).toBe(3);
        expect((html.match(/class="rel2-name">小明</g) || []).length).toBe(2);
        expect(html).toContain("同学");
        expect(html).toContain("另一个同学");
    });

    it("空态：一条全宽空态通栏，无假栏、无「新建」", () => {
        const html = relationEmptyHtml();
        expect((html.match(/rel2-bar--empty/g) || []).length).toBe(1);
        expect(html).toContain("还没有认识的人。");
        expect(html).toContain("和 TA 聊过之后，会自动记在这里。");
        expect(html).not.toContain("新建");
        expect(html).not.toMatch(/<(button|input)\b/);
    });

    it("空/缺失字段不编造；用户输入被转义", () => {
        const html = relationBarHtml(card({
            display: `<img src=x onerror="alert(1)">`,
            kind: "third",
            slices: [{module: "QQ", function: "群聊:g1"}],
        }));
        expect(html).not.toContain("<img");
        expect(html).toContain("&lt;img");
        expect(html).toContain("还没形成印象");
        expect(html).toContain("第三方");
    });

    it("类型标签覆盖四类", () => {
        expect(relationKindLabel("user")).toBe("用户");
        expect(relationKindLabel("agent")).toBe("其他智能体");
        expect(relationKindLabel("third")).toBe("第三方");
        expect(relationKindLabel("group")).toBe("群");
    });
});

type FakeDocument = {
    nodes: unknown[];
    getElementById: (id: string) => unknown;
    querySelector: () => null;
    createElement: () => {id: string; rel: string; href: string};
    head: {appendChild: (el: unknown) => void};
};

describe("关系网 v2 · 页面加载/空态/错误（只读）", () => {
    let fakeDoc: FakeDocument;
    let relBody: {innerHTML: string; className: string};
    let body: {innerHTML: string; querySelector: (sel: string) => unknown};

    beforeEach(() => {
        api.cards = [];
        api.fail = false;
        api.calls = 0;
        api.pending = null;
        fakeDoc = {
            nodes: [],
            getElementById(id: string) { return (fakeDoc.nodes as {id: string}[]).find((n) => n.id === id) || null; },
            querySelector() { return null; },
            createElement() { return {id: "", rel: "", href: ""}; },
            head: {appendChild(el: unknown) { (fakeDoc.nodes as unknown[]).push(el); }},
        };
        vi.stubGlobal("document", fakeDoc);
        relBody = {innerHTML: "", className: "x"};
        body = {innerHTML: "", querySelector: (sel: string) => (sel === "#rel2-body" ? relBody : null)};
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("进入页面时挂载 relations-v2.css（只挂一次，不改 index.html）", async () => {
        await renderRelationsPage({body} as never);
        await renderRelationsPage({body} as never);
        const links = (fakeDoc.nodes as {id: string; href: string}[]).filter((n) => n.id === "relations-v2-css");
        expect(links).toHaveLength(1);
        expect(links[0].href).toBe("/relations-v2.css");
        expect(relationsSrc).toContain("relations-v2.css");
        expect(relationsSrc).not.toContain("SaveRelation");
    });

    it("加载中 → 空态", async () => {
        let resolvePending: (v: unknown) => void = () => {};
        api.pending = new Promise((resolve) => { resolvePending = resolve; });
        const run = renderRelationsPage({body} as never);
        expect(body.innerHTML).toContain("读取中…");
        resolvePending([]);
        await run;
        expect(relBody.innerHTML).toContain("rel2-bar--empty");
        expect(relBody.innerHTML).toContain("还没有认识的人。");
    });

    it("有对象 → 对象通栏；读取失败 → 错误卡片（不吞错）", async () => {
        api.cards = [card()];
        await renderRelationsPage({body} as never);
        expect(relBody.innerHTML).toContain('class="rel2-bar"');
        expect(relBody.innerHTML).toContain("[BAB][对话]");
        expect(relBody.innerHTML).not.toContain("还没有认识的人。");

        api.fail = true;
        await renderRelationsPage({body} as never);
        expect(relBody.innerHTML).toContain("page-error");
        expect(relBody.innerHTML).toContain("重试");
    });
});

describe("关系网 v2 · 样式契约（横向通栏 / 横排卡片 / 不裁左）", () => {
    it("页面上下堆叠；每条通栏满宽；栏内卡片横排 safe center，不改成竖向列", () => {
        expect(css).toMatch(/\.rel2-page\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column/);
        expect(css).toMatch(/\.rel2-bar\s*\{[^}]*width:\s*100%/);
        expect(css).toMatch(/\.rel2-cards\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*row/);
        expect(css).toMatch(/\.rel2-cards\s*\{[^}]*overflow-x:\s*auto/);
        expect(css).toMatch(/\.rel2-cards\s*\{[^}]*justify-content:\s*safe center/);
        expect(css).toMatch(/\.rel2-slice\s*\{[^}]*flex:\s*0 0 auto/);
        expect(css).not.toMatch(/\.rel2-cards\s*\{[^}]*flex-wrap:\s*wrap/);
        expect(css).not.toMatch(/\.rel2-cards\s*\{[^}]*grid-template-columns/);
    });
});

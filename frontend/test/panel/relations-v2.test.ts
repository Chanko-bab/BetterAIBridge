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
    relationVisibleCards,
    renderRelationsPage,
    type RelationCardView,
} from "../../src/panel/relations/page";

const frontendRoot = fileURLToPath(new URL("../..", import.meta.url));
const relationsSrc = readFileSync(join(frontendRoot, "src", "panel", "relations", "page.ts"), "utf8");
const css = readFileSync(join(frontendRoot, "public", "relations-v2.css"), "utf8");

const CONTENT = [
    "对象：库容",
    "结识于 2026-12-20，来自 [minichat][MiniChat]",
    "与 [QQ][群聊:g1] 下的「阿库」是同一个",
    "与关系是：与我的关系",
    "对其的感觉是：放松",
    "有关的事件有：一起在冬夜聊天；互道晚安",
].join("\n");

function card(over: Partial<RelationCardView> = {}): RelationCardView {
    return {
        id: "third:pbab:demo:friend", display: "库容", kind: "third", content: CONTENT,
        ...over,
    };
}

describe("关系网 · 内容就是功能对象提示词", () => {
    it("页面只原样渲染后端 content；不再自行合并/拼字段", () => {
        const html = relationBarHtml(card());
        expect((html.match(/<section class="rel2-bar"/g) || []).length).toBe(1);
        expect(html).toContain('class="rel2-content"');
        // 一个对象一份简要摘要，逐行原样在；位置只作为来源/别名说明。
        expect(html).toContain("对象：库容");
        expect(html).toContain("结识于 2026-12-20，来自 [minichat][MiniChat]");
        expect(html).toContain("与 [QQ][群聊:g1] 下的「阿库」是同一个");
        expect(html).toContain("与关系是：与我的关系");
        expect(html).toContain("对其的感觉是：放松");
        expect(html).toContain("有关的事件有：一起在冬夜聊天；互道晚安");
        // 一个对象一份摘要：不按位置重复、不再写“与位置是同一个人”。
        expect((html.match(/与关系是：/g) || []).length).toBe(1);
        expect((html.match(/有关的事件有：/g) || []).length).toBe(1);
        expect(html).not.toContain("与 [QQ][群聊:g1] 是同一个人");
        // 旧视图元素全部消失；不再出现类型/数量/胶囊/最近见到/“知道”。
        for (const old of ["rel2-kind", "rel2-count", "rel2-slice", "rel2-cards", "rel2-pos", "最近见到", "个位置", "其他智能体", "第三方", "知道的"]) {
            expect(html).not.toContain(old);
        }
        // 只读：没有编辑/删除/新建控件。
        expect(html).not.toMatch(/<(button|input|textarea|select)\b/);
        expect(html).not.toContain("contenteditable");
    });

    it("用户不是关系网对象：过滤 user:owner 卡", () => {
        const user = card({id: "user:owner", display: "琛柯", kind: "user", content: "对象：琛柯"});
        const friend = card();
        expect(relationVisibleCards([user, friend]).map((c) => c.id)).toEqual(["third:pbab:demo:friend"]);
        const html = relationBarsHtml([user, friend]);
        expect(html).not.toContain("琛柯");
        expect(html).not.toContain("user:owner");
        expect(html).toContain("库容");
    });

    it("多对象按传入顺序上下堆叠；内容被转义，不执行用户输入", () => {
        const cards: RelationCardView[] = [
            card({id: "agent:b", display: "枫", content: "对象：枫\n有关的事件有：\n  - <img src=x onerror=alert(1)>"}),
            card({id: "third:qq:g1:xiaoming", display: "小明", content: "对象：小明\n与关系是：同学"}),
        ];
        const html = relationBarsHtml(cards);
        expect((html.match(/<section class="rel2-bar"/g) || []).length).toBe(2);
        expect(html.indexOf('aria-label="枫"')).toBeLessThan(html.indexOf('aria-label="小明"'));
        expect(html).not.toContain("<img");
        expect(html).toContain("&lt;img");
    });

    it("空态：一条全宽空态通栏，无假栏、无「新建」", () => {
        const html = relationEmptyHtml();
        expect((html.match(/rel2-bar--empty/g) || []).length).toBe(1);
        expect(html).toContain("还没有认识的人。");
        expect(html).toContain("和 TA 聊过之后，会自动记在这里。");
        expect(html).not.toContain("新建");
        expect(html).not.toMatch(/<(button|input)\b/);
    });

    it("后端没给 content 时只做空壳兜底，不在前端拼关系内容", () => {
        const html = relationBarHtml({id: "third:x", display: "小明", content: ""});
        expect(html).toContain("对象：小明");
        expect(html).not.toContain("与关系是");
        expect(html).not.toContain("结识于");
    });
});

type FakeDocument = {
    nodes: unknown[];
    getElementById: (id: string) => unknown;
    querySelector: () => null;
    createElement: () => {id: string; rel: string; href: string};
    head: {appendChild: (el: unknown) => void};
};

describe("关系网 · 页面加载/空态/错误（只读）", () => {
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

    it("有对象 → 对象块；只有用户卡 → 空态；读取失败 → 错误卡片（不吞错）", async () => {
        api.cards = [card()];
        await renderRelationsPage({body} as never);
        expect(relBody.innerHTML).toContain('class="rel2-bar"');
        expect(relBody.innerHTML).toContain("结识于");
        expect(relBody.innerHTML).not.toContain("还没有认识的人。");
        // 对象块必须直接挂在 .rel2-page 容器下，24px gap 才真正作用于对象块之间。
        expect(relBody.className).toBe("rel2-page");
        expect(body.innerHTML).toContain('id="rel2-body" class="rel2-page rel2-note"');

        api.cards = [card({id: "user:owner", display: "琛柯", kind: "user", content: "对象：琛柯\n与关系是：主人"})];
        await renderRelationsPage({body} as never);
        expect(relBody.innerHTML).toContain("还没有认识的人。");
        expect(relBody.className).toBe("rel2-page");

        api.fail = true;
        await renderRelationsPage({body} as never);
        expect(relBody.innerHTML).toContain("page-error");
        expect(relBody.innerHTML).toContain("重试");
        expect(relBody.className).toBe("rel2-page");
    });
});

describe("关系网 · 标准栏距与唯一内容契约", () => {
    it("对象块之间走全站标准栏距 --gap-rail（24px）；正文原样保留换行；旧卡片样式退出", () => {
        expect(css).toMatch(/\.rel2-page\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column/);
        expect(css).toMatch(/\.rel2-page\s*\{[^}]*gap:\s*var\(--gap-rail,\s*24px\)/);
        expect(css).toMatch(/\.rel2-bar\s*\{[^}]*width:\s*100%/);
        expect(css).toMatch(/\.rel2-content\s*\{[^}]*white-space:\s*pre-wrap/);
        for (const old of [".rel2-cards", ".rel2-slice", ".rel2-kind", ".rel2-count", ".rel2-pos", ".rel2-seen", ".rel2-meta"]) {
            expect(css).not.toContain(old);
        }
    });
});

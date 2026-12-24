import {beforeEach, describe, expect, it, vi} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const hoisted = vi.hoisted(() => ({
    byName: vi.fn(),
    appService: {} as Record<string, unknown>,
}));
vi.mock("@wailsio/runtime", () => ({Call: {ByName: hoisted.byName}}));
vi.mock("../../bindings/betteraibridge", () => ({AppService: hoisted.appService}));

import {
    ensureNotesStyle,
    formatRecordedAt,
    importanceLabel,
    importanceStars,
    importantMemoryBlockHtml,
    loadImportantSnapshot,
    normalizeImportantSnapshot,
    notesErrorHtml,
    notesLoadingHtml,
    notesSnapshotHtml,
    renderNotesPage,
    sortImportantMemories,
    type ImportantMemoryItem,
    type ImportantMemorySnapshot,
} from "../../src/panel/notes/page";

const srcRoot = fileURLToPath(new URL("../../src", import.meta.url));
const publicRoot = fileURLToPath(new URL("../../public", import.meta.url));
const notesSrc = () => readFileSync(join(srcRoot, "panel/notes/page.ts"), "utf8");
const notesCss = () => readFileSync(join(publicRoot, "notes-v2.css"), "utf8");

const oldItem: ImportantMemoryItem = {
    id: "im-old",
    at: "2026-12-22T18:40:00+08:00",
    title: "旧事",
    text: "昨天一起散步。",
    importance: 5,
    objects: ["user:owner"],
    objectNames: ["库容"],
    origin: "brain",
};
const newItem: ImportantMemoryItem = {
    id: "im-new",
    at: "2026-12-23T21:30:00+08:00",
    title: "雨夜里的约定",
    text: "今晚她说明天要去看海，我答应了早点起来。",
    importance: 4,
    objects: ["user:owner", "third:gone"],
    objectNames: ["库容", ""],
    origin: "brain",
};
// 故意乱序传入，页面/规范化必须按 at 倒序。
const snapshot: ImportantMemorySnapshot = {
    readAt: "2026-12-23 14:20",
    total: 2,
    items: [oldItem, newItem],
};

type RenderCtx = Parameters<typeof renderNotesPage>[0];
const makeBody = (): {innerHTML: string} => ({innerHTML: ""});
const makeCtx = (body: {innerHTML: string}): RenderCtx => ({body} as unknown as RenderCtx);

beforeEach(() => {
    hoisted.byName.mockReset();
    for (const key of Object.keys(hoisted.appService)) delete hoisted.appService[key];
});

describe("记事本 · 只读快照 HTML", () => {
    it("每条重要记忆一条横向通栏块，按 at 倒序，不按日期大分组", () => {
        const html = notesSnapshotHtml(snapshot);
        expect(html).toContain('data-snapshot="ready"');
        expect(html).toContain('class="important-snapshot"');
        expect(html).toContain('class="important-list"');
        expect((html.match(/<article class="important-block"/g) || []).length).toBe(2);
        // 按时间倒序：12-23 的约定在 12-22 的旧事之前。
        expect(html.indexOf("雨夜里的约定")).toBeGreaterThan(-1);
        expect(html.indexOf("雨夜里的约定")).toBeLessThan(html.indexOf("旧事"));
        // 不按日期/月份大分组：没有日期组头/月历容器，只有逐条块。
        expect(html).not.toContain("important-day");
        expect(html).not.toContain("important-group");
        expect(html).not.toContain("diary-day");
        expect(html).not.toContain("<h4");
        // 块内事实字段。
        expect(html).toContain("记为 2026-12-23 21:30");
        expect(html).toContain("★★★★☆");
        expect(html).toContain("很重要");
        expect(html).toContain("今晚她说明天要去看海，我答应了早点起来。");
        expect(html).toContain("相关：");
        expect(html).toContain("库容");
        expect(html).toContain("对象已不在关系网");
        expect(html).toContain("旧事");
        expect(html).toContain("共 2 条");
        expect(html).toContain("读取于 2026-12-23 14:20");
    });

    it("空态是一块“还没有重要记忆。”，无 CTA、无按钮", () => {
        const html = notesSnapshotHtml({readAt: "2026-12-23 14:20", items: []});
        expect(html).toContain('data-snapshot="empty"');
        expect(html).toContain("还没有重要记忆。");
        expect(html).toContain("共 0 条");
        expect(html).toContain("读取于 2026-12-23 14:20");
        expect((html.match(/<div class="important-block important-empty"/g) || []).length).toBe(1);
        expect(html).not.toContain("写一条");
        expect(html).not.toMatch(/<(button|input|textarea|select|form|a)\b/i);
    });

    it("标题可空；旧日记有标；缺失对象降级；文本/属性全部转义；无任何可操作元素", () => {
        const html = importantMemoryBlockHtml({
            id: "im-x",
            at: "2026-12-22T09:00:00+08:00",
            text: `<script>alert("x")</script> & 一行\n第二行`,
            importance: 3,
            objects: ["third:gone"],
            objectNames: [""],
            origin: "legacy-diary",
        });
        expect(html).toContain("<p class=\"important-text\">&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; 一行\n第二行</p>");
        expect(html).not.toContain("<script>");
        expect(html).not.toContain("important-title");
        expect(html).toContain("旧日记");
        expect(html).toContain("对象已不在关系网");
        expect(html).toContain("★★★☆☆");
        expect(html).toContain("重要");
        expect(html).toContain('data-origin="legacy-diary"');
        expect(html).not.toMatch(/<(button|input|textarea|select|form|a)\b/i);
        expect(html).not.toMatch(/onclick|onkeydown|contenteditable|data-action/i);
    });

    it("加载态与错误态：只读文本块，无任何按钮/刷新控件", () => {
        const loading = notesLoadingHtml();
        expect(loading).toContain("读取中…");
        expect(loading).not.toMatch(/<(button|input|textarea|select|form|a)\b/i);

        const error = notesErrorHtml(new Error("文件夹读不到"));
        expect(error).toContain('data-snapshot="error"');
        expect(error).toContain("记事本读取失败");
        expect(error).toContain("文件夹读不到");
        expect(error).toContain("重新进入本页可再读一次快照。");
        expect(error).not.toMatch(/<(button|input|textarea|select|form|a)\b/i);
        expect(error).not.toMatch(/onclick|contenteditable|data-page-retry|刷新|重试/);
    });

    it("就绪态所有块只有展示元素：没有 button/input/form/link/写入口", () => {
        const html = notesSnapshotHtml(snapshot);
        expect(html).not.toMatch(/<(button|input|textarea|select|form|a)\b/i);
        expect(html).not.toMatch(/onclick|onkeydown|contenteditable|data-action/i);
        expect(html).not.toContain("写一条");
        expect(html).not.toContain("编辑");
        expect(html).not.toContain("删除");
        expect(html).not.toContain("搜索");
        expect(html).not.toContain("筛选");
    });
});

describe("记事本 · 数据纯函数", () => {
    it("时间倒序稳定；同时间按 id 升序", () => {
        const sorted = sortImportantMemories([
            oldItem,
            {...newItem, id: "im-b", at: newItem.at},
            {...newItem, id: "im-a", at: newItem.at},
        ]);
        expect(sorted.map((x) => x.id)).toEqual(["im-a", "im-b", "im-old"]);
    });

    it("time 显示为“记为”墙钟；important 星与文字", () => {
        expect(formatRecordedAt("2026-12-23T21:30:00+08:00")).toBe("2026-12-23 21:30");
        expect(formatRecordedAt("2026-12-23 21:30")).toBe("2026-12-23 21:30");
        expect(formatRecordedAt("")).toBe("");
        expect(importanceStars(3)).toBe("★★★☆☆");
        expect(importanceStars(4)).toBe("★★★★☆");
        expect(importanceStars(5)).toBe("★★★★★");
        expect(importanceLabel(3)).toBe("重要");
        expect(importanceLabel(4)).toBe("很重要");
        expect(importanceLabel(5)).toBe("最重要");
    });

    it("normalize：丢弃坏条目、补齐字段、按时间倒序；total 以实际条数为准", () => {
        const normalized = normalizeImportantSnapshot({
            readAt: "2026-12-23 14:20",
            total: 99,
            items: [
                null,
                "bad",
                {id: "im-2", at: "2026-12-23T21:30:00+08:00", text: "后来的", importance: 4},
                {id: "im-1", at: "2026-12-22T18:40:00+08:00", text: "较早的", importance: 5, origin: "legacy-diary"},
                {id: "im-empty", at: "2026-12-23T22:00:00+08:00", text: "  "},
            ],
        });
        expect(normalized.items.map((x) => x.id)).toEqual(["im-2", "im-1"]);
        expect(normalized.total).toBe(2);
        expect(normalized.readAt).toBe("2026-12-23 14:20");
        expect(normalized.items[1].origin).toBe("legacy-diary");
        expect(normalized.items[0].importance).toBe(4);
    });
});

describe("记事本 · 只读数据源", () => {
    it("绑定已生成时优先用 AppService.ImportantMemories()，不走 ByName", async () => {
        const generated = vi.fn(async () => snapshot);
        hoisted.appService.ImportantMemories = generated;
        const result = await loadImportantSnapshot();
        expect(generated).toHaveBeenCalledTimes(1);
        expect(hoisted.byName).not.toHaveBeenCalled();
        expect(result.items?.map((x) => x.id)).toEqual(["im-new", "im-old"]);
        expect(result.total).toBe(2);
    });

    it("绑定未重生成时用 Call.ByName('main.AppService.ImportantMemories') 兜底", async () => {
        hoisted.byName.mockResolvedValue(snapshot);
        const result = await loadImportantSnapshot();
        expect(hoisted.byName).toHaveBeenCalledWith("main.AppService.ImportantMemories");
        expect(result.items?.map((x) => x.id)).toEqual(["im-new", "im-old"]);
    });

    it("页面渲染：加载态 → 快照；失败只显示错误块（无按钮、不抛）", async () => {
        let resolve!: (value: unknown) => void;
        hoisted.appService.ImportantMemories = vi.fn(() => new Promise((r) => {
            resolve = r;
        }));
        const body = makeBody();
        const pending = renderNotesPage(makeCtx(body));
        expect(body.innerHTML).toContain("读取中…");
        resolve(snapshot);
        await pending;
        expect(body.innerHTML).toContain("雨夜里的约定");
        expect(body.innerHTML).toContain("读取于 2026-12-23 14:20");
        expect(body.innerHTML).not.toMatch(/<(button|input|textarea|select|form|a)\b/i);

        const emptyBody = makeBody();
        hoisted.appService.ImportantMemories = vi.fn(async () => ({readAt: "2026-12-23 14:21", items: []}));
        await renderNotesPage(makeCtx(emptyBody));
        expect(emptyBody.innerHTML).toContain("还没有重要记忆。");
        expect(emptyBody.innerHTML).not.toMatch(/<(button|input|textarea|select|form|a)\b/i);

        const errorBody = makeBody();
        hoisted.appService.ImportantMemories = vi.fn(async () => {
            throw new Error("文件夹读不到");
        });
        await renderNotesPage(makeCtx(errorBody));
        expect(errorBody.innerHTML).toContain("记事本读取失败");
        expect(errorBody.innerHTML).toContain("文件夹读不到");
        expect(errorBody.innerHTML).not.toMatch(/<(button|input|textarea|select|form|a)\b/i);
        expect(errorBody.innerHTML).not.toContain("重试");
    });

    it("样式由 notes.ts 幂等挂载 /notes-v2.css，不改 index.html", () => {
        const links: Array<{id: string; rel: string; href: string}> = [];
        const fakeDoc = {
            getElementById: (id: string) => links.find((l) => l.id === id) ?? null,
            createElement: (_tag: string) => ({id: "", rel: "", href: ""}),
            head: {appendChild: (node: unknown) => links.push(node as {id: string; rel: string; href: string})},
        };
        ensureNotesStyle(fakeDoc);
        ensureNotesStyle(fakeDoc);
        expect(links).toHaveLength(1);
        expect(links[0]).toMatchObject({id: "notes-v2-style", rel: "stylesheet", href: "/notes-v2.css"});
    });
});

describe("记事本 · 只读源断言", () => {
    it("notes.ts 不引用旧 diary/写接口/按钮/表单/搜索筛选/刷新", () => {
        const src = notesSrc();
        expect(src).toContain("ImportantMemories");
        expect(src).toContain("/notes-v2.css");
        expect(src).toContain("还没有重要记忆。");
        for (const forbidden of [
            "DiaryDays", "DiaryEntries", "DiaryEntryView", "pageErrorCard",
            "NoteCreate", "NoteUpdate", "NoteDelete", "ImportantMemoryCreate", "ImportantMemoryUpdate",
            "NoteInput", "save", "delete", "addEventListener", "onclick", "onkeydown",
            "contenteditable", "setInterval", "localStorage", "fetch(",
        ]) {
            expect(src, `notes.ts must not reference ${forbidden}`).not.toContain(forbidden);
        }
        // 不出现可操作标签（markup 只有 section/header/h2/h3/p/span/article/div）。
        expect(src).not.toMatch(/<(button|input|textarea|select|form|a)\b/i);
        // 只有一条读接口；旧日记读写由后端 ImportantMemories 统一处理。
        expect(src).toContain('"main.AppService.ImportantMemories"');
        expect(src).not.toContain("main.AppService.Diary");
        expect(src).not.toContain("main.AppService.Note");
    });

    it("notes-v2.css 是上下堆叠的通栏块：单列、宽 100%、无网格/无按钮/hover 操作", () => {
        const css = notesCss();
        expect(css).toMatch(/\.important-list\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/s);
        expect(css).toMatch(/\.important-block\s*\{[^}]*display:\s*block;[^}]*width:\s*100%;/s);
        expect(css).not.toContain("grid-template-columns");
        expect(css).not.toMatch(/\bbutton\b|\binput\b|textarea|\bselect\b|\bform\b/i);
        expect(css).not.toContain("cursor: pointer");
        expect(css).not.toContain(":hover");
        expect(css).toContain("white-space: pre-wrap");
        expect(css).toContain("overflow-wrap: anywhere");
        // 日期大分组/月历/多列布局不在本页样式里。
        expect(css).not.toContain("important-day");
        expect(css).not.toContain("important-grid");
        expect(css).not.toContain("important-columns");
    });
});

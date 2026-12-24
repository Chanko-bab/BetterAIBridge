import {beforeEach, describe, expect, it, vi} from "vitest";

const hoisted = vi.hoisted(() => ({
    byName: vi.fn(),
    appService: {} as Record<string, unknown>,
}));
vi.mock("@wailsio/runtime", () => ({Call: {ByName: hoisted.byName}}));
vi.mock("../../bindings/betteraibridge", () => ({AppService: hoisted.appService}));

import {
    FOLDER_V2_FIXED_DIRS,
    fvBreadcrumb,
    fvCreate,
    fvDelete,
    fvEmptyText,
    fvEmptyTrash,
    fvImport,
    fvJoinPath,
    fvList,
    fvMove,
    fvMoveRowsHtml,
    fvNavBack,
    fvNavEnter,
    fvNavUp,
    fvNewNav,
    fvParentPath,
    fvPreview,
    fvPreviewHtml,
    fvProtectedPath,
    fvRename,
    fvRestore,
    fvRowIntent,
    fvRowsHtml,
    fvSafeImageSrc,
    fvSearch,
    fvTrashList,
    fvTrashRowsHtml,
    type FolderV2Entry,
} from "../../src/panel/folder/page";

function entry(over: Partial<FolderV2Entry> & Pick<FolderV2Entry, "name" | "path">): FolderV2Entry {
    return {
        dir: false,
        size: 0,
        updatedAt: "2026-12-23T14:00:00+08:00",
        kind: "other",
        ...over,
    };
}

const folder1 = entry({name: "文件夹1", path: "文件夹1", dir: true, kind: "folder", childCount: 2});
const folder2 = entry({name: "文件夹2", path: "文件夹2", dir: true, kind: "folder", childCount: 0});
const report = entry({name: "报告.docx", path: "报告.docx", kind: "document", size: 2048});

beforeEach(() => {
    hoisted.byName.mockReset();
    for (const key of Object.keys(hoisted.appService)) delete hoisted.appService[key];
});

describe("文件夹 v2 · 路径与面包屑", () => {
    it("拼接/取父路径：根是空串，层级用 / 分隔", () => {
        expect(fvJoinPath("", "文件夹1")).toBe("文件夹1");
        expect(fvJoinPath("文档", "2026")).toBe("文档/2026");
        expect(fvParentPath("文档/2026/项目")).toBe("文档/2026");
        expect(fvParentPath("文件夹1")).toBe("");
        expect(fvParentPath("")).toBe("");
    });

    it("面包屑：全部文件 / 文档 / 2026；最后一项为当前位置", () => {
        expect(fvBreadcrumb("")).toEqual([{label: "全部文件", path: "", current: true}]);
        const crumbs = fvBreadcrumb("文档/2026");
        expect(crumbs.map((c) => c.label)).toEqual(["全部文件", "文档", "2026"]);
        expect(crumbs.map((c) => c.path)).toEqual(["", "文档", "文档/2026"]);
        expect(crumbs.map((c) => c.current)).toEqual([false, false, true]);
    });
});

describe("文件夹 v2 · 点击进入下一级（不做展开）", () => {
    it("进入=push，返回=pop，上一级=到父目录并记录返回历史", () => {
        let nav = fvNewNav("");
        nav = fvNavEnter(nav, "文件夹1");
        expect(nav.path).toBe("文件夹1");
        expect(nav.history).toEqual([""]);
        nav = fvNavEnter(nav, "文件夹1"); // 同一目录不重复压栈
        expect(nav.history).toEqual([""]);
        nav = fvNavEnter(nav, "文件夹1/子级");
        expect(nav.history).toEqual(["", "文件夹1"]);

        const backed = fvNavBack(nav);
        expect(backed.path).toBe("文件夹1");
        expect(backed.history).toEqual([""]);
        expect(fvNavBack(backed).path).toBe("");
        expect(fvNavBack(fvNewNav("")).path).toBe(""); // 没有历史就原地不动

        const up = fvNavUp(fvNewNav("文档/2026"));
        expect(up.path).toBe("文档");
        expect(up.history).toEqual(["文档/2026"]);
        const rootUp = fvNavUp(fvNewNav(""));
        expect(rootUp.path).toBe("");
        expect(rootUp.history).toEqual([]);
    });

    it("导航状态只有 path/history，没有可展开子树的状态", () => {
        const nav = fvNewNav("");
        expect(Object.keys(nav).sort()).toEqual(["history", "path"]);
        expect(Object.keys(fvNavEnter(nav, "文件夹1")).sort()).toEqual(["history", "path"]);
    });

    it("行的点击语义：文件夹=进入，文件=预览", () => {
        expect(fvRowIntent({dir: true})).toBe("enter");
        expect(fvRowIntent({dir: false})).toBe("preview");
    });
});

describe("文件夹 v2 · 横向行列表渲染", () => {
    it("文件夹项上下排成行，文件行不嵌套子树", () => {
        const html = fvRowsHtml([folder1, folder2, report]);
        const i1 = html.indexOf('data-path="文件夹1"');
        const i2 = html.indexOf('data-path="文件夹2"');
        const i3 = html.indexOf('data-path="报告.docx"');
        expect(i1).toBeGreaterThanOrEqual(0);
        expect(i2).toBeGreaterThan(i1);
        expect(i3).toBeGreaterThan(i2);
        expect(html).toMatch(/data-path="文件夹1" data-dir="1"/);
        expect(html).toMatch(/data-path="文件夹2" data-dir="1"/);
        expect(html).toMatch(/data-path="报告\.docx" data-dir="0"/);
        // 行数正好等于条目数，且没有任何嵌套列表/展开控件。
        expect((html.match(/class="fv2-row(?:\s|")/g) || []).length).toBe(3);
        expect(html).not.toContain("fv2-list");
        expect(html).not.toContain("data-expanded");
        expect(html).not.toContain("accordion");
        expect(html).toContain('data-fv-act="rename"');
        expect(html).toContain('data-fv-act="move"');
        expect(html).toContain('data-fv-act="delete"');
        expect(html).toContain('data-fv-select="文件夹1"');
    });

    it("固定分类根不可改名/移动/删除，也不进多选；内部文件仍可管理", () => {
        const imageRoot = entry({name: "图片", path: "图片", dir: true, kind: "folder"});
        const inner = entry({name: "猫.png", path: "图片/猫.png", kind: "image", size: 10});
        const html = fvRowsHtml([imageRoot, inner]);
        expect(fvProtectedPath("")).toBe(true);
        expect(fvProtectedPath("图片")).toBe(true);
        expect(fvProtectedPath("图片/猫.png")).toBe(false);
        expect(fvProtectedPath("自定义")).toBe(false);
        expect(html).toContain('data-path="图片"');
        expect(html).not.toContain('data-fv-select="图片"');
        expect(html).not.toMatch(/data-fv-act="[^"]+" data-path="图片"/);
        // 内部文件有操作与选择。
        expect(html).toContain('data-fv-select="图片/猫.png"');
        expect(html).toContain('data-fv-act="delete" data-path="图片/猫.png"');
        // 固定分类数量：收件箱 + 7 个分类。
        expect(FOLDER_V2_FIXED_DIRS).toEqual(["收件箱", "图片", "视频", "音乐", "文档", "压缩包", "安装包", "其他"]);
    });

    it("名称/路径一律转义；选中态与复选框一致", () => {
        const evil = entry({name: `<img src=x onerror=alert(1)>`, path: `文档/<b>.txt`, kind: "document", size: 1});
        const html = fvRowsHtml([evil]);
        expect(html).not.toContain("<img src=x");
        expect(html).not.toContain("<b>");
        expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
        const selected = fvRowsHtml([folder1, folder2], {selecting: true, selected: new Set(["文件夹1"])});
        expect(selected).toContain('class="fv2-row is-folder is-selected"');
        expect(selected).toMatch(/data-fv-select="文件夹1"[^>]*checked/);
        expect(selected).not.toMatch(/data-fv-select="文件夹2"[^>]*checked/);
    });

    it("搜索结果的路径提示（showPath）", () => {
        const deep = entry({name: "报告.txt", path: "文档/2026/报告.txt", kind: "document", size: 5});
        const html = fvRowsHtml([deep], {showPath: true});
        expect(html).toContain("文档/2026/报告.txt");
        expect(html).toContain("fv2-row-path");
    });

    it("空态文案区分根/收件箱/普通目录/搜索", () => {
        expect(fvEmptyText("")).toContain("上传文件");
        expect(fvEmptyText("收件箱")).toContain("收件箱");
        expect(fvEmptyText("文档")).toContain("这个文件夹是空的");
        expect(fvEmptyText("文档", "报告")).toContain("报告");
    });
});

describe("文件夹 v2 · 预览 / 回收站 / 移动BAB主页", () => {
    const base = {path: "图片/猫.png", name: "猫.png", size: 10, updatedAt: "", mode: "image"};

    it("图片预览只接受后端生成的 data URL；文本与说明都转义", () => {
        expect(fvSafeImageSrc("data:image/jpeg;base64,AAAA")).toBe("data:image/jpeg;base64,AAAA");
        expect(fvSafeImageSrc("javascript:alert(1)")).toBe("");
        expect(fvSafeImageSrc("data:text/html;base64,AAAA")).toBe("");
        const img = fvPreviewHtml({...base, dataUrl: "data:image/jpeg;base64,AAAA"});
        expect(img).toContain('<img class="fv2-preview-img"');
        expect(img).toContain("data:image/jpeg;base64,AAAA");
        const unsafe = fvPreviewHtml({...base, dataUrl: "javascript:alert(1)"});
        expect(unsafe).not.toContain("javascript:");
        expect(unsafe).toContain("fv2-preview-none");
        const text = fvPreviewHtml({...base, mode: "text", text: "<script>alert(1)</script>", note: "仅显示开头部分"});
        expect(text).not.toContain("<script>");
        expect(text).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
        expect(text).toContain("仅显示开头部分");
        const none = fvPreviewHtml({...base, mode: "none", note: "<b>不支持</b>"});
        expect(none).toContain("&lt;b&gt;不支持&lt;/b&gt;");
    });

    it("回收站列表：显示原位置 + 还原按钮；空态", () => {
        const html = fvTrashRowsHtml([{
            id: "20261223-140000-abcd",
            name: "旧文件.txt",
            originalPath: "收件箱/旧文件.txt",
            isDir: false,
            size: 123,
            fileCount: 1,
            deletedAt: "2026-12-23T14:00:00+08:00",
        }]);
        expect(html).toContain("旧文件.txt");
        expect(html).toContain("收件箱/旧文件.txt");
        expect(html).toContain('data-fv-restore="20261223-140000-abcd"');
        expect(html).toContain("还原");
        expect(fvTrashRowsHtml([])).toContain("回收站是空的");
    });

    it("移动BAB主页只列目录（不列文件），没有子目录时给提示", () => {
        const html = fvMoveRowsHtml([folder1, folder2, report]);
        expect(html).toContain('data-fv-move-enter="文件夹1"');
        expect(html).toContain('data-fv-move-enter="文件夹2"');
        expect(html).not.toContain("报告.docx");
        expect(html).not.toContain("fv2-list");
        expect(fvMoveRowsHtml([report])).toContain("没有子文件夹");
    });
});

describe("文件夹 v2 · 后端接口名与兜底调用", () => {
    it("未重新生成 bindings 时按 main.AppService.FolderV2* 调用", async () => {
        hoisted.byName.mockResolvedValue([]);
        await fvList("文档");
        await fvCreate("文档", "2026");
        await fvImport("收件箱");
        await fvRename("收件箱/a.txt", "b.txt");
        await fvMove("收件箱/b.txt", "文档");
        await fvDelete("文档/b.txt");
        await fvTrashList();
        await fvRestore("id-1");
        await fvEmptyTrash();
        await fvSearch("文档", "报告");
        await fvPreview("文档/a.txt");
        const names = hoisted.byName.mock.calls.map((c) => c[0]);
        expect(names).toEqual([
            "main.AppService.FolderV2List",
            "main.AppService.FolderV2Create",
            "main.AppService.FolderV2Import",
            "main.AppService.FolderV2Rename",
            "main.AppService.FolderV2Move",
            "main.AppService.FolderV2Delete",
            "main.AppService.FolderV2TrashList",
            "main.AppService.FolderV2TrashRestore",
            "main.AppService.FolderV2TrashEmpty",
            "main.AppService.FolderV2Search",
            "main.AppService.FolderV2Preview",
        ]);
        expect(hoisted.byName.mock.calls[0].slice(1)).toEqual(["文档"]);
        expect(hoisted.byName.mock.calls[2].slice(1)).toEqual(["收件箱"]);
        expect(hoisted.byName.mock.calls[3].slice(1)).toEqual(["收件箱/a.txt", "b.txt"]);
        expect(hoisted.byName.mock.calls[4].slice(1)).toEqual(["收件箱/b.txt", "文档"]);
        expect(hoisted.byName.mock.calls[9].slice(1)).toEqual(["文档", "报告"]);
        expect(hoisted.byName.mock.calls[10].slice(1)).toEqual(["文档/a.txt"]);
    });

    it("bindings 已生成时优先用生成的 AppService 方法，并规整返回值", async () => {
        hoisted.appService.FolderV2List = vi.fn().mockResolvedValue({
            path: "文档",
            entries: [report],
            trashCount: 3,
        });
        const res = await fvList("文档");
        expect(hoisted.appService.FolderV2List).toHaveBeenCalledWith("文档");
        expect(hoisted.byName).not.toHaveBeenCalled();
        expect(res.path).toBe("文档");
        expect(res.entries).toHaveLength(1);
        expect(res.trashCount).toBe(3);

        hoisted.appService.FolderV2Import = vi.fn().mockResolvedValue({added: [report], rejected: []});
        expect(await fvImport("收件箱")).toEqual({added: [report], rejected: []});
        hoisted.appService.FolderV2Search = vi.fn().mockResolvedValue({hits: [report], truncated: true});
        expect(await fvSearch("", "报告")).toEqual({hits: [report], truncated: true});
        hoisted.appService.FolderV2TrashList = vi.fn().mockResolvedValue(null);
        expect(await fvTrashList()).toEqual([]);
    });
});

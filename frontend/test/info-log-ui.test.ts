import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {
    countGrayEntries,
    filterGrayTree,
    grayReasonLabel,
    normalizeGrayTree,
    normalizeMaxInput,
    renderContextRowsHtml,
    renderGrayTreeHtml,
} from "../src/panel/info-log";
import type {InfoContextSettingView, InfoGrayEntryView, InfoGrayTreeView} from "../src/panel/info-log";

const srcRoot = fileURLToPath(new URL("../src", import.meta.url));
const publicRoot = fileURLToPath(new URL("../public", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const readSrc = (rel: string) => readFileSync(join(srcRoot, rel), "utf8");
const readRoot = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");

const settings: InfoContextSettingView[] = [
    {function: "对话", displayName: "对话", include: true, max: 30},
    {function: "查询", displayName: "查询", include: false, max: 0},
    {function: "身体", displayName: "身体", include: true, max: 2},
];

const entry = (over: Partial<InfoGrayEntryView> = {}): InfoGrayEntryView => ({
    line: "[2026-12-22 10:00][本地][对话][我]：早",
    bucket: "write",
    module: "本地",
    function: "对话",
    object: "我",
    graySeq: 1,
    grayReason: "overflow",
    grayAt: "2026-12-22T10:00:00+08:00",
    event: {id: "e-1", at: "2026-12-22 10:00", text: "早", function: "对话", actor: "智能体"},
    ...over,
});

const tree: InfoGrayTreeView = {
    buckets: [
        {
            bucket: "write",
            label: "写入记忆",
            count: 1,
            modules: [{
                module: "本地", count: 1,
                functions: [{function: "对话", display: "对话", count: 1, entries: [entry()]}],
            }],
        },
        {
            bucket: "none",
            label: "不写记忆",
            count: 2,
            modules: [{
                module: "本地", count: 2,
                functions: [{
                    function: "查询", display: "查询", count: 2,
                    entries: [
                        entry({
                            line: "[2026-12-22 10:01][本地][查询][结果]：可用功能：…\n需停用请回复：停用",
                            bucket: "none", function: "查询", object: "结果", graySeq: 2, grayReason: "agent_dismiss",
                            event: {id: "e-2", at: "2026-12-22 10:01", text: "可用功能：…", function: "查询", actor: "结果"},
                        }),
                        entry({
                            line: "[2026-12-22 10:02][本地][查询][我]：停用",
                            bucket: "none", function: "查询", object: "我", graySeq: 3, grayReason: "command_consumed",
                            event: {id: "e-3", at: "2026-12-22 10:02", text: "停用", function: "查询", actor: "智能体"},
                        }),
                    ],
                }],
            }],
        },
    ],
};

describe("信息统筹 · 上下文设置行", () => {
    it("列出每个内置功能，勾选状态与 max 值来自 API；没有全局总数输入", () => {
        const html = renderContextRowsHtml(settings);
        expect(html).toContain('data-info-function="对话"');
        expect(html).toContain('data-info-function="查询"');
        expect(html).toContain('data-info-function="身体"');
        expect(html).toMatch(/id="info-include-0"[^>]*checked/);
        expect(html).not.toMatch(/id="info-include-1"[^>]*checked/);
        expect(html).toContain('id="info-max-0" value="30"');
        expect(html).toContain('id="info-max-1" value="0"');
        expect(html).toContain('id="info-max-2" value="2"');
        expect(html).toContain("不进入上下文");
        expect(html).not.toContain("全局");
        expect(html).not.toContain("总条数");
    });

    it("空设置显示未就绪说明，不抛错", () => {
        expect(renderContextRowsHtml([])).toContain("没有可设置的内置功能");
    });

    it("最多几条只接受 0 或正整数；0 合法，空/负数/小数/文字拒绝", () => {
        expect(normalizeMaxInput("0")).toEqual({ok: true, max: 0});
        expect(normalizeMaxInput(" 12 ")).toEqual({ok: true, max: 12});
        for (const bad of ["", "  ", "-1", "1.5", "abc", "1e3", "NaN"]) {
            expect(normalizeMaxInput(bad).ok, bad).toBe(false);
        }
    });
});

describe("信息统筹 · 灰态日志树", () => {
    it("始终按 写入记忆 → 不写记忆 两桶展示，缺桶时补齐为空", () => {
        const empty = normalizeGrayTree(null);
        expect(empty.buckets.map((b) => b.label)).toEqual(["写入记忆", "不写记忆"]);
        expect(countGrayEntries(empty)).toBe(0);
        const html = renderGrayTreeHtml(empty);
        expect(html).toContain("还没有灰态事件");
    });

    it("渲染模组 → 功能 → 灰态条目，保留规范行与灰因，不使用 debug 压暗冒充灰态", () => {
        const html = renderGrayTreeHtml(tree);
        expect(html).toContain('data-info-bucket="write"');
        expect(html).toContain('data-info-bucket="none"');
        expect(html).toContain("写入记忆");
        expect(html).toContain("不写记忆");
        expect(html).toContain("本地");
        expect(html).toContain("对话");
        expect(html).toContain("查询");
        expect(html).toContain("[2026-12-22 10:00][本地][对话][我]：早");
        expect(html).toContain("可用功能：…");
        expect(html).toContain("超出上限");
        expect(html).toContain("手动停用");
        expect(html).toContain("停用命令（已消费）");
        expect(html).toContain("对象：结果");
        expect(html).not.toContain("hub-debug");
    });

    it("搜索按行/对象/灰因/模组/功能过滤，且只过滤树内条目", () => {
        const onlyResult = filterGrayTree(tree, "结果");
        expect(countGrayEntries(onlyResult)).toBe(1);
        expect(onlyResult.buckets[0].count).toBe(0);
        expect(onlyResult.buckets[1].count).toBe(1);
        expect(onlyResult.buckets[1].modules[0].functions[0].entries[0].object).toBe("结果");

        const byReason = filterGrayTree(tree, "手动停用");
        expect(countGrayEntries(byReason)).toBe(1);
        expect(byReason.buckets[1].modules[0].functions[0].entries[0].graySeq).toBe(2);

        expect(countGrayEntries(filterGrayTree(tree, "对话 早"))).toBe(1);
        expect(countGrayEntries(filterGrayTree(tree, "不存在的内容"))).toBe(0);
        expect(renderGrayTreeHtml(tree, "不存在的内容")).toContain("没有匹配的灰态事件");
        expect(grayReasonLabel("query_refreshed")).toBe("同对象重查结束旧结果");
        expect(grayReasonLabel("unknown_reason")).toBe("unknown_reason");
    });

    it("空桶保留标题并显示空说明；搜索只隐藏不匹配组", () => {
        const html = renderGrayTreeHtml({buckets: [tree.buckets[0]]});
        expect(html).toContain("写入记忆");
        expect(html).toContain("不写记忆");
        expect(html).toContain("这个桶还没有灰态条目");
    });
});

describe("信息统筹日志页接线", () => {
    const logs = readSrc("panel/logs.ts");

    it("日志页调用新的上下文/灰态日志 API，不再用旧 HubLog 时间窗扁平流冒充", () => {
        expect(logs).toContain("AppService.InfoContextSettings()");
        expect(logs).toContain("AppService.SetInfoContext(");
        expect(logs).toContain("AppService.InfoGrayTree()");
        expect(logs).not.toContain("AppService.HubLog(");
        expect(logs).not.toContain("HubLog(1000, 3)");
        expect(logs).not.toContain("最多 1000 条");
        expect(logs).not.toContain("最近 3 天");
        expect(logs).toContain("saveBtn.disabled = true");
        expect(logs).toContain("await loadSettings()");
        expect(logs).toContain("await loadGray()");
        expect(logs).toContain("stopLogsPoll()");
    });

    it("日志页有上下文设置栏、保存与刷新、搜索与灰态树容器", () => {
        for (const id of [
            'id="info-context-card"', 'id="info-context-list"', 'id="info-context-save"',
            'id="info-context-status"', 'id="info-context-refresh"', 'id="info-gray-card"',
            'id="info-gray-log"', 'id="info-gray-search"', 'id="info-gray-refresh"', 'id="info-gray-note"',
        ]) {
            expect(logs, id).toContain(id);
        }
        expect(logs).toContain("写入记忆 / 不写记忆");
        expect(logs).toContain("没有全局总数上限");
        expect(logs).toContain("调试事件的压暗不是灰态");
    });

    it("样式含上下文行与灰态树，且未把 hub-debug 用作灰态样式", () => {
        const css = readFileSync(join(publicRoot, "style.css"), "utf8");
        for (const cls of [".info-context-row", ".info-gray-bucket", ".info-gray-module", ".info-gray-entry", ".info-gray-reason", ".info-gray-line"]) {
            expect(css).toContain(cls);
        }
        expect(css).toContain("body[data-theme=\"dark\"] .info-context-row");
        expect(css).not.toContain(".info-gray-entry.hub-debug");
    });

    it("Wails bindings 已同步新 API 与模型（并保持模型为 class 生成，现有测试依赖）", () => {
        const app = readRoot("frontend/bindings/betteraibridge/appservice.ts");
        for (const fn of ["InfoContextSettings", "SetInfoContext", "InfoGrayLog", "InfoGrayTree"]) {
            expect(app, fn).toContain(`export function ${fn}(`);
        }
        expect(app).toContain("export function SetInfoContext($function: string, include: boolean, max: number)");
        const models = readRoot("frontend/bindings/betteraibridge/models.ts");
        for (const cls of ["InfoContextSetting", "InfoGrayEntry", "InfoLogTree", "InfoLogBucket", "Live2DView"]) {
            expect(models, cls).toContain(`export class ${cls} {`);
        }
    });

    it("Go 侧 AppService 已暴露对应持久化/灰态树接口", () => {
        const go = readRoot("appservice.go");
        for (const fn of ["InfoContextSettings", "SetInfoContext", "InfoGrayLog", "InfoGrayTree"]) {
            expect(go, fn).toContain(`func (s *AppService) ${fn}(`);
        }
        expect(readRoot("info.go")).toContain("func (s *InfoStore) SetLocalRule(");
    });
});

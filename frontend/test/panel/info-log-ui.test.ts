import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {
    normalizeMaxInput,
    renderContextRowsHtml,
} from "../../src/panel/logs/info-log";
import type {InfoContextSettingView} from "../../src/panel/logs/info-log";

const srcRoot = fileURLToPath(new URL("../../src", import.meta.url));
const publicRoot = fileURLToPath(new URL("../../public", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const readSrc = (rel: string) => readFileSync(join(srcRoot, rel), "utf8");
const readRoot = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");

const settings: InfoContextSettingView[] = [
    {function: "对话", displayName: "对话", include: true, max: 30},
    {function: "查询", displayName: "查询", include: false, max: 0},
    {function: "身体", displayName: "身体", include: true, max: 2},
];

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

describe("信息统筹日志页接线", () => {
    const logs = readSrc("panel/logs/page.ts");

    it("恢复并保留『信息统筹日志』：读取全部事件，退出上下文的条目在同一条日志里变灰", () => {
        expect(logs).toContain("信息统筹日志");
        expect(logs).toContain("AppService.HubLog(1000, 3)");
        expect(logs).toContain("AppService.InfoGrayLog()");
        expect(logs).toContain("is-gray");
        expect(logs).toContain("AppService.InfoContextSettings()");
        expect(logs).toContain("AppService.SetInfoContext(");
        expect(logs).not.toContain("InfoGrayTree");
        expect(logs).not.toContain("信息统筹 · 灰态日志");
        expect(logs).not.toContain("共 ${all} 条灰态事件");
        expect(logs).toContain("saveBtn.disabled = true");
        expect(logs).toContain("await loadSettings()");
        expect(logs).toContain("await loadHub()");
        expect(logs).toContain("stopLogsPoll()");
    });

    it("同时保留上下文设置栏与全部事件日志、搜索刷新；移除临时“功能与桥”占位", () => {
        for (const id of [
            'id="info-context-card"', 'id="info-context-list"', 'id="info-context-save"',
            'id="info-context-status"', 'id="info-context-refresh"',
            'id="info-hub-card"', 'id="hub-log"', 'id="hub-search"', 'id="hub-refresh"',
        ]) {
            expect(logs, id).toContain(id);
        }
        expect(logs).toContain("没有全局总数上限");
        expect(logs).toContain("信息统筹 · 上下文");
        expect(logs).not.toContain("功能与桥（壳）");
        expect(logs).not.toContain("临时保留，后期删除");
    });

    it("上下文样式保留；页面标题不把灰态当主日志", () => {
        const css = readFileSync(join(publicRoot, "style.css"), "utf8");
        for (const cls of [".info-context-row", ".info-context-list", ".info-context-name"]) {
            expect(css).toContain(cls);
        }
        expect(css).toContain(".hub-line.is-gray");
        expect(css).toContain("body[data-theme=\"dark\"] .info-context-row");
    });

    it("Wails bindings 已同步上下文 API 与模型；HubLog 仍可调用", () => {
        const app = readRoot("frontend/bindings/betteraibridge/appservice.ts");
        for (const fn of ["InfoContextSettings", "SetInfoContext", "HubLog"]) {
            expect(app, fn).toContain(`export function ${fn}(`);
        }
        expect(app).toContain("export function SetInfoContext($function: string, include: boolean, max: number)");
        const models = readRoot("frontend/bindings/betteraibridge/models.ts");
        for (const cls of ["InfoContextSetting", "Live2DView"]) {
            expect(models, cls).toContain(`export class ${cls} {`);
        }
    });

    it("Go 侧 AppService 仍暴露上下文设置与全量 HubLog 读路径", () => {
        const go = readRoot("appservice.go");
        for (const fn of ["InfoContextSettings", "SetInfoContext", "HubLog"]) {
            expect(go, fn).toContain(`func (s *AppService) ${fn}(`);
        }
        expect(go).toContain('"line":       e.LineWith(who)');
        expect(readRoot("info.go")).toContain("func (s *InfoStore) SetLocalRule(");
    });
});

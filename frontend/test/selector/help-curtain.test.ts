import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {HELP_MODULES, helpDocMarkup} from "../../src/selector/home/help";

const frontendRoot = fileURLToPath(new URL("../..", import.meta.url));
const cards = readFileSync(join(frontendRoot, "src", "selector", "home", "cards.ts"), "utf8");
const css = readFileSync(join(frontendRoot, "public", "style.css"), "utf8").replace(/\r\n/g, "\n");

const MODULE_TITLES = [
    "认识 BAB",
    "从这里开始",
    "BAB主页",
    "控制面板",
    "聊天与语音",
    "立绘",
    "PBAB、模组与门",
    "数据与隐私",
    "常见问题",
] as const;

describe("BAB主页说明帷幕", () => {
    it("说明正文已接入，不再留空白占位", () => {
        expect(cards).toContain('import {helpDocMarkup} from "./help"');
        expect(cards).toContain("${helpDocMarkup()}");
        expect(cards).not.toContain("selector-curtain-placeholder");
        expect(css).not.toContain("selector-curtain-placeholder");
    });

    it("按确认的九块顺序组织，每块有稳定 id 和标题", () => {
        expect(HELP_MODULES.map((m) => m.id)).toEqual([
            "about",
            "start",
            "home",
            "panel",
            "chat-voice",
            "live2d",
            "pbab",
            "data-privacy",
            "faq",
        ]);
        expect(HELP_MODULES.map((m) => m.title)).toEqual([...MODULE_TITLES]);
    });

    it("渲染为单页九节能独立定位的说明，使用统一产品名", () => {
        const html = helpDocMarkup();
        expect(html).toContain('data-testid="help-doc"');
        expect(html.match(/data-help-module=/g)).toHaveLength(9);
        for (const module of HELP_MODULES) {
            expect(html).toContain(`data-help-module="${module.id}"`);
            expect(html).toContain(`<h2>${module.title}</h2>`);
        }
        const plain = html.replace(/<[^>]+>/g, "");
        expect(plain).toContain("BAB（全名 BetterAIBridge）");
        expect(html).not.toMatch(/启动器|选择器/);
        expect(html.indexOf('data-help-module="about"')).toBeLessThan(html.indexOf('data-help-module="start"'));
        expect(html.indexOf('data-help-module="data-privacy"')).toBeLessThan(html.indexOf('data-help-module="faq"'));
    });

    it("关键说明与当前功能口径一致", () => {
        const html = helpDocMarkup();
        for (const text of [
            "关系网和记事本负责记，你负责看",
            "新建向导默认使用 DeepSeek 的 <code>https://api.deepseek.com/v1</code> 与 <code>deepseek-flash</code> 模型",
            "Edge 在线（需要联网）",
            "本地离线识别目前是占位能力",
            "外观界面 → 窗口",
            "勾选「包含 API Key」",
            "数据根的 <code>.trash</code> 文件夹",
            "BAB 自带的门实现目前只有 <code>tts</code>",
            "「自动接线」",
            "「打开独立窗口」",
        ]) {
            expect(html).toContain(text);
        }
        expect(html).not.toContain("写自己的记事");
        expect(html).not.toContain("Edge 在线语音与离线语音包当前还不可用");
    });

    it("认识 BAB 中写明随程序使用的开源项目及许可证", () => {
        const html = helpDocMarkup();
        for (const text of [
            "<h3>开源致谢</h3>",
            "Go 标准库与运行时（BSD-3-Clause）",
            "Wails v3.1.0（MIT",
            "go-common-file-dialog，MIT",
            "webview2/webviewloader，ISC",
            "edge-tts-go v0.0.3（许可证文件为 LGPL-3.0）",
            "pixi.js 8.23.0",
            "untitled-pixi-live2d-engine 1.5.1",
            "earcut 3.2.4（ISC）",
            "tiny-lru 11.4.7（BSD-3-Clause）",
            "Inter（SIL OFL 1.1）",
            "TypeScript、Vite、Vitest、Playwright、Rolldown",
            "完整的组件版本、版权声明与许可证原文，见随程序附带的 <code>THIRD-PARTY-NOTICES.md</code>",
        ]) {
            expect(html).toContain(text);
        }
    });

    it("说明帷幕从顶部红线下方下落与升起均为 0.5s，其他转场继续使用全局 100ms", () => {
        expect(css).toContain("--t-motion: 100ms;");
        expect(css).toContain("--help-motion: 0.5s;");
        expect(css).toContain("transform: translateY(-103%);");
        expect(css).toContain("transition: transform var(--help-motion) cubic-bezier(.2, .82, .24, 1), visibility 0s linear var(--help-motion);");
        expect(css).toContain(".selector-shell.is-help-open .selector-curtain {\n    visibility: visible; pointer-events: auto;\n    transform: translateY(0);\n    transition: transform var(--help-motion) cubic-bezier(.2, .82, .24, 1), visibility 0s;\n}");
        expect((css.match(/var\(--help-motion\)/g) ?? [])).toHaveLength(3);
    });
});

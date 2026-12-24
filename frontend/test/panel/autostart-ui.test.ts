import {describe, expect, it} from "vitest";
import {autostartSection} from "../../src/panel/settings/autostart";
import {babStartupAction} from "../../src/selector/home/system-settings";
import type {BabStartupStatus} from "../../src/selector/home/system-settings";

const settingsCtx = (autoStart?: boolean): any => ({
    body: null,
    pageActions: null,
    runtime: null,
    name: "小兰",
    slug: "xiaolan",
    agent: {slug: "xiaolan", name: "小兰", running: false, autoStart},
    reload() {},
});

describe("智能体设置 · 自启栏", () => {
    it("默认关闭时不勾选，并说明与开机自启 BAB 是两项设置", () => {
        const html = autostartSection(settingsCtx(undefined));
        expect(html).toContain('id="agent-autostart"');
        expect(html).toContain("自启");
        expect(html).toContain("开机自启 BAB");
        expect(html).toContain("只对本智能体生效，默认关闭");
        expect(html).not.toMatch(/id="agent-autostart"[^>]*checked/);
    });

    it("autoStart=true 时复选框为勾选", () => {
        const html = autostartSection(settingsCtx(true));
        expect(html).toMatch(/id="agent-autostart"[^>]*checked/);
    });

    it("autoStart=false 时不勾选", () => {
        const html = autostartSection(settingsCtx(false));
        expect(html).not.toMatch(/id="agent-autostart"[^>]*checked/);
    });
});

describe("BAB 设置 · 开机自启按钮与说明", () => {
    const base: BabStartupStatus = {
        supported: true,
        enabled: false,
        executable: String.raw`C:\BAB\betteraibridge.exe`,
        detail: "未开启：登录 Windows 后不会自动打开 BAB。",
    };

    it("未开启：按钮为开启，主按钮样式", () => {
        const view = babStartupAction(base);
        expect(view.button).toBe("开启开机自启");
        expect(view.primary).toBe(true);
        expect(view.disabled).toBe(false);
        expect(view.lines[0].text).toContain("未开启");
        expect(view.lines.some((l) => l.code && l.text.includes("当前程序"))).toBe(true);
    });

    it("已开启：按钮为关闭，不再用主按钮样式", () => {
        const view = babStartupAction({...base, enabled: true, detail: "已开启：登录 Windows 后会自动打开 BAB。"});
        expect(view.button).toBe("关闭开机自启");
        expect(view.primary).toBe(false);
        expect(view.disabled).toBe(false);
    });

    it("启动项指向别处：提示陈旧，按钮改为当前程序并展示旧启动项", () => {
        const view = babStartupAction({
            ...base,
            stale: true,
            command: String.raw`"D:\Old\betteraibridge.exe"`,
            detail: "启动项已存在，但指向的不是当前程序。",
        });
        expect(view.button).toBe("改为当前程序");
        expect(view.primary).toBe(true);
        expect(view.lines.some((l) => l.code && l.text.includes("现有启动项"))).toBe(true);
        expect(view.lines.some((l) => l.code && l.text.includes(String.raw`D:\Old\betteraibridge.exe`))).toBe(true);
    });

    it("处理中：按钮禁用并显示处理中", () => {
        const view = babStartupAction(base, true);
        expect(view.button).toBe("处理中…");
        expect(view.disabled).toBe(true);
        expect(view.primary).toBe(false);
    });

    it("不支持的平台：禁用并显示不可用", () => {
        const view = babStartupAction({supported: false, enabled: false, detail: "当前系统不支持开机自启设置。"});
        expect(view.button).toBe("不可用");
        expect(view.disabled).toBe(true);
        expect(view.lines[0].text).toContain("不支持");
    });
});

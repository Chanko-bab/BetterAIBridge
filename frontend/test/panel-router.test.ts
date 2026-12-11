import {describe, expect, it} from "vitest";
import {PAGES, PAGE_LEAVE, fixedPageOf, isModuleTarget} from "../src/panel/router";
import {esc, pageErrorCard} from "../src/panel/core";
import type {PageKey} from "../src/panel/types";

// Alt+1..7 与页签顺序绑定，顺序错了会静默切错页，这里钉死。
describe("PAGES 顺序与快捷键", () => {
    it("Alt+1..7 依次对应 聊天/服务/PBAB/设置/立绘/外观/日志", () => {
        expect(PAGES.map(([key]) => key)).toEqual([
            "chat", "services", "mods", "settings", "live2d", "appearance", "logs",
        ]);
        expect(PAGES.map(([, label]) => label)).toEqual([
            "聊天", "服务", "PBAB", "设置", "立绘", "外观", "日志",
        ]);
    });

    it("每个页签都有唯一 key", () => {
        const keys = PAGES.map(([key]) => key);
        expect(new Set(keys).size).toBe(keys.length);
    });

    it("leave 钩子只登记在有轮询/舞台的页上，且都是合法页签", () => {
        const valid = new Set<PageKey>(PAGES.map(([key]) => key));
        const keys = Object.keys(PAGE_LEAVE) as PageKey[];
        expect(new Set(keys)).toEqual(new Set<PageKey>(["chat", "live2d", "logs"]));
        keys.forEach((key) => expect(valid.has(key)).toBe(true));
        keys.forEach((key) => expect(typeof PAGE_LEAVE[key]).toBe("function"));
    });
});

describe("路由目标", () => {
    it("固定页与模组页可区分", () => {
        expect(isModuleTarget("mods")).toBe(false);
        expect(isModuleTarget({module: "demo"})).toBe(true);
        expect(fixedPageOf("settings")).toBe("settings");
        expect(fixedPageOf({module: "demo"})).toBe(null);
    });

    it("模组页不是合法固定页签（不能混进 PAGES）", () => {
        const keys = PAGES.map(([key]) => key) as string[];
        expect(keys.includes("module")).toBe(false);
    });
});

describe("pageErrorCard", () => {
    it("标题带上页签名，正文带重试按钮", () => {
        const html = pageErrorCard("立绘", new Error("模型读不到"));
        expect(html).toContain("「立绘」没能打开");
        expect(html).toContain("模型读不到");
        expect(html).toContain("data-page-retry");
    });

    it("错误文案做 HTML 转义，不能把标签带进页面", () => {
        const html = pageErrorCard("设置", new Error(`<img src=x onerror="alert(1)">`));
        expect(html).not.toContain("<img");
        expect(html).toContain(esc(`<img src=x onerror="alert(1)">`));
    });

    it("空错误也有兜底文案", () => {
        expect(pageErrorCard("日志", "")).toContain("未知错误");
    });
});

import {afterEach, describe, expect, it, vi} from "vitest";

describe("创建向导 · 默认模型", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    it("新建草稿默认接 DeepSeek 最新 Flash，而不是 deepseek-chat", async () => {
        // create.ts 经 context.ts 在模块顶层读 location.search；这里只取默认草稿，不渲染页面。
        vi.stubGlobal("location", {search: ""});
        vi.stubGlobal("document", {getElementById: () => null});
        const {createDefaultDraft} = await import("../../src/selector/create/create");
        const draft = createDefaultDraft();
        expect(draft.baseUrl).toBe("https://api.deepseek.com/v1");
        expect(draft.model).toBe("deepseek-flash");
        expect(draft.model).not.toBe("deepseek-chat");
    });
});

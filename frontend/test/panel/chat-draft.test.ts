import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {
    loadChatDraftAttachments,
    loadChatDraftText,
    rememberChatDraftAttachments,
    saveChatDraftText,
} from "../../src/panel/chat/draft";

describe("聊天草稿：切页后恢复，按智能体隔离", () => {
    beforeEach(() => {
        const data = new Map<string, string>();
        vi.stubGlobal("localStorage", {
            getItem: (k: string) => data.get(k) ?? null,
            setItem: (k: string, v: string) => { data.set(k, String(v)); },
            removeItem: (k: string) => { data.delete(k); },
        });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        rememberChatDraftAttachments("a", []);
        rememberChatDraftAttachments("b", []);
    });

    it("文字草稿按 slug 分开保存，空文本即清除", () => {
        saveChatDraftText("a", "3321");
        saveChatDraftText("b", "别处的草稿");
        expect(loadChatDraftText("a")).toBe("3321");
        expect(loadChatDraftText("b")).toBe("别处的草稿");
        saveChatDraftText("a", "");
        expect(loadChatDraftText("a")).toBe("");
        expect(loadChatDraftText("b")).toBe("别处的草稿");
    });

    it("附件草稿只在内存中跨页保留，按 slug 隔离，可清空", () => {
        const img = {ref: "r1", name: "图.png", kind: "image" as const, ext: "png", size: 12};
        rememberChatDraftAttachments("a", [img]);
        expect(loadChatDraftAttachments("a")).toEqual([img]);
        expect(loadChatDraftAttachments("b")).toEqual([]);
        rememberChatDraftAttachments("a", []);
        expect(loadChatDraftAttachments("a")).toEqual([]);
    });

    it("无 localStorage / 坏数据时返回空，不抛错", () => {
        vi.stubGlobal("localStorage", undefined);
        expect(loadChatDraftText("a")).toBe("");
        expect(() => saveChatDraftText("a", "x")).not.toThrow();
    });
});

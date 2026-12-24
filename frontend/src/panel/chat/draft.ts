// #控制面板 · #聊天
/**
 * 聊天草稿：文字按智能体存 localStorage；待发送附件只在本次面板会话内跨页保留。
 * 附件 ref 是后端短期句柄（2 小时且不跨重启），不写入持久存储，避免恢复出必失效的附件。
 */
import type {ChatFileDraft} from "../shell/types";

const KEY_PREFIX = "bab.chat.draft.";

function keyOf(slug: string): string {
    return KEY_PREFIX + (slug || "agent");
}

export function loadChatDraftText(slug: string): string {
    try {
        const raw = localStorage.getItem(keyOf(slug));
        if (!raw) return "";
        const parsed = JSON.parse(raw) as {text?: unknown} | string;
        if (typeof parsed === "string") return parsed;
        return typeof parsed?.text === "string" ? parsed.text : "";
    } catch {
        return "";
    }
}

export function saveChatDraftText(slug: string, text: string): void {
    try {
        if (!text) {
            localStorage.removeItem(keyOf(slug));
            return;
        }
        localStorage.setItem(keyOf(slug), JSON.stringify({v: 1, text, updatedAt: Date.now()}));
    } catch {
        // 隐私模式/配额满：只影响草稿恢复，不挡聊天。
    }
}

export function rememberChatDraftAttachments(slug: string, drafts: readonly ChatFileDraft[]): void {
    if (!drafts || drafts.length === 0) {
        chatDraftAttachments.delete(slug);
        return;
    }
    chatDraftAttachments.set(slug, drafts.map((d) => ({...d})));
}

export function loadChatDraftAttachments(slug: string): ChatFileDraft[] {
    return (chatDraftAttachments.get(slug) || []).map((d) => ({...d}));
}

const chatDraftAttachments = new Map<string, ChatFileDraft[]>();

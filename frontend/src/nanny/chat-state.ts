/** 职责：保姆对话窗的纯视图状态（打开快照 → 气泡条目、发送守卫）；不碰 DOM、不调接口。 */

export type NannyEntryRole = "user" | "assistant" | "error";

export interface NannyEntry {
    role: NannyEntryRole;
    content: string;
    at: string;
}

export interface NannyStateLike {
    messages?: ReadonlyArray<{role?: string; content?: string; at?: string}> | null;
    opening?: string | null;
}

/** 打开窗口时把后端会话变成气泡：只有一条历史都没有时才显示开场白。 */
export function nannyInitialEntries(state: NannyStateLike | null | undefined): NannyEntry[] {
    const out: NannyEntry[] = [];
    const rows = Array.isArray(state?.messages) ? state!.messages! : [];
    for (const row of rows) {
        const content = String(row?.content ?? "").trim();
        if (!content) continue;
        out.push({
            role: row?.role === "user" ? "user" : "assistant",
            content,
            at: String(row?.at ?? ""),
        });
    }
    if (out.length === 0) {
        const opening = String(state?.opening ?? "").trim();
        if (opening) out.push({role: "assistant", content: opening, at: ""});
    }
    return out;
}

export function nannyUserEntry(text: string): NannyEntry | null {
    const trimmed = text.trim();
    if (!trimmed) return null;
    return {role: "user", content: trimmed, at: ""};
}

export function nannyReplyEntry(reply: string, at: string): NannyEntry {
    return {role: "assistant", content: String(reply ?? "").trim(), at: String(at ?? "")};
}

export function nannyErrorEntry(message: unknown): NannyEntry {
    return {role: "error", content: String(message ?? "").trim() || "不知道出了什么事。", at: ""};
}

export function nannyShouldSubmit(text: string, busy: boolean): boolean {
    return !busy && text.trim().length > 0;
}

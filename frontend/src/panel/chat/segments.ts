// #控制面板 · #聊天
// 聊天回显的分段恢复。
//
// 正常回复在后端按 splitReply 分成 1–3 段；chat.jsonl 里既存完整 content，
// 也存 segments（只含实际已经说出去的前缀）。刷新/重开面板后必须按原段
// 显示成多个气泡，不能把原本分断的几句话又合并成一条。
export type SegmentedReply = { content?: string; segments?: string[] };

const normalize = (s: string): string => s.replace(/\s+/g, "");

export function replySegmentsForHistory(turn: SegmentedReply): string[] {
    const content = typeof turn.content === "string" ? turn.content : "";
    const segments = Array.isArray(turn.segments)
        ? turn.segments.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        : [];
    if (segments.length === 0) return content ? [content] : [];
    const joined = segments.join("");
    if (content === joined) return segments;
    // 旧记录只存了前两段（历史截断 bug）：把 content 剩余的部分作为最后一段，
    // 至少不丢字；原样并不是前缀时退回整条 content，绝不猜切点。
    if (content.startsWith(joined)) {
        const rest = content.slice(joined.length).trim();
        return rest ? [...segments, rest] : segments;
    }
    // proactive/窗口工具路径的 segments 来自 splitReply：它会把换行/多空格
    // 折叠成一个空格；忽略空白差异再判断是否完整覆盖。
    if (normalize(joined) === normalize(content)) return segments;
    return content ? [content] : segments;
}

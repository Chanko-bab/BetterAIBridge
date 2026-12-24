// #控制面板 · #聊天
// 聊天附件的纯展示 / 解析工具：不碰 Wails、不碰 DOM，方便单测。
//
// 协议（与 appservice_chat_files.go 对应）：
//   用户消息 = 原文 + "\n\n" + <!--bab-attachments:{v:1,items:[...]}--> + 人读清单。
//   模型在既有的信息统筹上下文里直接读到整条消息；聊天页把标记之后的部分
//   收进附件气泡，只展示原文 + 附件 chip + 明确的降级提示。

import {esc} from "../shell/core";
import type {
    ChatAttachmentView,
    ChatFileDraft,
    ChatFileKind,
    ChatFilePolicy,
    ChatFileReject,
} from "../shell/types";

export const ATTACHMENT_MARKER = "<!--bab-attachments:";

// 后端 ChatFilePolicy 拿不到时的兜底（数值与 appservice_chat_files.go 一致）；
// 页面挂载后会立刻用后端返回的真实限额覆盖它。
export const FALLBACK_CHAT_FILE_POLICY: ChatFilePolicy = {
    maxFiles: 6,
    maxImageBytes: 8 * 1024 * 1024,
    maxVideoBytes: 100 * 1024 * 1024,
    maxDocBytes: 16 * 1024 * 1024,
    maxTotalBytes: 160 * 1024 * 1024,
    maxVisionImages: 4,
    visionMaxBytes: 5 * 1024 * 1024,
    imageExtensions: ["bmp", "gif", "jpeg", "jpg", "png", "webp"],
    videoExtensions: ["avi", "m4v", "mkv", "mov", "mp4", "webm"],
    documentExtensions: [
        "bat", "c", "cpp", "cs", "css", "csv", "doc", "docx", "go", "h", "htm", "html", "hpp",
        "ini", "java", "js", "json", "jsonl", "jsx", "log", "markdown", "md", "pdf", "ppt",
        "pptx", "ps1", "py", "rs", "rtf", "sh", "sql", "srt", "ts", "tsv", "tsx", "txt", "vtt",
        "xls", "xlsx", "xml", "yaml", "yml",
    ],
};

export type AttachmentChipLike = {
    name: string;
    kind: ChatFileKind;
    size: number;
    status?: string;
    note?: string;
    truncated?: boolean;
    previewDataUrl?: string;
};

export type ParsedChatContent = {
    text: string;
    attachments: ChatAttachmentView[];
    warnings: string[];
};

export function kindLabel(kind: string): string {
    if (kind === "image") return "图片";
    if (kind === "video") return "视频";
    if (kind === "document") return "文档";
    return "文件";
}

// chip 左侧没有缩略图时的字牌，CSS 按 data-kind 上色。
export function kindBadge(kind: string): string {
    if (kind === "image") return "图";
    if (kind === "video") return "视";
    if (kind === "document") return "文";
    return "件";
}

export function attachmentStatusLabel(status?: string, truncated?: boolean): string {
    switch (status) {
        case "vision":
            return truncated ? "已读图（节选）" : "已读图";
        case "text":
            return truncated ? "已读正文（节选）" : "已读正文";
        case "stored":
            return "仅保存";
        default:
            return truncated ? "节选" : "";
    }
}

export function formatAttachmentSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) {
        const kb = bytes / 1024;
        return `${kb < 10 ? kb.toFixed(1) : kb.toFixed(0)} KB`;
    }
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function attachmentPolicyHint(policy: ChatFilePolicy): string {
    return `最多 ${policy.maxFiles} 个 · 图片 ≤${formatAttachmentSize(policy.maxImageBytes)} · 文档 ≤${formatAttachmentSize(policy.maxDocBytes)} · 视频 ≤${formatAttachmentSize(policy.maxVideoBytes)} · 合计 ≤${formatAttachmentSize(policy.maxTotalBytes)}`;
}

// 和后端 chatAttachmentWarnings 同一套规则：历史消息没有另外存 warnings，
// 直接从 items 还原「仅保存 / 只采用了开头部分」的提示。
export function attachmentWarnings(items: AttachmentChipLike[]): string[] {
    const out: string[] = [];
    for (const it of items) {
        const label = kindLabel(it.kind);
        if (it.status === "stored") {
            const note = (it.note || "").trim() || "没有读取到内容，只保存了原文件。";
            out.push(`${label}「${it.name}」：${note}`);
            continue;
        }
        if (it.truncated) {
            out.push(`${label}「${it.name}」：内容较长，本轮只采用了开头部分，原文已保存。`);
        }
    }
    return out;
}

// 只接受后端生成的图片 data URL；其它协议（http/file/javascript）一律不放进 src。
export function safePreviewUrl(url?: string): string {
    if (typeof url !== "string") return "";
    return /^data:image\/(?:png|jpeg|webp|gif|bmp);base64,[A-Za-z0-9+/=]+$/.test(url) ? url : "";
}

function previewTile(it: AttachmentChipLike): string {
    const url = safePreviewUrl(it.previewDataUrl);
    if (url) {
        return `<span class="chat-attach-preview"><img class="chat-attach-thumb" src="${esc(url)}" alt="${esc(it.name)}"/></span>`;
    }
    return `<span class="chat-attach-preview"><span class="chat-attach-icon" data-kind="${esc(it.kind)}" aria-hidden="true">${esc(kindBadge(it.kind))}</span></span>`;
}

function chipSubline(it: AttachmentChipLike): string {
    const status = attachmentStatusLabel(it.status, it.truncated);
    return [kindLabel(it.kind), formatAttachmentSize(it.size), status].filter(Boolean).join(" · ");
}

// 已发送消息里的附件 chip（气泡内，只读）。
export function attachmentChipsHtml(items: AttachmentChipLike[]): string {
    if (!items || items.length === 0) return "";
    const chips = items.map((it) => {
        const title = it.note ? `${it.name} — ${it.note}` : it.name;
        return `<span class="chat-attach-chip" data-kind="${esc(it.kind)}" title="${esc(title)}">${previewTile(it)}<span class="chat-attach-meta"><span class="chat-attach-name">${esc(it.name)}</span><span class="chat-attach-sub">${esc(chipSubline(it))}</span></span></span>`;
    }).join("");
    return `<div class="chat-attachments">${chips}</div>`;
}

// 明示降级 / 截断：放在用户气泡里，历史消息也能从 items 还原出来。
export function attachmentWarningsHtml(warnings: string[]): string {
    const rows = (warnings || []).filter((w) => typeof w === "string" && w.trim() !== "");
    if (rows.length === 0) return "";
    return `<div class="chat-attach-warnings" role="note">${rows.map((w) => `<div class="chat-attach-warning">${esc(w)}</div>`).join("")}</div>`;
}

// 输入区托盘：待发送附件 + 被拒文件。纯字符串，files.ts 负责挂事件与显示隐藏。
export function attachmentTrayHtml(drafts: ChatFileDraft[], rejects: ChatFileReject[], policy: ChatFilePolicy): string {
    const head = `<div class="chat-attach-tray-head">
        <span class="chat-attach-tray-title">待发送附件 <b>${drafts.length}</b>/${policy.maxFiles}</span>
        <span class="chat-attach-tray-hint">${esc(attachmentPolicyHint(policy))}</span>
        ${drafts.length ? `<button type="button" class="mini-btn" data-attach-clear>清空</button>` : ""}
    </div>`;
    const list = drafts.map((d, i) => `<div class="chat-attach-draft" data-kind="${esc(d.kind)}">
        ${previewTile(d)}
        <span class="chat-attach-info">
            <span class="chat-attach-name" title="${esc(d.name)}">${esc(d.name)}</span>
            <span class="chat-attach-sub">${esc(kindLabel(d.kind))} · ${esc(formatAttachmentSize(d.size))}</span>
            ${d.note ? `<span class="chat-attach-draft-note">${esc(d.note)}</span>` : ""}
        </span>
        <button type="button" class="chat-attach-remove" data-attach-remove="${i}" title="移出这条消息" aria-label="移除 ${esc(d.name)}">×</button>
    </div>`).join("");
    const rejectBlock = rejects.length === 0 ? "" : `<div class="chat-attach-rejects" role="alert">
        <div class="chat-attach-rejects-head">
            <span>有 ${rejects.length} 个文件没有加入：</span>
            <button type="button" class="mini-btn" data-attach-dismiss-rejects>知道了</button>
        </div>
        <ul>${rejects.map((r) => `<li><b>${esc(r.name)}</b>：${esc(r.reason)}</li>`).join("")}</ul>
    </div>`;
    return head + (list ? `<div class="chat-attach-drafts">${list}</div>` : "") + rejectBlock;
}

// 从 chat.jsonl 里还原用户消息：原文 + 附件 + 由 items 推导的降级提示。
// 没有标记 / JSON 坏了就原样当普通消息，绝不吞正文。
export function parseChatContent(content: string): ParsedChatContent {
    const raw = typeof content === "string" ? content : "";
    const idx = raw.lastIndexOf(ATTACHMENT_MARKER);
    if (idx < 0) return {text: raw, attachments: [], warnings: []};
    const start = idx + ATTACHMENT_MARKER.length;
    const end = raw.indexOf("-->", start);
    if (end < 0) return {text: raw, attachments: [], warnings: []};
    let meta: unknown;
    try {
        meta = JSON.parse(raw.slice(start, end));
    } catch {
        return {text: raw, attachments: [], warnings: []};
    }
    const m = meta as {v?: unknown; items?: unknown};
    if (!m || m.v !== 1 || !Array.isArray(m.items)) {
        return {text: raw, attachments: [], warnings: []};
    }
    const attachments: ChatAttachmentView[] = [];
    for (const entry of m.items) {
        if (!entry || typeof entry !== "object") continue;
        const it = entry as Record<string, unknown>;
        const name = typeof it.name === "string" ? it.name : "";
        if (!name) continue;
        const kind: ChatFileKind = it.kind === "image" || it.kind === "video" ? it.kind : "document";
        attachments.push({
            name,
            kind,
            size: typeof it.size === "number" && Number.isFinite(it.size) && it.size > 0 ? it.size : 0,
            status: typeof it.status === "string" ? it.status : undefined,
            note: typeof it.note === "string" ? it.note : undefined,
            truncated: it.truncated === true,
        });
    }
    if (attachments.length === 0) return {text: raw, attachments: [], warnings: []};
    const text = raw.slice(0, idx).replace(/\s+$/, "");
    return {text, attachments, warnings: attachmentWarnings(attachments)};
}

// #控制面板 · #聊天
// 聊天附件：本机文件选择 + 发送协议 + 输入区托盘控制器。
//
// 新 AppService 方法（ChatFilePolicy / PickChatFiles / SendChatWithFiles）优先走
// 重新生成后的 bindings；bindings 还没重生成时按 Wails 的 FQN 兜底调用，这样
// 前端先能通过 tsc、也能直接运行。根代理统一生成 bindings 后会自动走生成函数。

import {Call} from "@wailsio/runtime";
import {AppService} from "../../../bindings/betteraibridge";
import {errText, toast} from "../shell/core";
import type {
    ChatFileDraft,
    ChatFilePickResult,
    ChatFilePolicy,
    ChatFileReject,
    ChatFileReply,
} from "../shell/types";
import {FALLBACK_CHAT_FILE_POLICY, attachmentPolicyHint, attachmentTrayHtml} from "./attachments";

const CHAT_SERVICE_PREFIX = "main.AppService.";

async function callChatService<T>(name: string, ...args: unknown[]): Promise<T> {
    const generated = (AppService as unknown as Record<string, unknown>)[name];
    if (typeof generated === "function") {
        return (generated as (...a: unknown[]) => Promise<T>)(...args);
    }
    const result = await Call.ByName(`${CHAT_SERVICE_PREFIX}${name}`, ...args);
    return result as T;
}

export async function loadChatFilePolicy(): Promise<ChatFilePolicy> {
    try {
        const p = await callChatService<Partial<ChatFilePolicy>>("ChatFilePolicy");
        if (!p || typeof p.maxFiles !== "number" || p.maxFiles <= 0) return FALLBACK_CHAT_FILE_POLICY;
        const fb = FALLBACK_CHAT_FILE_POLICY;
        return {
            ...fb,
            ...p,
            imageExtensions: Array.isArray(p.imageExtensions) && p.imageExtensions.length ? p.imageExtensions : fb.imageExtensions,
            videoExtensions: Array.isArray(p.videoExtensions) && p.videoExtensions.length ? p.videoExtensions : fb.videoExtensions,
            documentExtensions: Array.isArray(p.documentExtensions) && p.documentExtensions.length ? p.documentExtensions : fb.documentExtensions,
        };
    } catch {
        // 读不到限额不该拦住聊天：先用与后端一致的兜底值，下一次挂载再试。
        return FALLBACK_CHAT_FILE_POLICY;
    }
}

export async function pickChatFiles(): Promise<ChatFilePickResult> {
    const res = await callChatService<Partial<ChatFilePickResult>>("PickChatFiles");
    return {
        files: Array.isArray(res?.files) ? res.files : [],
        rejected: Array.isArray(res?.rejected) ? res.rejected : [],
    };
}

export async function sendChatWithFiles(text: string, refs: string[]): Promise<ChatFileReply> {
    const res = await callChatService<Partial<ChatFileReply>>("SendChatWithFiles", text, refs);
    return {
        text: typeof res?.text === "string" ? res.text : "",
        mode: typeof res?.mode === "string" ? res.mode : "llm",
        messageId: res?.messageId,
        segments: Array.isArray(res?.segments) ? res.segments : undefined,
        attachments: Array.isArray(res?.attachments) ? res.attachments : [],
        warnings: Array.isArray(res?.warnings) ? res.warnings : [],
    };
}

// 对话状态机只需要这三个口子：读当前待发、发送时取走、失败时放回。
export type ChatAttachmentStore = {
    peek: () => ChatFileDraft[];
    take: () => ChatFileDraft[];
    restore: (drafts: ChatFileDraft[]) => void;
};

export type ChatFilesController = ChatAttachmentStore & {
    pick: () => Promise<void>;
    load: () => Promise<void>;
    clear: () => void;
    dispose: () => void;
    policy: () => ChatFilePolicy;
};

export function createChatFiles(opts: {
    trayEl: HTMLElement;
    button: HTMLButtonElement;
    initialDrafts?: ChatFileDraft[];
    onChange?: () => void;
}): ChatFilesController {
    const {trayEl, button, onChange} = opts;
    let drafts: ChatFileDraft[] = (opts.initialDrafts || []).map((d) => ({...d}));
    let rejects: ChatFileReject[] = [];
    let policy: ChatFilePolicy = FALLBACK_CHAT_FILE_POLICY;
    let picking = false;
    let disposed = false;

    const paint = () => {
        trayEl.innerHTML = attachmentTrayHtml(drafts, rejects, policy);
        trayEl.hidden = drafts.length === 0 && rejects.length === 0;
        button.disabled = picking || disposed;
        button.title = `选择本机文件（图片 / 视频 / 文档，可多选）${picking ? " · 正在选择…" : ""}\n${attachmentPolicyHint(policy)}`;
    };

    const clear = () => {
        drafts = [];
        paint();
        onChange?.();
    };

    const pick = async () => {
        if (picking || disposed) return;
        picking = true;
        paint();
        try {
            const res = await pickChatFiles();
            if (disposed) return;
            rejects = res.rejected;
            const known = new Set(drafts.map((d) => d.ref));
            for (const f of res.files) {
                if (!f || typeof f.ref !== "string" || known.has(f.ref)) continue;
                known.add(f.ref);
                drafts.push(f);
            }
            if (res.rejected.length > 0) {
                toast(`有 ${res.rejected.length} 个文件没有加入，原因见输入区上方`);
            } else if (res.files.length > 0) {
                toast(`已加入 ${res.files.length} 个文件，点「发送」随消息发出`);
            }
        } catch (err) {
            if (!disposed) toast(errText(err));
        } finally {
            picking = false;
            if (!disposed) {
                paint();
                onChange?.();
            }
        }
    };

    const onButtonClick = () => {
        void pick();
    };

    const onTrayClick = (ev: Event) => {
        const target = ev.target as HTMLElement | null;
        if (!target || disposed) return;
        if (target.closest("[data-attach-clear]")) {
            clear();
            return;
        }
        if (target.closest("[data-attach-dismiss-rejects]")) {
            rejects = [];
            paint();
            return;
        }
        const remove = target.closest<HTMLElement>("[data-attach-remove]");
        if (remove) {
            const idx = Number(remove.dataset.attachRemove);
            if (Number.isInteger(idx) && idx >= 0 && idx < drafts.length) {
                drafts.splice(idx, 1);
                paint();
                onChange?.();
            }
        }
    };

    button.addEventListener("click", onButtonClick);
    trayEl.addEventListener("click", onTrayClick);
    paint();

    return {
        pick,
        load: async () => {
            const next = await loadChatFilePolicy();
            if (disposed) return;
            policy = next;
            paint();
        },
        clear,
        peek: () => drafts.slice(),
        take: () => {
            const out = drafts;
            drafts = [];
            rejects = [];
            paint();
            onChange?.();
            return out;
        },
        restore: (items: ChatFileDraft[]) => {
            if (!items || items.length === 0) return;
            const known = new Set(drafts.map((d) => d.ref));
            const back = items.filter((d) => !known.has(d.ref));
            drafts = [...back, ...drafts];
            paint();
            onChange?.();
        },
        dispose: () => {
            if (disposed) return;
            disposed = true;
            button.removeEventListener("click", onButtonClick);
            trayEl.removeEventListener("click", onTrayClick);
        },
        policy: () => policy,
    };
}

// #控制面板 · #聊天
// 聊天页组装：骨架 DOM + 五个概念的接线（消息流 / 语音 / 保姆栏 / 状态 / 输入区）。

import type {PanelCtx} from "../shell/shell";
import type {AgentView, ImportReport} from "../shell/types";
import {esc} from "../shell/core";
import {showArchiveSetup} from "../../selector/archive/archive";
import {createConversation} from "./conversation";
import {createChatVoice} from "./voice";
import {bindPresence} from "./presence";
import {mountNanny} from "./nanny";
import {bindComposer} from "./composer";
import {createChatFiles, type ChatFilesController} from "./files";
import {startProactivePoll, stopProactiveLoop} from "./proactive";
import {
    loadChatDraftAttachments,
    loadChatDraftText,
    rememberChatDraftAttachments,
    saveChatDraftText,
} from "./draft";

function chatPlaceholder(agent: AgentView | null): string {
    // The program never decides what an agent is; the wizard's gender field is
    // the only hint. Unknown falls back to TA instead of guessing 她.
    const subject = agent?.gender === "女" ? "她"
        : agent?.gender === "男" ? "他"
            : agent?.gender === "无性别" ? "它"
                : agent?.gender === "不设定" ? "祂"
                    : "TA";
    return `跟${subject}说点什么…（Enter 发送，Shift+Enter 换行）`;
}

// window 级监听（失焦、主动轮询等）不会随 DOM 一起消失，切页时由路由统一 abort。
let pageAbort: AbortController | null = null;
let pageFiles: ChatFilesController | null = null;
let pageSlug = "";
let pageInput: HTMLTextAreaElement | null = null;
let pageDraftTimer = 0;

export const disposeChatPage = (): void => {
    window.clearTimeout(pageDraftTimer);
    pageDraftTimer = 0;
    if (pageSlug && pageInput) saveChatDraftText(pageSlug, pageInput.value);
    pageInput = null;
    pageSlug = "";
    pageAbort?.abort();
    pageAbort = null;
    pageFiles?.dispose();
    pageFiles = null;
    stopProactiveLoop();
};

export const renderChatPage = (ctx: PanelCtx): void => {
    disposeChatPage();
    const abort = new AbortController();
    pageAbort = abort;
    const {body, messages, proactiveQueue} = ctx;
    const agent = ctx.agent;
    body.innerHTML = `
        <div class="chat-stage" id="chat-stage">
            <section class="chat-column">
                ${agent?.needsSetup ? `<div class="chat-setup-hint" id="chat-setup-hint">这个智能体还没补全。<button class="mini-btn" id="chat-setup-open">现在补全</button></div>` : ""}
                <div class="chat-column-head">
                    <h1 class="panel-title">聊天</h1>
                    <div class="chat-head-actions">
                        <div class="presence-switch" aria-label="状态">
                            <button class="presence-btn" data-presence="online">在线</button>
                            <button class="presence-btn" data-presence="busy">忙碌</button>
                            <label class="read-toggle" title="打开后她会把回复读出来"><input type="checkbox" id="read-toggle"/> 朗读</label>
                            <span class="voice-wave" id="voice-wave" hidden></span>
                        </div>
                    </div>
                </div>
                <div class="chat-card">
                    <div class="chat-log" id="chat-log"></div>
                    <div class="chat-attach-tray" id="chat-attach-tray" aria-label="待发送附件" hidden></div>
                    <div class="chat-composer">
                        <div class="chat-actions">
                            <button class="btn ghost" id="chat-file-btn" title="选择本机文件（图片 / 视频 / 文档，可多选）">文件</button>
                            <button class="btn ghost" id="chat-mic" title="按住说话">按住说话</button>
                        </div>
                        <textarea id="chat-input" rows="1" placeholder="${esc(chatPlaceholder(agent))}"></textarea>
                        <button class="btn" id="chat-send">发送</button>
                    </div>
                </div>
            </section>
            <aside class="nanny-card" id="nanny-card">
                <div class="nanny-head">
                    <span class="nanny-title">保姆栏</span>
                    <span class="nanny-head-actions">
                        <button class="mini-btn" id="nanny-clear">清空</button>
                        <button class="btn ghost nanny-open active" id="nanny-open" title="收起保姆栏">收起</button>
                    </span>
                </div>
                <div class="nanny-log" id="nanny-log">
                    <div class="nanny-empty">读取中…</div>
                </div>
            </aside>
        </div>
    `;

    const stage = document.getElementById("chat-stage")!;
    document.getElementById("chat-setup-open")?.addEventListener("click", async () => {
        if (!agent) return;
        const done = await showArchiveSetup(agent, {setupFields: agent.setupFields, mandatory: agent.mandatory} as ImportReport);
        if (done) document.getElementById("chat-setup-hint")?.remove();
    });
    const nannyOpen = document.getElementById("nanny-open") as HTMLButtonElement;
    const nannyLog = document.getElementById("nanny-log")!;
    // 折叠状态按“智能体 + 页面”存；页面销毁（abort）时由 mountNanny 注销 nanny:facts 监听。
    mountNanny(stage, nannyLog, nannyOpen, {slug: ctx.slug || agent?.slug || "", page: "chat", signal: abort.signal});
    bindPresence(Array.from(document.querySelectorAll<HTMLButtonElement>(".presence-btn")));

    const log = document.getElementById("chat-log")!;
    const input = document.getElementById("chat-input") as HTMLTextAreaElement;
    const sendBtn = document.getElementById("chat-send") as HTMLButtonElement;
    const draftSlug = ctx.slug || agent?.slug || "";
    pageSlug = draftSlug;
    pageInput = input;
    const savedText = loadChatDraftText(draftSlug);
    if (savedText) {
        input.value = savedText;
        input.setSelectionRange(savedText.length, savedText.length);
    }
    input.addEventListener("input", () => {
        window.clearTimeout(pageDraftTimer);
        pageDraftTimer = window.setTimeout(() => saveChatDraftText(draftSlug, input.value), 200);
    }, {signal: abort.signal});

    const fileBtn = document.getElementById("chat-file-btn") as HTMLButtonElement | null;
    const tray = document.getElementById("chat-attach-tray");
    let files: ChatFilesController | null = null;
    files = tray && fileBtn ? createChatFiles({
        trayEl: tray,
        button: fileBtn,
        initialDrafts: loadChatDraftAttachments(draftSlug),
        onChange: () => rememberChatDraftAttachments(draftSlug, files?.peek() ?? []),
    }) : null;
    pageFiles = files;
    if (files) void files.load();

    const voice = createChatVoice(() => document.getElementById("chat-input") as HTMLTextAreaElement | null);
    voice.bindReadToggle(document.getElementById("read-toggle") as HTMLInputElement);
    const micBtn = document.getElementById("chat-mic") as HTMLButtonElement | null;
    if (micBtn) voice.bindMicButton(micBtn);

    const conversation = createConversation({
        messages, logEl: log, input, queue: proactiveQueue, attachments: files ?? undefined,
        onDraftChanged: (value) => saveChatDraftText(draftSlug, value),
        onLive2DDebug: () => {
            sessionStorage.setItem("bab.live2dDebug", "1");
            ctx.navigate("live2d");
        },
    }, voice);
    conversation.loadHistory();

    bindComposer(input, sendBtn, () => { void conversation.send(); }, abort.signal);

    startProactivePoll((items) => {
        // 进队列而不是直接插进消息流：正在说话 / 正在生成时先攒着，
        // 这一轮结束后由 drainProactive 落下（不打断、不朗读）。
        for (const m of items) proactiveQueue.push({content: m.content, segments: m.segments});
        conversation.drainProactive();
    });
};

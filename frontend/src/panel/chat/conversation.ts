// #控制面板 · #聊天
// 消息流与回合状态机：一个回合 = 一次 SendChat + 若干段的落地与发声。
// 被打断时只落盘已发出的段；在途请求的结果直接丢弃。

import {AppService} from "../../../bindings/betteraibridge";
import {errText, esc, toast} from "../shell/core";
import type {ChatAttachmentView, ChatFileDraft, ChatFileReply, ChatMessage, HistoryTurn, ChatReply} from "../shell/types";
import type {ChatVoice} from "./voice";
import {clearSpeechFailed, markSpeechFailed, playVoiceBase64, setSpeechExpected} from "./voice";
import {sendChatWithFiles, type ChatAttachmentStore} from "./files";
import {attachmentChipsHtml, attachmentWarningsHtml, parseChatContent} from "./attachments";
import {replySegmentsForHistory} from "./segments";

// 输出节奏：每段整段弹出（160ms 淡入）；两段之间停 1.5 秒。
const SEG_GAP_MS = 1500;
const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

type ReplyState = { id: string; segments: string[]; sent: number; cancelled: boolean };

const draftToView = (d: ChatFileDraft): ChatAttachmentView => ({
    name: d.name,
    kind: d.kind,
    size: d.size,
    note: d.note,
    previewDataUrl: d.previewDataUrl,
});

export type Conversation = {
    paint: () => void;
    send: () => Promise<void>;
    speak: (reply: ChatReply, opts?: { ack?: boolean }) => Promise<void>;
    drainProactive: () => void;
    loadHistory: () => void;
};

export const createConversation = (
    opts: {
        messages: ChatMessage[];
        logEl: HTMLElement;
        input: HTMLTextAreaElement;
        queue: { content: string; segments?: string[] }[];
        /** 输入区托盘；带附件发送时从这里取走草稿，失败时放回。 */
        attachments?: ChatAttachmentStore;
        /** 程序改写了输入框（发送清空/失败放回）时同步聊天草稿。 */
        onDraftChanged?: (value: string) => void;
        /** 整行 /live2d debug：切到立绘页并打开模型细节调试；不是聊天。 */
        onLive2DDebug?: () => void;
    },
    voice: ChatVoice,
): Conversation => {
    const {messages, logEl, input, queue, attachments} = opts;
    const setDraftInput = (value: string): void => {
        input.value = value;
        opts.onDraftChanged?.(value);
    };
    let awaiting = false;
    let turnSeq = 0;
    let activeReply: ReplyState | null = null;

    const paint = () => {
        logEl.innerHTML = messages.map((m) => {
            if (m.pending) {
                return `<div class="chat-row ${m.who}"><div class="chat-bubble typing">正在输入…</div></div>`;
            }
            if (m.who === "user" && ((m.attachments && m.attachments.length) || (m.warnings && m.warnings.length))) {
                const parts: string[] = [];
                if (m.text) parts.push(`<div class="chat-msg-text">${esc(m.text)}</div>`);
                if (m.attachments && m.attachments.length) parts.push(attachmentChipsHtml(m.attachments));
                if (m.warnings && m.warnings.length) parts.push(attachmentWarningsHtml(m.warnings));
                return `<div class="chat-row ${m.who} has-attachments"><div class="chat-bubble${m.fresh ? " enter" : ""} with-attachments">${parts.join("")}</div></div>`;
            }
            return `<div class="chat-row ${m.who}"><div class="chat-bubble${m.fresh ? " enter" : ""}">${esc(m.text)}</div></div>`;
        }).join("");
        logEl.scrollTop = logEl.scrollHeight;
        window.requestAnimationFrame(() => { for (const m of messages) m.fresh = false; });
    };

    // 一段一段地说：每段先把文字放出来、开播，声音播完再发下一段。
    // 合成失败一次就整轮改文字输出，不再逐段弹错。
    const speak = async (reply: ChatReply, speakOpts?: { ack?: boolean }) => {
        // 纯功能调用回合（查询/停用）只写信息统筹事件，没有聊天正文，不显示空气泡。
        if (!reply.text && !(reply.segments && reply.segments.length)) return;
        const segments = reply.segments && reply.segments.length ? reply.segments : [reply.text];
        const ackOn = speakOpts?.ack !== false && !!reply.messageId;
        if (!reply.messageId && !speakOpts?.ack && !(reply.segments && reply.segments.length)) {
            for (const s of segments) { messages.push({who: "agent", text: s}); paint(); }
            return;
        }
        if (!voice.cfg()) await voice.load();
        const state: ReplyState = {id: reply.messageId || "", segments, sent: 0, cancelled: false};
        activeReply = state;
        const cfg = voice.cfg();
        const ttsOn = !!(cfg?.readAloud && cfg?.ttsReady);
        clearSpeechFailed();
        setSpeechExpected(ttsOn);
        let voiceOff = !ttsOn;
        let warned = false;
        const prefetch = new Map<number, Promise<{ audio: string; mime: string } | null>>();
        for (let i = 0; i < segments.length; i += 1) {
            if (state.cancelled) break;
            const seg = segments[i];
            const idx = messages.length;
            messages.push({who: "agent", text: "", pending: !voiceOff});
            paint();
            let speech: { audio: string; mime: string } | null = null;
            if (!voiceOff) {
                if (!prefetch.has(i)) prefetch.set(i, voice.fetchSpeech(seg));
                if (i + 1 < segments.length && !prefetch.has(i + 1)) prefetch.set(i + 1, voice.fetchSpeech(segments[i + 1]));
                speech = await prefetch.get(i)!;
            }
            if (state.cancelled) {
                messages[idx].text = seg;
                messages[idx].pending = false;
                paint();
                break;
            }
            if (speech) {
                messages[idx].text = seg;
                messages[idx].pending = false;
                messages[idx].fresh = true;
                state.sent = i + 1;
                paint();
                if (ackOn) void AppService.AckReplySegment(state.id, i).catch(() => {});
                void AppService.SetChatActivity("speaking", true);
                await playVoiceBase64(speech.audio, speech.mime, undefined, { text: seg, segmentIndex: i, segmentCount: segments.length });
                void AppService.SetChatActivity("speaking", false);
                if (i < segments.length - 1 && !state.cancelled) await sleep(SEG_GAP_MS);
            } else {
                if (ttsOn && !warned) {
                    warned = true;
                    markSpeechFailed();
                    toast("朗读失败，本轮改为文字输出");
                    voice.stopPlayback();
                }
                setSpeechExpected(false);
                voiceOff = true;
                messages[idx].pending = false;
                messages[idx].text = seg;
                messages[idx].fresh = true;
                state.sent = i + 1;
                paint();
                if (ackOn) void AppService.AckReplySegment(state.id, i).catch(() => {});
                if (i < segments.length - 1 && !state.cancelled) await sleep(SEG_GAP_MS);
            }
            if (state.cancelled) break;
        }
        setSpeechExpected(false);
        if (activeReply === state) activeReply = null;
        if (!state.cancelled && state.id) {
            void AppService.FinishReply(state.id, state.sent, false).catch(() => {});
        }
        void AppService.SetReplying(false);
        drainProactive();
    };

    // 主动开口走队列，但只在「没有回合在跑」时落地：不抢话、不打断、不朗读
    // （与旧行为一致——它属于旁注，不是一次回复，因此不 Ack、不进语音）。
    const drainProactive = () => {
        if (activeReply || awaiting || !queue.length) return;
        const m = queue.shift()!;
        for (const seg of replySegmentsForHistory(m)) {
            messages.push({who: "agent", text: seg, fresh: true});
            paint();
        }
        if (queue.length) drainProactive();
    };

    const runTurn = async (value: string, userMsg: ChatMessage, sentDrafts: ChatFileDraft[]) => {
        const my = ++turnSeq;
        awaiting = true;
        paint();
        // 动作形门控需要在本轮生成开始前就知道“这轮会不会朗读”；不能等 speak() 才设置。
        try {
            if (!voice.cfg()) await voice.load();
            const preCfg = voice.cfg();
            clearSpeechFailed();
            setSpeechExpected(!!(preCfg?.readAloud && preCfg?.ttsReady));
        } catch {
            clearSpeechFailed();
            setSpeechExpected(false);
        }
        let reply: ChatReply | ChatFileReply;
        try {
            if (sentDrafts.length > 0) {
                reply = await sendChatWithFiles(value, sentDrafts.map((d) => d.ref));
            } else {
                reply = await AppService.SendChat(value) as ChatReply;
            }
        } catch (err) {
            awaiting = false;
            setSpeechExpected(false);
            if (my !== turnSeq) return; // 已被新消息打断，错误不显示
            const raw = errText(err);
            // 后端在内核回合开始前就拒绝了（句柄过期 / 文件被移走 / 清单放不下）：
            // 收回还没落盘的乐观气泡，把附件与正文放回输入区，改一改就能重试。
            if (sentDrafts.length > 0 && raw.startsWith("附件未发送：")) {
                const idx = messages.lastIndexOf(userMsg);
                if (idx >= 0) messages.splice(idx, 1);
                attachments?.restore(sentDrafts);
                if (input.value.trim() === "") setDraftInput(value);
                messages.push({who: "agent", text: raw});
                paint();
                toast("附件没有发出，已放回输入区");
                return;
            }
            messages.push({who: "agent", text: `内核出错：${String(err)}`});
            paint();
            return;
        }
        awaiting = false;
        if (my !== turnSeq) {
            // 生成阶段就被打断：她还没开口，什么都不该落盘。
            setSpeechExpected(false);
            if (reply.messageId) void AppService.FinishReply(reply.messageId, 0, true).catch(() => {});
            return;
        }
        if (sentDrafts.length > 0) {
            const fileReply = reply as ChatFileReply;
            const echo = Array.isArray(fileReply.attachments) ? fileReply.attachments : [];
            if (echo.length > 0) {
                // 保留本轮本地缩略图；状态 / 降级提示以服务端回显为准。
                userMsg.attachments = echo.map((it, i) => ({
                    ...it,
                    previewDataUrl: userMsg.attachments?.[i]?.previewDataUrl,
                }));
            }
            if (Array.isArray(fileReply.warnings)) userMsg.warnings = fileReply.warnings;
            paint();
        }
        await speak(reply);
    };

    const interrupt = async (): Promise<void> => {
        // 在"停一下"里说话 = 打断：丢弃还没发出的段，只落盘已发段。
        voice.stopPlayback();
        voice.stopRecording();
        const cur = activeReply;
        if (cur) {
            cur.cancelled = true;
            activeReply = null;
            // 必须等打断收尾（[思考] 切点、cut_off、保姆栏提示）落盘后再发新消息，
            // 否则新回合可能先构建提示词，这一轮智能体就不知道刚被打断。
            await AppService.FinishReply(cur.id, cur.sent, true).catch(() => {});
        }
        if (awaiting) {
            turnSeq += 1; // 让在途请求的结果被丢弃
            awaiting = false;
            AppService.AbortChat();
        }
    };

    const send = async () => {
        const value = input.value.trim();
        const pendingDrafts = attachments?.peek() ?? [];
        if (!value && pendingDrafts.length === 0) return;
        // 整行 /wake up bab_nanny 不是聊天：它只打开保姆本体的小窗，不写记忆、不进模型。
        if (value === "/wake up bab_nanny" && pendingDrafts.length === 0) {
            setDraftInput("");
            try {
                await AppService.OpenNannyWindow();
            } catch (err) {
                toast(String(err));
            }
            return;
        }
        // 整行 /live2d debug 也不是聊天：不进记录/记忆/模型，只切到立绘页并打开细节调试。
        if (value === "/live2d debug" && pendingDrafts.length === 0) {
            setDraftInput("");
            opts.onLive2DDebug?.();
            return;
        }
        await interrupt();
        const sentDrafts = pendingDrafts.length > 0 ? (attachments?.take() ?? []) : [];
        const userMsg: ChatMessage = {who: "user", text: value};
        if (sentDrafts.length > 0) userMsg.attachments = sentDrafts.map(draftToView);
        messages.push(userMsg);
        setDraftInput("");
        paint();
        void runTurn(value, userMsg, sentDrafts);
    };

    const loadHistory = () => {
        paint();
        void AppService.ChatHistory().then((turns) => {
            const history = turns as unknown as HistoryTurn[];
            if (!history || history.length === 0) return;
            messages.length = 0;
            for (const turn of history) {
                if (turn.role === "user") {
                    const parsed = parseChatContent(turn.content);
                    messages.push({
                        who: "user",
                        text: parsed.text,
                        attachments: parsed.attachments.length > 0 ? parsed.attachments : undefined,
                        warnings: parsed.warnings.length > 0 ? parsed.warnings : undefined,
                    });
                } else if (turn.role === "assistant") {
                    for (const seg of replySegmentsForHistory(turn)) {
                        messages.push({who: "agent", text: seg});
                    }
                }
            }
            paint();
        }).catch(() => {
            // A failed history read leaves the empty log as is; nothing is
            // invented on the agent's behalf.
        });
    };

    return {paint, send, speak, drainProactive, loadHistory};
};

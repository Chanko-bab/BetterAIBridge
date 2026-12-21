// 消息流与回合状态机：一个回合 = 一次 SendChat + 若干段的落地与发声。
// 被打断时只落盘已发出的段；在途请求的结果直接丢弃。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import type {ChatMessage, HistoryTurn, ChatReply} from "../types";
import type {ChatVoice} from "./voice";
import {playVoiceBase64} from "./voice";

// 输出节奏：每段整段弹出（160ms 淡入）；两段之间停 1.5 秒。
const SEG_GAP_MS = 1500;
const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

type ReplyState = { id: string; segments: string[]; sent: number; cancelled: boolean };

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
    },
    voice: ChatVoice,
): Conversation => {
    const {messages, logEl, input, queue} = opts;
    let awaiting = false;
    let turnSeq = 0;
    let activeReply: ReplyState | null = null;

    const paint = () => {
        logEl.innerHTML = messages.map((m) => {
            if (m.pending) {
                return `<div class="chat-row ${m.who}"><div class="chat-bubble typing">正在输入…</div></div>`;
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
        let voiceOff = !ttsOn;
        let warned = false;
        // 本地回的短句（澄清、无 Key 提示）不等语音，先把字放出来。
        const instant = reply.mode === "local";
        const prefetch = new Map<number, Promise<{ audio: string; mime: string } | null>>();
        for (let i = 0; i < segments.length; i += 1) {
            if (state.cancelled) break;
            const seg = segments[i];
            const idx = messages.length;
            if (instant) {
                messages.push({who: "agent", text: seg});
                state.sent = i + 1;
                paint();
                if (ackOn) void AppService.AckReplySegment(state.id, i).catch(() => {});
                if (ttsOn) {
                    const sp = await voice.fetchSpeech(seg);
                    if (sp) await playVoiceBase64(sp.audio, sp.mime, undefined, { text: seg, segmentIndex: i, segmentCount: segments.length });
                }
                if (i < segments.length - 1 && !state.cancelled) await sleep(SEG_GAP_MS);
                continue;
            }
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
                    toast("朗读失败，本轮改为文字输出");
                    voice.stopPlayback();
                }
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
        messages.push({who: "agent", text: m.content, fresh: true});
        paint();
        if (queue.length) drainProactive();
    };

    const runTurn = async (value: string) => {
        const my = ++turnSeq;
        awaiting = true;
        paint();
        let reply: ChatReply;
        try {
            reply = await AppService.SendChat(value) as ChatReply;
        } catch (err) {
            awaiting = false;
            if (my !== turnSeq) return; // 已被新消息打断，错误不显示
            messages.push({who: "agent", text: `内核出错：${String(err)}`});
            paint();
            return;
        }
        awaiting = false;
        if (my !== turnSeq) {
            // 生成阶段就被打断：她还没开口，什么都不该落盘。
            if (reply.messageId) void AppService.FinishReply(reply.messageId, 0, true).catch(() => {});
            return;
        }
        await speak(reply);
    };

    const interrupt = () => {
        // 在"停一下"里说话 = 打断：丢弃还没发出的段，只落盘已发段。
        voice.stopPlayback();
        voice.stopRecording();
        const cur = activeReply;
        if (cur) {
            cur.cancelled = true;
            activeReply = null;
            void AppService.FinishReply(cur.id, cur.sent, true).catch(() => {});
        }
        if (awaiting) {
            turnSeq += 1; // 让在途请求的结果被丢弃
            awaiting = false;
            AppService.AbortChat();
        }
    };

    const send = async () => {
        const value = input.value.trim();
        if (!value) return;
        // 整行 /wake up bab_nanny 不是聊天：它只打开保姆本体的小窗，不写记忆、不进模型。
        if (value === "/wake up bab_nanny") {
            input.value = "";
            try {
                await AppService.OpenNannyWindow();
            } catch (err) {
                toast(String(err));
            }
            return;
        }
        interrupt();
        messages.push({who: "user", text: value});
        input.value = "";
        paint();
        void runTurn(value);
    };

    const loadHistory = () => {
        paint();
        void AppService.ChatHistory().then((turns) => {
            const history = turns as unknown as HistoryTurn[];
            if (!history || history.length === 0) return;
            messages.length = 0;
            for (const turn of history) {
                if (turn.role === "user" || turn.role === "assistant") {
                    messages.push({who: turn.role === "user" ? "user" : "agent", text: turn.content});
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

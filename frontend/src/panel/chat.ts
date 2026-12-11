import {AppService} from "../../bindings/betteraibridge";
import {Events} from "@wailsio/runtime";
import {esc, toast} from "./core";
import {comboMatches} from "./keys";
import {VOICE_BARS, paintVoiceWave, playVoiceBase64, showVoiceWave, stopVoicePlayback} from "./voice";
import type {PanelCtx} from "./shell";
import type {AgentView, ChatReply, HistoryTurn, NannyFact} from "./types";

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

// 主动开口的定时器：聊天页自己的节奏，切页时由路由调用 stopProactiveLoop 停掉。
let proactiveTimer: number | undefined;
export function stopProactiveLoop(): void {
    if (proactiveTimer) {
        window.clearInterval(proactiveTimer);
        proactiveTimer = undefined;
    }
}

export const renderChatPage = (ctx: PanelCtx): void => {
    // 过渡别名：页面主体仍读这些局部名，交互页/路由搬完后统一改成 ctx.*。
    const {body, messages, proactiveQueue} = ctx;
    const agent = ctx.agent;
        body.innerHTML = `
            <div class="chat-stage" id="chat-stage">
                <section class="chat-column">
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
                        <div class="chat-composer">
                            <div class="chat-actions">
                                <button class="btn ghost" data-l4="图片">图片</button>
                                <button class="btn ghost" id="chat-mic" title="按住说话（默认 Alt）">按住说话</button>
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
        const nannyOpen = document.getElementById("nanny-open") as HTMLButtonElement;
        const toggleNanny = () => {
            const collapsed = stage.classList.toggle("nanny-collapsed");
            nannyOpen.textContent = collapsed ? "保" : "收起";
            nannyOpen.title = collapsed ? "展开保姆栏" : "收起保姆栏";
            nannyOpen.classList.toggle("active", !collapsed);
        };
        nannyOpen.addEventListener("click", toggleNanny);
        const nannyLog = document.getElementById("nanny-log")!;
        let nannyFacts: NannyFact[] = [];
        // 空栏就是正常：保姆栏只放「要你动手」和「出问题」的事。
        const paintNanny = () => {
            if (nannyFacts.length === 0) {
                nannyLog.innerHTML = "";
                return;
            }
            nannyLog.innerHTML = nannyFacts.map((f) => `
                <div class="nanny-item level-${esc(f.level)}">
                    <span class="nanny-dot"></span>
                    <div class="nanny-text">
                        <strong>${esc(f.title)}</strong>
                        ${f.note ? `<span>${esc(f.note)}</span>` : ""}
                    </div>
                </div>`).join("");
        };
        const loadNanny = async () => {
            try {
                const facts = await AppService.NannyFacts() as unknown as NannyFact[];
                nannyFacts = Array.isArray(facts) ? facts : [];
                paintNanny();
            } catch { /* 内核还没起来时静默，等推送 */ }
        };
        void loadNanny();
        // 状态变了由后端推一次，不再每 5 秒问一遍。
        Events.On("nanny:facts", (ev: { data?: unknown }) => {
            const facts = ev?.data as NannyFact[];
            nannyFacts = Array.isArray(facts) ? facts : [];
            paintNanny();
        });
        document.getElementById("nanny-clear")!.addEventListener("click", async () => {
            try {
                await AppService.DismissNannyFacts();
            } catch { /* 清不掉也别弹错，下一轮状态变了还会再来 */ }
            nannyFacts = [];
            paintNanny();
            toast("保姆栏已清空");
        });
        const log = document.getElementById("chat-log")!;
        // 在线 / 忙碌 / 离开 are written to entity/state/presence.json by the
        // panel; the agent only reads it into its prompt.
        const presenceButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".presence-btn"));
        const paintPresence = (state: string) => {
            presenceButtons.forEach((b) => b.classList.toggle("active", b.dataset.presence === state));
        };
        void (async () => {
            try {
                const p = await AppService.Presence() as unknown as { ok: boolean; state?: string };
                if (p && p.ok && p.state) paintPresence(p.state);
            } catch { /* 内核还没起来时保持默认 */ }
        })();
        presenceButtons.forEach((b) => b.addEventListener("click", async () => {
            const state = b.dataset.presence || "online";
            try {
                await AppService.SetPresence(state);
                paintPresence(state);
                toast(state === "online" ? "已切换为在线" : "已切换为忙碌");
            } catch (err) { toast(String(err)); }
        }));
        const loadVoiceCfg = async (): Promise<VoiceCfg | null> => {
            try {
                voiceCfg = await AppService.VoiceConfig() as unknown as VoiceCfg;
                return voiceCfg;
            } catch {
                return null;
            }
        };
        const readToggle = document.getElementById("read-toggle") as HTMLInputElement;
        void loadVoiceCfg().then((v) => {
            if (v) readToggle.checked = !!v.readAloud;
        });
        readToggle.addEventListener("change", async () => {
            try {
                const v = await AppService.SaveVoiceConfig({readAloud: readToggle.checked}) as unknown as VoiceCfg;
                voiceCfg = {...(voiceCfg || ({} as VoiceCfg)), ...v};
                toast(readToggle.checked
                    ? (v.ttsReady ? "朗读已打开" : `朗读已打开，但还不能出声：${v.ttsNote || "引擎未就绪"}`)
                    : "朗读已关闭");
            } catch (err) {
                toast(String(err));
            }
        });
        const sendBtn = document.getElementById("chat-send") as HTMLButtonElement;
        let awaiting = false;
        let turnSeq = 0;
        let activeReply: { id: string; segments: string[]; sent: number; cancelled: boolean } | null = null;
        // 输出节奏：每段整段弹出（160ms 淡入）；两段之间停 1.5 秒。
        const SEG_GAP_MS = 1500;
        const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

        // ---- 语音：合成 / 播放 / 录音 / 波形 ----
        type VoiceCfg = {
            enabled: boolean; readAloud: boolean; pttKey?: string;
            level: {enabled: boolean};
            tts: {engine: string; voice?: string; rate?: string};
            asr: {engine: string; engineNote?: string; language?: string};
            ttsReady: boolean; asrReady: boolean; ttsNote?: string; asrNote?: string;
        };
        let voiceCfg: VoiceCfg | null = null;
        const paintWave = paintVoiceWave;
        const showWave = (on: boolean) => showVoiceWave(on && (voiceCfg?.level?.enabled ?? true));
        const stopPlayback = stopVoicePlayback;

        // 录音：16 kHz 单声道 PCM WAV，0.5–90 秒。
        type Recorder = {
            ctx: AudioContext; stream: MediaStream; proc: ScriptProcessorNode;
            analyser: AnalyserNode; chunks: Float32Array[]; raf: number; limit: number;
        };
        let recorder: Recorder | null = null;
        const encodeWav = (chunks: Float32Array[], inRate: number): string => {
            let frames = 0;
            for (const c of chunks) frames += c.length;
            if (!frames) return "";
            const merged = new Float32Array(frames);
            let at = 0;
            for (const c of chunks) { merged.set(c, at); at += c.length; }
            const outRate = 16000;
            const outLen = Math.max(1, Math.round(frames * outRate / inRate));
            const out = new Int16Array(outLen);
            for (let i = 0; i < outLen; i += 1) {
                const pos = i * inRate / outRate;
                const i0 = Math.floor(pos);
                const i1 = Math.min(frames - 1, i0 + 1);
                const frac = pos - i0;
                const sample = merged[i0] * (1 - frac) + merged[i1] * frac;
                const v = Math.max(-1, Math.min(1, sample));
                out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
            }
            const header = new ArrayBuffer(44);
            const view = new DataView(header);
            const writeStr = (off: number, s: string) => { for (let i = 0; i < s.length; i += 1) view.setUint8(off + i, s.charCodeAt(i)); };
            writeStr(0, "RIFF");
            view.setUint32(4, 36 + out.length * 2, true);
            writeStr(8, "WAVE");
            writeStr(12, "fmt ");
            view.setUint32(16, 16, true);
            view.setUint16(20, 1, true);
            view.setUint16(22, 1, true);
            view.setUint32(24, outRate, true);
            view.setUint32(28, outRate * 2, true);
            view.setUint16(32, 2, true);
            view.setUint16(34, 16, true);
            writeStr(36, "data");
            view.setUint32(40, out.length * 2, true);
            const bytes = new Uint8Array(44 + out.length * 2);
            bytes.set(new Uint8Array(header), 0);
            bytes.set(new Uint8Array(out.buffer), 44);
            let binary = "";
            const step = 0x8000;
            for (let i = 0; i < bytes.length; i += step) {
                const end = Math.min(i + step, bytes.length);
                for (let j = i; j < end; j += 1) binary += String.fromCharCode(bytes[j]);
            }
            return btoa(binary);
        };
        const stopRecorder = async (transcribe: boolean) => {
            const rec = recorder;
            if (!rec) return;
            recorder = null;
            if (rec.raf) cancelAnimationFrame(rec.raf);
            window.clearTimeout(rec.limit);
            try { rec.proc.disconnect(); } catch { /* 已断开 */ }
            try { rec.stream.getTracks().forEach((t) => t.stop()); } catch { /* 已停 */ }
            const wav = encodeWav(rec.chunks, rec.ctx.sampleRate);
            try { await rec.ctx.close(); } catch { /* 已关闭 */ }
            showWave(false);
            if (!transcribe || !wav) return;
            const seconds = rec.chunks.reduce((n, c) => n + c.length, 0) / rec.ctx.sampleRate;
            if (seconds < 0.5) { toast("说话太短，按住再说一次。"); return; }
            if (!voiceCfg?.asrReady) { toast(voiceCfg?.asrNote || "语音识别还没接好"); return; }
            toast("正在识别…");
            try {
                const r = await AppService.Transcribe(wav, voiceCfg?.asr?.language || "") as {text?: string};
                const text = (r?.text || "").trim();
                if (!text) { toast("没听清，再说一次？"); return; }
                const input = document.getElementById("chat-input") as HTMLTextAreaElement | null;
                if (input) {
                    input.value = input.value ? `${input.value} ${text}` : text;
                    input.focus();
                }
            } catch (err) {
                toast(String(err));
            }
        };
        const startRecorder = async () => {
            if (recorder) return;
            if (!voiceCfg?.enabled) { toast("先在设置 → 语音里打开语音"); return; }
            if (!voiceCfg?.asrReady) { toast(voiceCfg?.asrNote || "语音识别还没接好"); return; }
            try {
                stopPlayback();
                const stream = await navigator.mediaDevices.getUserMedia({audio: {channelCount: 1, echoCancellation: true, noiseSuppression: true}});
                const ctx = new AudioContext();
                const src = ctx.createMediaStreamSource(stream);
                const analyser = ctx.createAnalyser();
                analyser.fftSize = 256;
                const proc = ctx.createScriptProcessor(4096, 1, 1);
                const chunks: Float32Array[] = [];
                proc.onaudioprocess = (ev) => { chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0))); };
                src.connect(analyser);
                src.connect(proc);
                proc.connect(ctx.destination);
                const rec: Recorder = {ctx, stream, proc, analyser, chunks, raf: 0, limit: 0};
                rec.limit = window.setTimeout(() => { void stopRecorder(true); }, 90000);
                const data = new Uint8Array(analyser.frequencyBinCount);
                const tick = () => {
                    if (recorder !== rec) return;
                    analyser.getByteFrequencyData(data);
                    const bars: number[] = [];
                    for (let i = 0; i < VOICE_BARS; i += 1) {
                        bars.push((data[Math.floor((i * data.length) / VOICE_BARS)] || 0) / 255);
                    }
                    paintWave(bars);
                    rec.raf = requestAnimationFrame(tick);
                };
                recorder = rec;
                showWave(true);
                tick();
            } catch (err) {
                toast(`打不开麦克风：${String(err)}`);
            }
        };

        // 一段话：先合成，拿到音频再一次性把这段文字放出来并开播；
        // 拿不到（超时/失败）就整轮改文字输出。不再让两个时钟抢同一个气泡。
        const SPEECH_TIMEOUT_MS = 5000;
        type SegmentSpeech = { audio: string; mime: string };
        const fetchSpeech = async (text: string): Promise<SegmentSpeech | null> => {
            try {
                const pending = AppService.Speak(text, voiceCfg?.tts?.voice || "") as Promise<{audio?: string; mime?: string}>;
                const timeout = new Promise<null>((resolve) => { window.setTimeout(() => resolve(null), SPEECH_TIMEOUT_MS); });
                const r = await Promise.race([pending, timeout]);
                if (r && r.audio) return {audio: r.audio, mime: r.mime || "audio/mpeg"};
                return null;
            } catch {
                return null;
            }
        };
        const paint = () => {
            log.innerHTML = messages.map((m) => {
                if (m.pending) {
                    return `<div class="chat-row ${m.who}"><div class="chat-bubble typing">正在输入…</div></div>`;
                }
                return `<div class="chat-row ${m.who}"><div class="chat-bubble${m.fresh ? " enter" : ""}">${esc(m.text)}</div></div>`;
            }).join("");
            log.scrollTop = log.scrollHeight;
            window.requestAnimationFrame(() => { for (const m of messages) m.fresh = false; });
        };
        // 一段一段地说：每段先把文字放出来、开播，声音播完再发下一段。
        // 合成失败一次就整轮改文字输出，不再逐段弹错。
        const speak = async (reply: ChatReply, opts?: {ack?: boolean}) => {
            const segments = reply.segments && reply.segments.length ? reply.segments : [reply.text];
            const ackOn = opts?.ack !== false && !!reply.messageId;
            if (!reply.messageId && !opts?.ack && !(reply.segments && reply.segments.length)) {
                for (const s of segments) { messages.push({who: "agent", text: s}); paint(); }
                return;
            }
            if (!voiceCfg) await loadVoiceCfg();
            const state = {id: reply.messageId || "", segments, sent: 0, cancelled: false};
            activeReply = state;
            const ttsOn = !!(voiceCfg?.readAloud && voiceCfg?.ttsReady);
            let voiceOff = !ttsOn;
            let warned = false;
            // 本地回的短句（澄清、无 Key 提示）不等语音，先把字放出来。
            const instant = reply.mode === "local";
            const prefetch = new Map<number, Promise<SegmentSpeech | null>>();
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
                        const sp = await fetchSpeech(seg);
                        if (sp) await playVoiceBase64(sp.audio, sp.mime);
                    }
                    if (i < segments.length - 1 && !state.cancelled) await sleep(SEG_GAP_MS);
                    continue;
                }
                messages.push({who: "agent", text: "", pending: !voiceOff});
                paint();
                let speech: SegmentSpeech | null = null;
                if (!voiceOff) {
                    if (!prefetch.has(i)) prefetch.set(i, fetchSpeech(seg));
                    if (i + 1 < segments.length && !prefetch.has(i + 1)) prefetch.set(i + 1, fetchSpeech(segments[i + 1]));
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
                    await playVoiceBase64(speech.audio, speech.mime);
                    void AppService.SetChatActivity("speaking", false);
                    if (i < segments.length - 1 && !state.cancelled) await sleep(SEG_GAP_MS);
                } else {
                    if (ttsOn && !warned) {
                        warned = true;
                        toast("朗读失败，本轮改为文字输出");
                        stopPlayback();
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
        const drainProactive = () => {
            if (activeReply || !proactiveQueue.length) return;
            const m = proactiveQueue.shift()!;
            const segs = m.segments && m.segments.length ? m.segments : [m.content];
            void speak({text: m.content, segments: segs} as ChatReply, {ack: false});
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
            stopPlayback();
            void stopRecorder(false);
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
            const input = document.getElementById("chat-input") as HTMLTextAreaElement;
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
        sendBtn.addEventListener("click", send);
        // 按住说话：按住麦克风按钮，或按住配置的键（默认 Alt）。
        const micBtn = document.getElementById("chat-mic") as HTMLButtonElement | null;
        if (micBtn) {
            micBtn.addEventListener("pointerdown", (ev) => {
                ev.preventDefault();
                micBtn.classList.add("recording");
                void startRecorder();
            });
            const stopMic = () => {
                micBtn.classList.remove("recording");
                void stopRecorder(true);
            };
            micBtn.addEventListener("pointerup", stopMic);
            micBtn.addEventListener("pointercancel", stopMic);
            micBtn.addEventListener("pointerleave", () => { if (recorder) stopMic(); });
        }
        let pttDown = false;
        const pttKey = () => (voiceCfg?.pttKey || "Alt");
        window.addEventListener("keydown", (ev) => {
            const target = ev.target as HTMLElement | null;
            if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
            if (pttDown || ev.repeat) return;
            if (!comboMatches(ev, pttKey())) return;
            ev.preventDefault();
            pttDown = true;
            void startRecorder();
        });
        window.addEventListener("keyup", (ev) => {
            if (!pttDown) return;
            if (!comboMatches(ev, pttKey())) return;
            pttDown = false;
            void stopRecorder(true);
        });
        let typingTimer: number | undefined;
        const markTyping = (on: boolean) => {
            window.clearTimeout(typingTimer);
            void AppService.SetChatActivity("typing", on);
            if (on) typingTimer = window.setTimeout(() => { void AppService.SetChatActivity("typing", false); }, 2000);
        };
        const chatInputEl = document.getElementById("chat-input");
        if (chatInputEl) {
            chatInputEl.addEventListener("input", () => markTyping(true));
            chatInputEl.addEventListener("blur", () => markTyping(false));
        }
        window.addEventListener("blur", () => { void AppService.SetChatActivity("unfocused", true); });
        window.addEventListener("focus", () => { void AppService.SetChatActivity("unfocused", false); });
        document.getElementById("chat-input")!.addEventListener("keydown", (event) => {
            const ke = event as KeyboardEvent;
            if (ke.key === "Enter" && !ke.shiftKey) {
                ke.preventDefault();
                void send();
            }
        });
        document.querySelectorAll<HTMLButtonElement>("[data-l4]").forEach((btn) => {
            btn.addEventListener("click", () => toast(`${btn.dataset.l4}会在后续接回`));
        });
        // Her own turns are pulled on a timer: the model never pushes into the
        // renderer, and a missed poll still leaves the line in the history file.
        proactiveTimer = window.setInterval(() => {
            void AppService.TakeProactive().then((items) => {
                const list = (items as unknown as HistoryTurn[]) || [];
                if (!list.length) return;
                for (const m of list) {
                    messages.push({who: "agent", text: m.content});
                }
                paint();
            }).catch(() => {});
        }, 15000);
    };

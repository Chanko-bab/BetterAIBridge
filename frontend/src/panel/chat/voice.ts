// #控制面板 · #聊天
// 聊天页的语音：朗读开关、合成取音、录音 → 转写、按住说话键。
// 只负责"声音进出"，不碰消息流；消息流在 conversation.ts。

import {AppService} from "../../../bindings/betteraibridge";
import {toast} from "../shell/core";
import {comboMatches} from "../shell/keys";
import {VOICE_BARS, clearSpeechFailed, isSpeechFailed, markSpeechFailed, paintVoiceWave, playVoiceBase64, setSpeechExpected, showVoiceWave, stopVoicePlayback} from "../shared/voice";

export type VoiceCfg = {
    enabled: boolean; readAloud: boolean; pttKey?: string;
    level: {enabled: boolean};
    tts: {engine: string; voice?: string; rate?: string};
    asr: {engine: string; engineNote?: string; language?: string};
    ttsReady: boolean; asrReady: boolean; ttsNote?: string; asrNote?: string;
};

export type SegmentSpeech = { audio: string; mime: string };

// 一段话的合成上限：拿不到就整轮改文字输出。
const SPEECH_TIMEOUT_MS = 5000;
// 录音：16 kHz 单声道 PCM WAV，0.5–90 秒。
type Recorder = {
    ctx: AudioContext; stream: MediaStream; proc: ScriptProcessorNode;
    analyser: AnalyserNode; chunks: Float32Array[]; raf: number; limit: number;
};

export type ChatVoice = {
    cfg: () => VoiceCfg | null;
    load: () => Promise<VoiceCfg | null>;
    bindReadToggle: (el: HTMLInputElement) => void;
    fetchSpeech: (text: string) => Promise<SegmentSpeech | null>;
    startRecorder: () => Promise<void>;
    stopRecorder: (transcribe: boolean) => Promise<void>;
    stopRecording: () => void;
    bindMicButton: (el: HTMLButtonElement) => void;
    bindPtt: (signal?: AbortSignal) => void;
    stopPlayback: () => void;
};

// getInput 用来把转写结果写回输入框：语音不直接改 DOM 结构。
export const createChatVoice = (getInput: () => HTMLTextAreaElement | null): ChatVoice => {
    let voiceCfg: VoiceCfg | null = null;
    let recorder: Recorder | null = null;
    let pttDown = false;

    const showWave = (on: boolean) => showVoiceWave(on && (voiceCfg?.level?.enabled ?? true));

    const load = async (): Promise<VoiceCfg | null> => {
        try {
            voiceCfg = await AppService.VoiceConfig() as unknown as VoiceCfg;
            return voiceCfg;
        } catch {
            return null;
        }
    };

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

    const stopRecorder = async (transcribe: boolean): Promise<void> => {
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
            const input = getInput();
            if (input) {
                input.value = input.value ? `${input.value} ${text}` : text;
                input.focus();
            }
        } catch (err) {
            toast(String(err));
        }
    };

    const startRecorder = async (): Promise<void> => {
        if (recorder) return;
        if (!voiceCfg?.enabled) { toast("先在设置 → 语音里打开语音"); return; }
        if (!voiceCfg?.asrReady) { toast(voiceCfg?.asrNote || "语音识别还没接好"); return; }
        try {
            stopVoicePlayback();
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
                paintVoiceWave(bars);
                rec.raf = requestAnimationFrame(tick);
            };
            recorder = rec;
            showWave(true);
            tick();
        } catch (err) {
            toast(`打不开麦克风：${String(err)}`);
        }
    };

    // 一段话：先合成，拿到音频再一次性把这段文字放出来并开播。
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

    const bindReadToggle = (el: HTMLInputElement): void => {
        void load().then((v) => {
            if (v) el.checked = !!v.readAloud;
        });
        el.addEventListener("change", async () => {
            try {
                const v = await AppService.SaveVoiceConfig({readAloud: el.checked}) as unknown as VoiceCfg;
                voiceCfg = {...(voiceCfg || ({} as VoiceCfg)), ...v};
                toast(el.checked
                    ? (v.ttsReady ? "朗读已打开" : `朗读已打开，但还不能出声：${v.ttsNote || "引擎未就绪"}`)
                    : "朗读已关闭");
            } catch (err) {
                toast(String(err));
            }
        });
    };

    // 按住说话：按住麦克风按钮，或按住配置的键（默认 Alt）。
    const bindMicButton = (el: HTMLButtonElement): void => {
        el.addEventListener("pointerdown", (ev) => {
            ev.preventDefault();
            el.classList.add("recording");
            void startRecorder();
        });
        const stopMic = () => {
            el.classList.remove("recording");
            void stopRecorder(true);
        };
        el.addEventListener("pointerup", stopMic);
        el.addEventListener("pointercancel", stopMic);
        el.addEventListener("pointerleave", () => { if (recorder) stopMic(); });
    };

    const pttKey = () => (voiceCfg?.pttKey || "Alt");
    const bindPtt = (signal?: AbortSignal): void => {
        window.addEventListener("keydown", (ev) => {
            const target = ev.target as HTMLElement | null;
            if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
            if (pttDown || ev.repeat) return;
            if (!comboMatches(ev, pttKey())) return;
            ev.preventDefault();
            pttDown = true;
            void startRecorder();
        }, {signal});
        window.addEventListener("keyup", (ev) => {
            if (!pttDown) return;
            if (!comboMatches(ev, pttKey())) return;
            pttDown = false;
            void stopRecorder(true);
        }, {signal});
    };

    return {
        cfg: () => voiceCfg,
        load,
        bindReadToggle,
        fetchSpeech,
        startRecorder,
        stopRecorder,
        stopRecording: () => { void stopRecorder(false); },
        bindMicButton,
        bindPtt,
        stopPlayback: stopVoicePlayback,
    };
};

export {clearSpeechFailed, isSpeechFailed, markSpeechFailed, playVoiceBase64, setSpeechExpected};

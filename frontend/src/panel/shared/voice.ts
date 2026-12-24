// #控制面板 · #共享
// 语音播放与波形：聊天页与设置页共用，从 main.ts 原样搬出。
import type { MouthCue } from "../../live2d/mouth/mouth-timeline";

/** 调用方给嘴型层的文本线索：只传实际送入 TTS 的该段原文与段序；不传则 cue=null → 纯波形回退。 */
export interface VoiceSpeechHint {
    text: string;
    segmentIndex?: number;
    segmentCount?: number;
}

/** 一次完整播放态快照：playing + analyser + 文本口型 cue。订阅回调与 getVoicePlaybackState 共用。 */
export interface VoicePlaybackState {
    playing: boolean;
    analyser: AnalyserNode | null;
    cue: MouthCue | null;
}

// ---- 语音播放与波形（模块级，聊天页与设置页共用）----
let voiceAudio: HTMLAudioElement | null = null;
let voiceFinish: (() => void) | null = null;
let voiceCtx: AudioContext | null = null;
let voiceRaf = 0;
let voicePlaying = false;
let voiceAnalyser: AnalyserNode | null = null;
let voiceCue: MouthCue | null = null;
let voicePlayId = 0;
/** 当前这轮回复是否预期有 TTS（朗读开启且 TTS 可用）；仅用于动作形时机回退。 */
let speechExpected = false;
let speechFailed = false;
export const setSpeechExpected = (on: boolean): void => { speechExpected = on; };
export const isSpeechExpected = (): boolean => speechExpected;
export const clearSpeechFailed = (): void => { speechFailed = false; };
export const markSpeechFailed = (): void => { speechFailed = true; };
export const isSpeechFailed = (): boolean => speechFailed;
const publishedSpeech: { playing: boolean; analyser: AnalyserNode | null; cueId: string | null } = {
    playing: false,
    analyser: null,
    cueId: null,
};
const voicePlaybackListeners = new Set<(playing: boolean, state: VoicePlaybackState) => void>();
const currentPlaybackState = (): VoicePlaybackState => ({
    playing: voicePlaying,
    analyser: voicePlaying ? voiceAnalyser : null,
    cue: voicePlaying ? voiceCue : null,
});
const publishSpeech = () => {
    const state = currentPlaybackState();
    const cueId = state.cue ? state.cue.id : null;
    // 只有 playing / analyser / cue.id 任一变化才通知，避免同一快照重复广播。
    if (publishedSpeech.playing === state.playing
        && publishedSpeech.analyser === state.analyser
        && publishedSpeech.cueId === cueId) return;
    publishedSpeech.playing = state.playing;
    publishedSpeech.analyser = state.analyser;
    publishedSpeech.cueId = cueId;
    for (const listener of voicePlaybackListeners) {
        try { listener(state.playing, state); } catch { /* 监听方异常不影响播放 */ }
    }
};
const setVoicePlaying = (playing: boolean) => {
    voicePlaying = playing;
    if (!playing) {
        voiceAnalyser = null;
        voiceCue = null;
    }
    publishSpeech();
};
/** 当前真实播放音频的 analyser；未播放、结束、停止或失败时一律返回 null。 */
export const getVoiceAnalyser = (): AnalyserNode | null => (voicePlaying ? voiceAnalyser : null);
/** 当前完整播放态快照；未播放时 analyser 与 cue 一律为 null。 */
export const getVoicePlaybackState = (): VoicePlaybackState => currentPlaybackState();
/** 动作字位门控用的播放时钟：真实音频位置（ms）与当前 cue；未播放时为 0/null。 */
export const getVoicePlaybackClock = (): {playing: boolean; cue: MouthCue | null; currentTimeMs: number} => {
    const playing = voicePlaying && !!voiceAudio;
    const t = voiceAudio ? voiceAudio.currentTime : 0;
    return {
        playing,
        cue: playing ? voiceCue : null,
        currentTimeMs: playing && Number.isFinite(t) && t > 0 ? t * 1000 : 0,
    };
};
/** 旧聊天 speaking 兜底入口保留为空实现；说话层只认真实 TTS 播放态。 */
export const setChatSpeakingFallback = (_active: boolean) => { /* 不再参与播放态发布 */ };
/** 订阅真实语音播放态；回调会立即收到当前状态。 */
export const onVoicePlaybackChange = (listener: (playing: boolean, state: VoicePlaybackState) => void): (() => void) => {
    voicePlaybackListeners.add(listener);
    const initial = currentPlaybackState();
    try { listener(initial.playing, initial); } catch { /* 忽略初始通知异常 */ }
    return () => { voicePlaybackListeners.delete(listener); };
};
export const VOICE_BARS = 12;
const voiceWaveEl = () => document.getElementById("voice-wave");
export const paintVoiceWave = (levels: number[]) => {
    const el = voiceWaveEl();
    if (!el) return;
    el.querySelectorAll("i").forEach((b, i) => {
        const v = levels[i] ?? levels[levels.length - 1] ?? 0;
        (b as HTMLElement).style.height = `${Math.max(2, Math.min(16, Math.round(v * 16)))}px`;
    });
};
export const showVoiceWave = (on: boolean) => {
    const el = voiceWaveEl();
    if (!el) return;
    if (!el.querySelector("i")) el.innerHTML = Array.from({length: VOICE_BARS}, () => "<i></i>").join("");
    el.hidden = !on;
};
export const stopVoicePlayback = () => {
    if (voiceRaf) { cancelAnimationFrame(voiceRaf); voiceRaf = 0; }
    if (voiceAudio) {
        try { voiceAudio.pause(); } catch { /* 已经停了 */ }
        voiceAudio = null;
    }
    voiceAnalyser = null;
    voiceCue = null;
    // 暂停不会触发 ended：手动收尾，否则等音频的调用会一直挂着。
    const finish = voiceFinish;
    voiceFinish = null;
    if (finish) finish();
    setVoicePlaying(false);
    showVoiceWave(false);
};
export const playVoiceBase64 = (
    b64: string,
    mime: string,
    onStart?: (seconds: number) => void,
    speech?: VoiceSpeechHint,
) => new Promise<void>((resolve) => {
    const playbackId = ++voicePlayId;
    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], {type: mime || "audio/mpeg"}));
    const audio = new Audio(url);
    voiceAudio = audio;
    let analyser: AnalyserNode | null = null;
    // 有文本提示才构造 cue；真实时长在 onplaying 时从 audio.duration 读取，非法/缺失 → 0（嘴型层回退）。
    const makeCue = (): MouthCue | null => {
        if (!speech) return null;
        const d = audio.duration;
        const cue: MouthCue = {
            id: `voice-${playbackId}`,
            text: speech.text,
            durationMs: Number.isFinite(d) && d > 0 ? d * 1000 : 0,
        };
        if (speech.segmentIndex !== undefined) cue.segmentIndex = speech.segmentIndex;
        if (speech.segmentCount !== undefined) cue.segmentCount = speech.segmentCount;
        return cue;
    };
    showVoiceWave(true);
    const finish = () => {
        if (voiceFinish === finish) voiceFinish = null;
        URL.revokeObjectURL(url);
        if (voiceAudio === audio) {
            voiceAudio = null;
            if (voiceAnalyser === analyser) voiceAnalyser = null;
            voiceCue = null;
            showVoiceWave(false);
        }
        if (!voiceAudio) setVoicePlaying(false);
        resolve();
    };
    voiceFinish = finish;
    audio.onended = finish;
    audio.onerror = finish;
    audio.onplaying = () => {
        if (voiceAudio !== audio) return;
        voiceAnalyser = analyser;
        voiceCue = makeCue();
        setVoicePlaying(true);
    };
    let reported = false;
    const reportStart = () => {
        if (reported) return;
        reported = true;
        if (!onStart) return;
        const d = audio.duration;
        onStart(Number.isFinite(d) && d > 0 ? d : 0);
    };
    audio.onloadedmetadata = reportStart;
    try {
        voiceCtx = voiceCtx || new AudioContext();
        const src = voiceCtx.createMediaElementSource(audio);
        const nextAnalyser = voiceCtx.createAnalyser();
        nextAnalyser.fftSize = 256;
        analyser = nextAnalyser;
        src.connect(nextAnalyser);
        nextAnalyser.connect(voiceCtx.destination);
        const data = new Uint8Array(nextAnalyser.frequencyBinCount);
        const tick = () => {
            nextAnalyser.getByteFrequencyData(data);
            const bars: number[] = [];
            const span = Math.max(1, Math.floor(data.length / VOICE_BARS / 2));
            for (let i = 0; i < VOICE_BARS; i += 1) {
                const from = Math.floor((i * data.length) / VOICE_BARS / 2);
                let sum = 0;
                for (let k = from; k < from + span; k += 1) sum += data[k] || 0;
                bars.push(sum / 255 / span);
            }
            paintVoiceWave(bars);
            if (voiceAudio === audio) voiceRaf = requestAnimationFrame(tick);
        };
        tick();
    } catch {
        /* 波形不可用不影响播放 */
    }
    void audio.play().then(() => {
        reportStart();
    }).catch(finish);
});

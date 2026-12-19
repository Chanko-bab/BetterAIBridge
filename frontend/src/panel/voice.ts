// 语音播放与波形：聊天页与设置页共用，从 main.ts 原样搬出。
// ---- 语音播放与波形（模块级，聊天页与设置页共用）----
let voiceAudio: HTMLAudioElement | null = null;
let voiceFinish: (() => void) | null = null;
let voiceCtx: AudioContext | null = null;
let voiceRaf = 0;
let voicePlaying = false;
let voiceAnalyser: AnalyserNode | null = null;
let publishedSpeech = false;
const voicePlaybackListeners = new Set<(playing: boolean) => void>();
const publishSpeech = () => {
    const active = voicePlaying;
    if (active === publishedSpeech) return;
    publishedSpeech = active;
    for (const listener of voicePlaybackListeners) {
        try { listener(active); } catch { /* 监听方异常不影响播放 */ }
    }
};
const setVoicePlaying = (playing: boolean) => {
    if (voicePlaying === playing) return;
    voicePlaying = playing;
    if (!playing) voiceAnalyser = null;
    publishSpeech();
};
/** 当前真实播放音频的 analyser；未播放、结束、停止或失败时一律返回 null。 */
export const getVoiceAnalyser = (): AnalyserNode | null => (voicePlaying ? voiceAnalyser : null);
/** 旧聊天 speaking 兜底入口保留为空实现；说话层只认真实 TTS 播放态。 */
export const setChatSpeakingFallback = (_active: boolean) => { /* 不再参与播放态发布 */ };
/** 订阅真实语音播放态；回调会立即收到当前状态。 */
export const onVoicePlaybackChange = (listener: (playing: boolean) => void): (() => void) => {
    voicePlaybackListeners.add(listener);
    try { listener(voicePlaying); } catch { /* 忽略初始通知异常 */ }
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
    // 暂停不会触发 ended：手动收尾，否则等音频的调用会一直挂着。
    const finish = voiceFinish;
    voiceFinish = null;
    if (finish) finish();
    setVoicePlaying(false);
    showVoiceWave(false);
};
export const playVoiceBase64 = (b64: string, mime: string, onStart?: (seconds: number) => void) => new Promise<void>((resolve) => {
    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], {type: mime || "audio/mpeg"}));
    const audio = new Audio(url);
    voiceAudio = audio;
    let analyser: AnalyserNode | null = null;
    showVoiceWave(true);
    const finish = () => {
        if (voiceFinish === finish) voiceFinish = null;
        URL.revokeObjectURL(url);
        if (voiceAudio === audio) {
            voiceAudio = null;
            if (voiceAnalyser === analyser) voiceAnalyser = null;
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

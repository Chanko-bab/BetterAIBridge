/**
 * Live2D 语音嘴型：analyser → dBFS → 目标值 → 每帧缓动写入。
 *
 * 只负责"声音有多大、嘴该张多开"；怎么把值写进模型由 `session.ts` 的 `MouthWiring` 提供。
 * 这个文件**不**认识表情、动作、探测，也不管谁在播放音频。
 */

import type { MouthWiring } from "./session";

/** analyser 的时域 RMS 转嘴型目标：人声 RMS 跨度很大，直接线性放大会顶满，改 dBFS 映射。 */
const DB_FLOOR = -46;
const DB_SPAN = 40;
/** 静音计时：连续 120 ms 没有音量就直接闭嘴，不等缓动衰减。 */
const SILENT_MS = 120;

export interface MouthDebug {
    rms: number;
    db: number;
    target: number;
    level: number;
}

export interface Voice {
    setAnalyser(analyser: AnalyserNode | null, playing: boolean): void;
    /** 每帧调用一次：读音量、缓动、写嘴型 */
    tick(): void;
    /** 对外读数：模型参数值与缓动值的较大者（参数可能被引擎重置） */
    level(): number;
    raw(): MouthDebug;
}

export function createVoice(mouth: MouthWiring | null): Voice {
    let analyser: AnalyserNode | null = null;
    let playing = false;
    let level = 0;
    let silentSince = 0;
    /** 语音口型占用期间才写嘴型；没人说话时让出通道，语义层（动态/表情/动作）自己控制嘴型。 */
    let holding = false;
    /** 播放结束后的静音尾截止时间（ms）；尾期继续写嘴型，到点后再释放通道。 */
    let tailUntil = 0;
    let lastDebug: MouthDebug = {rms: 0, db: -120, target: 0, level: 0};
    let samples: Float32Array<ArrayBuffer> | null = null;

    const readLevel = (): number => {
        if (!playing || !analyser) return 0;
        try {
            if (!samples || samples.length !== analyser.fftSize) {
                samples = new Float32Array(analyser.fftSize);
            }
            analyser.getFloatTimeDomainData(samples);
            let sum = 0;
            for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
            const rms = Math.sqrt(sum / samples.length);
            if (rms < 1e-5) {
                lastDebug = {rms, db: -120, target: 0, level};
                return 0;
            }
            const db = 20 * Math.log10(rms);
            const target = Math.min(1, Math.max(0, (db - DB_FLOOR) / DB_SPAN));
            lastDebug = {rms, db, target, level};
            return target;
        } catch {
            return 0;
        }
    };

    return {
        setAnalyser(next, isPlaying) {
            analyser = next;
            const nextPlaying = isPlaying && !!next;
            if (nextPlaying) {
                playing = true;
                holding = true;
                silentSince = 0;
                tailUntil = 0;
            } else if (playing) {
                // 播放刚结束：不立即归零，保留 120ms 静音尾并继续占用嘴型通道。
                playing = false;
                const now = performance.now();
                silentSince = now;
                tailUntil = now + SILENT_MS;
            } else {
                playing = false;
            }
        },
        tick() {
            if (!mouth) return;
            // 未被语音占用：不写嘴型（避免把语义层/动态层设定的嘴型每帧覆盖成 0）
            if (!playing && !holding) return;
            const target = readLevel();
            const now = performance.now();
            // 起口快、收口也快：0.32 让 150 ms 归零，避免停顿处半张嘴
            level += (target - level) * (target > level ? 0.6 : 0.32);
            if (target > 0.01) silentSince = 0;
            else if (!silentSince) silentSince = now;
            if (!playing) {
                // 尾期：到点后强制收口（若缓动还没到 0），本帧写 0 后释放。
                if (now >= tailUntil) level = 0;
            } else if (target === 0 && silentSince && now - silentSince >= SILENT_MS) {
                level = 0;
            }
            if (level < 0.004) level = 0;
            mouth.set(level);
            // 停说后坚持占用满静音尾（即使嘴型早已是 0），到点写完最后一个 0 再释放。
            if (!playing && now >= tailUntil) holding = false;
        },
        level() {
            if (!mouth) return 0;
            try {
                return Math.max(Math.max(0, Math.min(1, mouth.read())), level);
            } catch {
                return level;
            }
        },
        raw() {
            return lastDebug;
        },
    };
}

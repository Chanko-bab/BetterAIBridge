/**
 * Live2D 语音嘴型：analyser → dBFS → 目标值 → 每帧缓动写入。
 *
 * 只负责"声音有多大、嘴该张多开"；怎么把值写进模型由 `session.ts` 的 `MouthWiring` 提供。
 * 播放结束不保留固定尾音；平波时叠加集中可调的可见张合。
 */

import type { MouthWiring } from "./session";

const DB_FLOOR = -46;
const DB_SPAN = 40;
/** 起口/收口缓动系数。 */
const ATTACK = 0.7;
const RELEASE = 0.5;
/** 平波检测窗口与门限；窗口内目标几乎不变就视为平波。 */
const FLAT_WINDOW_MS = 140;
const FLAT_EPS = 0.03;
/** 平波可见张合常量：频率 Hz、相对深度、静音基线。 */
const FLAT_FREQ_HZ = 6.5;
const FLAT_DEPTH = 0.28;
const FLAT_SILENCE_BASE = 0.1;
const FLAT_SILENCE_DEPTH = 0.18;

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
    let needZeroWrite = false;
    let lastDebug: MouthDebug = { rms: 0, db: -120, target: 0, level: 0 };
    let samples: Float32Array<ArrayBuffer> | null = null;
    const targets: { t: number; target: number }[] = [];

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
                lastDebug = { rms, db: -120, target: 0, level };
                return 0;
            }
            const db = 20 * Math.log10(rms);
            const target = Math.min(1, Math.max(0, (db - DB_FLOOR) / DB_SPAN));
            lastDebug = { rms, db, target, level };
            return target;
        } catch {
            return 0;
        }
    };

    return {
        setAnalyser(next, isPlaying) {
            const wasOccupied = playing || needZeroWrite || level > 0;
            analyser = next;
            playing = isPlaying && !!next;
            targets.length = 0;
            if (playing) {
                needZeroWrite = false;
                return;
            }
            if (wasOccupied) {
                level = 0;
                needZeroWrite = true;
            }
        },
        tick() {
            if (!mouth) return;
            if (!playing) {
                if (!needZeroWrite) return;
                level = 0;
                mouth.set(0);
                needZeroWrite = false;
                return;
            }
            const target = readLevel();
            const now = performance.now();
            targets.push({ t: now, target });
            while (targets.length > 1 && targets[0].t < now - FLAT_WINDOW_MS) targets.shift();
            let lo = target;
            let hi = target;
            for (const item of targets) {
                if (item.target < lo) lo = item.target;
                if (item.target > hi) hi = item.target;
            }
            const flat = hi - lo <= FLAT_EPS;
            const wave = 0.5 - 0.5 * Math.cos((now / 1000) * Math.PI * 2 * FLAT_FREQ_HZ);
            let desired = target;
            if (flat) {
                desired = target <= 0.02
                    ? FLAT_SILENCE_BASE + FLAT_SILENCE_DEPTH * wave
                    : target * (1 - FLAT_DEPTH + FLAT_DEPTH * wave);
            }
            level += (desired - level) * (desired > level ? ATTACK : RELEASE);
            if (level < 0.004) level = 0;
            lastDebug.level = level;
            mouth.set(level);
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

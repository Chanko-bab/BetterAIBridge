// #舞台 · #口型
/**
 * Live2D 语音嘴型：analyser + 文本口型时间轴 → 每帧缓动写入。
 *
 * 只负责"嘴该张多开"；怎么把值写进模型由 `session.ts` 的 `MouthWiring` 提供。
 * - 有有效文本 cue（`MouthCue`）时：波形只提供响度（target），文本时间轴决定何时张、何时合
 *   （gate），乘积再乘主增益；标点停顿、段末 tail、越界 closed 一律强制闭嘴，不叠加平波/静音基线。
 * - 无有效文本 cue（无 cue、文本为空/纯标点/纯动作标记、时长非法）时：走原有纯波形链路
 *   （含平波 6.5Hz 可见微振与静音基线），仅按三档校准增益分层缩放；播放结束不保留固定尾音。
 */

import type { MouthWiring } from "../stage/session";
import {
    buildMouthTimeline,
    sampleMouthTimeline,
    type MouthCue,
    type MouthTimeline,
} from "./mouth-timeline";
import { resolveMouthCalibration, type MouthCalibration } from "./mouth-calibration";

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
    /** 本帧 analyser RMS；停止/异常为 0 */
    rms: number;
    /** -120 表示静音/未读到 */
    db: number;
    /** 波形能量映射值 0..1，未经文本 gate 与任何增益 */
    target: number;
    /** 本帧写入（或缓动后）的最终嘴型值 */
    level: number;
    /** 本帧实际使用的链路 */
    mode: "text" | "wave";
    /** text：sample.gate（shape × envelope）；wave：0 */
    gate: number;
    /** 本帧缓动前的目标值（已含生效的增益/基线） */
    desired: number;
}

export interface Voice {
    /** cue 为文本口型时间轴；缺省/null 或无有效文本线索时回退纯波形。同一 cue id 重放保留相位。 */
    setAnalyser(analyser: AnalyserNode | null, playing: boolean, cue?: MouthCue | null): void;
    /** 每帧调用一次：读音量、采样时间轴/平波、缓动、写嘴型 */
    tick(): void;
    /** 对外读数：模型参数值与缓动值的较大者（参数可能被引擎重置） */
    level(): number;
    raw(): MouthDebug;
}

function emptyDebug(): MouthDebug {
    return { rms: 0, db: -120, target: 0, level: 0, mode: "wave", gate: 0, desired: 0 };
}

function clamp01(value: number): number {
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
}

interface EnergyReading {
    rms: number;
    db: number;
    target: number;
}

export function createVoice(mouth: MouthWiring | null, overrides?: Partial<MouthCalibration>): Voice {
    // 仅入口解析一次；三档增益分属不同链路，不混用。
    const cal = resolveMouthCalibration(overrides);

    let analyser: AnalyserNode | null = null;
    let playing = false;
    let level = 0;
    let needZeroWrite = false;
    let lastDebug: MouthDebug = emptyDebug();
    let samples: Float32Array<ArrayBuffer> | null = null;
    const targets: { t: number; target: number }[] = [];

    // 文本口型生命周期：activeCueId 相同 → 重放同一段，保留时间轴/起点/level；新 id 或停止 → 重置。
    let activeCueId: string | null = null;
    let timeline: MouthTimeline | null = null;
    let textStartedAt = 0;

    const readEnergy = (): EnergyReading => {
        if (!playing || !analyser) return { rms: 0, db: -120, target: 0 };
        try {
            if (!samples || samples.length !== analyser.fftSize) {
                samples = new Float32Array(analyser.fftSize);
            }
            analyser.getFloatTimeDomainData(samples);
            let sum = 0;
            for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
            const rms = Math.sqrt(sum / samples.length);
            if (rms < 1e-5) return { rms, db: -120, target: 0 };
            const db = 20 * Math.log10(rms);
            const target = Math.min(1, Math.max(0, (db - DB_FLOOR) / DB_SPAN));
            return { rms, db, target };
        } catch {
            return { rms: 0, db: -120, target: 0 };
        }
    };

    return {
        setAnalyser(next, isPlaying, cue = null) {
            const wasOccupied = playing || needZeroWrite || level > 0;
            analyser = next;
            playing = isPlaying && !!next;
            targets.length = 0;

            if (playing) {
                needZeroWrite = false;
                if (cue && cue.id !== activeCueId) {
                    // 新 cue：从闭合重新起口，按真实 duration 构建一次时间轴。
                    activeCueId = cue.id;
                    timeline = buildMouthTimeline(cue.text, cue.durationMs);
                    textStartedAt = performance.now();
                    level = 0;
                } else if (cue && cue.id === activeCueId) {
                    // 同一 cue 重放（舞台重挂/重连）：保留 timeline、textStartedAt、level，不跳口。
                } else {
                    // 无 cue：纯波形回退。
                    activeCueId = null;
                    timeline = null;
                }
                return;
            }

            // 非播放（含 isPlaying=true 但 analyser=null）：清活动 cue；若此前占用过，下一 tick 写 0。
            activeCueId = null;
            timeline = null;
            if (wasOccupied) {
                level = 0;
                needZeroWrite = true;
                lastDebug = emptyDebug();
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

            const energy = readEnergy();
            const now = performance.now();

            if (timeline) {
                // 文本模式：文字决定时序（gate），波形只提供响度（target）。
                const sample = sampleMouthTimeline(timeline, now - textStartedAt);
                let desired = 0;
                if (sample.phase === "open" && sample.gate > 0) {
                    desired = clamp01(energy.target * cal.mainGain * sample.gate);
                    level += (desired - level) * (desired > level ? ATTACK : RELEASE);
                    if (level < 0.004) level = 0;
                    if (level > 1) level = 1;
                } else {
                    // pause/tail/closed 或 gate=0：即使 analyser 仍有高能量也直接闭嘴，不做释放缓动。
                    desired = 0;
                    level = 0;
                }
                lastDebug = {
                    rms: energy.rms,
                    db: energy.db,
                    target: energy.target,
                    level,
                    mode: "text",
                    gate: sample.gate,
                    desired,
                };
                mouth.set(level);
                return;
            }

            // 波形回退：原算法 + 三档增益分层。
            const target = energy.target;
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
                if (target <= 0.02) {
                    // 静音基线：整条基线乘 silentGain，不乘 mainGain。
                    desired = (FLAT_SILENCE_BASE + FLAT_SILENCE_DEPTH * wave) * cal.silentGain;
                } else {
                    // 平波微振：相对深度乘 flatSpeechGain，主峰仍只乘 mainGain。
                    const depth = FLAT_DEPTH * cal.flatSpeechGain;
                    desired = target * cal.mainGain * (1 - depth + depth * wave);
                }
            } else {
                desired = target * cal.mainGain;
            }
            desired = clamp01(desired);
            level += (desired - level) * (desired > level ? ATTACK : RELEASE);
            if (level < 0.004) level = 0;
            if (level > 1) level = 1;
            lastDebug = {
                rms: energy.rms,
                db: energy.db,
                target,
                level,
                mode: "wave",
                gate: 0,
                desired,
            };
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

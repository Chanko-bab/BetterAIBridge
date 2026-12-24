// #身体 · #运行时
/**
 * 说话叠加层：把 speech 模板的 stay 曲线按真实音频包络调幅、调速，
 * 输出归一化增量和能量；不占用 activeForm，也不写 MouthLine。
 */
import { sampleCurve } from "../shared/curve";
import type { CompiledLibraryForm } from "../forms/form-library";
import type { MouthOwner } from "../shared/types";

export interface SpeechOverlay {
    compiled: CompiledLibraryForm;
    analyser: AnalyserNode | null;
    elapsedMs: number;
    energy: number;
    samples: Float32Array<ArrayBuffer> | null;
}

export const SPEECH_OVERLAY = {
    dbFloor: -46,
    dbSpan: 40,
    defaultEnergy: 0.45,
    baseAmplitude: 0.35,
    energyAmplitude: 0.65,
    // 说话身体线统一幅度系数：只乘一次（0.90~0.95，默认 0.92 = -8%）。
    // 不加 ±0.5 硬上限；嘴型线不在此层，不跟着缩。
    amplitudeScale: 0.92,
    baseSpeed: 0.65,
    energySpeed: 0.7,
    attackMs: 45,
    releaseMs: 160,
} as const;

/** 调试预览嘴型包络（无声模拟）：320ms 周期，开合 0.11..0.56。 */
export const SPEECH_PREVIEW = { periodMs: 320, minOpen: 0.11, maxOpen: 0.56 } as const;

function clamp01(value: number): number {
    return Math.max(0, Math.min(1, value));
}

/** 只读 overlay.elapsedMs 的纯函数预览嘴型开合；不依赖 analyser 或能量。 */
export function previewMouthLevel(overlay: SpeechOverlay): number {
    const period = SPEECH_PREVIEW.periodMs;
    const phase = (((overlay.elapsedMs % period) + period) % period) / period;
    const wave = 0.5 - 0.5 * Math.cos(2 * Math.PI * phase);
    return clamp01(SPEECH_PREVIEW.minOpen + (SPEECH_PREVIEW.maxOpen - SPEECH_PREVIEW.minOpen) * wave);
}

/**
 * 嘴型写入裁决：渲染层每帧只按 owner 决定嘴型写什么。
 * action 返回 null（不覆盖身体/动作写入）；suppressed 强制 0；tts/preview 取对应通道并夹到 0..1。
 */
export function resolveMouthWrite(owner: MouthOwner, voiceLevel: number, previewLevel: number | null): number | null {
    if (owner === "action") return null;
    if (owner === "suppressed") return 0;
    if (owner === "preview") return clamp01(previewLevel ?? 0);
    return clamp01(voiceLevel);
}

export function createSpeechOverlay(
    compiled: CompiledLibraryForm,
    analyser: AnalyserNode | null = null,
): SpeechOverlay {
    return {
        compiled,
        analyser,
        elapsedMs: 0,
        energy: analyser ? 0 : SPEECH_OVERLAY.defaultEnergy,
        samples: null,
    };
}

function readTarget(overlay: SpeechOverlay): number {
    const analyser = overlay.analyser;
    if (!analyser) return SPEECH_OVERLAY.defaultEnergy;
    try {
        if (!overlay.samples || overlay.samples.length !== analyser.fftSize) {
            overlay.samples = new Float32Array(analyser.fftSize);
        }
        analyser.getFloatTimeDomainData(overlay.samples);
        let sum = 0;
        for (let i = 0; i < overlay.samples.length; i += 1) sum += overlay.samples[i] * overlay.samples[i];
        const rms = Math.sqrt(sum / overlay.samples.length);
        if (rms < 1e-5) return 0;
        const db = 20 * Math.log10(rms);
        const target = (db - SPEECH_OVERLAY.dbFloor) / SPEECH_OVERLAY.dbSpan;
        return Math.max(0, Math.min(1, target));
    } catch {
        return 0;
    }
}

/** 推进包络与循环曲线时间；返回当前能量 0..1。 */
export function tickSpeechOverlay(overlay: SpeechOverlay, dtMs: number): number {
    const dt = Number.isFinite(dtMs) ? Math.max(0, dtMs) : 0;
    const target = readTarget(overlay);
    const tau = target > overlay.energy ? SPEECH_OVERLAY.attackMs : SPEECH_OVERLAY.releaseMs;
    const alpha = tau > 0 ? 1 - Math.exp(-dt / tau) : 1;
    overlay.energy += (target - overlay.energy) * alpha;
    const speed = SPEECH_OVERLAY.baseSpeed + SPEECH_OVERLAY.energySpeed * overlay.energy;
    overlay.elapsedMs += dt * speed;
    return overlay.energy;
}

/**
 * 说话身体叠加（头/视线/眼睑等 11 条提线）的淡入淡出时长：进入空闲说话 220ms 淡入，
 * 前景形启动 120ms 淡出；硬暂停（静态核对/低态/独显/换神过渡/无形）立即归零。嘴型不受此增益影响。
 */
export const SPEECH_BODY_FADE = { inMs: 220, outMs: 120 } as const;

/** 当前帧的说话叠加增量（归一化）；不含 MouthLine，由调用方负责叠加与限幅。 */
export function speechOverlayNorms(overlay: SpeechOverlay): Map<string, number> {
    const out = new Map<string, number>();
    const form = overlay.compiled.form;
    const path = form.stay?.path ?? form.enter.path ?? form.exit.path;
    if (!path) return out;
    const duration = Math.max(1, form.stay?.durationMs ?? form.durationMs ?? 1);
    const atMs = ((overlay.elapsedMs % duration) + duration) % duration;
    // 保留原公式结构与随能量变化，只在整条幅度上乘一次统一系数。
    const amplitude = (SPEECH_OVERLAY.baseAmplitude + SPEECH_OVERLAY.energyAmplitude * overlay.energy)
        * SPEECH_OVERLAY.amplitudeScale;
    for (const [key, curve] of Object.entries(path)) {
        if (key === "MouthLine" || key.startsWith("MouthLine.")) continue;
        const value = sampleCurve(curve, atMs) * amplitude;
        out.set(key, Math.max(-1, Math.min(1, value)));
    }
    return out;
}

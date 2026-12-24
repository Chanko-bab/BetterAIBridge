// #身体 · #动态形
/**
 * 职责：进入动态形时抽一次自然变体（幅度/速度/保持）；每个 stay 循环回到 0 后
 *       再抽一个目标点（距离 × 通道比例，方向范围来自数据的 cycleTargets）。
 * 边界：只在 mount / 循环边界抽，不逐帧；目标点不换母题方向、不越出范围，不制造失误；
 *       不共享 BodyRuntime.drawRng / DynamicsLayer 的随机流（由调用方注入专用源）。
 */
import type { CurveKeyframe } from "../shared/types";
import type {
    DynamicCycleSample,
    DynamicCycleTargetSpec,
    DynamicSample,
    DynamicVariationSpec,
    FormPath,
    FormSpec,
} from "../shared/types";

function unit(rng: () => number): number {
    const v = Number(rng());
    if (!Number.isFinite(v)) return 0.5;
    return Math.min(1, Math.max(0, v));
}

function sampleRange(range: [number, number] | undefined, rng: () => number, fallback: number): number {
    if (!range) return fallback;
    return range[0] + (range[1] - range[0]) * unit(rng);
}

/** 从当前档位给出的区间各抽一个值；没有任何区间时返回 undefined（不启用随机）。 */
export function sampleDynamicVariation(
    spec: DynamicVariationSpec | undefined,
    rng: () => number,
): DynamicSample | undefined {
    if (!spec) return undefined;
    if (!spec.amplitude && !spec.tempo && !spec.hold) return undefined;
    return {
        amplitude: sampleRange(spec.amplitude, rng, 1),
        tempo: sampleRange(spec.tempo, rng, 1),
        hold: sampleRange(spec.hold, rng, 1),
    };
}

function mapPath(path: FormPath | undefined, fn: (frame: CurveKeyframe) => CurveKeyframe): FormPath | undefined {
    if (!path) return path;
    const out: FormPath = {};
    for (const [key, curve] of Object.entries(path)) out[key] = curve.map(fn);
    return out;
}

function maxAbsPath(path: FormPath | undefined): number {
    let max = 0;
    for (const curve of Object.values(path ?? {})) {
        for (const frame of curve) {
            if (Number.isFinite(frame.value)) max = Math.max(max, Math.abs(frame.value));
        }
    }
    return max;
}

export const RAW_DYNAMIC_LIMIT = 0.35;

/**
 * 把一次采样应用到编译后的动态 FormSpec（返回新对象）。
 * - amplitude：全路径乘幅度；若原始峰值接近 0.35，自动缩小本次幅度，绝不越过上限；
 * - tempo：enter/stay/exit 的路径时间与相位时长一起按比例缩放；
 * - hold：只延长 stay 尾部（stay 首尾为 0），不压缩路径；hold<1 按 1 处理。
 * `sample` 返回值是实际生效的系数（amplitude 可能因限幅被调小）。
 */
export function applyDynamicSample(
    form: FormSpec,
    sample: DynamicSample | undefined,
): { form: FormSpec; sample: DynamicSample | undefined } {
    if (!sample) return { form, sample: undefined };
    const peak = Math.max(maxAbsPath(form.enter.path), maxAbsPath(form.stay?.path), maxAbsPath(form.exit.path));
    const amplitude = peak > 0 ? Math.min(Math.max(0.01, sample.amplitude), RAW_DYNAMIC_LIMIT / peak) : sample.amplitude;
    const tempo = Math.max(0.25, sample.tempo);
    const hold = Math.max(1, sample.hold);

    const scaleValue = (frame: CurveKeyframe): CurveKeyframe => ({ ...frame, value: frame.value * amplitude });
    const scaleTime = (frame: CurveKeyframe): CurveKeyframe => ({ ...frame, atMs: Math.round(frame.atMs * tempo) });
    const enterDuration = Math.round((form.enter.how.durationMs ?? 0) * tempo);
    const stayDuration = Math.round((form.stay?.durationMs ?? 0) * tempo);
    const exitDuration = Math.round((form.exit.how.durationMs ?? 0) * tempo);

    const next: FormSpec = {
        ...form,
        enter: {
            ...form.enter,
            how: {...form.enter.how, durationMs: enterDuration},
            path: mapPath(form.enter.path, (f) => scaleTime(scaleValue(f))),
        },
        stay: form.stay
            ? {
                ...form.stay,
                durationMs: Math.round(stayDuration * hold),
                path: mapPath(form.stay.path, (f) => scaleTime(scaleValue(f))),
            }
            : form.stay,
        exit: {
            ...form.exit,
            how: {...form.exit.how, durationMs: exitDuration},
            path: mapPath(form.exit.path, (f) => scaleTime(scaleValue(f))),
        },
    };
    return { form: next, sample: {...sample, amplitude, tempo, hold} };
}

/**
 * 给下一次循环抽一个目标点：距离 × 各通道的“方向比例”。
 * 没有配置任何区间时返回 undefined，表示该动态形仍走旧的固定轨迹。
 */
export function sampleDynamicCycle(
    spec: DynamicCycleTargetSpec | undefined,
    rng: () => number,
    index = 0,
): DynamicCycleSample | undefined {
    if (!spec || (!spec.distance && !spec.channels)) return undefined;
    const distance = sampleRange(spec.distance, rng, 1);
    const channels: Record<string, number> = {};
    for (const [key, range] of Object.entries(spec.channels ?? {})) {
        channels[key] = sampleRange(range, rng, 1) * distance;
    }
    return { index, distance, channels };
}

function maxAbsScaled(
    path: FormPath | undefined,
    scaleFor: (key: string) => number,
): number {
    let max = 0;
    for (const [key, curve] of Object.entries(path ?? {})) {
        const factor = scaleFor(key);
        for (const frame of curve) {
            if (Number.isFinite(frame.value)) max = Math.max(max, Math.abs(frame.value * factor));
        }
    }
    return max;
}

/**
 * 把一次目标点采样应用到 stay 路径（只缩放通道值，不改时长/相位/enter/exit）。
 * - channels 都是正倍率，只改变幅度/通道相对比例，不改变 raw 曲线的符号方向；
 * - 未在 channels 里的通道不缩放；没有 channels 时距离作用于全部通道；
 * - 目标点整体超过 RAW_DYNAMIC_LIMIT 时等比缩小并回写到 sample；
 * - start/end 仍为 0，所以每次返回后换点不会破坏 loop 接缝。
 */
export function applyDynamicCycleTargets(
    form: FormSpec,
    sample: DynamicCycleSample | undefined,
): { form: FormSpec; sample: DynamicCycleSample | undefined } {
    if (!sample || !form.stay?.path) return { form, sample };
    const hasChannels = Object.keys(sample.channels).length > 0;
    const rawFactor = (key: string): number => (hasChannels ? (sample.channels[key] ?? 1) : sample.distance);
    const peak = maxAbsScaled(form.stay.path, rawFactor);
    const capScale = peak > RAW_DYNAMIC_LIMIT ? RAW_DYNAMIC_LIMIT / peak : 1;
    const channels: Record<string, number> = {};
    if (hasChannels) {
        for (const [key, value] of Object.entries(sample.channels)) channels[key] = value * capScale;
    }
    const path: FormPath = {};
    for (const [key, curve] of Object.entries(form.stay.path)) {
        const factor = rawFactor(key) * capScale;
        path[key] = curve.map((frame) => {
            const value = frame.value * factor;
            return { ...frame, value: value === 0 ? 0 : value };
        });
    }
    const next: FormSpec = {
        ...form,
        stay: { ...form.stay, path },
    };
    return {
        form: next,
        sample: {
            ...sample,
            distance: sample.distance * capScale,
            channels,
        },
    };
}

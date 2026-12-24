// #舞台 · #细节开关
/**
 * 模型细节开关层。
 *
 * 只负责把一个“语义选项”（如黑脸=on / 长短裙=on）翻译成模型参数绝对写值：
 * - 在 advance() 末尾调用 apply()，写入后加入 paramMask / frameWrites；
 * - 由现有 beforeModelUpdate 的 reapply() 再写一次，跨过 physics/pose；
 * - 非默认项受管期间每帧写；回到默认只补写一帧默认值，然后停止接管。
 *
 * 不解析 cdi3、不认模型名、不落盘；目录与状态由 Go 侧的 Live2DDetails/SetLive2DSwitch 提供。
 */
import type { DetailState, DetailSwitchOption, DetailSwitchSpec } from "./types";

export interface DetailLayerDeps {
    paramIndex(id: string): number;
    paramInfo(id: string): {min: number; max: number; def: number} | null;
    mask: Set<number>;
    write(idx: number, value: number): void;
}

export interface DetailLayer {
    setSpecs(specs: DetailSwitchSpec[], state?: DetailState): void;
    setState(state: DetailState): void;
    apply(): void;
    debugState(): {
        state: DetailState;
        active: Array<{id: string; option: string; label: string; params: Record<string, number>; conflicts: string[]}>;
        conflicts: Record<string, string[]>;
    };
}

const numeric = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : NaN);

function optionOf(sw: DetailSwitchSpec, optionID: string): DetailSwitchOption | null {
    return sw.options.find((o) => o.id === optionID) ?? null;
}

function defaultOptionOf(sw: DetailSwitchSpec): DetailSwitchOption | null {
    return optionOf(sw, sw.defaultState) ?? sw.options[0] ?? null;
}

function normalizeState(specs: DetailSwitchSpec[], incoming: DetailState | undefined): DetailState {
    const src: DetailState = incoming ?? {};
    const out: DetailState = {};
    for (const sw of specs) {
        const wanted = typeof src[sw.id] === "string" ? src[sw.id] : "";
        out[sw.id] = optionOf(sw, wanted) ? wanted : sw.defaultState;
    }
    return out;
}

export function createDetailLayer(deps: DetailLayerDeps): DetailLayer {
    let specs: DetailSwitchSpec[] = [];
    let state: DetailState = {};
    /** 上一帧每项使用的选项；只在回默认时用来补写一次默认值。 */
    const last = new Map<string, string>();
    const conflicts: Record<string, string[]> = {};

    const setSpecs = (next: DetailSwitchSpec[], incoming?: DetailState): void => {
        specs = (next ?? []).filter((s) => s && typeof s.id === "string" && Array.isArray(s.options));
        state = normalizeState(specs, incoming);
        last.clear();
        for (const key of Object.keys(conflicts)) delete conflicts[key];
    };

    const setState = (incoming: DetailState): void => {
        state = normalizeState(specs, incoming);
    };

    const writeOption = (sw: DetailSwitchSpec, opt: DetailSwitchOption): void => {
        const notes: string[] = [];
        for (const [param, rawValue] of Object.entries(opt.params ?? {})) {
            const value = numeric(rawValue);
            if (!Number.isFinite(value)) {
                notes.push(`${param}:invalid`);
                continue;
            }
            const idx = deps.paramIndex(param);
            if (idx < 0) {
                notes.push(`${param}:missing`);
                continue;
            }
            if (deps.mask.has(idx)) {
                notes.push(`${param}:occupied`);
                continue;
            }
            const info = deps.paramInfo(param);
            const clamped = info ? Math.min(info.max, Math.max(info.min, value)) : value;
            deps.write(idx, clamped);
        }
        if (notes.length) conflicts[sw.id] = notes;
    };

    /**
     * 回默认不是“写 0”：必须以引擎的真实默认值为准（如大肥鱼 Clothes1/Clothes5 默认 1）。
     * 取该开关所有选项涉及参数的并集，逐项写 paramInfo.def；读不到定义才退回目录里的 0 值。
     */
    const writeDefault = (sw: DetailSwitchSpec): void => {
        const notes: string[] = [];
        const ids = new Set<string>();
        for (const opt of sw.options) for (const id of Object.keys(opt.params ?? {})) ids.add(id);
        const fallback = defaultOptionOf(sw)?.params ?? {};
        for (const param of ids) {
            const idx = deps.paramIndex(param);
            if (idx < 0) {
                notes.push(`${param}:missing`);
                continue;
            }
            if (deps.mask.has(idx)) {
                notes.push(`${param}:occupied`);
                continue;
            }
            const info = deps.paramInfo(param);
            const rawValue = info ? info.def : numeric(fallback[param] ?? 0);
            if (!Number.isFinite(rawValue)) {
                notes.push(`${param}:invalid`);
                continue;
            }
            const clamped = info ? Math.min(info.max, Math.max(info.min, rawValue)) : rawValue;
            deps.write(idx, clamped);
        }
        if (notes.length) conflicts[sw.id] = notes;
    };

    const apply = (): void => {
        for (const key of Object.keys(conflicts)) delete conflicts[key];
        for (const sw of specs) {
            const desired = optionOf(sw, state[sw.id] ?? "") ? state[sw.id] : sw.defaultState;
            const previous = last.get(sw.id) ?? sw.defaultState;
            const desiredOption = optionOf(sw, desired) ?? defaultOptionOf(sw);
            if (!desiredOption) {
                last.set(sw.id, desired);
                conflicts[sw.id] = ["no_option"];
                continue;
            }
            if (desired === sw.defaultState) {
                // 回默认：只补写一帧引擎真实默认值，之后不再接管（避免把模型参数永久锁在默认）。
                if (previous !== sw.defaultState) {
                    writeDefault(sw);
                }
            } else {
                writeOption(sw, desiredOption);
            }
            last.set(sw.id, desired);
        }
    };

    const debugState = () => {
        const active: Array<{id: string; option: string; label: string; params: Record<string, number>; conflicts: string[]}> = [];
        for (const sw of specs) {
            const optID = state[sw.id] ?? sw.defaultState;
            if (optID === sw.defaultState) continue;
            const opt = optionOf(sw, optID);
            if (!opt) continue;
            active.push({
                id: sw.id,
                option: optID,
                label: opt.label,
                params: {...(opt.params ?? {})},
                conflicts: [...(conflicts[sw.id] ?? [])],
            });
        }
        return {state: {...state}, active, conflicts: Object.fromEntries(Object.entries(conflicts).map(([k, v]) => [k, [...v]]))};
    };

    return {setSpecs, setState, apply, debugState};
}

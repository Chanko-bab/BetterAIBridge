// #舞台 · #舞台
/**
 * 模型全参数快照的读写（镜像用）。
 *
 * 主立绘页在每帧 update 之后读最终参数（含动态层/物理/表情/嘴型），独立窗在
 * beforeModelUpdate 里把同一组参数原样写回去。两边都是同一模型，因此按下标一一对应。
 */
export interface CoreParamsLike {
    getParameterCount(): number;
    getParameterValueByIndex?(index: number): number;
    getParameterValueById?(id: unknown): number;
    getParameterId?(index: number): unknown;
    setParameterValueByIndex?(index: number, value: number): void;
    setParameterValueById?(id: unknown, value: number): void;
}

/** 读全部参数（按核心层下标）；读不到/非有限数时用 0 占位，绝不抛给帧管线。 */
export function readCoreParams(core: CoreParamsLike | null | undefined): number[] {
    if (!core) return [];
    let count = 0;
    try {
        count = Math.max(0, Math.trunc(Number(core.getParameterCount()) || 0));
    } catch {
        return [];
    }
    const out: number[] = [];
    for (let i = 0; i < count; i += 1) {
        let value = Number.NaN;
        try {
            if (typeof core.getParameterValueByIndex === "function") {
                value = core.getParameterValueByIndex(i);
            } else if (typeof core.getParameterValueById === "function" && typeof core.getParameterId === "function") {
                value = core.getParameterValueById(core.getParameterId(i));
            }
        } catch {
            value = Number.NaN;
        }
        out.push(Number.isFinite(value) ? value : 0);
    }
    return out;
}

/** 把镜像帧写回模型参数；数量对不上（模型不一致/还没就绪）就整帧忽略。 */
export function writeCoreParams(core: CoreParamsLike | null | undefined, values: readonly number[] | null | undefined): boolean {
    if (!core || !values) return false;
    let count = 0;
    try {
        count = Math.max(0, Math.trunc(Number(core.getParameterCount()) || 0));
    } catch {
        return false;
    }
    if (count === 0 || values.length !== count) return false;
    for (let i = 0; i < count; i += 1) {
        const value = Number(values[i]);
        if (!Number.isFinite(value)) continue;
        try {
            if (typeof core.setParameterValueByIndex === "function") {
                core.setParameterValueByIndex(i, value);
            } else if (typeof core.setParameterValueById === "function" && typeof core.getParameterId === "function") {
                core.setParameterValueById(core.getParameterId(i), value);
            } else {
                return false;
            }
        } catch {
            return false;
        }
    }
    return true;
}

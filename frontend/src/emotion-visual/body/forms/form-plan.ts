// #身体 · #神形
import { clamp, sampleCurve } from "../shared/curve";
import type { ManagedDof } from "../runtime/managed";
import type { FormBasis, FormEndpoint, FormKind, FormLayer, FormMotionStyle, FormPath, FormPhase, FormSpec, SpiritSpec, TransitionSpec } from "../shared/types";

export function isFormEndpoint(v: unknown): v is FormEndpoint {
    if (typeof v !== "object" || v === null) return false;
    const rec = v as Record<string, unknown>;
    if (rec.kind === "formless") return true;
    return rec.kind === "spirit" && typeof rec.id === "string" && rec.id.trim() !== "";
}

/** 三段格式：任一段带端点对象/stay，即走新状态机；旧格式继续走兼容路径。 */
export function isThreePhaseForm(form: FormSpec): boolean {
    return isFormEndpoint(form.enter?.from) || isFormEndpoint(form.exit?.to) || form.stay !== undefined;
}

export function formKind(form: FormSpec): FormKind {
    return form.kind ?? "action";
}

export function formLayer(form: FormSpec): FormLayer {
    return form.layer ?? (formKind(form) === "dynamic" ? "base" : "overlay");
}

export function isDynamicForm(form: FormSpec): boolean {
    return formKind(form) === "dynamic";
}

/** 当前神挂载的默认动态形；没有标记 default 时退回该神第一个动态形。 */
export function findDefaultDynamicForm(spirit: SpiritSpec | undefined, forms: Map<string, FormSpec>): FormSpec | null {
    if (!spirit?.forms) return null;
    let first: FormSpec | null = null;
    for (const id of spirit.forms) {
        const form = forms.get(id);
        if (!form || !isDynamicForm(form) || formFromSpiritId(form) !== spirit.id) continue;
        if (form.default === true) return form;
        first ??= form;
    }
    return first;
}

export function formFromEndpoint(form: FormSpec): FormEndpoint | null {
    if (isFormEndpoint(form.enter?.from)) return form.enter.from;
    if (typeof form.enter?.fromSpirit === "string" && form.enter.fromSpirit !== "") {
        return { kind: "spirit", id: form.enter.fromSpirit };
    }
    return null;
}

export function formToEndpoint(form: FormSpec): FormEndpoint | null {
    if (isFormEndpoint(form.exit?.to)) return form.exit.to;
    if (typeof form.exit?.toSpirit === "string" && form.exit.toSpirit !== "") {
        return { kind: "spirit", id: form.exit.toSpirit };
    }
    return null;
}

export function formFromSpiritId(form: FormSpec): string | null {
    const endpoint = formFromEndpoint(form);
    return endpoint?.kind === "spirit" ? endpoint.id : null;
}

export function formToSpiritId(form: FormSpec): string | null {
    const endpoint = formToEndpoint(form);
    return endpoint?.kind === "spirit" ? endpoint.id : null;
}

export function formBasis(form: FormSpec): FormBasis {
    return form.basis ?? (form.mode === "absolute" ? "transition" : "delta");
}

export function motionPathScale(style: FormMotionStyle | undefined, key: string): number {
    if (!style?.pathScale) return 1;
    if (key.startsWith("HeadLine.")) return style.pathScale.head ?? 1;
    if (key.startsWith("CaptureLine.")) return style.pathScale.capture ?? 1;
    if (key.startsWith("BodyLine.")) return style.pathScale.body ?? 1;
    return 1;
}

/** 形在各段可能接管的全部 DOF，用于退出时从当前值连续混合。 */
export function formCurveKeys(form: FormSpec): string[] {
    const keys = new Set<string>();
    for (const path of [form.enter.path, form.stay?.path, form.exit.path, form.curves]) {
        for (const key of Object.keys(path ?? {})) keys.add(key);
    }
    return [...keys];
}

/**
 * 形相位首帧锚定：路径自身位移保留，只把相位开始时实际显示值与路径首帧值的差
 * 随进度平滑收掉。只处理三张表共有的受管 key。
 */
export function anchorPhaseNorms(
    target: Map<string, number>,
    startDisplayed: Map<string, number>,
    pathStart: Map<string, number>,
    progress: number,
): void {
    const t = clamp(progress, 0, 1);
    const remain = 1 - t * t * (3 - 2 * t);
    for (const [key, to] of target) {
        const from = startDisplayed.get(key);
        const pathBase = pathStart.get(key);
        if (from === undefined || pathBase === undefined) continue;
        target.set(key, clamp(to + (from - pathBase) * remain, -1, 1));
    }
}

export function pathDurationMs(path: FormPath | undefined): number {
    let max = 0;
    for (const curve of Object.values(path ?? {})) {
        for (const keyframe of curve) {
            if (Number.isFinite(keyframe.atMs)) max = Math.max(max, keyframe.atMs);
        }
    }
    return max;
}

/** 把整条路径的关键帧时间缩放到实际相位时长；数值与相对形状不变。 */
export function retimePath(path: FormPath | undefined, durationMs: number): FormPath | undefined {
    if (!path) return undefined;
    const from = pathDurationMs(path);
    if (from <= 0 || durationMs <= 0) {
        return Object.fromEntries(Object.entries(path).map(([key, curve]) => [key, curve.map((k) => ({ ...k }))]));
    }
    const scale = durationMs / from;
    return Object.fromEntries(
        Object.entries(path).map(([key, curve]) => [
            key,
            curve.map((k) => ({ ...k, atMs: Math.round(k.atMs * scale) })),
        ]),
    );
}

export function transitionDurationMs(how: TransitionSpec, path?: FormPath): number {
    if (how.type === "cut") return 0;
    if (how.durationMs !== undefined) return Math.max(0, how.durationMs);
    const fromPath = pathDurationMs(path);
    return fromPath > 0 ? fromPath : 300;
}

export function enterDurationMs(form: FormSpec): number {
    return transitionDurationMs(form.enter.how, form.enter.path);
}

export function stayDurationMs(form: FormSpec): number {
    if (form.stay?.durationMs !== undefined) return Math.max(0, form.stay.durationMs);
    return pathDurationMs(form.stay?.path);
}

export function exitDurationMs(form: FormSpec): number {
    return transitionDurationMs(form.exit.how, form.exit.path);
}

export function phaseDurationMs(form: FormSpec, phase: FormPhase): number {
    if (phase === "enter") return enterDurationMs(form);
    if (phase === "stay") return stayDurationMs(form);
    return exitDurationMs(form);
}

export function buildRestNorms(managed: ManagedDof[]): Map<string, number> {
    const norms = new Map<string, number>();
    for (const item of managed) norms.set(item.key, item.restNorm);
    return norms;
}

export function applyFormPath(
    norms: Map<string, number>,
    managed: ManagedDof[],
    path: FormPath | undefined,
    mode: "offset" | "absolute" | undefined,
    scale: number,
    elapsedMs: number,
    keyScale?: (key: string) => number,
    scaleForKey?: (key: string) => number,
    valueModes?: Record<string, "absolute" | "offset">,
): void {
    if (!path) return;
    for (const [key, curve] of Object.entries(path)) {
        if (!managed.some((item) => item.key === key)) continue;
        const value = sampleCurve(curve, elapsedMs);
        if (valueModes?.[key] === "absolute") {
            // 逐提线绝对口径（动作嘴型）：数据值本身即目标开合量，不叠基线、不乘缩放/增益。
            // 旧 form.mode="absolute" 仍走下方按 scale/keyScale 缩放后覆盖的语义。
            norms.set(key, clamp(value, -1, 1));
            continue;
        }
        const valueScale = scaleForKey ? scaleForKey(key) : scale;
        const scaledValue = value * valueScale * (keyScale?.(key) ?? 1);
        if (mode === "absolute") norms.set(key, clamp(scaledValue, -1, 1));
        else norms.set(key, clamp((norms.get(key) ?? 0) + scaledValue, -1, 1));
    }
}

export function copyNorms(norms: Map<string, number> | null | undefined): Map<string, number> | null {
    return norms ? new Map(norms) : null;
}

// #身体 · #神形
/**
 * 三层形库（form-library.json）编译：模板 × 神的倾向 × 档位修饰。
 * 边界：只产出三段 FormSpec / 允许列表，不写参数、不碰运行时状态。
 */
import rawLibrary from "../../../../../tether/form-library.json";
import type { ProfileName } from "../../tether/dynamics";
import { sampleCurve } from "../shared/curve";
import { retimePath } from "./form-plan";
import type { CurveKeyframe, DynamicCycleTargetSpec, DynamicVariationSpec, FormMotionStyle, FormPath, FormPhase, FormSpec, TransitionSpec } from "../shared/types";

export { pathDurationMs, retimePath } from "./form-plan";

type Rec = Record<string, unknown>;
export interface FormlessCurve {
    kind: "smoothstep" | "sine" | "piecewise";
    amplitude?: number;
    points?: Array<[number, number]>;
}
export interface FormlessCurves {
    head: FormlessCurve;
    eyeNear: FormlessCurve;
    captureNear: FormlessCurve;
    captureFar: FormlessCurve;
    eyeFarBlink: FormlessCurve;
}
export const DEFAULT_FORMLESS_CURVES: FormlessCurves = {
    head: { kind: "smoothstep" },
    eyeNear: { kind: "smoothstep" },
    captureNear: { kind: "sine", amplitude: 0.12 },
    captureFar: { kind: "piecewise", points: [[0, 0], [0.25, 1], [0.45, 0.8], [0.8, 0.8], [1, 0]] },
    eyeFarBlink: { kind: "sine" },
};
interface RawCurve {
    phases?: Partial<Record<FormPhase, { durationMs?: number; keyframes?: CurveKeyframe[] }>>;
}
interface RawTemplate {
    id: string;
    kind?: string;
    label?: string;
    visualSpirit?: string;
    category?: string;
    summary?: string;
    durationMs?: number;
    availability?: { status?: string; implementableOnCurrentModel?: boolean };
    phases?: Partial<Record<FormPhase, { durationMs?: number }>>;
    lines?: Record<string, RawCurve>;
    capture?: Record<string, RawCurve>;
    mechanism?: { nearEyeMs?: number } & Rec;
    curves?: Partial<FormlessCurves>;
}
/** 新册动作：与旧 RawTemplate 同构，额外声明可见档位；三档全有=通用，单档=专属。 */
interface RawActionForm extends RawTemplate {
    profiles: ProfileName[];
}
interface RawDynamicCurves {
    id?: string;
    label?: string;
    mode?: "offset" | "absolute";
    basis?: "delta" | "transition";
    default?: boolean;
    motion?: FormMotionStyle;
    cycleTargets?: DynamicCycleTargetSpec;
    enter?: { from?: FormSpec["enter"]["from"]; how?: TransitionSpec; path?: FormPath };
    stay?: { durationMs?: number; loop?: boolean; path?: FormPath };
    exit?: { to?: FormSpec["exit"]["to"]; how?: TransitionSpec; path?: FormPath };
}
interface RawDynamicTemplate {
    id: string;
    label?: string;
    visualSpirit?: string;
    sourceFormId?: string;
    mode?: "offset" | "absolute";
    basis?: "delta" | "transition";
    motion?: FormMotionStyle;
    phases?: Partial<Record<FormPhase, { durationMs?: number }>>;
    legacyCurves?: RawDynamicCurves;
}
interface Modifier {
    allowed?: boolean;
    reason?: string;
    visualSpirit?: string;
    lineGains?: Record<string, number>;
    captureGains?: Record<string, number>;
    phaseTimeScales?: Partial<Record<FormPhase, number>>;
    captureLayers?: Record<string, RawCaptureLayerSet>;
    variation?: DynamicVariationSpec;
    /** 仅新增动作使用：是否进入 BodyRuntime 的空闲自动动作池；缺省 false，旧 78 视为 true。 */
    auto?: boolean;
}
interface RawCaptureLayer {
    order?: number;
    id?: string;
    kind?: string;
    role?: string;
    amplitudeNormalized?: number;
    meanNormalized?: number;
    swingNormalized?: number;
    cyclesInStay?: number;
    power?: number;
    phaseRad?: number;
    points?: number[];
    direction?: string;
}
interface RawCaptureLayerSet {
    layers?: RawCaptureLayer[];
}
/** 说话形 overlay 的循环策略（2026-12-25 三档说话形，见 docs/plans/2026-12-25-三档说话形设计.md）。 */
interface RawSpeechLoop {
    /** stay = 直接循环源 stay（源 stay 首尾闭合）；gesture = 完整 enter→stay→exit + 基线 hold 循环。 */
    mode?: "stay" | "gesture";
    cycleMs?: number;
    holdMs?: number;
    sourceMs?: number;
    minCycleMs?: number;
}
/** 三档 × 各神完整 speaking 曲线：与 templates.speech 同构，另带 loop 策略。 */
interface RawSpeechCurve extends RawTemplate {
    source?: { profile?: string; spirit?: string; record?: string };
    loop?: RawSpeechLoop;
}
interface Requirement {
    allowed?: boolean;
    reason?: string;
    visualSpirit?: string;
    lineGains?: Record<string, number>;
    captureGains?: Record<string, number>;
    phaseTimeScales?: Partial<Record<FormPhase, number>>;
    speech?: Modifier & {
        /** 13 神 × 3 档完整 speaking 曲线；命中时不再叠旧的 speech gains/timeScales。 */
        profileCurves?: Partial<Record<ProfileName, RawSpeechCurve>>;
    };
    actions?: Record<string, Modifier>;
    dynamic?: Modifier & {
        legacyFormId?: string;
        curveOverride?: RawDynamicCurves;
        profileCurves?: Partial<Record<ProfileName, RawDynamicCurves>>;
    };
    formless?: Modifier;
}
interface ProfileModifier {
    visualSpirit?: string;
    dynamic?: Modifier;
    formless?: Modifier & {
        blinkDurationScale?: number;
        verticalCaptureScale?: number;
        verticalTimeScale?: number;
    };
    bySpirit?: Record<string, { dynamic?: Modifier; formless?: Modifier; speech?: Modifier; actions?: Record<string, Modifier> }>;
}
interface FormLibraryRaw {
    templates: {
        dynamic?: RawDynamicTemplate;
        formless?: RawTemplate;
        speech?: RawTemplate;
        actions?: Record<string, RawTemplate>;
        actionForms?: Record<string, RawActionForm>;
    };
    /** 新增动作的稀疏显式允许：profile → spirit → actionId → modifier。缺失即拒绝。 */
    actionPolicies?: Partial<Record<ProfileName, Record<string, Record<string, Modifier>>>>;
    spiritRequirements?: Record<string, Requirement>;
    profileModifiers?: Record<string, ProfileModifier>;
    legacyFormAliases?: {
        actions?: Record<string, string>;
        dynamic?: Record<string, string>;
    };
}

const library = rawLibrary as unknown as FormLibraryRaw;
export const FORM_LIBRARY_SCHEMA_VERSION = (rawLibrary as unknown as Rec).schemaVersion as string;

export type LibraryFormKind = "action" | "speech";
export interface LibraryActionInfo {
    id: string;
    label: string;
    category: string;
    summary: string;
    allowed: boolean;
    reason: string;
    durationMs: number;
    /** 当前模型/提线是否可执行；旧 78 的 unavailable 为 false；新册均为 true。 */
    executable: boolean;
    /** 是否允许进入空闲自动机；旧 78 为 true，新册由 actionPolicies.auto 决定（默认 false）。 */
    auto: boolean;
    /** 来源：旧 78 共用基座 or 新册（通用/档位专属）。 */
    source: "legacy" | "new";
}
export interface CompiledLibraryForm {
    form: FormSpec;
    templateId: string;
    kind: LibraryFormKind;
    label: string;
    category: string;
    visualSpirit: string | null;
    /** 逐提线口径覆盖（动作嘴型 absolute 等）；未声明即沿用 form.mode。 */
    valueModes?: Record<string, "absolute" | "offset">;
    /** profile 专属说话曲线命中时的 overlay 循环策略；缺省为旧全局 speech 兜底。 */
    speechLoop?: SpeechLoopInfo;
}
export interface SpeechLoopInfo {
    mode: "stay" | "gesture";
    /** SpeechOverlay 的循环周期（stay=源 stay 时长；gesture=完整一次说话形 + 基线 hold）。 */
    cycleMs: number;
    /** gesture 循环尾部在基线 0 停留的毫秒数；stay 循环为 0。 */
    holdMs: number;
    /** 源 speaking 记录 enter+stay+exit 的总时长。 */
    sourceMs: number;
}
export interface CompiledLibraryDynamic {
    form: FormSpec;
    templateId: string;
    kind: "dynamic";
    label: string;
    category: string;
    sourceFormId: string;
    visualSpirit: string | null;
    /** 进入该动态形时可选的自然变体范围；缺省不抽样。 */
    variation?: DynamicVariationSpec;
}
export interface LibraryPolicyOptions {
    /** 调试入口可放开神的动作策略；模板缺失/档位不存在仍会拒绝。 */
    ignorePolicy?: boolean;
}

/** 形库 visualSpirit 优先级：档位修饰 > 神要求 > 模板；只接受当前库内存在的情绪神 id。 */
export function resolveLibraryVisualSpirit(src: {
    template?: string | null;
    requirement?: string | null;
    modifier?: string | null;
    validSpirits: ReadonlySet<string>;
}): string | null {
    for (const value of [src.modifier, src.requirement, src.template]) {
        if (typeof value === "string" && src.validSpirits.has(value)) return value;
    }
    return null;
}

function configuredValidSpirits(): Set<string> {
    return new Set(Object.keys(library.spiritRequirements ?? {}));
}

function modifierVisualSpirit(mods: Modifier[]): string | null {
    let out: string | null = null;
    for (const mod of mods) {
        if (typeof mod.visualSpirit === "string" && mod.visualSpirit.length > 0) out = mod.visualSpirit;
    }
    return out;
}

const PHASES: FormPhase[] = ["enter", "stay", "exit"];

function num(v: unknown): number | undefined {
    return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function mergeGains(a?: Record<string, number>, b?: Record<string, number>): Record<string, number> {
    const out: Record<string, number> = { ...(a ?? {}) };
    for (const [key, value] of Object.entries(b ?? {})) {
        if (typeof value !== "number" || !Number.isFinite(value)) continue;
        out[key] = (out[key] ?? 1) * value;
    }
    return out;
}

function mergeTimes(parts: Array<Partial<Record<FormPhase, number>> | undefined>): Record<FormPhase, number> {
    const out: Record<FormPhase, number> = { enter: 1, stay: 1, exit: 1 };
    for (const part of parts) {
        if (!part) continue;
        for (const phase of PHASES) {
            const v = num(part[phase]);
            if (v !== undefined) out[phase] *= v;
        }
    }
    return out;
}

function templateFor(kind: LibraryFormKind, templateId: string): RawTemplate | undefined {
    return kind === "speech" ? library.templates.speech : library.templates.actions?.[templateId];
}

function modifiersFor(kind: LibraryFormKind, templateId: string, spiritId: string | null, profile: ProfileName): Modifier[] {
    if (!spiritId) return [];
    const req = library.spiritRequirements?.[spiritId];
    const prof = library.profileModifiers?.[profile]?.bySpirit?.[spiritId];
    const list: Modifier[] = [];
    if (kind === "speech") {
        if (req?.speech) list.push(req.speech);
        if (prof?.speech) list.push(prof.speech);
    } else {
        const reqAction = req?.actions?.[templateId];
        const profAction = prof?.actions?.[templateId];
        if (reqAction) list.push(reqAction);
        if (profAction) list.push(profAction);
    }
    return list;
}

function policyFor(kind: LibraryFormKind, templateId: string, spiritId: string | null, profile: ProfileName): { allowed: boolean; reason: string } {
    const reasons: string[] = [];
    for (const mod of modifiersFor(kind, templateId, spiritId, profile)) {
        if (mod.allowed === false) reasons.push(mod.reason || "当前倾向不允许");
    }
    return { allowed: reasons.length === 0, reason: reasons.join("；") };
}

function newActionTemplateFor(profile: ProfileName, templateId: string): RawActionForm | undefined {
    const form = library.templates.actionForms?.[templateId];
    return form && Array.isArray(form.profiles) && form.profiles.includes(profile) ? form : undefined;
}

/** 新册动作没有“缺记录默认允许”：必须显式 allowed:true；无神/低态一律拒绝。 */
function newActionModifierFor(profile: ProfileName, spiritId: string | null, templateId: string): Modifier | undefined {
    if (!spiritId) return undefined;
    const mod = library.actionPolicies?.[profile]?.[spiritId]?.[templateId];
    return mod && mod.allowed === true ? mod : undefined;
}

/** 当前模型上是否真的能演；旧 78 的 14 个 unavailable 不再是可执行候选。 */
function actionExecutable(template: RawTemplate): boolean {
    const availability = template.availability;
    if (!availability) return true;
    return availability.status !== "unavailable" && availability.implementableOnCurrentModel !== false;
}

function collectCaptureLayers(mods: Modifier[]): Record<string, RawCaptureLayer[]> {
    const out: Record<string, RawCaptureLayer[]> = {};
    for (const mod of mods) {
        for (const [channel, set] of Object.entries(mod.captureLayers ?? {})) {
            if (Array.isArray(set?.layers) && set.layers.length > 0) out[channel] = set.layers;
        }
    }
    return out;
}

function layerPatternValue(points: number[], u: number): number {
    if (points.length === 0) return 0;
    if (points.length === 1) return points[0];
    const x = Math.min(1, Math.max(0, u)) * (points.length - 1);
    const i = Math.min(points.length - 2, Math.floor(x));
    const f = x - i;
    return points[i] + (points[i + 1] - points[i]) * f;
}

/** 单层在某一相位进度 u(0..1) 的归一化位移；进入尾/退出头与驻段首尾连续。 */
function layerValue(layer: RawCaptureLayer, phase: FormPhase, u: number): number {
    const kind = layer.kind;
    if (kind === "baseline" && layer.role === "inventory_main_curve") return 0;
    const amp = num(layer.amplitudeNormalized)
        ?? num(layer.meanNormalized)
        ?? num(layer.swingNormalized)
        ?? 0;
    if (amp === 0) return 0;
    const window = phase === "enter" ? u : phase === "exit" ? 1 - u : 1;
    if (kind === "baseline") return amp * window;
    if (kind === "wave") {
        const cycles = num(layer.cyclesInStay) ?? 1;
        const ph = num(layer.phaseRad) ?? 0;
        return amp * Math.sin(2 * Math.PI * cycles * u + ph) * window;
    }
    if (kind === "bumps") {
        const cycles = Math.max(0.01, num(layer.cyclesInStay) ?? 1);
        const power = Math.max(0.01, num(layer.power) ?? 2);
        const sign = layer.direction?.includes("负") ? -1 : 1;
        return sign * amp * Math.pow(Math.abs(Math.sin(Math.PI * cycles * u)), power);
    }
    if (kind === "pattern") {
        const points = Array.isArray(layer.points) ? layer.points : [];
        return amp * layerPatternValue(points, u) * window;
    }
    return 0;
}

function layerTotal(layers: RawCaptureLayer[], phase: FormPhase, u: number): number {
    let total = 0;
    for (const layer of layers) total += layerValue(layer, phase, u);
    return total;
}

function layerPhaseDuration(template: RawTemplate, channel: string, phase: FormPhase, fallbackMs: number): number {
    const frames = template.capture?.[channel]?.phases?.[phase]?.keyframes;
    const lastAt = Array.isArray(frames) && frames.length > 0 ? num(frames[frames.length - 1].atMs) : undefined;
    if (lastAt !== undefined && lastAt > 0) return lastAt;
    const phaseMs = num(template.phases?.[phase]?.durationMs);
    if (phaseMs !== undefined && phaseMs > 0) return phaseMs;
    const duration = num(template.durationMs);
    if (duration !== undefined && duration > 0) return Math.max(1, Math.round(duration / 3));
    return fallbackMs;
}

function compositeCaptureCurve(
    base: CurveKeyframe[] | undefined,
    layers: RawCaptureLayer[],
    phase: FormPhase,
    duration: number,
    addToBase: boolean,
): CurveKeyframe[] {
    const steps = phase === "stay" ? 96 : 32;
    const out: CurveKeyframe[] = [];
    for (let i = 0; i <= steps; i += 1) {
        const u = i / steps;
        const atMs = Math.round(duration * u);
        const baseValue = addToBase && base && base.length > 0 ? sampleCurve(base, atMs) : 0;
        out.push({ atMs, value: baseValue + layerTotal(layers, phase, u), ease: "linear" });
    }
    return out;
}

function buildPath(template: RawTemplate, kind: LibraryFormKind, phase: FormPhase, lineGains: Record<string, number>, captureGains: Record<string, number>, captureLayers: Record<string, RawCaptureLayer[]> = {}): FormPath | undefined {
    const path: Record<string, CurveKeyframe[]> = {};
    for (const [key, entry] of Object.entries(template.lines ?? {})) {
        // 语音形永不占用嘴型线，嘴由引擎语音链控制。
        if (kind === "speech" && (key === "MouthLine" || key.startsWith("MouthLine."))) continue;
        const frameList = entry?.phases?.[phase]?.keyframes;
        if (!Array.isArray(frameList) || frameList.length === 0) continue;
        const gain = lineGains[key] ?? 1;
        path[key] = frameList.map((k) => ({
            atMs: Number.isFinite(k.atMs) ? k.atMs : 0,
            value: (Number.isFinite(k.value) ? k.value : 0) * gain,
            ...(typeof k.ease === "string" ? { ease: k.ease } : {}),
        }));
    }
    for (const [capKey, entry] of Object.entries(template.capture ?? {})) {
        const frameList = entry?.phases?.[phase]?.keyframes;
        if (!Array.isArray(frameList) || frameList.length === 0) continue;
        const key = `CaptureLine.${capKey}`;
        const layers = captureLayers[capKey] ?? [];
        const hasLayers = layers.some((layer) => !(layer.kind === "baseline" && layer.role === "inventory_main_curve"));
        if (hasLayers) {
            const hasInventoryBase = layers.some((layer) => layer.kind === "baseline" && layer.role === "inventory_main_curve");
            const duration = layerPhaseDuration(template, capKey, phase, num(template.durationMs) ?? 500);
            const base = hasInventoryBase
                ? frameList.map((k) => ({
                    atMs: Number.isFinite(k.atMs) ? k.atMs : 0,
                    value: (Number.isFinite(k.value) ? k.value : 0) * (captureGains[capKey] ?? 1),
                    ...(typeof k.ease === "string" ? { ease: k.ease } : {}),
                }))
                : undefined;
            path[key] = compositeCaptureCurve(base, layers, phase, duration, hasInventoryBase);
            continue;
        }
        const gain = captureGains[capKey] ?? 1;
        path[key] = frameList.map((k) => ({
            atMs: Number.isFinite(k.atMs) ? k.atMs : 0,
            value: (Number.isFinite(k.value) ? k.value : 0) * gain,
            ...(typeof k.ease === "string" ? { ease: k.ease } : {}),
        }));
    }
    return Object.keys(path).length > 0 ? path : undefined;
}

function scaledPath(
    source: FormPath | undefined,
    lineGains: Record<string, number>,
    captureGains: Record<string, number>,
): FormPath | undefined {
    if (!source) return undefined;
    const path: FormPath = {};
    for (const [key, curve] of Object.entries(source)) {
        if (!Array.isArray(curve) || curve.length === 0) continue;
        const gain = key.startsWith("CaptureLine.") ? (captureGains[key.slice("CaptureLine.".length)] ?? 1) : (lineGains[key] ?? 1);
        path[key] = curve.map((k) => ({
            atMs: Number.isFinite(k.atMs) ? k.atMs : 0,
            value: (Number.isFinite(k.value) ? k.value : 0) * gain,
            ...(typeof k.ease === "string" ? { ease: k.ease } : {}),
        }));
    }
    return Object.keys(path).length > 0 ? path : undefined;
}

function validVariationRange(value: unknown): [number, number] | undefined {
    if (!Array.isArray(value) || value.length !== 2) return undefined;
    const [lo, hi] = value;
    if (typeof lo !== "number" || typeof hi !== "number" || !Number.isFinite(lo) || !Number.isFinite(hi)) return undefined;
    if (lo <= 0 || hi < lo) return undefined;
    return [lo, hi];
}

/** 只接受有限、正的 [lo, hi] 区间；缺项/坏项忽略，不让坏数据变成每次随机抛错。 */
function readDynamicVariation(value: unknown): DynamicVariationSpec | undefined {
    if (!value || typeof value !== "object") return undefined;
    const raw = value as Record<string, unknown>;
    const out: DynamicVariationSpec = {};
    const amplitude = validVariationRange(raw.amplitude);
    const tempo = validVariationRange(raw.tempo);
    const hold = validVariationRange(raw.hold);
    if (amplitude) out.amplitude = amplitude;
    if (tempo) out.tempo = tempo;
    if (hold) out.hold = hold;
    return out.amplitude || out.tempo || out.hold ? out : undefined;
}

/**
 * 编译某个神当前档位下的动态形。
 * 优先取 profileCurves[profile]（13 神 × 3 档的显式曲线）；缺省回退到旧的单份
 * curveOverride/模板。命中 profileCurves 时曲线已内含档位性格，不再叠旧的
 * dynamic lineGains/captureGains/phaseTimeScales（那些只服务旧兜底）。
 */
export function compileLibraryDynamic(
    spiritId: string | null,
    profile: ProfileName,
    styleId: string | null,
): CompiledLibraryDynamic | null {
    const template = library.templates.dynamic;
    if (!template) return null;
    const req = spiritId ? library.spiritRequirements?.[spiritId]?.dynamic : undefined;
    const prof = library.profileModifiers?.[profile];
    const profSpirit = spiritId ? prof?.bySpirit?.[spiritId]?.dynamic : undefined;
    const profileCurves = req?.profileCurves?.[profile];
    const curves: RawDynamicCurves | undefined = profileCurves ?? req?.curveOverride ?? template.legacyCurves;
    if (!curves) return null;
    const mods: Modifier[] = [];
    if (req) mods.push(req);
    if (prof?.dynamic) mods.push(prof.dynamic);
    if (profSpirit) mods.push(profSpirit);
    let lineGains: Record<string, number> = {};
    let captureGains: Record<string, number> = {};
    let timeScales: Record<FormPhase, number> = { enter: 1, stay: 1, exit: 1 };
    if (!profileCurves) {
        for (const mod of mods) {
            lineGains = mergeGains(lineGains, mod.lineGains);
            captureGains = mergeGains(captureGains, mod.captureGains);
        }
        timeScales = mergeTimes(mods.map((m) => m.phaseTimeScales));
    }
    const baseEnter = num(curves.enter?.how?.durationMs) ?? num(template.phases?.enter?.durationMs) ?? 800;
    const baseStay = num(curves.stay?.durationMs) ?? num(template.phases?.stay?.durationMs) ?? 0;
    const baseExit = num(curves.exit?.how?.durationMs) ?? num(template.phases?.exit?.durationMs) ?? 800;
    const durations: Record<FormPhase, number> = {
        enter: Math.max(1, baseEnter, Math.round(baseEnter * timeScales.enter)),
        stay: Math.max(1, baseStay, Math.round(baseStay * timeScales.stay)),
        exit: Math.max(1, baseExit, Math.round(baseExit * timeScales.exit)),
    };
    const templateId = template.id;
    const sourceFormId = req?.legacyFormId ?? template.sourceFormId ?? "natural_flow";
    const label = curves.label || template.label || sourceFormId;
    const validSpirits = configuredValidSpirits();
    const visualSpirit = resolveLibraryVisualSpirit({
        template: typeof template.visualSpirit === "string" ? template.visualSpirit : null,
        requirement: typeof req?.visualSpirit === "string" ? req.visualSpirit : null,
        modifier: modifierVisualSpirit(mods),
        validSpirits,
    });
    const style = styleId ?? "neutral";
    const from = curves.enter?.from ?? { kind: "spirit" as const, id: style };
    const to = curves.exit?.to ?? { kind: "spirit" as const, id: style };
    const enterHow: TransitionSpec = curves.enter?.how
        ? { ...curves.enter.how, durationMs: durations.enter }
        : { type: "curve", durationMs: durations.enter, ease: "easeOut" };
    const exitHow: TransitionSpec = curves.exit?.how
        ? { ...curves.exit.how, durationMs: durations.exit }
        : { type: "curve", durationMs: durations.exit, ease: "easeInOut" };
    const form: FormSpec = {
        id: sourceFormId,
        label,
        kind: "dynamic",
        layer: "base",
        default: curves.default ?? true,
        ...(curves.motion ? { motion: curves.motion } : {}),
        ...(curves.cycleTargets ? { cycleTargets: curves.cycleTargets } : {}),
        mode: curves.mode ?? template.mode ?? "offset",
        basis: curves.basis ?? template.basis ?? "transition",
        enter: {
            from,
            how: enterHow,
            path: retimePath(scaledPath(curves.enter?.path, lineGains, captureGains), durations.enter),
        },
        stay: {
            durationMs: durations.stay,
            loop: curves.stay?.loop ?? true,
            path: retimePath(scaledPath(curves.stay?.path, lineGains, captureGains), durations.stay),
        },
        exit: {
            to,
            how: exitHow,
            path: retimePath(scaledPath(curves.exit?.path, lineGains, captureGains), durations.exit),
        },
    };
    const variation = profileCurves ? readDynamicVariation(prof?.dynamic?.variation) : undefined;
    return {
        form,
        templateId,
        kind: "dynamic",
        label,
        category: "常驻动态形",
        sourceFormId,
        visualSpirit,
        ...(variation ? { variation } : {}),
    };
}

let warnedMissingFormlessCurves = false;
function cloneCurve(curve: FormlessCurve): FormlessCurve {
    if (curve.kind === "piecewise") {
        return { kind: "piecewise", points: (curve.points ?? []).map(([x, y]) => [x, y]) };
    }
    if (curve.kind === "sine" && curve.amplitude !== undefined) {
        return { kind: "sine", amplitude: curve.amplitude };
    }
    return { kind: curve.kind };
}
function validCurve(curve: unknown): curve is FormlessCurve {
    if (!curve || typeof curve !== "object") return false;
    const c = curve as Rec;
    if (c.kind === "smoothstep") return true;
    if (c.kind === "sine") return c.amplitude === undefined || (num(c.amplitude) !== undefined && (c.amplitude as number) >= 0);
    if (c.kind === "piecewise") {
        const pts = c.points;
        if (!Array.isArray(pts) || pts.length < 2) return false;
        let last = -1;
        for (const p of pts) {
            if (!Array.isArray(p) || p.length !== 2 || num(p[0]) === undefined || num(p[1]) === undefined) return false;
            const u = p[0] as number;
            if (u < 0 || u > 1 || u <= last) return false;
            last = u;
        }
        const firstU = (pts[0] as number[])[0] as number;
        const lastU = (pts[pts.length - 1] as number[])[0] as number;
        return Math.abs(firstU) < 1e-9 && Math.abs(lastU - 1) < 1e-9;
    }
    return false;
}
function normalizedFormlessCurves(raw: unknown): FormlessCurves {
    if (!raw || typeof raw !== "object") {
        if (!warnedMissingFormlessCurves) {
            warnedMissingFormlessCurves = true;
            console.warn("form-library: 无形模板缺少 curves，使用旧默认曲线");
        }
        return {
            head: cloneCurve(DEFAULT_FORMLESS_CURVES.head),
            eyeNear: cloneCurve(DEFAULT_FORMLESS_CURVES.eyeNear),
            captureNear: cloneCurve(DEFAULT_FORMLESS_CURVES.captureNear),
            captureFar: cloneCurve(DEFAULT_FORMLESS_CURVES.captureFar),
            eyeFarBlink: cloneCurve(DEFAULT_FORMLESS_CURVES.eyeFarBlink),
        };
    }
    const rec = raw as Rec;
    const keys: (keyof FormlessCurves)[] = ["head", "eyeNear", "captureNear", "captureFar", "eyeFarBlink"];
    if (!keys.every((key) => validCurve(rec[key]))) {
        if (!warnedMissingFormlessCurves) {
            warnedMissingFormlessCurves = true;
            console.warn("form-library: 无形模板 curves 不完整或非法，使用旧默认曲线");
        }
        return normalizedFormlessCurves(null);
    }
    return {
        head: cloneCurve(rec.head as FormlessCurve),
        eyeNear: cloneCurve(rec.eyeNear as FormlessCurve),
        captureNear: cloneCurve(rec.captureNear as FormlessCurve),
        captureFar: cloneCurve(rec.captureFar as FormlessCurve),
        eyeFarBlink: cloneCurve(rec.eyeFarBlink as FormlessCurve),
    };
}
/** 采样通用无形曲线；u 先夹到 [0,1]。 */
export function sampleFormlessCurve(curve: FormlessCurve | undefined, u: number): number {
    const t = clamp01(u);
    if (!curve) return t;
    if (curve.kind === "smoothstep") return t * t * (3 - 2 * t);
    if (curve.kind === "sine") {
        const amp = curve.amplitude !== undefined && Number.isFinite(curve.amplitude) ? curve.amplitude : 1;
        return amp * Math.sin(Math.PI * t);
    }
    const pts = Array.isArray(curve.points) ? curve.points : [];
    if (pts.length === 0) return 0;
    if (t <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i += 1) {
        const [x1, y1] = pts[i];
        const [x0, y0] = pts[i - 1];
        if (t <= x1) {
            const span = x1 - x0;
            return span <= 0 ? y1 : y0 + (y1 - y0) * ((t - x0) / span);
        }
    }
    return pts[pts.length - 1][1];
}
function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** 无形模板的机制配置（三段时长/档位眨眼与竖直捕线倍率）及形状曲线。 */
export function libraryFormlessConfig(profile: ProfileName): {
    templateId: string;
    enterMs: number;
    stayMs: number;
    exitMs: number;
    nearEyeMs: number;
    curves: FormlessCurves;
    blinkDurationScale: number;
    verticalCaptureScale: number;
    verticalTimeScale: number;
} | null {
    const template = library.templates.formless;
    if (!template) return null;
    const prof = library.profileModifiers?.[profile]?.formless;
    const phase = (name: FormPhase, fallback: number): number => {
        const v = num(template.phases?.[name]?.durationMs);
        return v !== undefined ? v : fallback;
    };
    const scale = (value: number | undefined, fallback = 1): number =>
        value !== undefined && Number.isFinite(value) ? value : fallback;
    const nearEyeMs = num(template.mechanism?.nearEyeMs);
    return {
        templateId: template.id,
        enterMs: phase("enter", 300),
        stayMs: phase("stay", 600),
        exitMs: phase("exit", 300),
        nearEyeMs: nearEyeMs !== undefined && nearEyeMs > 0 ? nearEyeMs : 260,
        curves: normalizedFormlessCurves(template.curves),
        blinkDurationScale: scale(prof?.blinkDurationScale),
        verticalCaptureScale: scale(prof?.verticalCaptureScale),
        verticalTimeScale: scale(prof?.verticalTimeScale),
    };
}

/**
 * 把一次完整说话形（enter→stay→exit）折成 SpeechOverlay 可循环的手势周期：
 * 三段按源时长首尾相接（不拉伸），再在基线 0 上补 hold 到 cycleMs。
 * 仅用于源 stay 不闭合的档位（realistic）：SpeechOverlay 只循环 stay.path，
 * 若直接循环源 stay（282ms 起）会重复过快，所以整段放进循环体并在尾部留白。
 */
function buildSpeechGestureCycle(
    enterPath: FormPath | undefined,
    stayPath: FormPath | undefined,
    exitPath: FormPath | undefined,
    enterMs: number,
    stayMs: number,
    exitMs: number,
    cycleMs: number,
): FormPath | undefined {
    const keys = new Set<string>([
        ...Object.keys(enterPath ?? {}),
        ...Object.keys(stayPath ?? {}),
        ...Object.keys(exitPath ?? {}),
    ]);
    if (keys.size === 0) return undefined;
    const segments: Array<[FormPath | undefined, number, number]> = [
        [enterPath, 0, enterMs],
        [stayPath, enterMs, stayMs],
        [exitPath, enterMs + stayMs, exitMs],
    ];
    const sourceMs = enterMs + stayMs + exitMs;
    const out: FormPath = {};
    for (const key of keys) {
        const frames: CurveKeyframe[] = [];
        const push = (frame: CurveKeyframe): void => {
            const prev = frames[frames.length - 1];
            // 相位交界处首尾等值：同 atMs 合并成一帧，避免零跨度重复帧。
            if (prev && prev.atMs === frame.atMs) frames[frames.length - 1] = frame;
            else frames.push(frame);
        };
        let last = 0;
        for (const [path, offset, duration] of segments) {
            const curve = path?.[key];
            const start = offset;
            const end = offset + duration;
            if (curve && curve.length > 0) {
                if (curve[0].atMs > 0) push({ atMs: start, value: last, ease: "linear" });
                for (const k of curve) {
                    push({
                        atMs: start + k.atMs,
                        value: k.value,
                        ...(typeof k.ease === "string" ? { ease: k.ease } : {}),
                    });
                }
                last = curve[curve.length - 1].value;
                if (curve[curve.length - 1].atMs < duration) push({ atMs: end, value: last, ease: "linear" });
            } else {
                push({ atMs: start, value: last, ease: "linear" });
                push({ atMs: end, value: last, ease: "linear" });
            }
        }
        if (cycleMs > sourceMs) {
            push({ atMs: sourceMs, value: 0, ease: "linear" });
            push({ atMs: cycleMs, value: 0, ease: "linear" });
        } else if (frames.length > 0 && frames[frames.length - 1].atMs < cycleMs) {
            push({ atMs: cycleMs, value: frames[frames.length - 1].value, ease: "linear" });
        }
        out[key] = frames;
    }
    return out;
}

/**
 * 编译 profile 专属说话曲线的三段路径与 overlay 循环：
 * - stay：源 stay 首尾闭合，overlay 直接循环源 stay，enter/exit 原样保留；
 * - gesture：源是一次完整 one-shot，enter→stay→exit 折进 stay 循环并补 hold，
 *   编译结果没有独立的 enter/exit 段（时长 0、无 path），overlay 只消费 stay。
 * 旧 lineGains/captureGains/phaseTimeScales/captureLayers 一律不参与。
 */
function buildSpeechProfilePaths(curve: RawSpeechCurve, template: RawTemplate): {
    durations: Record<FormPhase, number>;
    enterPath: FormPath | undefined;
    stayPath: FormPath | undefined;
    exitPath: FormPath | undefined;
    loop: SpeechLoopInfo;
} {
    const phaseMs = (phase: FormPhase, fallback: number): number => {
        const v = num(curve.phases?.[phase]?.durationMs) ?? num(template.phases?.[phase]?.durationMs) ?? fallback;
        return Math.max(1, Math.round(v));
    };
    const srcEnter = phaseMs("enter", 1);
    const srcStay = phaseMs("stay", 1);
    const srcExit = phaseMs("exit", 1);
    const sourceMs = srcEnter + srcStay + srcExit;
    const enterRaw = buildPath(curve, "speech", "enter", {}, {}, {});
    const stayRaw = buildPath(curve, "speech", "stay", {}, {}, {});
    const exitRaw = buildPath(curve, "speech", "exit", {}, {}, {});
    if (curve.loop?.mode === "gesture") {
        const cycleMs = Math.max(sourceMs, Math.round(num(curve.loop.cycleMs) ?? sourceMs));
        return {
            durations: { enter: 0, stay: cycleMs, exit: 0 },
            enterPath: undefined,
            stayPath: retimePath(buildSpeechGestureCycle(enterRaw, stayRaw, exitRaw, srcEnter, srcStay, srcExit, cycleMs), cycleMs),
            exitPath: undefined,
            loop: { mode: "gesture", cycleMs, holdMs: Math.max(0, cycleMs - sourceMs), sourceMs },
        };
    }
    return {
        durations: { enter: srcEnter, stay: srcStay, exit: srcExit },
        enterPath: retimePath(enterRaw, srcEnter),
        stayPath: retimePath(stayRaw, srcStay),
        exitPath: retimePath(exitRaw, srcExit),
        loop: { mode: "stay", cycleMs: srcStay, holdMs: 0, sourceMs },
    };
}

/** 编译一个动作/语音形；不允许或模板缺失返回 null。 */
export function compileLibraryForm(
    kind: LibraryFormKind,
    templateId: string,
    profile: ProfileName,
    spiritId: string | null,
    options: LibraryPolicyOptions = {},
): CompiledLibraryForm | null {
    const newForm = kind === "action" ? newActionTemplateFor(profile, templateId) : undefined;
    const newPolicy = newForm ? newActionModifierFor(profile, spiritId, templateId) : undefined;
    const template = newForm ?? templateFor(kind, templateId);
    if (!template) return null;
    if (newForm) {
        if (!options.ignorePolicy && !newPolicy) return null;
    } else if (!options.ignorePolicy && !policyFor(kind, templateId, spiritId, profile).allowed) {
        return null;
    }
    const mods = newForm ? (newPolicy ? [newPolicy] : []) : modifiersFor(kind, templateId, spiritId, profile);
    const req = spiritId ? library.spiritRequirements?.[spiritId] : undefined;
    // 2026-12-25 三档说话形：profile 专属完整 speaking 曲线优先；命中时不再叠旧
    // lineGains/captureGains/phaseTimeScales/captureLayers，也不走旧
    // max(base, round(base*scale)) 托底（那会吃掉 phaseTimeScales<1）。
    const speechCurve = kind === "speech" && !newForm ? req?.speech?.profileCurves?.[profile] : undefined;
    let durations: Record<FormPhase, number>;
    let enterPath: FormPath | undefined;
    let stayPath: FormPath | undefined;
    let exitPath: FormPath | undefined;
    let speechLoop: SpeechLoopInfo | undefined;
    if (speechCurve) {
        const built = buildSpeechProfilePaths(speechCurve, template);
        durations = built.durations;
        enterPath = built.enterPath;
        stayPath = built.stayPath;
        exitPath = built.exitPath;
        speechLoop = built.loop;
    } else {
        let lineGains: Record<string, number> = {};
        let captureGains: Record<string, number> = {};
        for (const mod of mods) {
            lineGains = mergeGains(lineGains, mod.lineGains);
            captureGains = mergeGains(captureGains, mod.captureGains);
        }
        const timeScales = mergeTimes(mods.map((m) => m.phaseTimeScales));
        const captureLayers = collectCaptureLayers(mods);
        const baseEnter = num(template.phases?.enter?.durationMs) ?? num(template.durationMs) ?? 0;
        const baseStay = num(template.phases?.stay?.durationMs) ?? num(template.durationMs) ?? 0;
        const baseExit = num(template.phases?.exit?.durationMs) ?? num(template.durationMs) ?? 0;
        durations = newForm
            ? {
                // 新动作的 phaseTimeScales 是真倍率（可 <1）；旧 78 保持原 max(base,…) 兼容语义。
                enter: Math.max(1, Math.round(baseEnter * timeScales.enter)),
                stay: Math.max(1, Math.round(baseStay * timeScales.stay)),
                exit: Math.max(1, Math.round(baseExit * timeScales.exit)),
            }
            : {
                enter: Math.max(1, baseEnter, Math.round(baseEnter * timeScales.enter)),
                stay: Math.max(1, baseStay, Math.round(baseStay * timeScales.stay)),
                exit: Math.max(1, baseExit, Math.round(baseExit * timeScales.exit)),
            };
        enterPath = retimePath(buildPath(template, kind, "enter", lineGains, captureGains, captureLayers), durations.enter);
        stayPath = retimePath(buildPath(template, kind, "stay", lineGains, captureGains, captureLayers), durations.stay);
        exitPath = retimePath(buildPath(template, kind, "exit", lineGains, captureGains, captureLayers), durations.exit);
    }
    const label = speechCurve?.label || template.label || templateId;
    // 动作模板里嘴型开合数据本身就是绝对开合量（-1 闭 … +1 全张），不叠 rest/神脸基线；
    // 仅真正携带 MouthLine.open 曲线的动作声明，语音形与其余动作保持旧 offset 口径。
    const hasMouthCurve = (path: FormPath | undefined): boolean =>
        path !== undefined && Object.prototype.hasOwnProperty.call(path, "MouthLine.open");
    const valueModes: Record<string, "absolute" | "offset"> | undefined = kind === "action"
        && (hasMouthCurve(enterPath) || hasMouthCurve(stayPath) || hasMouthCurve(exitPath))
        ? { "MouthLine.open": "absolute" }
        : undefined;
    const reqVisualSpirit = kind === "speech"
        ? (typeof req?.visualSpirit === "string" ? req.visualSpirit : (typeof req?.speech?.visualSpirit === "string" ? req.speech.visualSpirit : null))
        : (typeof req?.visualSpirit === "string" ? req.visualSpirit : (typeof req?.actions?.[templateId]?.visualSpirit === "string" ? req.actions[templateId].visualSpirit : null));
    const visualSpirit = resolveLibraryVisualSpirit({
        template: typeof template.visualSpirit === "string" ? template.visualSpirit : null,
        requirement: reqVisualSpirit,
        modifier: modifierVisualSpirit(mods),
        validSpirits: configuredValidSpirits(),
    });
    const form: FormSpec = {
        id: `lib_${kind}_${templateId}`,
        label,
        kind: kind === "speech" ? "speech" : "action",
        layer: "overlay",
        mode: "offset",
        basis: "delta",
        ...(valueModes ? { valueModes } : {}),
        enter: { from: { kind: "formless" }, how: { type: "curve", durationMs: durations.enter, ease: "easeOut" }, path: enterPath },
        stay: { durationMs: durations.stay, ...(speechCurve ? { loop: true } : {}), path: stayPath },
        exit: { to: { kind: "formless" }, how: { type: "curve", durationMs: durations.exit, ease: "easeInOut" }, path: exitPath },
    };
    return {
        form,
        templateId,
        kind,
        label,
        category: template.category || (kind === "speech" ? "说话" : "动作"),
        visualSpirit,
        ...(valueModes ? { valueModes } : {}),
        ...(speechLoop ? { speechLoop } : {}),
    };
}

/** 当前档位 × 神的动作清单（含是否允许与原因）；调试可传 ignorePolicy 放开动作。 */
export function listLibraryActions(
    profile: ProfileName,
    spiritId: string | null,
    options: LibraryPolicyOptions = {},
): LibraryActionInfo[] {
    const out: LibraryActionInfo[] = [];
    for (const [id, template] of Object.entries(library.templates.actions ?? {})) {
        const policy = policyFor("action", id, spiritId, profile);
        out.push({
            id,
            label: template.label || id,
            category: template.category || "未分类",
            summary: template.summary || "",
            allowed: options.ignorePolicy ? true : policy.allowed,
            reason: policy.reason,
            durationMs: num(template.durationMs) ?? 0,
            executable: actionExecutable(template),
            auto: true,
            source: "legacy",
        });
    }
    for (const [id, template] of Object.entries(library.templates.actionForms ?? {})) {
        if (!Array.isArray(template.profiles) || !template.profiles.includes(profile)) continue;
        const policy = spiritId ? library.actionPolicies?.[profile]?.[spiritId]?.[id] : undefined;
        const ok = options.ignorePolicy ? true : policy?.allowed === true;
        const denyReason = spiritId ? "当前档位/神未启用该动作" : "当前无神/低态下不启用该动作";
        out.push({
            id,
            label: template.label || id,
            category: template.category || "未分类",
            summary: template.summary || "",
            allowed: ok,
            reason: ok ? (policy?.reason ?? "") : (policy?.reason || denyReason),
            durationMs: num(template.durationMs) ?? 0,
            executable: actionExecutable(template),
            auto: policy?.auto === true,
            source: "new",
        });
    }
    return out;
}

export function librarySpeechInfo(): { id: string; label: string; allowed: boolean; reason: string } {
    const template = library.templates.speech;
    const policy = policyFor("speech", template?.id || "speech", null, "realistic");
    return { id: template?.id || "speech", label: template?.label || "说话", ...policy };
}

export function isLibraryFormId(formId: string): boolean {
    return formId.startsWith("lib_action_") || formId.startsWith("lib_speech_");
}

export type LegacyFormAlias =
    | { kind: "action"; targetId: string }
    | { kind: "emotion"; targetId: string };

/** 旧动作形 ID → 形库动作模板；允许直接传入新模板 ID。 */
export function resolveLibraryForm(id: string, expected: "action" | "speech"): string | null {
    const key = id.trim();
    if (!key) return null;
    if (expected === "speech") {
        const speech = library.templates.speech;
        return speech && (key === speech.id || key === "speech") ? speech.id : null;
    }
    const target = library.legacyFormAliases?.actions?.[key] ?? key;
    return library.templates.actions?.[target] || library.templates.actionForms?.[target] ? target : null;
}

/** 旧 20 动作形 / 旧 12 动态形统一兼容入口。 */
export function resolveLegacyFormAlias(id: string): LegacyFormAlias | null {
    const key = id.trim();
    if (!key) return null;
    const action = library.legacyFormAliases?.actions?.[key];
    if (typeof action === "string" && library.templates.actions?.[action]) {
        return { kind: "action", targetId: action };
    }
    const emotion = library.legacyFormAliases?.dynamic?.[key];
    if (typeof emotion === "string" && library.spiritRequirements?.[emotion]) {
        return { kind: "emotion", targetId: emotion };
    }
    return null;
}

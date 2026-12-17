/**
 * 身体运行时：把神的慢姿态与形的快动作换算成 27 DOF 目标并写入提线运行时。
 * case 模式走线性直接覆盖，legacy 神/形保持原弹簧路径。
 */
import { CoordRuntime, capabilityDiagnostics } from "../../tether/runtime";
import { dynamicsConfig } from "../../tether/dynamics";
import type { ProfileName } from "../../tether/dynamics";
import { BodyAssetLayer } from "./asset-layer";
import { bodyCatalog as defaultCatalog, validateBodyCatalog } from "./catalog";
import { clamp, clampPriority } from "./curve";
import { profileGain, solveIntensity } from "./intensity";
import { computeBehaviorProfile, EmotionSelector, type BehaviorProfile } from "./behavior";
import { createDebugEmotionValues, type DebugEmotionValues } from "./debug-emotion";
import { buildManagedDofs, normFromValue, writeNormTargets, type ManagedDof } from "./managed";
import { buildCaseFormNorms, buildGodBaseNorms, buildLegacyNorms } from "./legacy-plan";
import {
    applyFormPath,
    blendFromCapture,
    buildRestNorms,
    enterDurationMs,
    exitDurationMs,
    formBasis,
    formCurveKeys,
    formKind,
    formLayer,
    formFromEndpoint,
    formToEndpoint,
    findDefaultDynamicForm,
    isDynamicForm,
    isThreePhaseForm,
    motionPathScale,
    stayDurationMs,
} from "./form-plan";
import { composeCaseTargets, resolveActiveGods, resolveCase, type CasePlanEntry, type ResolvedCase } from "./case-plan";
import { CaseRuntime } from "./case-runtime";
import { caseExpressionAsset, syncExpressionCandidates } from "./expression-plan";
import { syncDynamicsLocks } from "./lock-sync";
import { fillCatalogMaps, fillEmotionMaps } from "./catalog-maps";
import { computeHeadBudget, isHeadLineKey, type HeadBudget } from "./head-budget";
import {
    defaultLowerIds,
    makeLowerSlots,
    resolveEmotionSelection,
    type EmotionSelection,
    type LowerSlots,
} from "./emotion-plan";
import type {
  ActiveGod,
  BodyCatalog,
  BodyDebugRestore,
  BodyRequestOptions,
  BodyRuntimeOptions,
  BodySnapshot,
  EmotionGodSpec,
  FaceSpec,
  FormPhase,
  FormSpec,
  GodSpec,
  LowerGodSpec,
} from "./types";
interface ActiveForm {
    form: FormSpec;
    elapsedMs: number;
    priority: number;
    forcedExit?: boolean;
    exitStartMs?: number;
    capture?: Map<string, number>;
    exitCapture?: Map<string, number>;
    /** 进入显式形前若处于情绪层，完成后恢复该选择。 */
    baseEmotion?: { emotionId: string; lowerIds: LowerSlots };
}
interface PendingSwitch {
    targetGodId: string;
    targetStyleId: string;
    targetEmotionId?: string;
    targetLowerIds?: LowerSlots;
    priority: number;
}
export class BodyRuntime {
    catalog: BodyCatalog;
    private readonly runtime: CoordRuntime;
    private readonly isDofAvailable?: (dofKey: string) => boolean;
    private readonly managed: ManagedDof[];
    private readonly managedByKey: Map<string, ManagedDof>;
    private readonly gods = new Map<string, GodSpec>();
    private readonly forms = new Map<string, FormSpec>();
    private readonly faces = new Map<string, FaceSpec>();
    private readonly emotions = new Map<string, EmotionGodSpec>();
    private readonly lowers = new Map<string, LowerGodSpec>();
    private godId: string;
    private emotionId: string | null = null;
    private lowerIds: LowerSlots = {};
    private dynamicOverride: string | undefined;
    private godPriority: number;
    private activeForm: ActiveForm | null = null;
    private activeCases: ResolvedCase[] = [];
    private faceId: string | null = null;
    private formless = false;
    private formlessElapsedMs = 0;
    private pendingSwitch: PendingSwitch | null = null;
    private readonly formlessMs: number;
    private profile: ProfileName;
    private emotionIntensity: number;
    private traitBias: number;
    private currentScale = 0;
    private headBudget: HeadBudget | null = null;
    private lockKeys = new Set<string>();
    private lastClockMs: number | null = null;
    private paused = false;
    private takeover: "none" | "manual" | "probe" = "none";
    private readonly assetLayer: BodyAssetLayer;
    private readonly caseRuntime: CaseRuntime;
    private behavior: BehaviorProfile | null = null;
    private emotionValues: DebugEmotionValues | null = null;
    private autoGodEnabled = false;
    private readonly emotionSelector = new EmotionSelector();
    private behaviorClockMs = 0;
    private readonly dynamicFormsEnabled: boolean;
    constructor(runtime: CoordRuntime, options: BodyRuntimeOptions = {}) {
        this.runtime = runtime;
        const raw = options.catalog ?? defaultCatalog;
        const errors = validateBodyCatalog(raw);
        if (errors.length > 0) throw new Error(`身体目录校验失败：\n${errors.join("\n")}`);
        this.catalog = raw as BodyCatalog;
        this.isDofAvailable =
            options.isDofAvailable ?? ((dofKey) => runtime.isDofAvailable(dofKey));
        this.assetLayer = new BodyAssetLayer(options.assets);
        this.formlessMs = Math.max(0, Number.isFinite(options.formlessMs) ? (options.formlessMs as number) : 220);
        const managed = buildManagedDofs();
        this.managed = managed.list;
        this.managedByKey = managed.byKey;
        fillCatalogMaps(this.gods, this.forms, this.faces, this.catalog);
        fillEmotionMaps(this.emotions, this.lowers, this.catalog);
        this.caseRuntime = new CaseRuntime({
            readActualNorm: (key) => this.readActualNorm(key),
            write: (values) => this.runtime.setDirectNorms(values, true),
        });
        this.godPriority = clampPriority(options.initialGodPriority ?? 2);
        const initialEmotion = options.initialGod
            ? this.emotions.get(options.initialGod)
            : undefined;
        if (initialEmotion) {
            const selection = resolveEmotionSelection(
                this.gods,
                this.lowers,
                initialEmotion,
                defaultLowerIds(initialEmotion),
            );
            if (!selection) throw new Error(`情绪神默认态无效：${initialEmotion.id}`);
            this.emotionId = selection.emotion.id;
            this.godId = selection.styleId;
            this.lowerIds = { ...selection.lowerIds };
            this.dynamicOverride = selection.dynamicId;
            this.activeCases = selection.cases;
        } else {
            const initial = options.initialGod ?? (this.gods.has("neutral") ? "neutral" : this.catalog.gods[0].id);
            const god = this.gods.get(initial);
            if (!god) throw new Error(`未知的神：${initial}`);
            this.godId = god.id;
            const initialCase = god.cases?.length ? resolveCase(god) : null;
            if (initialCase) this.activeCases = [initialCase];
        }
        const profile = options.profile ?? (dynamicsConfig.defaultProfile as ProfileName);
        if (!dynamicsConfig.profiles[profile]) throw new Error(`未知档位：${profile}`);
        this.profile = profile;
        this.emotionIntensity = clamp(Number.isFinite(options.emotionIntensity) ? (options.emotionIntensity as number) : 0, 0, 1);
        this.traitBias = clamp(Number.isFinite(options.traitBias) ? (options.traitBias as number) : 0, -1, 1);
        if (options.emotions) {
            this.emotionValues = { ...options.emotions };
            this.behavior = computeBehaviorProfile(this.emotionValues);
        }
        this.autoGodEnabled = options.autoGod === true;
        this.dynamicFormsEnabled = options.dynamicForms !== false;
        this.syncDynamicsMods();
        this.mountDefaultDynamicForm(this.godPriority);
        this.apply();
    }
    /** 把当前神的默认动态形挂到底座形槽；调用方负责 apply。 */
    private mountDefaultDynamicForm(priority: number): void {
        if (!this.dynamicFormsEnabled) return;
        const override = this.dynamicOverride ? this.forms.get(this.dynamicOverride) : undefined;
        const form = override && isDynamicForm(override)
            ? override
            : findDefaultDynamicForm(this.gods.get(this.godId), this.forms);
        if (!form) return;
        this.activeForm = { form, elapsedMs: 0, priority };
        this.activeForm.capture = this.captureActual();
    }
    private selectedLowerIds(): string[] {
        return [this.lowerIds.posture, this.lowerIds.expression]
            .filter((id): id is string => Boolean(id));
    }
    private resetEmotionState(): void {
        this.emotionId = null;
        this.lowerIds = {};
        this.dynamicOverride = undefined;
    }
    /** 应用已解析的情绪层选择；调用方负责切形/apply。 */
    private applyEmotionSelection(selection: EmotionSelection): void {
        this.emotionId = selection.emotion.id;
        this.godId = selection.styleId;
        this.lowerIds = { ...selection.lowerIds };
        this.dynamicOverride = selection.dynamicId;
        this.activeCases = selection.cases;
        if (selection.cases.length === 0) this.caseRuntime.clear();
    }
    private readActualNorm(key: string): number {
        const m = this.managedByKey.get(key);
        if (!m) return 0;
        const value = this.runtime.state()[m.lineId]?.[m.dofKey];
        return value === undefined ? m.restNorm : normFromValue(m, value);
    }
    private captureActual(): Map<string, number> {
        const capture = new Map<string, number>();
        for (const m of this.managed) capture.set(m.key, this.readActualNorm(m.key));
        return capture;
    }
    private effectivePriority(): number {
        return Math.min(
            this.godPriority,
            this.activeForm?.priority ?? 99,
            this.pendingSwitch?.priority ?? 99,
        );
    }
    private scaleNow(): number {
        if (this.behavior) return this.behavior.ampGain * profileGain(this.profile);
        return solveIntensity(this.emotionIntensity, this.traitBias, this.profile);
    }
    /** case 目标也走情绪幅度；无行为数据时保持旧的满幅行为。 */
    private caseScale(c: ResolvedCase): number {
        if (!this.behavior) return 1;
        const profile = profileGain(this.profile);
        return c.dimension === "expression"
            ? this.behavior.expressionGain * profile
            : this.behavior.ampGain * profile;
    }
    private syncDynamicsMods(): void {
        const b = this.behavior;
        if (!b) {
            this.runtime.setDynamicsMods({});
            return;
        }
        const arousal = clamp(0.5 + 0.45 * b.energy + 0.35 * b.tension - 0.25 * b.low + 0.08 * b.warmth, 0, 1);
        this.runtime.setDynamicsMods({
            arousal,
            valence: clamp(b.warmth - b.low + 0.2 * b.dominance, -1, 1),
            energy: b.energy,
            tension: b.tension,
            warmth: b.warmth,
            low: b.low,
            dominance: b.dominance,
        });
    }
    private pauseAutoGod(): void {
        this.autoGodEnabled = false;
        this.emotionSelector.reset();
    }
    private advanceBehavior(dt: number): void {
        this.behaviorClockMs += dt;
        const actionRunning = this.activeForm !== null &&
            (!isDynamicForm(this.activeForm.form) || this.activeForm.forcedExit === true);
        if (this.autoGodEnabled && this.emotionValues && !this.formless && !this.pendingSwitch && !actionRunning) {
            const currentPublic = this.emotionId ?? this.godId;
            const emotionGods = this.catalog.emotionGods ?? [];
            const target = emotionGods.length > 0
                ? this.emotionSelector.updateByEmotions(
                    this.emotionValues,
                    emotionGods,
                    currentPublic,
                    this.behaviorClockMs,
                )
                : this.emotionSelector.update(
                    this.emotionValues,
                    this.catalog.gods,
                    this.godId,
                    this.behaviorClockMs,
                );
            if (target && target !== currentPublic) {
                if (this.emotions.has(target)) this.requestEmotionGodInternal(target, { priority: 0 });
                else this.requestGodInternal(target, { priority: 0 });
            }
        }
    }
    private beginFormMotion(active: ActiveForm): void {
        this.assetLayer.beginFormMotion(active.form.asset, () => {
            if (this.activeForm === active) this.completeForm();
        });
    }
    private syncExpressionAsset(god: GodSpec, active: ActiveForm | null): void {
        const face = this.faceId ? this.faces.get(this.faceId) : undefined;
        const faceAssetId = face?.asset?.kind === "engineExpr" ? face.asset.id : null;
        const formAssetId = active?.form.asset?.kind === "engineExpr" ? active.form.asset.id : null;
        syncExpressionCandidates(this.assetLayer, god.expressionAsset ?? null, formAssetId, faceAssetId);
    }
    private syncCaseExpressionAsset(cases: ResolvedCase[]): void {
        const face = this.faceId ? this.faces.get(this.faceId) : undefined;
        const plan = caseExpressionAsset(this.gods, cases, face, this.faceId);
        syncExpressionCandidates(this.assetLayer, plan.ownerAsset, null, plan.faceAssetId);
    }
    private apply(): void {
        if (this.paused) return;
        this.syncMotionBudget();
        if (this.formless) {
            this.applyFormless();
            this.caseRuntime.apply();
            return;
        }
        if (this.activeForm && isThreePhaseForm(this.activeForm.form)) {
            this.applyThreePhaseForm();
            this.caseRuntime.apply();
            return;
        }
        if (this.activeCases.length > 0) {
            this.applyCases();
            this.caseRuntime.apply();
            return;
        }
        this.applyLegacy();
        this.caseRuntime.apply();
    }
    private syncMotionBudget(): void {
        const active = this.activeForm;
        const dynamic = active && isDynamicForm(active.form) ? active.form : null;
        const style = dynamic?.motion;
        const god = this.gods.get(this.godId);
        const budget = this.dynamicFormsEnabled
            ? computeHeadBudget({
                form: dynamic,
                behavior: this.behavior,
                profile: this.profile,
                explicitPosture: this.activeCases.some((c) => c.dimension === "posture"),
                baseHead: {
                    x: god?.targets?.["HeadLine.x"] ?? 0,
                    y: god?.targets?.["HeadLine.y"] ?? 0,
                },
            })
            : null;
        this.headBudget = budget;
        this.runtime.setDynamicsMotionGain(style?.chainGain ?? 1);
        this.runtime.setDynamicsMotionHeadGain(budget?.factor ?? 1);
        this.runtime.setDynamicsHeadBand(budget?.band ?? null);
    }
    private applyFormless(): void {
        const s = this.scaleNow();
        this.currentScale = s;
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, new Set());
        this.caseRuntime.setPlan({});
        const norms = buildRestNorms(this.managed);
        this.runtime.setTargets(writeNormTargets(this.managed, norms, this.isDofAvailable));
    }
    private activePhase(active: ActiveForm): FormPhase {
        if (active.forcedExit) return "exit";
        if (!isThreePhaseForm(active.form)) return "enter";
        const t = active.elapsedMs;
        const enter = enterDurationMs(active.form);
        if (t < enter) return "enter";
        if (active.form.stay?.loop) return "stay";
        if (t < enter + stayDurationMs(active.form)) return "stay";
        return "exit";
    }
    private phaseLocalMs(active: ActiveForm, phase: FormPhase): number {
        const form = active.form;
        const enter = enterDurationMs(form);
        const stay = stayDurationMs(form);
        if (phase === "enter") return Math.max(0, active.elapsedMs);
        if (phase === "stay") {
            const local = Math.max(0, active.elapsedMs - enter);
            return form.stay?.loop && stay > 0 ? local % stay : local;
        }
        if (active.forcedExit) return Math.max(0, active.elapsedMs - (active.exitStartMs ?? 0));
        return Math.max(0, active.elapsedMs - enter - stay);
    }
    private applyThreePhaseForm(): void {
        const active = this.activeForm;
        if (!active) return;
        const form = active.form;
        const god = this.gods.get(this.godId);
        const phase = this.activePhase(active);
        const local = this.phaseLocalMs(active, phase);
        if (phase === "exit" && !active.exitCapture) active.exitCapture = this.captureActual();
        const expression = this.activeCases.find((c) => c.dimension === "expression");
        if (god) this.syncExpressionAsset(god, active);
        else syncExpressionCandidates(this.assetLayer, null, null, null);
        const s = this.scaleNow();
        const headScale = this.headBudget ? this.headBudget.factor * profileGain(this.profile) : s;
        this.currentScale = s;
        const locks = new Set<string>([...(god?.residualLock ?? []), ...(form.residualLock ?? [])]);
        for (const c of this.activeCases) for (const key of c.residualLock) locks.add(key);
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, locks);
        const face = !expression && this.faceId ? this.faces.get(this.faceId) : undefined;
        const faceGod = expression ? this.gods.get(expression.godId) : undefined;
        let norms: Map<string, number>;
        if (god) {
            norms = buildGodBaseNorms({ managed: this.managed, god, face, faceGod, scale: s, headScale });
            for (const c of this.activeCases) {
                const factor = this.caseScale(c);
                for (const [key, value] of Object.entries(c.targets)) {
                    if (this.managedByKey.has(key)) norms.set(key, clamp(value * factor, -1, 1));
                }
            }
        } else {
            norms = buildRestNorms(this.managed);
        }
        const path = phase === "enter" ? form.enter.path : phase === "stay" ? form.stay?.path : form.exit.path;
        const keyScale = isDynamicForm(form) && form.motion?.pathScale
            ? (key: string) => motionPathScale(form.motion, key)
            : undefined;
        applyFormPath(
            norms,
            this.managed,
            path,
            form.mode,
            s,
            local,
            keyScale,
            (key) => isHeadLineKey(key) ? headScale : s,
        );
        if (phase === "enter" && formBasis(form) === "transition" && active.capture) {
            const duration = enterDurationMs(form);
            blendFromCapture(norms, formCurveKeys(form), active.capture, duration > 0 ? local / duration : 1);
        } else if (phase === "exit" && active.exitCapture) {
            const duration = exitDurationMs(form);
            blendFromCapture(norms, formCurveKeys(form), active.exitCapture, duration > 0 ? local / duration : 1);
        }
        this.runtime.setTargets(writeNormTargets(this.managed, norms, this.isDofAvailable));
        this.caseRuntime.setPlan({});
    }
    private applyLegacy(): void {
        const god = this.gods.get(this.godId);
        if (!god) return;
        const active = this.activeForm;
        this.syncExpressionAsset(god, active);
        const s = this.scaleNow();
        this.currentScale = s;
        const locks = new Set([...(god.residualLock ?? []), ...(active?.form.residualLock ?? [])]);
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, locks);
        const face = this.faceId ? this.faces.get(this.faceId) : undefined;
        const norms = buildLegacyNorms({ managed: this.managed, god, face, active, scale: s });
        this.runtime.setTargets(writeNormTargets(this.managed, norms, this.isDofAvailable));
        this.caseRuntime.setPlan({});
    }
    private applyCases(): void {
        if (this.activeForm) {
            this.applyCaseForm();
            return;
        }
        const god = this.gods.get(this.godId);
        if (!god) return;
        const expression = this.activeCases.find((c) => c.dimension === "expression");
        this.syncCaseExpressionAsset(this.activeCases);
        const s = this.scaleNow();
        this.currentScale = s;
        const locks = new Set<string>();
        for (const c of this.activeCases) for (const key of c.residualLock) locks.add(key);
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, locks);
        const plan: Record<string, CasePlanEntry> = {};
        for (const [key, entry] of Object.entries(composeCaseTargets(
            this.activeCases,
            (c) => c.transitionMs,
            (c) => this.caseScale(c),
        ))) {
            if (!this.managedByKey.has(key)) continue;
            if (this.isDofAvailable && !this.isDofAvailable(key)) continue;
            plan[key] = entry;
        }
        this.caseRuntime.setPlan(plan);
        const face = !expression && this.faceId ? this.faces.get(this.faceId) : undefined;
        const faceGod = expression ? this.gods.get(expression.godId) : undefined;
        const norms = buildGodBaseNorms({ managed: this.managed, god, face, faceGod, scale: s });
        this.runtime.setTargets(writeNormTargets(this.managed, norms, this.isDofAvailable));
    }
    private applyCaseForm(): void {
        const god = this.gods.get(this.godId);
        const active = this.activeForm;
        if (!god || !active) return;
        const expression = this.activeCases.find((c) => c.dimension === "expression");
        this.syncCaseExpressionAsset(this.activeCases);
        const s = this.scaleNow();
        this.currentScale = s;
        const locks = new Set<string>([...(god.residualLock ?? []), ...(active.form.residualLock ?? [])]);
        for (const c of this.activeCases) for (const key of c.residualLock) locks.add(key);
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, locks);
        const face = !expression && this.faceId ? this.faces.get(this.faceId) : undefined;
        const faceGod = expression ? this.gods.get(expression.godId) : undefined;
        const norms = buildCaseFormNorms({
            managed: this.managed,
            god,
            face,
            faceGod,
            cases: this.activeCases,
            active,
            scale: s,
            caseScale: (c) => this.caseScale(c),
        });
        this.runtime.setTargets(writeNormTargets(this.managed, norms, this.isDofAvailable));
    }
    private completeForm(): void {
        const active = this.activeForm;
        if (!active) return;
        const wasDynamic = isDynamicForm(active.form);
        this.assetLayer.stopFormMotion();
        this.activeForm = null;
        this.assetLayer.clearDegradedMotion();
        if (this.pendingSwitch) {
            const target = this.pendingSwitch;
            this.pendingSwitch = null;
            this.beginFormless(target, target.priority);
            return;
        }
        if (active.baseEmotion) {
            const emotion = this.emotions.get(active.baseEmotion.emotionId);
            const selection = emotion
                ? resolveEmotionSelection(this.gods, this.lowers, emotion, active.baseEmotion.lowerIds)
                : null;
            if (selection) {
                this.applyEmotionSelection(selection);
                this.mountDefaultDynamicForm(this.godPriority);
                this.apply();
                return;
            }
        }
        if (wasDynamic) {
            const to = formToEndpoint(active.form);
            if (to?.kind === "god" && this.gods.has(to.id)) this.godId = to.id;
            this.mountDefaultDynamicForm(this.godPriority);
            this.apply();
            return;
        }
        if (isThreePhaseForm(active.form)) {
            const to = formToEndpoint(active.form);
            if (to?.kind === "god" && this.gods.has(to.id)) {
                this.godId = to.id;
                const god = this.gods.get(to.id)!;
                const resolved = god.cases?.length ? resolveCase(god) : null;
                this.activeCases = resolved ? [resolved] : [];
                if (!resolved) this.caseRuntime.clear();
            } else {
                this.godId = "formless";
                this.resetEmotionState();
                this.formless = true;
                this.formlessElapsedMs = 0;
                this.pendingSwitch = null;
                this.activeCases = [];
                this.faceId = null;
                this.caseRuntime.clear();
                this.apply();
                return;
            }
            this.mountDefaultDynamicForm(this.godPriority);
            this.apply();
            return;
        }
        const exit = active.form.exit?.toGod;
        if (exit && this.gods.has(exit)) {
            this.godId = exit;
            const exitGod = this.gods.get(exit)!;
            const resolved = exitGod.cases?.length ? resolveCase(exitGod) : null;
            this.activeCases = resolved ? [resolved] : [];
            if (!resolved) this.caseRuntime.clear();
        }
        this.mountDefaultDynamicForm(this.godPriority);
        this.apply();
    }
    private beginFormless(
        target: {
            targetGodId: string;
            targetStyleId: string;
            targetEmotionId?: string;
            targetLowerIds?: LowerSlots;
        },
        priority: number,
    ): void {
        this.formless = true;
        this.formlessElapsedMs = 0;
        this.pendingSwitch = { ...target, priority };
        this.godId = "formless";
        this.resetEmotionState();
        this.activeCases = [];
        this.faceId = null;
        this.activeForm = null;
        this.assetLayer.stopFormMotion();
        this.assetLayer.stopManualMotion();
        this.assetLayer.manualExpression = null;
        this.assetLayer.clearDegradedMotion();
        this.caseRuntime.clear();
        this.apply();
    }
    private finishFormless(): void {
        const target = this.pendingSwitch;
        this.formless = false;
        this.formlessElapsedMs = 0;
        this.pendingSwitch = null;
        let selection: EmotionSelection | null = null;
        if (target?.targetEmotionId) {
            const emotion = this.emotions.get(target.targetEmotionId);
            if (emotion) {
                selection = resolveEmotionSelection(
                    this.gods,
                    this.lowers,
                    emotion,
                    target.targetLowerIds ?? defaultLowerIds(emotion),
                );
            }
        }
        if (target && selection) {
            this.applyEmotionSelection(selection);
            this.godPriority = target.priority;
        } else if (target && this.gods.has(target.targetStyleId)) {
            this.resetEmotionState();
            const god = this.gods.get(target.targetStyleId)!;
            this.godId = god.id;
            this.godPriority = target.priority;
            const resolved = god.cases?.length ? resolveCase(god) : null;
            this.activeCases = resolved ? [resolved] : [];
            if (!resolved) this.caseRuntime.clear();
        }
        this.mountDefaultDynamicForm(this.godPriority);
        this.apply();
    }
    private clearActiveMotion(): void {
        this.assetLayer.stopFormMotion();
        this.assetLayer.stopManualMotion();
        this.assetLayer.manualExpression = null;
        this.activeForm = null;
        this.formless = false;
        this.formlessElapsedMs = 0;
        this.pendingSwitch = null;
        this.assetLayer.clearDegradedMotion();
    }
    setGod(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const god = this.gods.get(idOrAlias);
        if (!god) return false;
        const resolved = god.cases?.length ? resolveCase(god) : null;
        if (god.cases?.length && !resolved) return false;
        const priority = clampPriority(options.priority);
        if (priority > this.effectivePriority()) return false;
        this.pauseAutoGod();
        this.clearActiveMotion();
        this.resetEmotionState();
        this.godId = god.id;
        this.godPriority = priority;
        if (resolved) this.activeCases = [resolved];
        else {
            this.activeCases = [];
            this.caseRuntime.clear();
        }
        this.mountDefaultDynamicForm(this.godPriority);
        this.apply();
        return true;
    }
    setGods(entries: ActiveGod[], options: BodyRequestOptions = {}): boolean {
        const resolved = resolveActiveGods(this.gods, entries);
        if (!resolved) return false;
        const priority = clampPriority(options.priority);
        if (priority > this.effectivePriority()) return false;
        if (resolved.length === 0 && this.activeCases.length === 0) return true;
        const oldPosture = this.activeCases.find((item) => item.dimension === "posture");
        const newPosture = resolved.find((item) => item.dimension === "posture");
        const samePosture = (oldPosture?.godId ?? "") === (newPosture?.godId ?? "") &&
            (oldPosture?.caseId ?? "") === (newPosture?.caseId ?? "");
        if (this.activeForm && samePosture) {
            this.pauseAutoGod();
            this.activeCases = resolved;
            this.godPriority = priority;
            this.apply();
            return true;
        }
        this.pauseAutoGod();
        this.clearActiveMotion();
        this.resetEmotionState();
        this.activeCases = resolved;
        this.godId = resolved.find((c) => c.dimension === "posture")?.godId
            ?? resolved[0]?.godId
            ?? (this.gods.has("neutral") ? "neutral" : this.catalog.gods[0].id);
        this.godPriority = priority;
        this.mountDefaultDynamicForm(this.godPriority);
        this.apply();
        return true;
    }
    cancelGods(): boolean {
        if (this.activeCases.length === 0) return false;
        this.pauseAutoGod();
        this.clearActiveMotion();
        this.resetEmotionState();
        this.activeCases = [];
        this.godId = this.gods.has("neutral") ? "neutral" : this.catalog.gods[0].id;
        this.clearActiveMotion();
        this.mountDefaultDynamicForm(this.godPriority);
        this.apply();
        return true;
    }
    /** 直接选择情绪神默认态（UI/调试）；旧 setGod 仍为风格库语义。 */
    setEmotionGod(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const emotion = this.emotions.get(idOrAlias);
        if (!emotion) return false;
        const selection = resolveEmotionSelection(
            this.gods,
            this.lowers,
            emotion,
            defaultLowerIds(emotion),
        );
        if (!selection) return false;
        const priority = clampPriority(options.priority);
        if (priority > this.effectivePriority()) return false;
        this.pauseAutoGod();
        this.clearActiveMotion();
        this.applyEmotionSelection(selection);
        this.godPriority = priority;
        this.mountDefaultDynamicForm(this.godPriority);
        this.apply();
        return true;
    }
    /** 在当前情绪神内按技术维替换下位神（姿态/表情各一槽）。 */
    setLowerGod(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const lower = this.lowers.get(idOrAlias);
        if (!lower) return false;
        const emotion = this.emotions.get(lower.emotionId);
        if (!emotion) return false;
        const priority = clampPriority(options.priority);
        if (priority > this.effectivePriority()) return false;
        const slots: LowerSlots = this.emotionId === emotion.id
            ? { ...this.lowerIds }
            : defaultLowerIds(emotion);
        slots[lower.technicalDimension] = lower.id;
        const selection = resolveEmotionSelection(this.gods, this.lowers, emotion, slots);
        if (!selection) return false;
        this.pauseAutoGod();
        this.clearActiveMotion();
        this.applyEmotionSelection(selection);
        this.godPriority = priority;
        this.mountDefaultDynamicForm(this.godPriority);
        this.apply();
        return true;
    }
    /** 清掉当前情绪神某个技术槽的下位神（调试面板全局脸等使用）。 */
    clearLowerGod(dimension: "posture" | "expression"): boolean {
        if (!this.emotionId) return false;
        const emotion = this.emotions.get(this.emotionId);
        if (!emotion || !this.lowerIds[dimension]) return false;
        const priority = clampPriority(0);
        if (priority > this.effectivePriority()) return false;
        const slots: LowerSlots = { ...this.lowerIds };
        delete slots[dimension];
        const selection = resolveEmotionSelection(this.gods, this.lowers, emotion, slots);
        if (!selection) return false;
        this.pauseAutoGod();
        this.clearActiveMotion();
        this.applyEmotionSelection(selection);
        this.godPriority = priority;
        this.mountDefaultDynamicForm(this.godPriority);
        this.apply();
        return true;
    }
    /** 正式情绪神切换：离开当前形/神 → 无形 → 情绪神默认态。 */
    requestEmotionGod(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const ok = this.requestEmotionGodInternal(idOrAlias, options);
        if (ok) this.pauseAutoGod();
        return ok;
    }
    private requestEmotionGodInternal(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const emotion = this.emotions.get(idOrAlias);
        if (!emotion) return false;
        const selection = resolveEmotionSelection(
            this.gods,
            this.lowers,
            emotion,
            defaultLowerIds(emotion),
        );
        if (!selection) return false;
        const priority = clampPriority(options.priority);
        if (priority > this.effectivePriority()) return false;
        if (!this.formless && this.emotionId === emotion.id) return true;
        const target = {
            targetGodId: emotion.id,
            targetStyleId: selection.styleId,
            targetEmotionId: emotion.id,
            targetLowerIds: selection.lowerIds,
        };
        if (this.activeForm) {
            this.pendingSwitch = { ...target, priority };
            if (isThreePhaseForm(this.activeForm.form) && !this.activeForm.forcedExit) {
                this.activeForm.exitCapture = this.captureActual();
                this.activeForm.forcedExit = true;
                this.activeForm.exitStartMs = this.activeForm.elapsedMs;
            }
            this.apply();
            return true;
        }
        if (this.formless) {
            this.pendingSwitch = { ...target, priority };
            this.formlessElapsedMs = 0;
            this.apply();
            return true;
        }
        this.beginFormless(target, priority);
        return true;
    }
    /** 正式神切换：离开形/当前神 → 无形 → 目标神；中途请求先走形 exit，不瞬移。 */
    requestGod(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const ok = this.requestGodInternal(idOrAlias, options);
        if (ok) this.pauseAutoGod();
        return ok;
    }
    private requestGodInternal(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const god = this.gods.get(idOrAlias);
        if (!god) return false;
        const resolved = god.cases?.length ? resolveCase(god) : null;
        if (god.cases?.length && !resolved) return false;
        const priority = clampPriority(options.priority);
        if (priority > this.effectivePriority()) return false;
        if (!this.emotionId && this.godId === god.id && this.activeForm && isDynamicForm(this.activeForm.form) &&
            !this.activeForm.forcedExit) {
            return true;
        }
        if (this.activeForm) {
            this.pendingSwitch = { targetGodId: god.id, targetStyleId: god.id, priority };
            if (isThreePhaseForm(this.activeForm.form) && !this.activeForm.forcedExit) {
                this.activeForm.exitCapture = this.captureActual();
                this.activeForm.forcedExit = true;
                this.activeForm.exitStartMs = this.activeForm.elapsedMs;
            }
            this.apply();
            return true;
        }
        if (this.formless) {
            this.pendingSwitch = { targetGodId: god.id, targetStyleId: god.id, priority };
            this.formlessElapsedMs = 0;
            this.apply();
            return true;
        }
        if (!this.emotionId && this.godId === god.id) return true;
        this.beginFormless({ targetGodId: god.id, targetStyleId: god.id }, priority);
        return true;
    }
    enterForm(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const form = this.forms.get(idOrAlias);
        if (!form) return false;
        const priority = clampPriority(options.priority);
        if (priority > this.effectivePriority()) return false;
        const from = formFromEndpoint(form);
        if (!from) return false;
        if (from.kind === "god" && from.id !== this.godId) return false;
        if (from.kind === "formless") {
            this.godId = "formless";
            this.activeCases = [];
            this.pendingSwitch = null;
        } else if (this.formless) {
            return false;
        }
        this.formless = false;
        this.formlessElapsedMs = 0;
        this.assetLayer.stopFormMotion();
        this.assetLayer.stopManualMotion();
        this.assetLayer.manualExpression = null;
        const baseEmotion = this.emotionId
            ? { emotionId: this.emotionId, lowerIds: { ...this.lowerIds } }
            : undefined;
        this.activeForm = {
            form,
            elapsedMs: 0,
            priority,
            ...(baseEmotion ? { baseEmotion } : {}),
        };
        this.activeForm.capture = this.captureActual();
        this.assetLayer.clearDegradedMotion();
        this.caseRuntime.clear();
        this.apply();
        this.beginFormMotion(this.activeForm);
        return true;
    }
    cancelForm(): boolean {
        if (!this.activeForm) return false;
        if (isThreePhaseForm(this.activeForm.form)) {
            if (!this.activeForm.forcedExit) {
                this.activeForm.exitCapture = this.captureActual();
                this.activeForm.forcedExit = true;
                this.activeForm.exitStartMs = this.activeForm.elapsedMs;
            }
            this.apply();
            return true;
        }
        this.completeForm();
        return true;
    }
    setFace(idOrAlias: string | null): boolean {
        this.assetLayer.manualExpression = null;
        if (idOrAlias === null) {
            this.faceId = null;
            this.apply();
            return true;
        }
        const face = this.faces.get(idOrAlias);
        if (!face) return false;
        this.faceId = face.id;
        this.apply();
        return true;
    }
    setProfile(profile: ProfileName): boolean {
        if (!dynamicsConfig.profiles[profile]) return false;
        this.profile = profile;
        this.runtime.setDynamicsProfile(profile);
        this.apply();
        return true;
    }
    setExpressionAsset(id: string | null, options: BodyRequestOptions = {}): boolean {
        const priority = clampPriority(options.priority);
        if (priority > this.effectivePriority()) return false;
        if (id === null) {
            this.assetLayer.manualExpression = null;
            this.apply();
            return true;
        }
        if (!this.assetLayer.hasExpression(id)) return false;
        this.assetLayer.manualExpression = id;
        this.apply();
        return true;
    }
    playMotionAsset(id: string, options: BodyRequestOptions = {}): boolean {
        const priority = clampPriority(options.priority);
        if (priority > this.effectivePriority()) return false;
        return this.assetLayer.playManualMotion(id);
    }
    /** 情绪向量驱动行为幅度/微动/自动选神；null 等价 clearEmotions。 */
    setEmotions(values: DebugEmotionValues | null): void {
        if (!values) {
            this.clearEmotions();
            return;
        }
        this.emotionValues = { ...values };
        this.behavior = computeBehaviorProfile(this.emotionValues);
        this.syncDynamicsMods();
        this.apply();
    }
    clearEmotions(): void {
        this.behavior = null;
        this.emotionValues = null;
        this.autoGodEnabled = false;
        this.emotionSelector.reset();
        this.syncDynamicsMods();
        this.apply();
    }
    setAutoGod(enabled: boolean): void {
        this.autoGodEnabled = enabled;
        if (enabled && !this.emotionValues) {
            this.emotionValues = createDebugEmotionValues();
            this.behavior = computeBehaviorProfile(this.emotionValues);
        }
        if (!enabled) this.emotionSelector.reset();
        this.syncDynamicsMods();
        this.apply();
    }
    setIntensity(emotion: number, trait: number): void {
        this.emotionIntensity = clamp(Number.isFinite(emotion) ? emotion : 0, 0, 1);
        this.traitBias = clamp(Number.isFinite(trait) ? trait : 0, -1, 1);
        this.behavior = null;
        this.emotionValues = null;
        this.autoGodEnabled = false;
        this.emotionSelector.reset();
        this.syncDynamicsMods();
        this.apply();
    }
    setPaused(paused: boolean): void {
        if (this.paused === paused) return;
        this.paused = paused;
        this.lastClockMs = null;
        if (paused) this.caseRuntime.clear();
        else this.apply();
    }
    setTakeover(takeover: "none" | "manual" | "probe"): void {
        if (this.takeover === takeover) return;
        this.takeover = takeover;
        if (takeover !== "none") this.caseRuntime.clear();
        else this.apply();
    }
    tick(dtMs?: number): void {
        if (this.paused) return;
        let dt: number;
        if (dtMs === undefined) {
            const now = typeof performance !== "undefined" ? performance.now() : Date.now();
            dt = this.lastClockMs === null ? 0 : Math.max(0, now - this.lastClockMs);
            this.lastClockMs = now;
        } else {
            dt = Number.isFinite(dtMs) ? Math.max(0, dtMs) : 0;
            this.lastClockMs = null;
        }
        this.caseRuntime.advance(dt);
        if (this.formless) {
            this.formlessElapsedMs += dt;
            if (this.pendingSwitch && this.formlessElapsedMs >= this.formlessMs) this.finishFormless();
            else this.apply();
            return;
        }
        if (this.activeForm) {
            const active = this.activeForm;
            active.elapsedMs += dt;
            if (isThreePhaseForm(active.form)) {
                if (this.isThreePhaseDone(active)) {
                    this.completeForm();
                    return;
                }
            } else if (active.form.loop) {
                active.elapsedMs %= active.form.durationMs ?? 1;
            } else if (active.elapsedMs >= (active.form.durationMs ?? 0)) {
                this.completeForm();
                return;
            }
        }
        this.advanceBehavior(dt);
        this.apply();
    }
    private isThreePhaseDone(active: ActiveForm): boolean {
        const form = active.form;
        const enter = enterDurationMs(form);
        const stay = stayDurationMs(form);
        const exit = exitDurationMs(form);
        if (active.forcedExit) return active.elapsedMs - (active.exitStartMs ?? 0) >= exit;
        if (form.stay?.loop) return false;
        return active.elapsedMs >= enter + stay + exit;
    }
    snapshot(): BodySnapshot {
        const active = this.activeForm;
        const activeGods = this.activeCases.map((c) => ({ godId: c.godId, caseId: c.caseId, dimension: c.dimension }));
        const newForm = active && isThreePhaseForm(active.form);
        return {
            god: this.formless ? "formless" : (this.emotionId ?? this.godId),
            ...(this.formless ? {} : { style: this.godId }),
            ...(this.emotionId ? { emotionGod: this.emotionId, lowerGods: this.selectedLowerIds() } : {}),
            ...(activeGods.length > 0 ? { activeGods } : {}),
            form: active?.form.id ?? null,
            formElapsedMs: active?.elapsedMs,
            ...(newForm ? { formPhase: this.activePhase(active), formBasis: formBasis(active.form) } : {}),
            formKind: active ? formKind(active.form) : undefined,
            formLayer: active ? formLayer(active.form) : undefined,
            formless: this.formless,
            ...(this.pendingSwitch ? { switchTo: this.pendingSwitch.targetGodId } : {}),
            scale: this.currentScale,
            profile: this.profile,
            expressionAsset: this.assetLayer.applied,
            degradedAssets: this.assetLayer.degradedAssets(),
            ...capabilityDiagnostics(this.runtime),
            takeover: this.takeover,
            face: this.faceId,
        };
    }
    debugState(): Record<string, unknown> {
        const activeGods = this.activeCases.map((c) => ({ godId: c.godId, caseId: c.caseId, dimension: c.dimension }));
        return {
            god: this.formless ? "formless" : (this.emotionId ?? this.godId),
            style: this.godId,
            emotionGod: this.emotionId,
            lowerGods: this.selectedLowerIds(),
            godPriority: this.godPriority,
            activeGods,
            caseState: this.caseRuntime.debug(),
            form: this.activeForm?.form.id ?? null,
            formPriority: this.activeForm?.priority ?? null,
            formElapsedMs: this.activeForm?.elapsedMs ?? null,
            formPhase: this.activeForm ? this.activePhase(this.activeForm) : null,
            formBasis: this.activeForm ? formBasis(this.activeForm.form) : null,
            formKind: this.activeForm ? formKind(this.activeForm.form) : null,
            formLayer: this.activeForm ? formLayer(this.activeForm.form) : null,
            formless: this.formless,
            switchTo: this.pendingSwitch?.targetGodId ?? null,
            scale: this.currentScale,
            headBudget: this.headBudget,
            profile: this.profile,
            face: this.faceId,
            expressionAsset: this.assetLayer.applied,
            degradedAssets: this.assetLayer.degradedAssets(),
            ...capabilityDiagnostics(this.runtime),
            manualExpression: this.assetLayer.manualExpression,
            manualMotionId: this.assetLayer.manualMotion,
            emotionIntensity: this.emotionIntensity,
            traitBias: this.traitBias,
            emotions: this.emotionValues ? { ...this.emotionValues } : null,
            behavior: this.behavior ? { ...this.behavior } : null,
            autoGod: this.autoGodEnabled,
            idle: null,
            drift: null,
            exclusive: [...this.lockKeys],
        };
    }
    /** 调试抽屉关闭时恢复进入前的身体状态（含优先级与占用锁）。 */
    debugRestore(state: BodyDebugRestore): boolean {
        this.clearActiveMotion();
        this.caseRuntime.clear();
        this.activeCases = [];
        this.resetEmotionState();
        const emotion = state.emotionGod
            ? this.emotions.get(state.emotionGod)
            : (this.gods.has(state.god) ? undefined : this.emotions.get(state.god));
        let restoredEmotion = false;
        if (emotion) {
            let lowerIds: LowerSlots;
            if (state.lowerGods && state.lowerGods.length > 0) {
                const slots = makeLowerSlots(this.lowers, state.lowerGods, emotion);
                if (!slots) return false;
                lowerIds = slots;
            } else {
                lowerIds = defaultLowerIds(emotion);
            }
            const selection = resolveEmotionSelection(this.gods, this.lowers, emotion, lowerIds);
            if (!selection) return false;
            this.applyEmotionSelection(selection);
            this.godPriority = clampPriority(state.godPriority);
            restoredEmotion = true;
        } else {
            const styleId = state.style && this.gods.has(state.style) ? state.style : state.god;
            const god = this.gods.get(styleId);
            if (!god) return false;
            this.godId = god.id;
            this.godPriority = clampPriority(state.godPriority);
        }
        this.emotionValues = state.emotions ? { ...state.emotions } : null;
        this.behavior = this.emotionValues ? computeBehaviorProfile(this.emotionValues) : null;
        this.syncDynamicsMods();
        this.autoGodEnabled = state.autoGod === true;
        this.emotionSelector.reset();
        this.behaviorClockMs = 0;
        this.faceId = state.face && this.faces.has(state.face) ? this.faces.get(state.face)!.id : null;
        if (!restoredEmotion && state.activeGods?.length) {
            const resolved = resolveActiveGods(this.gods, state.activeGods);
            if (resolved) {
                this.activeCases = resolved;
                this.godId = resolved.find((c) => c.dimension === "posture")?.godId ?? resolved[0]?.godId ?? this.godId;
            }
        }
        const restoreForm = state.form ? this.forms.get(state.form) : undefined;
        const from = restoreForm ? formFromEndpoint(restoreForm) : null;
        if (restoreForm && (from?.kind === "god" ? from.id === this.godId : state.god === "formless")) {
            const form = restoreForm;
            this.activeForm = { form, elapsedMs: 0, priority: clampPriority(state.formPriority ?? this.godPriority) };
            this.activeForm.capture = this.captureActual();
        }
        this.apply();
        if (this.activeForm) this.beginFormMotion(this.activeForm);
        return true;
    }
}

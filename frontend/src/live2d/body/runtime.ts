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
import {
    computeBehaviorProfile,
    EmotionSelector,
    resolveNaturalGod,
    resolveStreamerGod,
    rollLowerGod,
    type BehaviorProfile,
    type LowerDrawMemory,
    type VisualGodSelection,
} from "./behavior";
import { createDebugEmotionValues, type DebugEmotionKey, type DebugEmotionValues } from "./debug-emotion";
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
import {
    caseTargetsForScale,
    composeCaseTargets,
    resolveActiveGods,
    resolveCase,
    type CasePlanEntry,
    type ResolvedCase,
} from "./case-plan";
import { CaseRuntime } from "./case-runtime";
import { caseExpressionAsset, syncExpressionCandidates } from "./expression-plan";
import { syncDynamicsLocks } from "./lock-sync";
import { fillCatalogMaps, fillEmotionMaps } from "./catalog-maps";
import { computeHeadBudget, headAmplitudeFactor, isHeadLineKey, type HeadBudget } from "./head-budget";
import {
    classifyGodDistance,
    computeGodTransitionFrame,
    GOD_TRANSITION_MS,
    transitionBlinkScale,
    type GodTransitionFrame,
    type TransitionSnapshot,
    type TransitionVec,
} from "./god-transition";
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
    StackGodSpec,
  BodyDimension,
} from "./types";
import {
    compileLibraryDynamic,
    compileLibraryForm,
    libraryFormlessConfig,
    listLibraryActions,
    resolveLegacyFormAlias,
    type CompiledLibraryForm,
    type LibraryActionInfo,
    type LibraryFormKind,
} from "./form-library";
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
    targetStackId?: string | null;
    targetLowerMemory?: LowerDrawMemory;
    priority: number;
}
interface GodTransitionState {
    target: PendingSwitch & { targetEmotionId: string; targetLowerIds: LowerSlots };
    elapsedMs: number;
    totalMs: number;
    start: TransitionSnapshot;
    headStatic: TransitionVec;
    eyeStatic: TransitionVec;
    pTrigger: number;
    headNear: boolean;
    eyeNear: boolean;
    driverWasEnabled: boolean;
    formlessConfig: ReturnType<typeof libraryFormlessConfig>;
}
interface LibraryForegroundState {
    formId: string;
    templateId: string;
    kind: LibraryFormKind;
    label: string;
    priority: number;
    wasLowState: boolean;
}
interface LibraryPendingSwitch {
    kind: "emotion" | "god" | "low";
    id?: string;
    priority?: number;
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
    private readonly stacks = new Map<string, StackGodSpec>();
    private godId = "";
    private emotionId: string | null = null;
    /** 形内 visualGod 临时覆盖的视觉情绪神；逻辑神仍由 emotionId/lowerIds 保存。 */
    private visualEmotionId: string | null = null;
    private visualPrevGodId: string | null = null;
    private visualPrevCases: ResolvedCase[] = [];
    private stackId: string | null = null;
    private lowerIds: LowerSlots = {};
    private dynamicOverride: string | undefined;
    private godPriority: number;
    private activeForm: ActiveForm | null = null;
    private activeCases: ResolvedCase[] = [];
    private faceId: string | null = null;
    private formless = false;
    private formlessElapsedMs = 0;
    private pendingSwitch: PendingSwitch | null = null;
    private godTransition: GodTransitionState | null = null;
    private lastReject: { code: string; reason: string } | null = null;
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
    private readonly drawRng: () => number;
    private behavior: BehaviorProfile | null = null;
    private emotionValues: DebugEmotionValues | null = null;
    private autoGodEnabled = false;
    private brainSeq = -1;
    private brainChanges: Partial<Record<DebugEmotionKey, number>> | null = null;
    private streamerEvaluated = false;
    private lowerDrawGod: string | null = null;
    private lowerDrawMemory: LowerDrawMemory = {};
    private lowState = false;
    private policyBaseline: VisualGodSelection | null = null;
    private manualOverride = false;
    private soloLayer: BodyDimension | null = null;
    private soloSavedForm: ActiveForm | null = null;
    private libraryForeground: LibraryForegroundState | null = null;
    private libraryPending: LibraryPendingSwitch | null = null;
    private speechWanted = false;
    private readonly calmActionRange: [number, number];
    private readonly calmActionIds: string[];
    private calmIdleMs = 0;
    private calmActionDueMs = 0;
    private calmLastActionId: string | null = null;
    private calmSchedulerOn = false;
    private readonly autoActionRange: [number, number];
    private readonly autoActionIds: string[] | null;
    private autoActionElapsedMs = 0;
    private autoActionDueMs = 0;
    private lastAutoActionId: string | null = null;
    private autoActionOn = false;
    private readonly emotionSelector = new EmotionSelector();
    private behaviorClockMs = 0;
    private readonly dynamicFormsEnabled: boolean;
    /** 取一个下位神做静态提线核对：暂停动态形与自动选神，H/G 满幅显示，不经过 p。 */
    private inspectHold = false;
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
        fillEmotionMaps(this.emotions, this.lowers, this.stacks, this.catalog);
        this.caseRuntime = new CaseRuntime({
            readActualNorm: (key) => this.readActualNorm(key),
            // 静态核对直接落精确 H/E，不叠加动态层残差；否则参数面板的
            // 世界视线 G=H+E 会偏离视觉层选中的 G。
            write: (values) => this.runtime.setDirectNorms(values, !this.inspectHold),
        });
        this.drawRng = options.rng ?? Math.random;
        this.godPriority = clampPriority(options.initialGodPriority ?? 2);
        const initialEmotion = options.initialGod
            ? this.emotions.get(options.initialGod)
            : undefined;
        if (initialEmotion) {
            const drawn = this.drawLowerForEmotion(initialEmotion, defaultLowerIds(initialEmotion), {});
            if (!drawn) throw new Error(`情绪神默认态无效：${initialEmotion.id}`);
            this.applyEmotionSelection(drawn.selection);
            this.stackId = drawn.stackId;
            this.lowerDrawGod = initialEmotion.id;
            this.lowerDrawMemory = drawn.memory;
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
        const calmRange = options.calmActionIntervalMs ?? [45_000, 75_000];
        this.calmActionRange = [
            Math.max(0, calmRange[0]),
            Math.max(Math.max(0, calmRange[0]), calmRange[1]),
        ];
        this.calmActionIds = options.calmActionIds ?? [
            "glance_left",
            "glance_right",
            "glance_around",
            "gaze_follow",
            "small_nod",
            "nod_and_smile",
            "blink_soft",
        ];
        const autoRange = options.autoActionIntervalMs ?? [30_000, 60_000];
        this.autoActionRange = [
            Math.max(0, autoRange[0]),
            Math.max(Math.max(0, autoRange[0]), autoRange[1]),
        ];
        this.autoActionIds = options.autoActionIds ? [...options.autoActionIds] : null;
        this.syncDynamicsMods();
        this.mountDefaultDynamicForm(this.godPriority);
        this.apply();
    }
    /** 把当前神的默认动态形挂到底座形槽；调用方负责 apply。 */
    private mountDefaultDynamicForm(priority: number): void {
        if (!this.dynamicFormsEnabled) return;
        const override = this.dynamicOverride ? this.forms.get(this.dynamicOverride) : undefined;
        let form: FormSpec | null | undefined = override && isDynamicForm(override) ? override : undefined;
        if (!form) {
            const godId = this.libraryDynamicGodId();
            const compiled = godId ? compileLibraryDynamic(godId, this.profile, this.godId) : null;
            if (compiled) {
                const legacy = this.forms.get(compiled.form.id);
                form = legacy?.label ? { ...compiled.form, label: legacy.label } : compiled.form;
            } else {
                form = findDefaultDynamicForm(this.gods.get(this.godId), this.forms);
            }
        }
        if (!form) return;
        this.activeForm = { form, elapsedMs: 0, priority };
        this.activeForm.capture = this.captureActual();
    }
    /** 形库动态模板按逻辑神取参数；没有情绪选择时按基座风格找对应神。 */
    private libraryDynamicGodId(): string | null {
        if (this.lowState) return null;
        if (this.emotionId && this.emotions.has(this.emotionId)) return this.emotionId;
        if (this.godId === "neutral" && this.emotions.has("calm")) return "calm";
        for (const emotion of this.emotions.values()) {
            if (emotion.kind === "emotion" && emotion.baseStyle === this.godId) return emotion.id;
        }
        return null;
    }
    private selectedLowerIds(): string[] {
        return [this.lowerIds.posture, this.lowerIds.expression]
            .filter((id): id is string => Boolean(id));
    }
    private resetEmotionState(): void {
        this.emotionId = null;
        this.stackId = null;
        this.lowerIds = {};
        this.dynamicOverride = undefined;
        this.lowerDrawGod = null;
        this.lowerDrawMemory = {};
        this.visualEmotionId = null;
        this.visualPrevGodId = null;
        this.visualPrevCases = [];
    }
    /** 形库 visualGod 覆盖：只换渲染用的 godId/activeCases，不改逻辑情绪与下位槽。 */
    private applyVisualGodOverride(id: string | null): void {
        if (!id) {
            this.clearVisualGodOverride();
            return;
        }
        const emotion = this.emotions.get(id);
        if (!emotion) return;
        const selection = resolveEmotionSelection(this.gods, this.lowers, emotion, defaultLowerIds(emotion));
        if (!selection) return;
        if (this.visualEmotionId === null) {
            this.visualPrevGodId = this.godId;
            this.visualPrevCases = this.activeCases;
        }
        this.visualEmotionId = emotion.id;
        this.godId = selection.styleId;
        this.activeCases = selection.cases;
        if (selection.cases.length === 0) this.caseRuntime.clear();
    }
    /** 清掉视觉覆盖并恢复逻辑神的渲染态（不抽下位、不启动无形）。 */
    private clearVisualGodOverride(): void {
        if (this.visualEmotionId === null) return;
        this.visualEmotionId = null;
        const emotion = this.emotionId ? this.emotions.get(this.emotionId) : undefined;
        const selection = emotion
            ? resolveEmotionSelection(this.gods, this.lowers, emotion, this.lowerIds)
            : null;
        if (selection) {
            this.godId = selection.styleId;
            this.activeCases = selection.cases;
            if (selection.cases.length === 0) this.caseRuntime.clear();
        } else if (this.visualPrevGodId !== null) {
            this.godId = this.visualPrevGodId;
            this.activeCases = this.visualPrevCases;
        }
        this.visualPrevGodId = null;
        this.visualPrevCases = [];
    }
    private drawLowerForEmotion(
        emotion: EmotionGodSpec,
        baseSlots: LowerSlots,
        memory: LowerDrawMemory,
        stackId: string | null = this.stackId,
    ): { selection: EmotionSelection; stackId: string | null; memory: LowerDrawMemory } | null {
        const roll = rollLowerGod(
            emotion.id,
            [...this.stacks.values()],
            [...this.lowers.values()],
            { stackId, postureId: baseSlots.posture, expressionId: baseSlots.expression },
            this.drawRng,
            memory,
        );
        if (!roll) return null;
        const lowerIds: LowerSlots = {};
        if (roll.postureId) lowerIds.posture = roll.postureId;
        if (roll.expressionId) lowerIds.expression = roll.expressionId;
        const selection = resolveEmotionSelection(this.gods, this.lowers, emotion, lowerIds);
        if (!selection) return null;
        return { selection, stackId: roll.stackId, memory };
    }
    /** 进入/归位到某情绪神时按当前神记忆抽一次下位；同一神重复进入保留类内不放回记忆。 */
    private drawLowerForEntry(
        emotion: EmotionGodSpec,
        baseSlots?: LowerSlots,
    ): { selection: EmotionSelection; stackId: string | null } | null {
        if (this.lowerDrawGod !== emotion.id) {
            this.lowerDrawGod = emotion.id;
            this.lowerDrawMemory = {};
        }
        const base = baseSlots ?? (this.emotionId === emotion.id ? this.lowerIds : defaultLowerIds(emotion));
        const drawn = this.drawLowerForEmotion(emotion, base, this.lowerDrawMemory);
        if (!drawn) return null;
        return { selection: drawn.selection, stackId: drawn.stackId };
    }
    /** 应用已解析的情绪层选择；调用方负责切形/apply。 */
    private applyEmotionSelection(selection: EmotionSelection): void {
        this.emotionId = selection.emotion.id;
        this.stackId = null;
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
            this.godTransition?.target.priority ?? 99,
        );
    }
    private scaleNow(): number {
        if (this.inspectHold) return 1;
        if (this.behavior) return this.behavior.ampGain * profileGain(this.profile);
        return solveIntensity(this.emotionIntensity, this.traitBias, this.profile);
    }
    /** case 目标也走情绪幅度；头线使用与基座相同的 p 物理范围缩放。 */
    private caseScale(c: ResolvedCase, key?: string): number {
        if (this.inspectHold) return 1;
        if (this.soloLayer === "posture" && key && isHeadLineKey(key)) return 1;
        if (!this.behavior) return 1;
        const profile = profileGain(this.profile);
        if (this.headBudget && key && isHeadLineKey(key)) {
            return this.headBudget.factor;
        }
        return c.dimension === "expression"
            ? this.behavior.expressionGain * profile
            : this.behavior.ampGain * profile;
    }
    private headScaleNow(): number {
        if (this.inspectHold) return 1;
        const s = this.scaleNow();
        return this.headBudget ? this.headBudget.factor : s;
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
    /** 自动开启时，手动/模型命令作为覆盖：记录当前策略结果，等策略真正变化再接管。 */
    private beginManualOverride(): void {
        if (!this.autoGodEnabled) return;
        this.manualOverride = true;
        this.policyBaseline = this.currentPolicyChoice();
    }
    private currentPolicyChoice(): VisualGodSelection {
        const values = this.emotionValues ?? createDebugEmotionValues();
        if (this.profile === "streamer") {
            return resolveStreamerGod(values, this.brainChanges, this.emotionId);
        }
        return resolveNaturalGod(values, this.emotionId);
    }
    private applyPolicyChoice(choice: VisualGodSelection): void {
        if (this.manualOverride) {
            if (!this.policyBaseline) this.policyBaseline = choice;
            if (this.policyBaseline.kind === choice.kind && this.policyBaseline.godId === choice.godId) return;
            this.manualOverride = false;
            this.policyBaseline = null;
        }
        if (choice.kind === "low") {
            if (this.libraryForeground) {
                this.libraryPending = { kind: "low" };
                return;
            }
            if (!this.lowState) this.enterLowState();
            return;
        }
        if (this.libraryForeground && this.libraryPending?.kind === "low") this.libraryPending = null;
        if (this.lowState) this.leaveLowState();
        const target = choice.godId;
        if (!target) return;
        const already = this.godTransition?.target.targetEmotionId === target
            || this.pendingSwitch?.targetEmotionId === target;
        if (!already && this.emotionId === target && !this.lowState) return;
        this.requestEmotionGodInternal(target, { priority: 2 });
    }
    /** 自动选神：自然档每拍按当前值；主播档只在新的 applied brain round 或初始轮。 */
    private evaluateAutoGod(): void {
        if (!this.autoGodEnabled || !this.emotionValues) return;
        if (this.profile === "streamer") {
            if (this.streamerEvaluated) return;
            this.streamerEvaluated = true;
            this.applyPolicyChoice(resolveStreamerGod(this.emotionValues, this.brainChanges, this.emotionId));
            return;
        }
        this.applyPolicyChoice(resolveNaturalGod(this.emotionValues, this.emotionId));
    }
    private advanceBehavior(dt: number): void {
        this.behaviorClockMs += dt;
        const actionRunning = this.activeForm !== null &&
            (!isDynamicForm(this.activeForm.form) || this.activeForm.forcedExit === true);
        void actionRunning;
    }
    /**
     * 平静专属自动动作：只在平静神空闲时计时；前景形/换神/无形/独显期间暂停，
     * 离开平静清空计时；触发后重新抽下一个间隔，且优先不重复上一个动作。
     */
    private tickCalmActionScheduler(dt: number): void {
        if (this.emotionId !== "calm" || this.lowState) {
            if (this.calmSchedulerOn) {
                this.calmSchedulerOn = false;
                this.calmIdleMs = 0;
            }
            return;
        }
        if (!this.calmSchedulerOn) {
            this.calmSchedulerOn = true;
            this.calmIdleMs = 0;
            const [minMs, maxMs] = this.calmActionRange;
            this.calmActionDueMs = minMs + (maxMs - minMs) * clamp(this.drawRng(), 0, 0.999999);
        }
        if (this.libraryForeground || this.godTransition || this.formless || this.inspectHold ||
            this.soloLayer || this.speechWanted) return;
        if (this.activeForm && !isDynamicForm(this.activeForm.form)) return;
        this.calmIdleMs += dt;
        if (this.calmIdleMs < this.calmActionDueMs) return;
        this.calmIdleMs = 0;
        const [minMs, maxMs] = this.calmActionRange;
        this.calmActionDueMs = minMs + (maxMs - minMs) * clamp(this.drawRng(), 0, 0.999999);
        const allowed = this.libraryActionList().filter(
            (a) => a.allowed && this.calmActionIds.includes(a.id) && a.id !== this.calmLastActionId,
        );
        const pool = allowed.length > 0
            ? allowed
            : this.libraryActionList().filter((a) => a.allowed && this.calmActionIds.includes(a.id));
        if (pool.length === 0) return;
        const picked = pool[Math.floor(clamp(this.drawRng(), 0, 0.999999) * pool.length)];
        if (picked && this.enterLibraryAction(picked.id, { priority: 0 })) {
            this.calmLastActionId = picked.id;
        }
    }
    private resetAutoActionScheduler(): void {
        this.autoActionOn = false;
        this.autoActionElapsedMs = 0;
        this.autoActionDueMs = 0;
        this.lastAutoActionId = null;
    }
    private sampleAutoActionInterval(): number {
        const [minMs, maxMs] = this.autoActionRange;
        return minMs + (maxMs - minMs) * clamp(this.drawRng(), 0, 0.999999);
    }
    /** 非平静情绪神空闲自动动作：与 calm 调度同类暂停/恢复规则，不抽正在播放的同一动作。 */
    private tickAutoActionScheduler(dt: number): void {
        if (!this.emotionId || this.emotionId === "calm" || this.lowState) {
            if (this.autoActionOn) this.resetAutoActionScheduler();
            return;
        }
        if (!this.autoActionOn) {
            this.autoActionOn = true;
            this.autoActionElapsedMs = 0;
            this.autoActionDueMs = this.sampleAutoActionInterval();
        }
        if (this.libraryForeground || this.godTransition || this.formless || this.inspectHold ||
            this.soloLayer || this.speechWanted) return;
        if (this.activeForm && !isDynamicForm(this.activeForm.form)) return;
        this.autoActionElapsedMs += dt;
        if (this.autoActionElapsedMs < this.autoActionDueMs) return;
        this.autoActionElapsedMs = 0;
        this.autoActionDueMs = this.sampleAutoActionInterval();
        const actions = this.libraryActionList();
        const allowed = actions.filter(
            (a) => a.allowed &&
                (this.autoActionIds === null || this.autoActionIds.includes(a.id)) &&
                a.id !== this.lastAutoActionId,
        );
        const pool = allowed.length > 0
            ? allowed
            : actions.filter((a) => a.allowed && (this.autoActionIds === null || this.autoActionIds.includes(a.id)));
        if (pool.length === 0) return;
        const picked = pool[Math.floor(clamp(this.drawRng(), 0, 0.999999) * pool.length)];
        if (picked && this.enterLibraryAction(picked.id, { priority: 0 })) {
            this.lastAutoActionId = picked.id;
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
        if (this.soloLayer) {
            this.applySolo();
            this.caseRuntime.apply();
            return;
        }
        if (this.godTransition) {
            this.applyGodTransition();
            return;
        }
        if (this.formless) {
            this.applyFormless();
            this.caseRuntime.apply();
            return;
        }
        if (this.lowState) {
            this.applyLowState();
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
    /** 当前视觉神的头线 p 取值：换神看目标神；calm 取 12 情绪最大；低态为 0。 */
    private visualEmotionValue(): number {
        if (this.visualEmotionId) return this.emotionValueOf(this.visualEmotionId);
        const targetEmotion = this.godTransition?.target.targetEmotionId ?? this.pendingSwitch?.targetEmotionId;
        if (targetEmotion) return this.emotionValueOf(targetEmotion);
        if (this.emotionId) return this.emotionValueOf(this.emotionId);
        if (!this.emotionValues) return 0;
        return Math.max(...Object.values(this.emotionValues));
    }
    private emotionValueOf(emotionId: string): number {
        if (!this.emotionValues) return 0;
        if (emotionId === "calm") return Math.max(...Object.values(this.emotionValues));
        const v = this.emotionValues[emotionId as DebugEmotionKey];
        return Number.isFinite(v) ? v : 0;
    }
    /** 无神低态：自然档中性静息；主播档额外小幅低头基线，不走头线 p。 */
    private applyLowState(): void {
        this.caseRuntime.setPlan({});
        const lock = this.profile === "streamer" ? ["HeadLine.y"] : [];
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, new Set(lock));
        const norms = buildRestNorms(this.managed);
        if (this.profile === "streamer") norms["HeadLine.y"] = -0.18;
        this.runtime.setTargets(writeNormTargets(this.managed, norms, this.isDofAvailable));
    }
    private enterLowState(): void {
        if (this.lowState) return;
        this.clearActiveMotion();
        this.resetAutoActionScheduler();
        this.resetEmotionState();
        this.lowState = true;
        this.godId = this.gods.has("neutral") ? "neutral" : this.catalog.gods[0].id;
        // 低态不是高优先级占用：自动选神仍以 priority 2 接管回正常神。
        this.godPriority = 2;
        this.activeCases = [];
        this.caseRuntime.clear();
        this.apply();
    }
    private leaveLowState(): void {
        this.lowState = false;
    }
    /** 调试独显：只保留某一维度的下位神，其余层回到静止且停掉动态/驱动。 */
    setSoloLayer(layer: BodyDimension | null): boolean {
        if (layer !== null && layer !== "posture" && layer !== "expression") return false;
        if (this.soloLayer === layer) return true;
        if (layer !== null) {
            if (this.godTransition || this.formless || this.libraryForeground) return false;
            this.pauseAutoGod();
            if (this.activeForm) {
                this.soloSavedForm = this.activeForm;
                this.activeForm = null;
                this.assetLayer.stopFormMotion();
            }
            this.runtime.setDirectNorms({}, false);
            this.runtime.setDynamicsEnabled(false);
            this.runtime.setDriversEnabled(false);
            this.soloLayer = layer;
        } else {
            this.soloLayer = null;
            this.runtime.setDynamicsEnabled(true);
            this.runtime.setDriversEnabled(true);
            if (this.soloSavedForm) {
                this.activeForm = this.soloSavedForm;
                this.soloSavedForm = null;
                this.activeForm.capture ??= this.captureActual();
                this.beginFormMotion(this.activeForm);
            }
        }
        this.apply();
        return true;
    }
    private applySolo(): void {
        const layer = this.soloLayer;
        if (!layer) return;
        const cases = this.activeCases.filter((c) => c.dimension === layer);
        const s = this.scaleNow();
        this.currentScale = s;
        const locks = new Set<string>();
        for (const c of cases) for (const key of c.residualLock) locks.add(key);
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, locks);
        const plan: Record<string, CasePlanEntry> = {};
        for (const [key, entry] of Object.entries(composeCaseTargets(
            cases,
            (c) => c.transitionMs,
            (c, key) => this.caseScale(c, key),
        ))) {
            if (!this.managedByKey.has(key)) continue;
            if (this.isDofAvailable && !this.isDofAvailable(key)) continue;
            plan[key] = entry;
        }
        this.caseRuntime.setPlan(plan);
        const norms = buildRestNorms(this.managed);
        this.runtime.setTargets(writeNormTargets(this.managed, norms, this.isDofAvailable));
    }
    private syncMotionBudget(): void {
        const active = this.activeForm;
        const dynamic = active && isDynamicForm(active.form) ? active.form : null;
        const style = dynamic?.motion;
        const explicitForm = !!active && !isDynamicForm(active.form) && this.behavior !== null;
        // 自动头线幅度只看行为 p，对所有自动来源（动态形/姿态/表情/换神）同源生效；
        // 显式动作/说话形是“形”，不受情绪 p 预算与头线带截断；只保留物理量程限幅。
        // 参数直调走 direct 层，不经过这里，因此仍可使用 100% 物理量程。
        const visualOverride = this.visualEmotionId !== null;
        const budget = this.inspectHold || this.lowState
            || this.soloLayer !== null
            || (this.libraryForeground && !visualOverride)
            || (explicitForm && !visualOverride)
            ? null
            : computeHeadBudget(this.behavior, this.visualEmotionValue());
        this.headBudget = budget;
        this.runtime.setDynamicsMotionGain(style?.chainGain ?? 1);
        this.runtime.setDynamicsMotionHeadGain(budget?.factor ?? 1);
        this.runtime.setDynamicsHeadBand(budget
            ? {
                x: { min: budget.min.x, max: budget.max.x },
                y: { min: budget.min.y, max: budget.max.y },
            }
            : null);
    }
    private applyFormless(): void {
        const s = this.scaleNow();
        this.currentScale = s;
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, new Set());
        this.caseRuntime.setPlan({});
        const norms = buildRestNorms(this.managed);
        this.runtime.setTargets(writeNormTargets(this.managed, norms, this.isDofAvailable));
    }
    private captureTransitionSnapshot(): TransitionSnapshot {
        return {
            head: { x: this.readActualNorm("HeadLine.x"), y: this.readActualNorm("HeadLine.y") },
            eye: { x: this.readActualNorm("EyeLine.x"), y: this.readActualNorm("EyeLine.y") },
            capture: { x: this.readActualNorm("CaptureLine.x"), y: this.readActualNorm("CaptureLine.y") },
            eyelids: {
                left: this.readActualNorm("LeftEyeLine.y"),
                right: this.readActualNorm("RightEyeLine.y"),
            },
        };
    }
    private transitionStaticGaze(selection: EmotionSelection): { head: TransitionVec; eye: TransitionVec } | null {
        const god = this.gods.get(selection.styleId);
        if (!god) return null;
        const base = buildGodBaseNorms({
            managed: this.managed,
            god,
            scale: 1,
            headScale: 1,
        });
        const head = {
            x: clamp(base.get("HeadLine.x") ?? 0, -1, 1),
            y: clamp(base.get("HeadLine.y") ?? 0, -1, 1),
        };
        const eye = {
            x: clamp(base.get("EyeLine.x") ?? 0, -1, 1),
            y: clamp(base.get("EyeLine.y") ?? 0, -1, 1),
        };
        for (const item of selection.cases) {
            for (const [key, value] of Object.entries(item.targets)) {
                if (key === "HeadLine.x") head.x = clamp(value, -1, 1);
                else if (key === "HeadLine.y") head.y = clamp(value, -1, 1);
                else if (key === "EyeLine.x") eye.x = clamp(value, -1, 1);
                else if (key === "EyeLine.y") eye.y = clamp(value, -1, 1);
            }
        }
        return { head, eye };
    }
    private applyGodTransition(): void {
        const trans = this.godTransition;
        if (!trans) return;
        const formless = trans.formlessConfig;
        const frame: GodTransitionFrame = computeGodTransitionFrame({
            elapsedMs: trans.elapsedMs,
            totalMs: trans.totalMs,
            pNow: headAmplitudeFactor(this.visualEmotionValue()),
            start: trans.start,
            headStatic: trans.headStatic,
            eyeStatic: trans.eyeStatic,
            headNear: trans.headNear,
            eyeNear: trans.eyeNear,
            profile: this.profile,
            blinkDurationScale: formless?.blinkDurationScale ?? transitionBlinkScale(this.profile),
            ...(formless ? {
                phaseEnterMs: formless.enterMs,
                phaseStayMs: formless.stayMs,
                phaseExitMs: formless.exitMs,
                verticalCaptureScale: formless.verticalCaptureScale,
                verticalTimeScale: formless.verticalTimeScale,
                curves: formless.curves,
                nearEyeMs: formless.nearEyeMs,
            } : {}),
        });
        this.currentScale = this.scaleNow();
        const locks = new Set<string>([
            "HeadLine.x",
            "HeadLine.y",
            "CaptureLine.x",
            "CaptureLine.y",
            "EyeLine.x",
            "EyeLine.y",
        ]);
        // 近距眼线使用普通眨眼节奏：不锁眼睑，让常驻眨眼驱动继续叠加；
        // 远距才锁眼睑，由过渡控制器强制闭眼跳转。
        if (!trans.eyeNear) {
            locks.add("LeftEyeLine.y");
            locks.add("RightEyeLine.y");
        }
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, locks);
        const norms = buildRestNorms(this.managed);
        const put = (key: string, value: number) => {
            if (!this.managedByKey.has(key)) return;
            norms.set(key, clamp(value, -1, 1));
        };
        put("HeadLine.x", frame.head.x);
        put("HeadLine.y", frame.head.y);
        put("EyeLine.x", frame.eye.x);
        put("EyeLine.y", frame.eye.y);
        put("CaptureLine.x", frame.capture.x);
        put("CaptureLine.y", frame.capture.y);
        put("LeftEyeLine.y", frame.eyelids.left);
        put("RightEyeLine.y", frame.eyelids.right);
        if (!trans.eyeNear) {
            // 动态层弹簧/限速跟不上 140ms 级的闭眼，近距仍需常驻眨眼驱动；
            // 远距强制眨眼直接覆盖最终输出，保证在闭眼点确实合上再切视线。
            this.runtime.setDirectNorm("LeftEyeLine.y", frame.eyelids.left);
            this.runtime.setDirectNorm("RightEyeLine.y", frame.eyelids.right);
        }
        this.runtime.setTargets(writeNormTargets(this.managed, norms, this.isDofAvailable));
        this.caseRuntime.setPlan({});
    }
    private releaseTransitionEyeOverrides(): void {
        this.runtime.setDirectNorm("LeftEyeLine.y", null);
        this.runtime.setDirectNorm("RightEyeLine.y", null);
    }
    private endGodTransition(restoreDrivers = true): void {
        const trans = this.godTransition;
        if (!trans) return;
        this.godTransition = null;
        this.releaseTransitionEyeOverrides();
        if (restoreDrivers) this.runtime.setDriversEnabled(trans.driverWasEnabled);
    }
    private beginGodTransition(target: PendingSwitch, priority: number): boolean {
        this.inspectHold = false;
        this.lowState = false;
        if (!target.targetEmotionId) return false;
        const emotion = this.emotions.get(target.targetEmotionId);
        if (!emotion) return false;
        const selection = resolveEmotionSelection(
            this.gods,
            this.lowers,
            emotion,
            target.targetLowerIds ?? defaultLowerIds(emotion),
        );
        if (!selection) return false;
        const staticGaze = this.transitionStaticGaze(selection);
        if (!staticGaze) return false;
        const start = this.captureTransitionSnapshot();
        const pTrigger = headAmplitudeFactor(this.emotionValueOf(emotion.id));
        // 头线分级目标按设计固定为 p_trigger×H_static；过渡中的运动目标再随实时 p(t) 变化。
        const headTargetAtTrigger = {
            x: staticGaze.head.x * pTrigger,
            y: staticGaze.head.y * pTrigger,
        };
        const headDistance = classifyGodDistance(start.head, headTargetAtTrigger);
        const eyeDistance = classifyGodDistance(start.eye, staticGaze.eye);
        this.endGodTransition(true);
        this.formless = false;
        this.formlessElapsedMs = 0;
        this.pendingSwitch = null;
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
        const driverWasEnabled = this.runtime.isDriversEnabled();
        const formlessConfig = libraryFormlessConfig(this.profile);
        this.godTransition = {
            target: {
                ...target,
                targetEmotionId: emotion.id,
                targetLowerIds: selection.lowerIds,
                priority,
            },
            elapsedMs: 0,
            totalMs: formlessConfig
                ? Math.max(1, formlessConfig.enterMs + formlessConfig.stayMs + formlessConfig.exitMs)
                : GOD_TRANSITION_MS,
            start,
            headStatic: staticGaze.head,
            eyeStatic: staticGaze.eye,
            pTrigger,
            headNear: headDistance.near,
            eyeNear: eyeDistance.near,
            driverWasEnabled,
            formlessConfig,
        };
        this.apply();
        return true;
    }
    private finishGodTransition(): void {
        const trans = this.godTransition;
        if (!trans) return;
        const previousEmotion = this.emotionId;
        const target = trans.target;
        const emotion = this.emotions.get(target.targetEmotionId);
        const selection = emotion
            ? resolveEmotionSelection(
                this.gods,
                this.lowers,
                emotion,
                target.targetLowerIds,
            )
            : null;
        this.godTransition = null;
        this.releaseTransitionEyeOverrides();
        this.runtime.setDriversEnabled(trans.driverWasEnabled);
        this.formless = false;
        this.formlessElapsedMs = 0;
        if (selection) {
            this.applyEmotionSelection(selection);
            this.stackId = target.targetStackId ?? null;
            this.lowerDrawGod = target.targetEmotionId;
            this.lowerDrawMemory = { ...(target.targetLowerMemory ?? {}) };
            this.godPriority = target.priority;
            this.mountDefaultDynamicForm(this.godPriority);
        } else if (this.gods.has(target.targetStyleId)) {
            this.resetEmotionState();
            this.godId = target.targetStyleId;
            this.godPriority = target.priority;
        }
        if (this.emotionId !== previousEmotion) this.resetAutoActionScheduler();
        this.apply();
        this.resumeSpeechIfWanted();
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
        if (god) this.syncExpressionAsset(god, active);
        else syncExpressionCandidates(this.assetLayer, null, null, null);
        const s = this.scaleNow();
        const headScale = this.headScaleNow();
        const libraryActive = !!this.libraryForeground && this.libraryForeground.formId === form.id;
        const explicitForm = libraryActive || (!isDynamicForm(form) && this.behavior !== null);
        const activeScale = explicitForm ? 1 : s;
        this.currentScale = s;
        const locks = new Set<string>([...(god?.residualLock ?? []), ...(form.residualLock ?? [])]);
        for (const c of this.activeCases) for (const key of c.residualLock) locks.add(key);
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, locks);
        const face = this.faceId ? this.faces.get(this.faceId) : undefined;
        let norms: Map<string, number>;
        if (god) {
            norms = buildGodBaseNorms({ managed: this.managed, god, face, scale: s, headScale });
            for (const c of this.activeCases) {
                const factor = this.caseScale(c);
                const targets = caseTargetsForScale(c, (_item, key) =>
                    key && isHeadLineKey(key) ? headScale : factor);
                for (const [key, value] of Object.entries(targets)) {
                    if (!this.managedByKey.has(key)) continue;
                    norms.set(key, clamp(value, -1, 1));
                }
            }
        } else {
            norms = buildRestNorms(this.managed);
        }
        const path = phase === "enter" ? form.enter.path : phase === "stay" ? form.stay?.path : form.exit.path;
        const keyScale = !libraryActive && isDynamicForm(form) && form.motion?.pathScale
            ? (key: string) => motionPathScale(form.motion, key)
            : undefined;
        applyFormPath(
            norms,
            this.managed,
            path,
            form.mode,
            activeScale,
            local,
            keyScale,
            (key) => explicitForm ? 1 : (isHeadLineKey(key) ? headScale : s),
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
        const norms = buildLegacyNorms({
            managed: this.managed,
            god,
            face,
            active,
            scale: s,
            headScale: this.headScaleNow(),
            formScale: active && !isDynamicForm(active.form) && this.behavior !== null ? 1 : undefined,
        });
        this.runtime.setTargets(writeNormTargets(this.managed, norms, this.isDofAvailable));
        this.caseRuntime.setPlan({});
    }
    private applyCases(): void {
        if (this.activeForm) {
            this.applyCaseForm();
            return;
        }
        const stack = this.stackId ? this.stacks.get(this.stackId) : undefined;
        const pureStack = !!stack && !stack.baseStyle;
        const god = this.gods.get(this.godId);
        if (!god && !pureStack) return;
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
            (c, key) => this.caseScale(c, key),
        ))) {
            if (!this.managedByKey.has(key)) continue;
            if (this.isDofAvailable && !this.isDofAvailable(key)) continue;
            plan[key] = entry;
        }
        this.caseRuntime.setPlan(plan);
        const face = this.faceId ? this.faces.get(this.faceId) : undefined;
        const norms = pureStack
            ? buildRestNorms(this.managed)
            : buildGodBaseNorms({
                managed: this.managed,
                god: god!,
                face,
                scale: s,
                headScale: this.headScaleNow(),
            });
        this.runtime.setTargets(writeNormTargets(this.managed, norms, this.isDofAvailable));
    }
    private applyCaseForm(): void {
        const god = this.gods.get(this.godId);
        const active = this.activeForm;
        if (!god || !active) return;
        this.syncCaseExpressionAsset(this.activeCases);
        const s = this.scaleNow();
        this.currentScale = s;
        const locks = new Set<string>([...(god.residualLock ?? []), ...(active.form.residualLock ?? [])]);
        for (const c of this.activeCases) for (const key of c.residualLock) locks.add(key);
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, locks);
        const face = this.faceId ? this.faces.get(this.faceId) : undefined;
        const norms = buildCaseFormNorms({
            managed: this.managed,
            god,
            face,
            cases: this.activeCases,
            active,
            scale: s,
            headScale: this.headScaleNow(),
            caseScale: (c, key) => this.caseScale(c, key),
        });
        this.runtime.setTargets(writeNormTargets(this.managed, norms, this.isDofAvailable));
    }
    private completeForm(): void {
        const active = this.activeForm;
        if (!active) return;
        const library = this.libraryForeground && this.libraryForeground.formId === active.form.id
            ? this.libraryForeground
            : null;
        if (library) {
            const hadVisualOverride = this.visualEmotionId !== null;
            const logicalEmotionId = this.emotionId;
            const logicalLowerIds: LowerSlots = { ...this.lowerIds };
            const logicalStackId = this.stackId;
            const logicalLowerMemory: LowerDrawMemory = { ...this.lowerDrawMemory };
            this.libraryForeground = null;
            this.assetLayer.stopFormMotion();
            this.activeForm = null;
            this.assetLayer.clearDegradedMotion();
            this.clearVisualGodOverride();
            if (this.speechWanted && this.startLibrarySpeechInternal(library.priority)) return;
            const pending = this.libraryPending;
            if (pending) {
                this.libraryPending = null;
                if (pending.kind === "low") {
                    this.enterLowState();
                    return;
                }
                if (pending.kind === "emotion" && pending.id) {
                    if (this.requestEmotionGodInternal(pending.id, { priority: pending.priority ?? 2 })) return;
                }
                if (pending.kind === "god" && pending.id) {
                    if (this.requestGodInternal(pending.id, { priority: pending.priority ?? 0 })) return;
                }
            }
            if (library.wasLowState) {
                this.enterLowState();
                return;
            }
            if (this.pendingSwitch) {
                const target = this.pendingSwitch;
                this.pendingSwitch = null;
                if (target.targetEmotionId && this.beginGodTransition(target, target.priority)) return;
                this.beginFormless(target, target.priority);
                return;
            }
            if (hadVisualOverride && logicalEmotionId) {
                const emotion = this.emotions.get(logicalEmotionId);
                const selection = emotion
                    ? resolveEmotionSelection(this.gods, this.lowers, emotion, logicalLowerIds)
                    : null;
                if (emotion && selection) {
                    const target: PendingSwitch = {
                        targetGodId: emotion.id,
                        targetStyleId: selection.styleId,
                        targetEmotionId: emotion.id,
                        targetLowerIds: logicalLowerIds,
                        targetStackId: logicalStackId,
                        targetLowerMemory: logicalLowerMemory,
                        priority: this.godPriority,
                    };
                    if (this.beginGodTransition(target, this.godPriority)) return;
                }
            }
            const emotion = this.emotionId ? this.emotions.get(this.emotionId) : undefined;
            if (emotion) {
                const drawn = this.drawLowerForEntry(emotion, this.lowerIds);
                if (drawn) {
                    this.applyEmotionSelection(drawn.selection);
                    this.stackId = drawn.stackId;
                }
            }
            this.mountDefaultDynamicForm(this.godPriority);
            this.apply();
            return;
        }
        const wasDynamic = isDynamicForm(active.form);
        this.assetLayer.stopFormMotion();
        this.activeForm = null;
        this.assetLayer.clearDegradedMotion();
        if (this.pendingSwitch) {
            const target = this.pendingSwitch;
            this.pendingSwitch = null;
            if (target.targetEmotionId) {
                if (this.beginGodTransition(target, target.priority)) return;
            }
            this.beginFormless(target, target.priority);
            return;
        }
        if (active.baseEmotion) {
            const emotion = this.emotions.get(active.baseEmotion.emotionId);
            const drawn = emotion ? this.drawLowerForEntry(emotion, active.baseEmotion.lowerIds) : null;
            const selection = drawn?.selection
                ?? (emotion ? resolveEmotionSelection(this.gods, this.lowers, emotion, active.baseEmotion.lowerIds) : null);
            if (selection) {
                this.applyEmotionSelection(selection);
                if (drawn) this.stackId = drawn.stackId;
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
        this.resumeSpeechIfWanted();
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
        this.inspectHold = false;
        this.lowState = false;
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
        const previousEmotion = this.emotionId;
        if (target?.targetEmotionId) {
            if (this.beginGodTransition(target, target.priority)) return;
        }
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
        if (this.emotionId !== previousEmotion) this.resetAutoActionScheduler();
        this.mountDefaultDynamicForm(this.godPriority);
        this.apply();
    }
    private clearActiveMotion(): void {
        this.inspectHold = false;
        this.lowState = false;
        this.libraryForeground = null;
        this.libraryPending = null;
        this.speechWanted = false;
        this.visualEmotionId = null;
        this.visualPrevGodId = null;
        this.visualPrevCases = [];
        if (this.soloLayer) {
            this.soloLayer = null;
            this.soloSavedForm = null;
            this.runtime.setDynamicsEnabled(true);
            this.runtime.setDriversEnabled(true);
        }
        this.endGodTransition(true);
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
        this.beginManualOverride();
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
            this.beginManualOverride();
            this.activeCases = resolved;
            this.godPriority = priority;
            this.apply();
            return true;
        }
        this.beginManualOverride();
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
        this.beginManualOverride();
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
        const priority = clampPriority(options.priority);
        if (priority > this.effectivePriority()) return false;
        const previousEmotion = this.emotionId;
        const drawn = this.drawLowerForEntry(emotion, this.emotionId === emotion.id ? this.lowerIds : defaultLowerIds(emotion));
        if (!drawn) return false;
        this.beginManualOverride();
        this.clearActiveMotion();
        this.applyEmotionSelection(drawn.selection);
        this.stackId = drawn.stackId;
        this.godPriority = priority;
        if (this.emotionId !== previousEmotion) this.resetAutoActionScheduler();
        this.mountDefaultDynamicForm(this.godPriority);
        this.apply();
        return true;
    }
    /** 独立叠加神：显式 posture + expression，不带情绪默认基座/动态形（除非 stack 指定）。 */
    setStackGod(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const stack = this.stacks.get(idOrAlias);
        if (!stack) return false;
        const posture = this.lowers.get(stack.postureId);
        const expression = this.lowers.get(stack.expressionId);
        if (!posture || !expression ||
            posture.technicalDimension !== "posture" ||
            expression.technicalDimension !== "expression") return false;
        const postureGod = this.gods.get(posture.styleId);
        const expressionGod = this.gods.get(expression.styleId);
        if (!postureGod || !expressionGod) return false;
        const postureCase = resolveCase(postureGod, posture.caseId);
        const expressionCase = resolveCase(expressionGod, expression.caseId);
        if (!postureCase || !expressionCase) return false;
        const priority = clampPriority(options.priority);
        if (priority > this.effectivePriority()) return false;
        const baseStyle = stack.baseStyle && this.gods.has(stack.baseStyle) ? stack.baseStyle : null;
        const fallback = this.gods.has("neutral") ? "neutral" : this.catalog.gods[0].id;
        const inspectHold = options.staticPose === true;
        if (inspectHold) this.pauseAutoGod();
        this.beginManualOverride();
        this.clearActiveMotion();
        this.resetEmotionState();
        this.stackId = stack.id;
        this.godId = baseStyle ?? fallback;
        this.godPriority = priority;
        this.faceId = null;
        this.activeCases = [postureCase, expressionCase];
        this.dynamicOverride = undefined;
        this.inspectHold = inspectHold;
        if (!inspectHold && baseStyle && stack.dynamicId && this.dynamicFormsEnabled) {
            const form = this.forms.get(stack.dynamicId);
            if (form && isDynamicForm(form)) {
                this.activeForm = { form, elapsedMs: 0, priority };
                this.activeForm.capture = this.captureActual();
            }
        }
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
        const inspectHold = options.staticPose === true;
        if (inspectHold) this.pauseAutoGod();
        this.beginManualOverride();
        this.clearActiveMotion();
        this.applyEmotionSelection(selection);
        this.godPriority = priority;
        this.stackId = null;
        this.inspectHold = inspectHold;
        if (!inspectHold) this.mountDefaultDynamicForm(this.godPriority);
        this.apply();
        return true;
    }
    /** 退出静态提线核对，恢复当前情绪神的默认动态形；下位神选择保持不变。 */
    releaseInspectHold(): boolean {
        if (!this.inspectHold) return false;
        this.inspectHold = false;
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
        this.beginManualOverride();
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
        if (ok) this.beginManualOverride();
        return ok;
    }
    private requestEmotionGodInternal(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        if (this.inspectHold) {
            this.inspectHold = false;
            this.mountDefaultDynamicForm(this.godPriority);
            this.apply();
        }
        const emotion = this.emotions.get(idOrAlias);
        if (!emotion) return false;
        const priority = clampPriority(options.priority);
        if (priority > this.effectivePriority()) return false;
        if (this.libraryForeground) {
            if (!this.formless && this.emotionId === emotion.id) return true;
            this.libraryPending = { kind: "emotion", id: emotion.id, priority };
            return true;
        }
        if (!this.formless && this.emotionId === emotion.id) return true;
        if (this.godTransition && this.godTransition.target.targetEmotionId === emotion.id) {
            this.godTransition.target.priority = priority;
            return true;
        }
        // 目标态在请求时抽一次，但记忆只在过渡真正完成时提交；
        // 被新请求打断的过渡不消耗目标神的类内不放回记忆。
        const sameGod = !this.formless && this.emotionId === emotion.id;
        const baseSlots = sameGod ? this.lowerIds : defaultLowerIds(emotion);
        const baseMemory: LowerDrawMemory = sameGod && this.lowerDrawGod === emotion.id
            ? { ...this.lowerDrawMemory }
            : {};
        const drawn = this.drawLowerForEmotion(emotion, baseSlots, baseMemory);
        if (!drawn) return false;
        const target = {
            targetGodId: emotion.id,
            targetStyleId: drawn.selection.styleId,
            targetEmotionId: emotion.id,
            targetLowerIds: drawn.selection.lowerIds,
            targetStackId: drawn.stackId,
            targetLowerMemory: baseMemory,
            priority,
        };
        return this.beginGodTransition(target, priority);
    }
    /** 正式神切换：离开形/当前神 → 无形 → 目标神；中途请求先走形 exit，不瞬移。 */
    requestGod(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const ok = this.requestGodInternal(idOrAlias, options);
        if (ok) this.beginManualOverride();
        return ok;
    }
    private requestGodInternal(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        if (this.inspectHold) {
            this.inspectHold = false;
            this.mountDefaultDynamicForm(this.godPriority);
            this.apply();
        }
        if (this.libraryForeground) {
            const pendingGod = this.gods.get(idOrAlias);
            if (!pendingGod) return false;
            const priority = clampPriority(options.priority);
            if (priority > this.effectivePriority()) return false;
            this.libraryPending = { kind: "god", id: pendingGod.id, priority };
            return true;
        }
        if (this.godTransition) this.endGodTransition(true);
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
    /** 形库动作（前景形）：启动后暂停自动选神/下位重抽，逻辑神保持；完成或取消后归位。 */
    enterLibraryAction(templateId: string, options: BodyRequestOptions = {}): boolean {
        const priority = clampPriority(options.priority);
        if (priority > this.effectivePriority()) {
            this.recordReject("priority", "当前前景形/逻辑神优先级更高，动作被拒绝");
            return false;
        }
        if (this.soloLayer || this.formless || this.godTransition) {
            this.recordReject("busy", "独显、无形或换神过渡中，不能启动动作形");
            return false;
        }
        const compiled = compileLibraryForm("action", templateId, this.profile, this.libraryGodId(), {
            ignorePolicy: options.ignorePolicy === true,
        });
        if (!compiled) {
            this.recordReject("library_unavailable", "当前情绪神或档位不允许该动作，或模板不存在");
            return false;
        }
        return this.startLibraryForeground(compiled, priority);
    }
    /** 真实语音播放态 / 调试模拟说话。动作在播时延后，动作结束后续播说话形。 */
    setSpeechActive(active: boolean): boolean {
        if (!active) {
            this.speechWanted = false;
            if (this.libraryForeground?.kind === "speech" && this.activeForm) return this.cancelForm();
            return true;
        }
        this.speechWanted = true;
        if (this.libraryForeground) return true;
        return this.startLibrarySpeechInternal(0);
    }
    cancelLibraryForeground(): boolean {
        if (!this.libraryForeground) return false;
        this.speechWanted = false;
        return this.cancelForm();
    }
    libraryActionList(options: { ignorePolicy?: boolean } = {}): LibraryActionInfo[] {
        return listLibraryActions(this.profile, this.libraryGodId(), options);
    }
    /** 当前前景形库动作/说话快照；供指令桥与调试层判断是否可取消。 */
    libraryForegroundSnapshot(): { formId: string; templateId: string; kind: LibraryFormKind; label: string } | null {
        const fg = this.libraryForeground;
        return fg ? {formId: fg.formId, templateId: fg.templateId, kind: fg.kind, label: fg.label} : null;
    }
    private libraryGodId(): string | null {
        if (this.lowState || this.libraryForeground?.wasLowState) return null;
        if (this.visualEmotionId) return this.visualEmotionId;
        if (this.emotionId) return this.emotionId;
        return this.gods.has(this.godId) ? this.godId : null;
    }
    private startLibrarySpeechInternal(priority: number): boolean {
        if (this.libraryForeground) return true;
        if (this.soloLayer || this.formless || this.godTransition) return false;
        const compiled = compileLibraryForm("speech", "speech", this.profile, this.libraryGodId());
        if (!compiled) return false;
        return this.startLibraryForeground(compiled, priority);
    }
    private resumeSpeechIfWanted(): void {
        if (!this.speechWanted || this.libraryForeground) return;
        const compiled = compileLibraryForm("speech", "speech", this.profile, this.libraryGodId());
        if (compiled) this.startLibraryForeground(compiled, 0);
    }
    private startLibraryForeground(compiled: CompiledLibraryForm, priority: number): boolean {
        this.inspectHold = false;
        const wasLowState = this.libraryForeground?.wasLowState ?? this.lowState;
        if (this.lowState) this.lowState = false;
        this.assetLayer.stopFormMotion();
        this.assetLayer.stopManualMotion();
        this.assetLayer.manualExpression = null;
        this.assetLayer.clearDegradedMotion();
        this.caseRuntime.clear();
        this.formless = false;
        this.formlessElapsedMs = 0;
        const form = compiled.form;
        this.activeForm = { form, elapsedMs: 0, priority };
        this.activeForm.capture = this.captureActual();
        this.libraryForeground = {
            formId: form.id,
            templateId: compiled.templateId,
            kind: compiled.kind,
            label: compiled.label,
            priority,
            wasLowState,
        };
        this.applyVisualGodOverride(compiled.visualGod ?? null);
        this.apply();
        this.beginFormMotion(this.activeForm);
        return true;
    }
    enterForm(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const legacy = resolveLegacyFormAlias(idOrAlias);
        if (legacy?.kind === "action") {
            return this.enterLibraryAction(legacy.targetId, options);
        }
        if (legacy?.kind === "emotion") {
            return this.requestEmotionGod(legacy.targetId, { priority: options.priority });
        }
        if (this.libraryForeground) return false;
        if (this.godTransition) this.endGodTransition(true);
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
        this.inspectHold = false;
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
        if (this.libraryForeground?.kind === "speech") this.speechWanted = false;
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
        this.manualOverride = false;
        this.policyBaseline = null;
        this.brainChanges = null;
        this.streamerEvaluated = false;
        this.runtime.setDynamicsProfile(profile);
        if (this.visualEmotionId !== null) this.clearVisualGodOverride();
        if (this.autoGodEnabled) {
            if (this.profile === "streamer") {
                this.streamerEvaluated = true;
                if (this.emotionValues) {
                    this.applyPolicyChoice(resolveStreamerGod(this.emotionValues, null, this.emotionId));
                }
            } else if (this.emotionValues) {
                this.applyPolicyChoice(resolveNaturalGod(this.emotionValues, this.emotionId));
            }
        }
        if (!this.godTransition && !this.formless && !this.lowState && !this.inspectHold && this.activeForm && isDynamicForm(this.activeForm.form)) {
            const elapsed = this.activeForm.elapsedMs;
            this.mountDefaultDynamicForm(this.godPriority);
            if (this.activeForm) this.activeForm.elapsedMs = elapsed;
        }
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
        if (this.autoGodEnabled) this.evaluateAutoGod();
        this.apply();
    }
    clearEmotions(): void {
        this.behavior = null;
        this.emotionValues = null;
        this.autoGodEnabled = false;
        this.manualOverride = false;
        this.policyBaseline = null;
        this.brainChanges = null;
        this.streamerEvaluated = false;
        this.lowState = false;
        this.emotionSelector.reset();
        this.syncDynamicsMods();
        this.apply();
    }
    setAutoGod(enabled: boolean): void {
        if (enabled) {
            // 调试手势的 priority:0 只裁定“那一次请求”，不能变成自动选神的永久锁。
            this.godPriority = clampPriority(2);
            if (this.activeForm && isDynamicForm(this.activeForm.form)) {
                this.activeForm.priority = 2;
            }
        }
        if (enabled && this.inspectHold) {
            this.inspectHold = false;
            this.mountDefaultDynamicForm(this.godPriority);
        }
        this.autoGodEnabled = enabled;
        this.manualOverride = false;
        this.policyBaseline = null;
        if (enabled && !this.emotionValues) {
            this.emotionValues = createDebugEmotionValues();
            this.behavior = computeBehaviorProfile(this.emotionValues);
        }
        if (!enabled) {
            this.emotionSelector.reset();
            this.brainChanges = null;
            this.streamerEvaluated = false;
        } else {
            this.brainChanges = null;
            this.streamerEvaluated = this.profile === "streamer";
            if (this.profile === "streamer" && this.emotionValues) {
                this.applyPolicyChoice(resolveStreamerGod(this.emotionValues, null, this.emotionId));
            } else if (this.emotionValues) {
                this.applyPolicyChoice(resolveNaturalGod(this.emotionValues, this.emotionId));
            }
        }
        this.syncDynamicsMods();
        this.apply();
    }
    /** 来自 Go 的已应用大脑评估（只有实际写入轮次会递增 seq）。 */
    setBrainEval(seq: number, changes: Partial<Record<DebugEmotionKey, number>> | null): boolean {
        const next = Math.trunc(Number(seq) || 0);
        if (next <= this.brainSeq) return false;
        this.brainSeq = next;
        this.brainChanges = {};
        for (const [key, value] of Object.entries(changes ?? {})) {
            this.brainChanges[key as DebugEmotionKey] = Math.trunc(Number(value) || 0);
        }
        this.streamerEvaluated = false;
        return true;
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
        if (this.godTransition) {
            const trans = this.godTransition;
            trans.elapsedMs += dt;
            if (trans.elapsedMs >= trans.totalMs) this.finishGodTransition();
            else this.apply();
            return;
        }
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
        this.tickCalmActionScheduler(dt);
        this.tickAutoActionScheduler(dt);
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
            visualEmotionGod: this.visualEmotionId ?? this.emotionId ?? null,
            ...(activeGods.length > 0 ? { activeGods } : {}),
            form: active?.form.id ?? null,
            formElapsedMs: active?.elapsedMs,
            ...(newForm ? { formPhase: this.activePhase(active), formBasis: formBasis(active.form) } : {}),
            formKind: active ? formKind(active.form) : undefined,
            formLayer: active ? formLayer(active.form) : undefined,
            formless: this.formless,
            libraryForm: this.libraryForeground
                ? {
                    templateId: this.libraryForeground.templateId,
                    kind: this.libraryForeground.kind,
                    label: this.libraryForeground.label,
                }
                : null,
            speechActive: this.speechWanted,
            ...(this.pendingSwitch
                ? { switchTo: this.pendingSwitch.targetGodId }
                : this.godTransition
                    ? { switchTo: this.godTransition.target.targetGodId }
                    : {}),
            scale: this.currentScale,
            profile: this.profile,
            expressionAsset: this.assetLayer.applied,
            degradedAssets: this.assetLayer.degradedAssets(),
            ...capabilityDiagnostics(this.runtime),
            takeover: this.takeover,
            face: this.faceId,
            ...(this.stackId ? { stackGod: this.stackId } : {}),
            ...(this.soloLayer ? { soloLayer: this.soloLayer } : {}),
            lowState: this.lowState,
            autoGod: this.autoGodEnabled,
            inspectHold: this.inspectHold,
            manualOverride: this.manualOverride,
            policyBaseline: this.policyBaseline,
        };
    }
    debugState(): Record<string, unknown> {
        const activeGods = this.activeCases.map((c) => ({ godId: c.godId, caseId: c.caseId, dimension: c.dimension }));
        return {
            god: this.formless ? "formless" : (this.emotionId ?? this.godId),
            style: this.godId,
            emotionGod: this.emotionId,
            visualEmotionGod: this.visualEmotionId ?? this.emotionId ?? null,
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
            libraryForm: this.libraryForeground
                ? {
                    templateId: this.libraryForeground.templateId,
                    kind: this.libraryForeground.kind,
                    label: this.libraryForeground.label,
                }
                : null,
            speechActive: this.speechWanted,
            switchTo: this.pendingSwitch?.targetGodId ?? this.godTransition?.target.targetGodId ?? null,
            scale: this.currentScale,
            headBudget: this.headBudget,
            transition: this.godTransition
                ? {
                    targetEmotionId: this.godTransition.target.targetEmotionId,
                    elapsedMs: this.godTransition.elapsedMs,
                    totalMs: this.godTransition.totalMs,
                    headNear: this.godTransition.headNear,
                    eyeNear: this.godTransition.eyeNear,
                    pTrigger: this.godTransition.pTrigger,
                }
                : null,
            lastReject: this.lastReject ? { ...this.lastReject } : null,
            profile: this.profile,
            face: this.faceId,
            soloLayer: this.soloLayer,
            stackGod: this.stackId,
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
            inspectHold: this.inspectHold,
            lowState: this.lowState,
            logicalState: this.lowState ? "low" : this.emotionId ?? "none",
            manualOverride: this.manualOverride,
            policyBaseline: this.policyBaseline,
            brainSeq: this.brainSeq,
            brainChanges: this.brainChanges ? { ...this.brainChanges } : null,
            streamerEvaluated: this.streamerEvaluated,
            idle: null,
            drift: null,
            exclusive: [...this.lockKeys],
        };
    }
    recordReject(code: string, reason: string): void {
        this.lastReject = { code, reason };
    }
    clearReject(): void {
        this.lastReject = null;
    }
    isTransitioning(): boolean {
        return this.godTransition !== null;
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
        this.manualOverride = false;
        this.policyBaseline = null;
        this.lowState = false;
        this.brainChanges = null;
        this.streamerEvaluated = false;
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

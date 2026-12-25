// #身体 · #运行时
/**
 * 身体运行时：把神的慢姿态与形的快动作换算成 27 DOF 目标并写入提线运行时。
 * case 模式走线性直接覆盖，legacy 神/形保持原弹簧路径。
 */
import { CoordRuntime, capabilityDiagnostics } from "../../tether/runtime/runtime";
import { dynamicsConfig } from "../../tether/dynamics";
import type { ProfileName } from "../../tether/dynamics";
import { BodyAssetLayer } from "./asset-layer";
import { bodyCatalog as defaultCatalog, validateBodyCatalog } from "../catalog/catalog";
import { clamp, clampPriority } from "../shared/curve";
import { profileGain, solveIntensity } from "../forms/intensity";
import {
    computeBehaviorProfile,
    EmotionSelector,
    resolveNaturalSpirit,
    resolveStreamerSpirit,
    rollLowerSpirit,
    type BehaviorProfile,
    type LowerDrawMemory,
    type VisualSpiritSelection,
} from "../forms/behavior";
import { createDebugEmotionValues, type DebugEmotionKey, type DebugEmotionValues } from "../shared/debug-emotion";
import type { ShapeStart } from "./action-log";
import { buildManagedDofs, normFromValue, writeNormTargets, type ManagedDof } from "./managed";
import { buildCaseFormNorms, buildSpiritBaseNorms, buildLegacyNorms } from "../forms/legacy-plan";
import {
    anchorPhaseNorms,
    applyFormPath,
    buildRestNorms,
    enterDurationMs,
    exitDurationMs,
    formBasis,
    formKind,
    formLayer,
    formFromEndpoint,
    formToEndpoint,
    findDefaultDynamicForm,
    isDynamicForm,
    isThreePhaseForm,
    motionPathScale,
    stayDurationMs,
} from "../forms/form-plan";
import { headCouplingOffsets } from "../forms/head-coupling";
import {
    caseTargetsForScale,
    composeCaseTargets,
    resolveActiveSpirits,
    resolveCase,
    type CasePlanEntry,
    type ResolvedCase,
} from "../forms/case-plan";
import { CaseRuntime } from "../forms/case-runtime";
import { caseExpressionAsset, syncExpressionCandidates } from "../forms/expression-plan";
import { syncDynamicsLocks } from "./lock-sync";
import { fillCatalogMaps, fillEmotionMaps } from "../catalog/catalog-maps";
import { actionHeadCapBudget, computeHeadBudget, headAmplitudeFactor, isHeadLineKey, type HeadBudget } from "../forms/head-budget";
import {
    createSpeechOverlay,
    previewMouthLevel as previewMouthAt,
    SPEECH_BODY_FADE,
    speechOverlayNorms,
    tickSpeechOverlay,
    type SpeechOverlay,
} from "./speech-layer";
import {
    classifySpiritDistance,
    computeSpiritTransitionFrame,
    SPIRIT_TRANSITION_MS,
    SPIRIT_TRANSITION_NEAR_EYE_MS,
    transitionBlinkScale,
    type SpiritTransitionFrame,
    type TransitionSnapshot,
    type TransitionVec,
} from "../forms/spirit-transition";
import {
    defaultLowerIds,
    makeLowerSlots,
    resolveEmotionSelection,
    type EmotionSelection,
    type LowerSlots,
} from "../forms/emotion-plan";
import { lowerTrackProgress, splitLowerTrackKeys } from "../forms/lower-tracks";
import type {
  ActiveSpirit,
  BodyCatalog,
  BodyDebugRestore,
  BodyRequestOptions,
  BodyRequestSource,
  BodyRuntimeOptions,
  BodySnapshot,
  DynamicCycleSample,
  DynamicSample,
  EmotionSpiritSpec,
    FaceSpec,
    FormPhase,
    FormSpec,
    SpiritSpec,
    LowerSpiritSpec,
    StackSpiritSpec,
  BodyDimension,
  MouthOwner,
  PendingIntent,
  PendingIntentDraft,
  PendingQueueItem,
} from "../shared/types";
import {
    compileLibraryDynamic,
    compileLibraryForm,
    libraryFormlessConfig,
    listLibraryActions,
    resolveLegacyFormAlias,
    type CompiledLibraryForm,
    type LibraryActionInfo,
    type LibraryFormKind,
} from "../forms/form-library";
import {
    applyDynamicCycleTargets,
    applyDynamicSample,
    sampleDynamicCycle,
    sampleDynamicVariation,
} from "../forms/dynamic-sample";
import { DynamicScheduler } from "./dynamic-logic";
import {
    buildSpeechPlan,
    speechPlanAt,
    type SpeechHistory,
    type SpeechCueInput,
    type SpeechPlan,
} from "./speech-plan";
interface ActiveForm {
    form: FormSpec;
    elapsedMs: number;
    priority: number;
    forcedExit?: boolean;
    exitStartMs?: number;
    capture?: Map<string, number>;
    exitCapture?: Map<string, number>;
    /** 当前相位首帧的路径值（只用于首帧锚定，避免整段 crossfade）。 */
    pathPhase?: FormPhase;
    pathStart?: Map<string, number>;
    /** 进入显式形前若处于情绪层，完成后恢复该选择。 */
    baseEmotion?: { emotionId: string; lowerIds: LowerSlots };
    /** 本次动态形挂载抽到的自然变体（不包含旧动态/显式形）。 */
    dynamicSample?: DynamicSample;
    /** 当前循环的目标点；回到 0 后重新采样。 */
    dynamicCycle?: DynamicCycleSample;
    /** 每循环重采样的基准 form（已含挂载时的 amplitude/tempo/hold）。 */
    cycleBaseForm?: FormSpec;
    /** 按神动态逻辑的当前模式（诊断用）。 */
    dynamicMode?: {
        spiritId: string;
        modeId: string;
        modeLabel: string;
        reason: string;
        layerPhase: "enter" | "stay";
        index: number;
    };
}
/** 文本说话层：按当前语音时间取样 SpeechPlan；动作/无形期间退出，解除后从当前姿态重新 enter。 */
interface SpeechBehaviorState {
    plan: SpeechPlan;
    phase: "enter" | "stay" | "exited";
    enterStartMs: number;
    enterDurationMs: number;
    enterFrom: Map<string, number>;
    /** 进入后记录的计划时间（供诊断/测试）。 */
    lastSample?: { atMs: number; kind: string; label: string; unitIndex: number; phase: string };
}
interface PendingSwitch {
    targetSpiritId: string;
    targetStyleId: string;
    targetEmotionId?: string;
    targetLowerIds?: LowerSlots;
    targetStackId?: string | null;
    targetLowerMemory?: LowerDrawMemory;
    priority: number;
}
interface SpiritTransitionState {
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
    targetSelection: EmotionSelection;
    startNorms: Map<string, number>;
}
interface LibraryForegroundState {
    formId: string;
    templateId: string;
    kind: LibraryFormKind;
    label: string;
    priority: number;
    wasLowState: boolean;
}
interface NormalizedBodyRequest {
    priority: number;
    source: BodyRequestSource;
    /** 仅 source === "debug" 且显式 allowPreempt 时才允许抢占。 */
    debugPreempt: boolean;
}

/** 动作形三个相位里 HeadLine.x/y 的偏移极值（用于按头线余量等比压缩动作头线路径）。 */
function headPathExtents(form: FormSpec): {minX: number; maxX: number; minY: number; maxY: number} {
    const ext = {minX: 0, maxX: 0, minY: 0, maxY: 0};
    for (const path of [form.enter.path, form.stay?.path, form.exit.path]) {
        if (!path) continue;
        for (const k of path["HeadLine.x"] ?? []) {
            const v = Number(k.value);
            if (!Number.isFinite(v)) continue;
            if (v < ext.minX) ext.minX = v;
            if (v > ext.maxX) ext.maxX = v;
        }
        for (const k of path["HeadLine.y"] ?? []) {
            const v = Number(k.value);
            if (!Number.isFinite(v)) continue;
            if (v < ext.minY) ext.minY = v;
            if (v > ext.maxY) ext.maxY = v;
        }
    }
    return ext;
}

/**
 * 前景动作的头线路径增益：把“神基线 + 整条动作 HeadLine 路径”收进 ±cap，x/y 共用一个系数保持头线比例。
 * 只压头线；不改变时长/相位，也不压其他线。
 */
function actionHeadPathGain(form: FormSpec, baseX: number, baseY: number, cap: number): number {
    if (!(cap > 0)) return 0;
    const e = headPathExtents(form);
    let gain = 1;
    if (e.maxX > 0) gain = Math.min(gain, (cap - baseX) / e.maxX);
    if (e.minX < 0) gain = Math.min(gain, (cap + baseX) / -e.minX);
    if (e.maxY > 0) gain = Math.min(gain, (cap - baseY) / e.maxY);
    if (e.minY < 0) gain = Math.min(gain, (cap + baseY) / -e.minY);
    return Math.max(0, Math.min(1, gain));
}
/**
 * 主播档的固定“演员基座”：13 个情绪神仍按情绪突变切换，但它们都落在
 * 同一个 neutral 基座体态上，不再随神换 baseStyle 的身体/基础姿态；
 * 下位姿态、表情、动态形与动作仍按各自的神解析，各神基础脸也保留。
 */
const STREAMER_ACTOR_STYLE = "neutral";
/** 主播演员的固定动态逻辑：不随情绪神换动态语气/模式；表情、动作、说话仍按情绪神。 */
const STREAMER_ACTOR_DYNAMIC_SPIRIT = "calm";

export class BodyRuntime {
    catalog: BodyCatalog;
    private readonly runtime: CoordRuntime;
    private readonly isDofAvailable?: (dofKey: string) => boolean;
    private readonly managed: ManagedDof[];
    private readonly managedByKey: Map<string, ManagedDof>;
    private readonly spirits = new Map<string, SpiritSpec>();
    private readonly forms = new Map<string, FormSpec>();
    private readonly faces = new Map<string, FaceSpec>();
    private readonly emotions = new Map<string, EmotionSpiritSpec>();
    private readonly lowers = new Map<string, LowerSpiritSpec>();
    private readonly stacks = new Map<string, StackSpiritSpec>();
    private spiritId = "";
    private emotionId: string | null = null;
    /** 形内 visualSpirit 临时覆盖的视觉情绪神；逻辑神仍由 emotionId/lowerIds 保存。 */
    private visualEmotionId: string | null = null;
    private visualPrevSpiritId: string | null = null;
    private visualPrevCases: ResolvedCase[] = [];
    private stackId: string | null = null;
    private lowerIds: LowerSlots = {};
    private dynamicOverride: string | undefined;
    private spiritPriority: number;
    private activeForm: ActiveForm | null = null;
    private activeCases: ResolvedCase[] = [];
    private faceId: string | null = null;
    private formless = false;
    private formlessElapsedMs = 0;
    private pendingSwitch: PendingSwitch | null = null;
    private spiritTransition: SpiritTransitionState | null = null;
    private lastReject: { code: string; reason: string; priority?: number; source?: BodyRequestSource; id?: string } | null = null;
    private readonly formlessMs: number;
    private profile: ProfileName;
    private emotionIntensity: number;
    private traitBias: number;
    private currentScale = 0;
    private headBudget: HeadBudget | null = null;
    /** 当前帧是否处于前景动作形：动作形用固定的 7500 头线预算（p=0.40），并等比收动作头线路径。 */
    private actionHeadCapped = false;
    /** 头线带外沿（扣说话后的显示绝对值与预算带取 max）；无带时为 null。 */
    private heldHead: { x: number; y: number } | null = null;
    private lockKeys = new Set<string>();
    private lastClockMs: number | null = null;
    private paused = false;
    private takeover: "none" | "manual" | "probe" = "none";
    private readonly assetLayer: BodyAssetLayer;
    private readonly caseRuntime: CaseRuntime;
    private readonly drawRng: () => number;
    /** 动态形进入时抽自然变体的独立随机源；缺省不启用（测试/旧装配保持确定）。 */
    private readonly dynamicRng?: () => number;
    private behavior: BehaviorProfile | null = null;
    private emotionValues: DebugEmotionValues | null = null;
    private autoSpiritEnabled = false;
    private brainSeq = -1;
    private brainChanges: Partial<Record<DebugEmotionKey, number>> | null = null;
    private streamerEvaluated = false;
    private lowerDrawSpirit: string | null = null;
    private lowerDrawMemory: LowerDrawMemory = {};
    private lowState = false;
    /** 低态中启动的整条动作链尚未结束：即使中间换过动作，链尾仍需恢复低态（F4）。 */
    private lowReturnPending = false;
    private policyBaseline: VisualSpiritSelection | null = null;
    private manualOverride = false;
    private soloLayer: BodyDimension | null = null;
    private soloSavedForm: ActiveForm | null = null;
    private libraryForeground: LibraryForegroundState | null = null;
    /** 旧回复动作（Cubism motion）等外部前景的计数：它们不走 libraryForeground，但同属“动作形为主”。 */
    private externalForegroundCount = 0;
    /** 统一待执行队列：动作/legacy 形与基底换神/低态共用，按 (priority, seq) 升序出队。 */
    private intentQueue: PendingIntent[] = [];
    private nextIntentSeq = 0;
    private pumpingIntents = false;
    /** 真实开始的前景形（仅“形”）；由 BodyBridge 取走生成 [身体] 日志。取消/自然结束/顶替不记录。 */
    private shapeStarts: ShapeStart[] = [];
    /** 真实 TTS 与调试预览各占一个槽，互不覆盖；显示优先级 TTS > 预览。 */
    private ttsOverlay: SpeechOverlay | null = null;
    private previewOverlay: SpeechOverlay | null = null;
    /** 最近一次说话编译的归属键（speech|档位|形库神）；失败也记录失败 key，避免每帧重试。 */
    private speechCompileKey: string | null = null;
    private readonly compileSpeechFn: typeof compileLibraryForm;
    /** 说话身体叠加增益 0..1：无前景形时淡入到 1，前景形出现淡出到 0，硬暂停直接归零。 */
    private speechBodyGain = 0;
    private speechBodyTarget: 0 | 1 = 0;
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
    /** 本轮（一次朗读回复）已真正开始的前景形 ID：轮内不重复，轮结束清空。 */
    private actionRoundActive = false;
    private actionRoundUsed = new Set<string>();
    private readonly emotionSelector = new EmotionSelector();
    private behaviorClockMs = 0;
    private readonly dynamicFormsEnabled: boolean;
    /** 按神动态逻辑：每个神的模式序列由其逻辑表 + 转移/历史决定，不再固定循环一份曲线。 */
    private readonly dynamicScheduler = new DynamicScheduler({ seed: 0x5eed2026 });
    /** 文本说话行为层（仅当 TTS cue 可用时启用；无 cue/预览保留旧叠加兜底）。 */
    private speechCue: SpeechCueInput | null = null;
    private speechClock: (() => number) | null = null;
    private speechPlan: SpeechPlan | null = null;
    private speechPlanKey = "";
    private speechPlanHistory: SpeechHistory | null = null;
    private speechBehavior: SpeechBehaviorState | null = null;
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
        fillCatalogMaps(this.spirits, this.forms, this.faces, this.catalog);
        fillEmotionMaps(this.emotions, this.lowers, this.stacks, this.catalog);
        this.caseRuntime = new CaseRuntime({
            readActualNorm: (key) => this.readActualNorm(key),
            // 静态核对直接落精确 H/E，不叠加动态层残差；否则参数面板的
            // 世界视线 G=H+E 会偏离视觉层选中的 G。
            write: (values) => this.runtime.setDirectNorms(values, !this.inspectHold),
        });
        this.drawRng = options.rng ?? Math.random;
        this.dynamicRng = options.dynamicRng;
        this.compileSpeechFn = options.compileSpeech ?? compileLibraryForm;
        const profile = options.profile ?? (dynamicsConfig.defaultProfile as ProfileName);
        if (!dynamicsConfig.profiles[profile]) throw new Error(`未知档位：${profile}`);
        this.profile = profile;
        this.spiritPriority = clampPriority(options.initialSpiritPriority ?? 2);
        const initialEmotion = options.initialSpirit
            ? this.emotions.get(options.initialSpirit)
            : undefined;
        if (initialEmotion) {
            const drawn = this.drawLowerForEmotion(initialEmotion, defaultLowerIds(initialEmotion), {});
            if (!drawn) throw new Error(`情绪神默认态无效：${initialEmotion.id}`);
            this.applyEmotionSelection(drawn.selection);
            this.stackId = drawn.stackId;
            this.lowerDrawSpirit = initialEmotion.id;
            this.lowerDrawMemory = drawn.memory;
        } else {
            const initial = options.initialSpirit ?? (this.spirits.has("neutral") ? "neutral" : this.catalog.spirits[0].id);
            const spirit = this.spirits.get(initial);
            if (!spirit) throw new Error(`未知的神：${initial}`);
            this.spiritId = spirit.id;
            const initialCase = spirit.cases?.length ? resolveCase(spirit) : null;
            if (initialCase) this.activeCases = [initialCase];
        }
        this.emotionIntensity = clamp(Number.isFinite(options.emotionIntensity) ? (options.emotionIntensity as number) : 0, 0, 1);
        this.traitBias = clamp(Number.isFinite(options.traitBias) ? (options.traitBias as number) : 0, -1, 1);
        if (options.emotions) {
            this.emotionValues = { ...options.emotions };
            this.behavior = computeBehaviorProfile(this.emotionValues);
        }
        this.autoSpiritEnabled = options.autoSpirit === true;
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
        this.mountDefaultDynamicForm(this.spiritPriority);
        this.apply();
    }
    /** 把当前神的默认动态形挂到底座形槽；调用方负责 apply。 */
    private mountDefaultDynamicForm(priority: number, capture?: Map<string, number>): void {
        if (!this.dynamicFormsEnabled) return;
        const override = this.dynamicOverride ? this.forms.get(this.dynamicOverride) : undefined;
        let form: FormSpec | null | undefined = override && isDynamicForm(override) ? override : undefined;
        let dynamicSample: DynamicSample | undefined;
        let dynamicMode: ActiveForm["dynamicMode"];
        if (!form) {
            const spiritId = this.libraryDynamicSpiritId();
            // 新动态逻辑：按当前姿态神的状态逻辑取下一段有限微行为（不复播同一动作、不走固定循环）。
            const scheduled = spiritId ? this.dynamicScheduler.next(spiritId, this.profile, this.spiritId) : null;
            if (scheduled) {
                // 保留旧默认动态形 id 作为运行时形状标识，兼容诊断/旧约定；真正模式看 dynamicMode。
                const legacyId = findDefaultDynamicForm(this.spirits.get(this.spiritId), this.forms)?.id
                    ?? scheduled.form.id;
                form = { ...scheduled.form, id: legacyId, label: scheduled.modeLabel };
                dynamicMode = {
                    spiritId: scheduled.spiritId,
                    modeId: scheduled.modeId,
                    modeLabel: scheduled.modeLabel,
                    reason: scheduled.modeReason,
                    layerPhase: scheduled.layerPhase,
                    index: scheduled.index,
                };
            } else {
                const compiled = spiritId ? compileLibraryDynamic(spiritId, this.profile, this.spiritId) : null;
                if (compiled) {
                    if (compiled.variation && this.dynamicRng) {
                        const applied = applyDynamicSample(
                            compiled.form,
                            sampleDynamicVariation(compiled.variation, this.dynamicRng),
                        );
                        form = applied.form;
                        dynamicSample = applied.sample;
                    } else {
                        form = compiled.form;
                    }
                    const legacy = this.forms.get(compiled.form.id);
                    if (legacy?.label) form = { ...form, label: legacy.label };
                } else {
                    form = findDefaultDynamicForm(this.spirits.get(this.spiritId), this.forms);
                }
            }
        }
        if (!form) return;
        // 初始目标点不在 mount 里抢抽：首次 apply 会按当前 elapsed 的
        // cycle index 采样。这样 setProfile 在 mount 后恢复旧 elapsed 时，
        // 不会先浪费一个 index=0 抽样、再跳到历史 index。
        const cycleBaseForm = form.cycleTargets && this.dynamicRng ? form : undefined;
        this.activeForm = {
            form,
            elapsedMs: 0,
            priority,
            ...(dynamicSample ? { dynamicSample } : {}),
            ...(cycleBaseForm ? { cycleBaseForm } : {}),
            ...(dynamicMode ? { dynamicMode } : {}),
        };
        this.activeForm.capture = capture ?? this.displayedNorms();
    }
    /** 形库动态模板按逻辑神取参数；没有情绪选择时按基座风格找对应神。 */
    private libraryDynamicSpiritId(): string | null {
        if (this.lowState) return null;
        // 主播档：演员姿态/动态层固定，不随情绪神切换；
        // 表情、expression case、动作、说话仍由 emotionId 决定。
        if (this.profile === "streamer") return STREAMER_ACTOR_DYNAMIC_SPIRIT;
        if (this.emotionId && this.emotions.has(this.emotionId)) return this.emotionId;
        if (this.spiritId === "neutral" && this.emotions.has("calm")) return "calm";
        for (const emotion of this.emotions.values()) {
            if (emotion.kind === "emotion" && emotion.baseStyle === this.spiritId) return emotion.id;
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
        this.lowerDrawSpirit = null;
        this.lowerDrawMemory = {};
        this.visualEmotionId = null;
        this.visualPrevSpiritId = null;
        this.visualPrevCases = [];
    }
    /** 形库 visualSpirit 覆盖：只换渲染用的 spiritId/activeCases，不改逻辑情绪与下位槽。 */
    private applyVisualSpiritOverride(id: string | null): void {
        if (!id) {
            this.clearVisualSpiritOverride();
            return;
        }
        const emotion = this.emotions.get(id);
        if (!emotion) return;
        const selection = this.selectEmotionForProfile(emotion, defaultLowerIds(emotion));
        if (!selection) return;
        if (this.visualEmotionId === null) {
            this.visualPrevSpiritId = this.spiritId;
            this.visualPrevCases = this.activeCases;
        }
        this.visualEmotionId = emotion.id;
        this.spiritId = selection.styleId;
        this.activeCases = this.activeCasesForProfile(selection.cases);
        if (this.activeCases.length === 0) this.caseRuntime.clear();
    }
    /** 清掉视觉覆盖并恢复逻辑神的渲染态（不抽下位、不启动无形）。 */
    private clearVisualSpiritOverride(): void {
        if (this.visualEmotionId === null) return;
        this.visualEmotionId = null;
        const emotion = this.emotionId ? this.emotions.get(this.emotionId) : undefined;
        const selection = emotion
            ? this.selectEmotionForProfile(emotion, this.lowerIds)
            : null;
        if (selection) {
            this.spiritId = selection.styleId;
            this.activeCases = this.activeCasesForProfile(selection.cases);
            if (this.activeCases.length === 0) this.caseRuntime.clear();
        } else if (this.visualPrevSpiritId !== null) {
            this.spiritId = this.visualPrevSpiritId;
            this.activeCases = this.visualPrevCases;
        }
        this.visualPrevSpiritId = null;
        this.visualPrevCases = [];
    }
    private drawLowerForEmotion(
        emotion: EmotionSpiritSpec,
        baseSlots: LowerSlots,
        memory: LowerDrawMemory,
        stackId: string | null = this.stackId,
    ): { selection: EmotionSelection; stackId: string | null; memory: LowerDrawMemory } | null {
        const roll = rollLowerSpirit(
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
        const selection = this.selectEmotionForProfile(emotion, lowerIds);
        if (!selection) return null;
        return { selection, stackId: roll.stackId, memory };
    }
    /** 进入/归位到某情绪神时按当前神记忆抽一次下位；同一神重复进入保留类内不放回记忆。 */
    private drawLowerForEntry(
        emotion: EmotionSpiritSpec,
        baseSlots?: LowerSlots,
    ): { selection: EmotionSelection; stackId: string | null } | null {
        if (this.lowerDrawSpirit !== emotion.id) {
            this.lowerDrawSpirit = emotion.id;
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
        // 主播档无论选择是在何档解析的，落到当前演员时都使用固定基座。
        this.spiritId = this.profile === "streamer" && this.spirits.has(STREAMER_ACTOR_STYLE)
            ? STREAMER_ACTOR_STYLE
            : selection.styleId;
        this.lowerIds = { ...selection.lowerIds };
        this.dynamicOverride = selection.dynamicId;
        this.activeCases = this.activeCasesForProfile(selection.cases);
        if (this.activeCases.length === 0) this.caseRuntime.clear();
    }
    /** 主播档只固定演员体态：posture 下位 case 不套用；expression case 仍按情绪神。 */
    private activeCasesForProfile(cases: ResolvedCase[]): ResolvedCase[] {
        return this.profile === "streamer"
            ? cases.filter((c) => c.dimension !== "posture")
            : cases;
    }
    /** 主播档固定 neutral 演员基座；其他档沿用 emotion.baseStyle。 */
    private selectEmotionForProfile(emotion: EmotionSpiritSpec, lowerIds: LowerSlots): EmotionSelection | null {
        return resolveEmotionSelection(
            this.spirits,
            this.lowers,
            emotion,
            lowerIds,
            this.profile === "streamer" ? STREAMER_ACTOR_STYLE : undefined,
        );
    }
    /**
     * 主播档只固定演员的 base 体态；各神的基础脸仍取自该神原 baseStyle，
     * 否则悲伤的垂眼、羞赧的泛红等会被 neutral 基座抹掉。
     */
    private faceSpiritForStreamerActor(): SpiritSpec | undefined {
        if (this.profile !== "streamer" || !this.emotionId) return undefined;
        const emotion = this.emotions.get(this.emotionId);
        return emotion ? this.spirits.get(emotion.baseStyle) : undefined;
    }
    private readActualNorm(key: string): number {
        const m = this.managedByKey.get(key);
        if (!m) return 0;
        const value = this.runtime.state()[m.lineId]?.[m.dofKey];
        return value === undefined ? m.restNorm : normFromValue(m, value);
    }
    /** 当前实际显示值（扣掉可叠加的说话层）的归一化快照。 */
    private displayedNorms(): Map<string, number> {
        const capture = new Map<string, number>();
        const state = this.runtime.state();
        const overlay = this.overlayOffsets();
        for (const m of this.managed) {
            const value = state[m.lineId]?.[m.dofKey];
            const base = value === undefined ? m.restNorm : normFromValue(m, value);
            capture.set(m.key, clamp(base - (overlay[m.key] ?? 0), -1, 1));
        }
        return capture;
    }
    /** 归一化请求参数：priority 缺省 0（最强），source 缺省 manual，只有 debug+allowPreempt 可抢占。 */
    private normalizeRequest(options: BodyRequestOptions): NormalizedBodyRequest {
        const source: BodyRequestSource = options.source ?? "manual";
        return {
            priority: clampPriority(options.priority ?? 0),
            source,
            debugPreempt: options.allowPreempt === true && source === "debug",
        };
    }
    private isSpiritBusy(): boolean {
        return this.spiritTransition !== null || this.formless;
    }
    private pendingQueueView(): PendingQueueItem[] {
        return this.intentQueue.map((item) => ({
            kind: item.kind,
            ...(item.kind === "low" ? {} : { id: item.id }),
            priority: item.priority,
            source: item.source,
            ...(item.kind === "action" && item.ignorePolicy ? { ignorePolicy: true } : {}),
            seq: item.seq,
        }));
    }
    /**
     * 入队一个意图。精确重复（同 kind/id/priority/source 且已在队列）不重复入队仍返回 true；
     * 自动动作/自动 legacy 形永不入队（返回 false）。
     */
    private enqueueIntent(intent: PendingIntentDraft): boolean {
        if (intent.source === "auto" && (intent.kind === "action" || intent.kind === "legacyForm")) return false;
        const id = intent.kind === "low" ? "" : intent.id;
        const duplicate = this.intentQueue.some((item) =>
            item.kind === intent.kind &&
            (item.kind === "low" ? "" : item.id) === id &&
            item.priority === intent.priority &&
            item.source === intent.source);
        if (duplicate) return true;
        const entry = { ...intent, seq: ++this.nextIntentSeq } as PendingIntent;
        this.intentQueue.push(entry);
        console.debug("[body] enqueue", { kind: entry.kind, id, priority: entry.priority, source: entry.source, seq: entry.seq });
        return true;
    }
    private pickNextIntent(): PendingIntent | null {
        let best: PendingIntent | null = null;
        for (const item of this.intentQueue) {
            if (!best || item.priority < best.priority || (item.priority === best.priority && item.seq < best.seq)) best = item;
        }
        return best;
    }
    /** 显式取消/强切清空积压；allowPreempt 抢占不调用本方法。 */
    private clearQueue(reason: string): void {
        const count = this.intentQueue.length;
        if (count === 0) return;
        this.intentQueue = [];
        console.debug("[body] clear-queue", { reason, count });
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
    /**
     * 现有说话/语音能量 → dynamics 表演层输入（仅复用现有 TTS / 预览叠加层，不新增音频链路）。
     * 不说话时两路均为 0；旧调用方不传这两项时驱动/表演层按 0 处理。
     */
    private speechDynamicsMods(): { speech: number; speaking: number } {
        const overlay = this.activeSpeechOverlay();
        if (!overlay) return { speech: 0, speaking: 0 };
        return { speech: clamp(Number.isFinite(overlay.energy) ? overlay.energy : 0, 0, 1), speaking: 1 };
    }
    private syncDynamicsMods(): void {
        const speechMods = this.speechDynamicsMods();
        const b = this.behavior;
        if (!b) {
            this.runtime.setDynamicsMods({ ...speechMods });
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
            ...speechMods,
        });
    }
    private pauseAutoSpirit(): void {
        this.autoSpiritEnabled = false;
        this.emotionSelector.reset();
    }
    /** 自动开启时，手动/模型命令作为覆盖：记录当前策略结果，等策略真正变化再接管。 */
    private beginManualOverride(): void {
        if (!this.autoSpiritEnabled) return;
        this.manualOverride = true;
        this.policyBaseline = this.currentPolicyChoice();
    }
    private currentPolicyChoice(): VisualSpiritSelection {
        const values = this.emotionValues ?? createDebugEmotionValues();
        if (this.profile === "streamer") {
            return resolveStreamerSpirit(values, this.brainChanges, this.emotionId);
        }
        return resolveNaturalSpirit(values, this.emotionId);
    }
    private applyPolicyChoice(choice: VisualSpiritSelection): void {
        if (this.manualOverride) {
            if (!this.policyBaseline) this.policyBaseline = choice;
            if (this.policyBaseline.kind === choice.kind && this.policyBaseline.spiritId === choice.spiritId) return;
            this.manualOverride = false;
            this.policyBaseline = null;
        }
        if (choice.kind === "low") {
            if (this.lowState) return;
            // 前景形/过渡/无形期间的低态策略：入队 low（自动，p2），不打断当前形，也不丢失。
            if (this.hasForegroundForm() || this.isSpiritBusy()) {
                if (!this.intentQueue.some((item) => item.kind === "low")) {
                    this.enqueueIntent({ kind: "low", priority: 2, source: "auto" });
                }
                return;
            }
            if (!this.lowState) this.enterLowState();
            return;
        }
        // 离开待执行的低态策略（尚未执行的 low 被更强的换神/非低态策略取代）。
        this.intentQueue = this.intentQueue.filter((item) => item.kind !== "low");
        if (this.lowState) this.leaveLowState();
        const target = choice.spiritId;
        if (!target) return;
        const already = this.spiritTransition?.target.targetEmotionId === target
            || this.pendingSwitch?.targetEmotionId === target
            || this.intentQueue.some((item) => (item.kind === "emotion" || item.kind === "spirit") && item.id === target);
        if (!already && this.emotionId === target && !this.lowState) return;
        this.requestEmotionSpiritInternal(target, { priority: 2, source: "auto" });
    }
    /** 自动选神：自然档每拍按当前值；主播档只在新的 applied brain round 或初始轮。 */
    private evaluateAutoSpirit(): void {
        if (!this.autoSpiritEnabled || !this.emotionValues) return;
        if (this.profile === "streamer") {
            if (this.streamerEvaluated) return;
            this.streamerEvaluated = true;
            this.applyPolicyChoice(resolveStreamerSpirit(this.emotionValues, this.brainChanges, this.emotionId));
            return;
        }
        this.applyPolicyChoice(resolveNaturalSpirit(this.emotionValues, this.emotionId));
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
        if (this.libraryForeground || this.spiritTransition || this.formless || this.inspectHold ||
            this.soloLayer) return;
        if (this.activeForm && !isDynamicForm(this.activeForm.form)) return;
        this.calmIdleMs += dt;
        if (this.calmIdleMs < this.calmActionDueMs) return;
        this.calmIdleMs = 0;
        const [minMs, maxMs] = this.calmActionRange;
        this.calmActionDueMs = minMs + (maxMs - minMs) * clamp(this.drawRng(), 0, 0.999999);
        const allowed = this.libraryActionList().filter(
            (a) => a.allowed && a.executable && a.auto && this.calmActionIds.includes(a.id) && a.id !== this.calmLastActionId,
        );
        const pool = allowed.length > 0
            ? allowed
            : this.libraryActionList().filter((a) => a.allowed && a.executable && a.auto && this.calmActionIds.includes(a.id));
        if (pool.length === 0) return;
        const picked = pool[Math.floor(clamp(this.drawRng(), 0, 0.999999) * pool.length)];
        if (picked && this.enterLibraryAction(picked.id, { priority: 2, source: "auto" })) {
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
        if (this.libraryForeground || this.spiritTransition || this.formless || this.inspectHold ||
            this.soloLayer) return;
        if (this.activeForm && !isDynamicForm(this.activeForm.form)) return;
        this.autoActionElapsedMs += dt;
        if (this.autoActionElapsedMs < this.autoActionDueMs) return;
        this.autoActionElapsedMs = 0;
        this.autoActionDueMs = this.sampleAutoActionInterval();
        const actions = this.libraryActionList();
        const allowed = actions.filter(
            (a) => a.allowed && a.executable && a.auto &&
                (this.autoActionIds === null || this.autoActionIds.includes(a.id)) &&
                a.id !== this.lastAutoActionId,
        );
        const pool = allowed.length > 0
            ? allowed
            : actions.filter((a) => a.allowed && a.executable && a.auto &&
                (this.autoActionIds === null || this.autoActionIds.includes(a.id)));
        if (pool.length === 0) return;
        const picked = pool[Math.floor(clamp(this.drawRng(), 0, 0.999999) * pool.length)];
        if (picked && this.enterLibraryAction(picked.id, { priority: 2, source: "auto" })) {
            this.lastAutoActionId = picked.id;
        }
    }
    private beginFormMotion(active: ActiveForm): void {
        this.assetLayer.beginFormMotion(active.form.asset, () => {
            if (this.activeForm === active) this.completeForm();
        });
    }
    private syncExpressionAsset(spirit: SpiritSpec, active: ActiveForm | null): void {
        const face = this.faceId ? this.faces.get(this.faceId) : undefined;
        const faceAssetId = face?.asset?.kind === "engineExpr" ? face.asset.id : null;
        const formAssetId = active?.form.asset?.kind === "engineExpr" ? active.form.asset.id : null;
        syncExpressionCandidates(this.assetLayer, spirit.expressionAsset ?? null, formAssetId, faceAssetId);
    }
    private syncCaseExpressionAsset(cases: ResolvedCase[]): void {
        const face = this.faceId ? this.faces.get(this.faceId) : undefined;
        const plan = caseExpressionAsset(this.spirits, cases, face, this.faceId);
        syncExpressionCandidates(this.assetLayer, plan.ownerAsset, null, plan.faceAssetId);
    }
    private apply(): void {
        if (this.paused) return;
        this.syncSpeechCompile();
        // 结构化状态变化（进入/离开过渡、低态、独显、前景形）立即反映到增益目标/硬暂停，
        // 不需要等到下一个 tick；dt=0 不推进淡入淡出。
        this.syncSpeechChannels(0);
        this.syncSpeechBehavior();
        this.syncMotionBudget();
        if (this.soloLayer) {
            this.applySolo();
            this.caseRuntime.apply(this.overlayOffsets());
            return;
        }
        if (this.spiritTransition) {
            this.applySpiritTransition();
            return;
        }
        if (this.formless) {
            this.applyFormless();
            this.caseRuntime.apply(this.overlayOffsets());
            return;
        }
        if (this.lowState) {
            this.applyLowState();
            return;
        }
        if (this.activeForm && isThreePhaseForm(this.activeForm.form)) {
            this.applyThreePhaseForm();
            this.caseRuntime.apply(this.overlayOffsets());
            return;
        }
        if (this.activeCases.length > 0) {
            this.applyCases();
            this.caseRuntime.apply(this.overlayOffsets());
            return;
        }
        this.applyLegacy();
        this.caseRuntime.apply(this.overlayOffsets());
    }
    /** 当前帧说话叠加（归一化增量）；只保留本模型可写的提线，不含 MouthLine。 */
    private speechOverlayOffsets(): Record<string, number> {
        const overlay = this.activeSpeechOverlay();
        if (!overlay) return {};
        const out: Record<string, number> = {};
        for (const [key, delta] of speechOverlayNorms(overlay)) {
            if (!this.managedByKey.has(key)) continue;
            if (this.isDofAvailable && !this.isDofAvailable(key)) continue;
            out[key] = delta;
        }
        return out;
    }
    private activeSpeechOverlay(): SpeechOverlay | null {
        return this.ttsOverlay ?? this.previewOverlay;
    }
    private speechSource(): "tts" | "preview" | "none" {
        return this.ttsOverlay ? "tts" : this.previewOverlay ? "preview" : "none";
    }
    /** 当前 TTS 是否走文本行为计划（预览/无 cue 继续走旧叠加兜底）。 */
    private usesSpeechPlan(): boolean {
        return this.ttsOverlay !== null && this.speechCue !== null;
    }
    private speechCueBaseKey(cue: SpeechCueInput): string {
        return `${cue.id || "speech-plan"}|${cue.text}|${cue.durationMs}|${cue.segmentIndex ?? 0}|${cue.segmentCount ?? 1}`;
    }
    private speechPlanKeyFor(cue: SpeechCueInput): string {
        return `${this.speechCueBaseKey(cue)}|${this.profile}|${this.speechSpiritId() ?? ""}`;
    }
    /**
     * 文本说话行为计划：同一 cue 复用；换 cue 时把上一份 nextHistory 带入，
     * 保证跨段不连续重复/变体轮换；档位/神变化时重编译（保留原 history）。
     */
    private ensureSpeechPlan(): SpeechPlan | null {
        const cue = this.speechCue;
        if (!this.ttsOverlay || !cue) return null;
        const key = this.speechPlanKeyFor(cue);
        if (this.speechPlan && this.speechPlanKey === key) return this.speechPlan;
        const prev = this.speechPlan;
        const sameCue = !!prev && this.speechCueBaseKey(prev.cue) === this.speechCueBaseKey(cue);
        const history = prev
            ? (sameCue ? prev.history : prev.nextHistory)
            : this.speechPlanHistory;
        const plan = buildSpeechPlan(cue, {
            profile: this.profile,
            spiritId: this.speechSpiritId(),
            history,
            seed: 0,
        });
        this.speechPlan = plan;
        this.speechPlanKey = key;
        this.speechPlanHistory = plan.nextHistory;
        if (this.speechBehavior && this.speechBehavior.plan !== plan) this.speechBehavior = null;
        return plan;
    }
    /** 当前说话时间：TTS 用真实播放时钟（由 voice-stage-sync 提供）；无时钟退回 overlay.elapsedMs。 */
    private speechNowMs(overlay: SpeechOverlay): number {
        let t = overlay.elapsedMs;
        if (this.ttsOverlay === overlay && this.speechClock) {
            const raw = this.speechClock();
            if (Number.isFinite(raw)) t = raw;
        }
        const planMs = this.speechPlan?.durationMs ?? 0;
        return Math.max(0, Math.min(planMs > 0 ? planMs : t, t));
    }
    /**
     * 同步文本说话层状态：
     * - 可用且无阻挡：从当前展示姿态 enter（动作/无形结束后也从当前姿态重新 enter）；
     * - 动作/无形/过渡/低态/独显/静态核对：说话形退出（不保留旧进度；仅保留计划与语音位置）；
     * - 无 cue/预览：不启用，保留旧 overlay 兜底。
     */
    private syncSpeechBehavior(): void {
        const overlay = this.ttsOverlay;
        const plan = this.usesSpeechPlan() ? this.ensureSpeechPlan() : null;
        if (!overlay || !plan) {
            this.speechBehavior = null;
            return;
        }
        if (this.speechBehavior && this.speechBehavior.plan !== plan) this.speechBehavior = null;
        const blocked = this.speechBodyPaused()
            || this.hasForegroundForm()
            || !this.activeForm
            || !isDynamicForm(this.activeForm.form);
        if (blocked) {
            if (!this.speechBehavior) {
                this.speechBehavior = {
                    plan,
                    phase: "exited",
                    enterStartMs: 0,
                    enterDurationMs: this.profile === "realistic" ? 260 : this.profile === "streamer" ? 170 : 200,
                    enterFrom: new Map(),
                };
            } else {
                this.speechBehavior.phase = "exited";
            }
            return;
        }
        const now = this.speechNowMs(overlay);
        if (!this.speechBehavior || this.speechBehavior.phase === "exited") {
            this.speechBehavior = {
                plan,
                phase: "enter",
                enterStartMs: now,
                enterDurationMs: this.profile === "realistic" ? 260 : this.profile === "streamer" ? 170 : 200,
                enterFrom: this.displayedNorms(),
            };
        }
        const state = this.speechBehavior;
        const sample = speechPlanAt(plan, now, 1);
        if (sample) {
            state.lastSample = {
                atMs: now,
                kind: sample.unit.kind,
                label: sample.unit.label,
                unitIndex: sample.unit.index,
                phase: sample.phase,
            };
        }
        if (state.phase === "enter" && now - state.enterStartMs >= state.enterDurationMs) {
            state.phase = "stay";
        }
    }
    private speechBehaviorView(): BodySnapshot["speechBehavior"] {
        const state = this.speechBehavior;
        const plan = state?.plan;
        if (!state || !plan) return null;
        const overlay = this.ttsOverlay;
        const now = overlay ? this.speechNowMs(overlay) : 0;
        const sample = speechPlanAt(plan, now, 1);
        const blocked = this.speechBodyPaused()
            || this.hasForegroundForm()
            || !this.activeForm
            || !isDynamicForm(this.activeForm.form);
        const active = state.phase !== "exited" && !blocked;
        return {
            phase: state.phase,
            atMs: now,
            unitIndex: sample?.unit.index ?? -1,
            unitId: sample?.unit.id ?? "",
            kind: sample?.unit.kind ?? "",
            label: sample?.unit.label ?? "",
            unitPhase: sample?.phase ?? "",
            enterProgress: state.phase === "enter"
                ? Math.max(0, Math.min(1, (now - state.enterStartMs) / Math.max(1, state.enterDurationMs)))
                : state.phase === "stay" ? 1 : 0,
            active,
            planDurationMs: plan.durationMs,
            units: plan.units.length,
        };
    }
    /**
     * 文本说话层主形：说话时以「姿态基线+cases + 当前说话行为 offset」为主；
     * enter 段从进入时的当前展示姿态（动态/动作终点/无形终点）连续过渡到说话目标。
     * 动作/无形/过渡/独显期间 speechBehavior.phase=exited，不参与最终目标。
     */
    private applySpeechBehavior(norms: Map<string, number>, base: Map<string, number>): void {
        const state = this.speechBehavior;
        const overlay = this.ttsOverlay;
        const active = this.activeForm;
        if (!state || state.phase === "exited" || !overlay || !active || !isDynamicForm(active.form)) return;
        if (state.plan !== this.ensureSpeechPlan()) return;
        const now = this.speechNowMs(overlay);
        const energy = Math.max(0, Math.min(1, overlay.energy));
        const amplitude = 0.78 + 0.22 * energy;
        const sample = speechPlanAt(state.plan, now, amplitude);
        if (!sample) return;
        const entering = state.phase === "enter";
        const u = entering
            ? Math.max(0, Math.min(1, (now - state.enterStartMs) / Math.max(1, state.enterDurationMs)))
            : 1;
        const eased = u * u * (3 - 2 * u);
        // 必须遍历全部 managed 键：基线里值为 0 的键可能不在 norms/base 中；
        // 否则动态形写入的该键会残留，破坏“说话自带形为上层主形”。
        for (const managed of this.managed) {
            const key = managed.key;
            const baseValue = base.get(key) ?? 0;
            const target = clamp(baseValue + (sample.offsets[key] ?? 0), -1, 1);
            if (entering) {
                const from = state.enterFrom.get(key) ?? baseValue;
                norms.set(key, clamp(from + (target - from) * eased, -1, 1));
            } else {
                norms.set(key, target);
            }
        }
        state.lastSample = {
            atMs: now,
            kind: sample.unit.kind,
            label: sample.unit.label,
            unitIndex: sample.unit.index,
            phase: sample.phase,
        };
    }
    /** 嘴型唯一判据：tts/preview 说话通道、action（身体/动作写嘴型）、suppressed（独显/静态核对中说话被压为闭合）。 */
    mouthOwner(): MouthOwner {
        const speaking = this.ttsOverlay !== null || this.previewOverlay !== null;
        if (this.inspectHold || this.soloLayer !== null) return speaking ? "suppressed" : "action";
        if (this.ttsOverlay) return "tts";
        if (this.previewOverlay) return "preview";
        return "action";
    }
    /** 调试预览嘴型当前开合（0..1）；仅嘴型归 preview 时有效，其余 owner 返回 null。 */
    previewMouthLevel(): number | null {
        if (this.mouthOwner() !== "preview" || !this.previewOverlay) return null;
        return previewMouthAt(this.previewOverlay);
    }

    /** 说话身体叠加是否被硬暂停：静态核对、低态、独显、换神过渡、无形。 */
    private speechBodyPaused(): boolean {
        return this.inspectHold
            || this.lowState
            || this.soloLayer !== null
            || this.spiritTransition !== null
            || this.formless;
    }
    /** 是否正在播放前景形（library 动作或 legacy 显式形）；动态形不算。 */
    private hasForegroundForm(): boolean {
        return this.externalForegroundCount > 0
            || this.libraryForeground !== null
            || (this.activeForm !== null && !isDynamicForm(this.activeForm.form));
    }
    /**
     * 旧动作路径（<<act>> → Stage.playAction 的 Cubism motion）进入/离开前景。
     * 它们不经过 BodyRuntime.enterLibraryAction，但必须按同一规则：动作形期间说话形只留嘴线，
     * 动作结束后说话身体叠加自动淡入恢复。
     */
    beginExternalForeground(): void {
        this.externalForegroundCount += 1;
        this.apply();
    }
    endExternalForeground(): void {
        if (this.externalForegroundCount > 0) this.externalForegroundCount -= 1;
        this.apply();
    }
    /** 推进说话身体增益；只影响 11 条身体提线，嘴型与 speechSource 不受影响。 */
    private syncSpeechChannels(dtMs: number): void {
        const dt = Number.isFinite(dtMs) ? Math.max(0, dtMs) : 0;
        if (this.speechBodyPaused()) {
            this.speechBodyTarget = 0;
            this.speechBodyGain = 0;
            return;
        }
        if (this.hasForegroundForm()) {
            this.speechBodyTarget = 0;
            this.speechBodyGain = Math.max(0, this.speechBodyGain - dt / SPEECH_BODY_FADE.outMs);
            return;
        }
        this.speechBodyTarget = 1;
        this.speechBodyGain = Math.min(1, this.speechBodyGain + dt / SPEECH_BODY_FADE.inMs);
    }
    /** 说话身体叠加增量（已乘 speechBodyGain）；gain 为 0 时为空，Track 层与基础层共用这一份增量。 */
    private overlayOffsets(): Record<string, number> {
        // 文本说话层启用时由 applySpeechBehavior 以绝对说话目标覆盖，不再叠旧 overlay。
        if (this.usesSpeechPlan()) return {};
        if (this.speechBodyGain <= 0) return {};
        const raw = this.speechOverlayOffsets();
        const gain = this.speechBodyGain;
        const out: Record<string, number> = {};
        for (const [key, delta] of Object.entries(raw)) out[key] = delta * gain;
        return out;
    }
    /** 在目标层叠上说话增量后写入；caseRuntime 的轨道用同一份偏移单独叠加。 */
    private writeTargets(norms: Map<string, number>): void {
        const offsets = this.overlayOffsets();
        for (const [key, delta] of Object.entries(offsets)) {
            const base = norms.get(key);
            if (base !== undefined) norms.set(key, clamp(base + delta, -1, 1));
        }
        const targets = writeNormTargets(this.managed, norms, this.isDofAvailable);
        // 嘴型唯一判据：只有 mouthOwner 为 action 时身体/动作才写 MouthLine.open；
        // tts/preview 由渲染层按对应通道写嘴型，suppressed（独显/静态核对的说话）强制闭合，body 均不写。
        if (this.mouthOwner() !== "action") {
            const mouth = targets["MouthLine"];
            if (mouth) delete mouth.open;
        }
        this.runtime.setTargets(targets);
    }
    /** 当前视觉神的头线 p 取值：换神看目标神；calm 取 12 情绪最大；低态为 0。 */
    private visualEmotionValue(): number {
        if (this.visualEmotionId) return this.emotionValueOf(this.visualEmotionId);
        const targetEmotion = this.spiritTransition?.target.targetEmotionId ?? this.pendingSwitch?.targetEmotionId;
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
        this.writeTargets(norms);
    }
    private enterLowState(): void {
        if (this.lowState) return;
        this.dropQueuedForLowState();
        this.clearActiveMotion();
        this.resetAutoActionScheduler();
        this.resetEmotionState();
        this.lowState = true;
        this.lowReturnPending = false;
        this.spiritId = this.spirits.has("neutral") ? "neutral" : this.catalog.spirits[0].id;
        // 低态不是高优先级占用：自动选神仍以 priority 2 接管回正常神。
        this.spiritPriority = 2;
        this.activeCases = [];
        this.caseRuntime.clear();
        this.apply();
    }
    /**
     * 低态接管时，队列中尚未执行的意图不会再有执行机会（F3）：逐项按 superseded 记录并清空，
     * 让调用方与调试面板可观测，避免已返回 true 的请求被 clearQueue("clear-motion") 静默丢弃。
     */
    private dropQueuedForLowState(): void {
        if (this.intentQueue.length === 0) return;
        const dropped = this.intentQueue.splice(0);
        for (const item of dropped) {
            const itemId = "id" in item ? item.id : undefined;
            this.recordReject("superseded", "低态接管：待执行请求被取代并丢弃", {
                priority: item.priority,
                source: item.source,
                ...(itemId !== undefined ? { id: itemId } : {}),
            });
        }
    }
    private leaveLowState(): void {
        this.lowState = false;
    }
    /** 调试独显：只保留某一维度的下位神，其余层回到静止且停掉动态/驱动。 */
    setSoloLayer(layer: BodyDimension | null): boolean {
        if (layer !== null && layer !== "posture" && layer !== "expression") return false;
        if (this.soloLayer === layer) return true;
        if (layer !== null) {
            if (this.spiritTransition || this.formless || this.libraryForeground) return false;
            // 进入独显：检查态，清空 intentQueue（含挂起的自动/手动基底与动作意图），退出独显不自动执行旧队列。
            this.clearQueue("solo");
            this.pauseAutoSpirit();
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
                // 退出独显：清 caseRuntime 后以当前显示基线重新捕获，不沿用进入独显前的过期 capture。
                this.caseRuntime.clear();
                this.activeForm.capture = this.displayedNorms();
                if (this.activeForm.form.asset) this.beginFormMotion(this.activeForm);
            }
        }
        this.apply();
        return true;
    }
    /** 显式取消时清理独显/保存形（不新增 cancelActiveMotion）；恢复 dynamics/drivers 由后续帧重新落座。 */
    private clearSoloState(): void {
        if (this.soloLayer === null && this.soloSavedForm === null) return;
        this.soloLayer = null;
        this.soloSavedForm = null;
        this.runtime.setDynamicsEnabled(true);
        this.runtime.setDriversEnabled(true);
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
        this.writeTargets(norms);
    }
    private syncMotionBudget(): void {
        const active = this.activeForm;
        const dynamic = active && isDynamicForm(active.form) ? active.form : null;
        const style = dynamic?.motion;
        const explicitForm = !!active && !isDynamicForm(active.form) && this.behavior !== null;
        // 自动头线幅度看行为 p 再按档位封顶（拟真 .50 / 动漫 .60 / 主播 .80），
        // 对所有自动来源（动态形/姿态/表情/换神）同源生效。
        // 前景动作形不套自动 p（不随情绪高于 7500 放宽），但套固定动作头线上限：
        // 7500 对应 p=0.40（HeadLine.x ±12° / y ±8°），只在 HeadLine 上生效；其他线规则不变。
        // 参数直调走 direct 层，不经过这里，因此仍可使用 100% 物理量程。
        // 换神过渡/无形/独显/静态核对：预算为空，由各自控制器接管。
        const nonAuto = this.inspectHold || this.lowState
            || this.soloLayer !== null
            || this.spiritTransition !== null
            || this.formless;
        const actionHeadCap = !nonAuto && (!!this.libraryForeground || explicitForm);
        this.actionHeadCapped = actionHeadCap;
        const budget = nonAuto
            ? null
            : actionHeadCap
                ? actionHeadCapBudget()
                : computeHeadBudget(this.behavior, this.profile, this.visualEmotionValue());
        this.headBudget = budget;
        this.runtime.setDynamicsMotionGain(style?.chainGain ?? 1);
        this.runtime.setDynamicsMotionHeadGain(budget?.factor ?? 1);
        // 头线带是“不得传送”的软包络：预算突然收紧（动作退出、低态恢复等）时，
        // 先至少容纳当前实际头线位置，再由形/动态层把状态平滑带回预算内；
        // 否则动力层会把带外状态在同一帧硬夹回带边，产生可见瞬跳。
        // 说话叠加不参与“已到位”判定：否则退出说话后预算带按含偏移的显示值放宽，
        // 动态层会被永久卡在带外，头线回不到预算内。
        const shown = budget ? this.displayedNorms() : null;
        const heldX = budget ? Math.max(budget.max.x, Math.abs(shown!.get("HeadLine.x") ?? 0)) : 0;
        const heldY = budget ? Math.max(budget.max.y, Math.abs(shown!.get("HeadLine.y") ?? 0)) : 0;
        this.heldHead = budget ? { x: heldX, y: heldY } : null;
        this.runtime.setDynamicsHeadBand(budget
            ? {
                x: { min: -heldX, max: heldX },
                y: { min: -heldY, max: heldY },
            }
            : null);
    }
    private applyFormless(): void {
        const s = this.scaleNow();
        this.currentScale = s;
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, new Set());
        this.caseRuntime.setPlan({});
        const norms = buildRestNorms(this.managed);
        this.writeTargets(norms);
    }
    private captureTransitionSnapshot(): TransitionSnapshot {
        // 换神起点取“扣掉说话叠加后的显示值”，避免把说话偏移烘进换神轨迹/形捕获。
        const shown = this.displayedNorms();
        const at = (key: string) => shown.get(key) ?? this.managedByKey.get(key)?.restNorm ?? 0;
        return {
            head: { x: at("HeadLine.x"), y: at("HeadLine.y") },
            eye: { x: at("EyeLine.x"), y: at("EyeLine.y") },
            capture: { x: at("CaptureLine.x"), y: at("CaptureLine.y") },
            eyelids: {
                left: at("LeftEyeLine.y"),
                right: at("RightEyeLine.y"),
            },
        };
    }
    private transitionStaticGaze(selection: EmotionSelection): { head: TransitionVec; eye: TransitionVec } | null {
        const spirit = this.spirits.get(selection.styleId);
        if (!spirit) return null;
        const base = buildSpiritBaseNorms({
            managed: this.managed,
            spirit,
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
    private applySpiritTransition(): void {
        const trans = this.spiritTransition;
        if (!trans) return;
        const formless = trans.formlessConfig;
        const frame: SpiritTransitionFrame = computeSpiritTransitionFrame({
            elapsedMs: trans.elapsedMs,
            totalMs: trans.totalMs,
            pNow: headAmplitudeFactor(this.visualEmotionValue(), this.profile),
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
        // 头部、视线、捕线、眼睑由换神帧直接接管；其余 DOF 按姿态/表情两条轨道
        // 各自从过渡起点走向目标，不再统一按 1200ms 线性混合。
        const s = this.currentScale;
        const headScale = this.headScaleNow();
        const selection = trans.targetSelection;
        const targetSpirit = this.spirits.get(selection.styleId);
        const targetNorms = targetSpirit
            ? buildSpiritBaseNorms({
                managed: this.managed,
                spirit: targetSpirit,
                scale: s,
                headScale,
            })
            : buildRestNorms(this.managed);
        for (const c of selection.cases) {
            const factor = this.caseScale(c);
            const targets = caseTargetsForScale(c, (_item, key) =>
                key && isHeadLineKey(key) ? headScale : factor);
            for (const [key, value] of Object.entries(targets)) {
                if (!this.managedByKey.has(key)) continue;
                targetNorms.set(key, clamp(value, -1, 1));
            }
        }
        const eyeLandMs = this.transitionEyeLandMs(trans);
        const progress = lowerTrackProgress({
            elapsedMs: trans.elapsedMs,
            totalMs: trans.totalMs,
            eyeLandMs,
            headLandMs: trans.totalMs,
        });
        const split = splitLowerTrackKeys(
            this.managed,
            selection.postureCase,
            selection.expressionCase,
        );
        const expressionKeys = new Set(split.expression);
        const postureKeys = new Set(split.posture);
        const norms = new Map<string, number>();
        const frameKeys = new Set<string>([
            "HeadLine.x",
            "HeadLine.y",
            "EyeLine.x",
            "EyeLine.y",
            "CaptureLine.x",
            "CaptureLine.y",
            "LeftEyeLine.y",
            "RightEyeLine.y",
        ]);
        for (const m of this.managed) {
            if (frameKeys.has(m.key)) continue;
            const from = trans.startNorms.get(m.key) ?? m.restNorm;
            const to = targetNorms.get(m.key) ?? m.restNorm;
            const u = expressionKeys.has(m.key) ? progress.expression : progress.posture;
            let value = from + (to - from) * u;
            if (postureKeys.has(m.key)) value += frame.coupled[m.key] ?? 0;
            norms.set(m.key, clamp(value, -1, 1));
        }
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
            const offsets = this.overlayOffsets();
            this.runtime.setDirectNorm("LeftEyeLine.y", clamp(frame.eyelids.left + (offsets["LeftEyeLine.y"] ?? 0), -1, 1));
            this.runtime.setDirectNorm("RightEyeLine.y", clamp(frame.eyelids.right + (offsets["RightEyeLine.y"] ?? 0), -1, 1));
        }
        this.writeTargets(norms);
        this.caseRuntime.setPlan({});
    }
    private releaseTransitionEyeOverrides(): void {
        this.runtime.setDirectNorm("LeftEyeLine.y", null);
        this.runtime.setDirectNorm("RightEyeLine.y", null);
    }
    private transitionEyeLandMs(trans: SpiritTransitionState): number {
        const formless = trans.formlessConfig;
        if (trans.eyeNear) return formless?.nearEyeMs ?? SPIRIT_TRANSITION_NEAR_EYE_MS;
        return 140 * (formless?.blinkDurationScale ?? transitionBlinkScale(this.profile));
    }
    private endSpiritTransition(restoreDrivers = true): void {
        const trans = this.spiritTransition;
        if (!trans) return;
        this.spiritTransition = null;
        this.releaseTransitionEyeOverrides();
        if (restoreDrivers) this.runtime.setDriversEnabled(trans.driverWasEnabled);
    }
    private beginSpiritTransition(target: PendingSwitch, priority: number): boolean {
        if (!target.targetEmotionId) return false;
        const emotion = this.emotions.get(target.targetEmotionId);
        if (!emotion) return false;
        const selection = this.selectEmotionForProfile(
            emotion,
            target.targetLowerIds ?? defaultLowerIds(emotion),
        );
        if (!selection) return false;
        const staticGaze = this.transitionStaticGaze(selection);
        if (!staticGaze) return false;
        // F1：静态核对只在请求通过全部校验、即将真正开始换神过渡时才释放。
        if (this.inspectHold) {
            this.inspectHold = false;
            this.mountDefaultDynamicForm(this.spiritPriority);
            this.apply();
        }
        this.lowState = false;
        this.lowReturnPending = false;
        const start = this.captureTransitionSnapshot();
        const startNorms = this.displayedNorms();
        const pTrigger = headAmplitudeFactor(this.emotionValueOf(emotion.id), this.profile);
        // 头线分级目标按设计固定为 p_trigger×H_static；过渡中的运动目标再随实时 p(t) 变化。
        const headTargetAtTrigger = {
            x: staticGaze.head.x * pTrigger,
            y: staticGaze.head.y * pTrigger,
        };
        const headDistance = classifySpiritDistance(start.head, headTargetAtTrigger);
        const eyeDistance = classifySpiritDistance(start.eye, staticGaze.eye);
        this.endSpiritTransition(true);
        this.formless = false;
        this.formlessElapsedMs = 0;
        this.pendingSwitch = null;
        this.spiritId = "formless";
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
        this.spiritTransition = {
            target: {
                ...target,
                targetEmotionId: emotion.id,
                targetLowerIds: selection.lowerIds,
                priority,
            },
            elapsedMs: 0,
            totalMs: formlessConfig
                ? Math.max(1, formlessConfig.enterMs + formlessConfig.stayMs + formlessConfig.exitMs)
                : SPIRIT_TRANSITION_MS,
            start,
            headStatic: staticGaze.head,
            eyeStatic: staticGaze.eye,
            pTrigger,
            headNear: headDistance.near,
            eyeNear: eyeDistance.near,
            driverWasEnabled,
            formlessConfig,
            targetSelection: selection,
            startNorms,
        };
        this.apply();
        return true;
    }
    private finishSpiritTransition(): void {
        const trans = this.spiritTransition;
        if (!trans) return;
        const previousEmotion = this.emotionId;
        const target = trans.target;
        const emotion = this.emotions.get(target.targetEmotionId);
        const selection = emotion
            ? this.selectEmotionForProfile(emotion, target.targetLowerIds)
            : null;
        this.spiritTransition = null;
        this.releaseTransitionEyeOverrides();
        this.runtime.setDriversEnabled(trans.driverWasEnabled);
        this.formless = false;
        this.formlessElapsedMs = 0;
        if (selection) {
            this.applyEmotionSelection(selection);
            this.stackId = target.targetStackId ?? null;
            this.lowerDrawSpirit = target.targetEmotionId;
            this.lowerDrawMemory = { ...(target.targetLowerMemory ?? {}) };
            this.spiritPriority = target.priority;
            this.mountDefaultDynamicForm(this.spiritPriority);
        } else if (this.spirits.has(target.targetStyleId)) {
            this.resetEmotionState();
            this.spiritId = target.targetStyleId;
            this.spiritPriority = target.priority;
        }
        if (this.emotionId !== previousEmotion) this.resetAutoActionScheduler();
        this.apply();
        this.pumpIntents();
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
    /**
     * 动态形每完成一次 stay 循环（回到 0）就在原地重抽一个目标点。
     * 只换 form 的 stay 路径值，不改时长/相位，因此接缝仍从 0 起、回到 0 止。
     */
    private maybeAdvanceDynamicCycle(active: ActiveForm): void {
        if (active.forcedExit || !active.cycleBaseForm || !this.dynamicRng) return;
        const spec = active.cycleBaseForm.cycleTargets;
        if (!spec || !active.form.stay?.loop) return;
        const stay = stayDurationMs(active.form);
        if (stay <= 0) return;
        const elapsedInStay = active.elapsedMs - enterDurationMs(active.form);
        const index = elapsedInStay < 0 ? 0 : Math.floor(elapsedInStay / stay);
        if (index <= (active.dynamicCycle?.index ?? -1)) return;
        const sampled = sampleDynamicCycle(spec, this.dynamicRng, index);
        if (!sampled) return;
        const applied = applyDynamicCycleTargets(active.cycleBaseForm, sampled);
        active.form = applied.form;
        active.dynamicCycle = applied.sample;
    }
    private applyThreePhaseForm(): void {
        const active = this.activeForm;
        if (!active) return;
        this.maybeAdvanceDynamicCycle(active);
        const form = active.form;
        const spirit = this.spirits.get(this.spiritId);
        const phase = this.activePhase(active);
        const local = this.phaseLocalMs(active, phase);
        if (phase === "enter" && !active.capture) active.capture = this.displayedNorms();
        if (phase === "exit" && !active.exitCapture) active.exitCapture = this.displayedNorms();
        if (spirit) this.syncExpressionAsset(spirit, active);
        else syncExpressionCandidates(this.assetLayer, null, null, null);
        const s = this.scaleNow();
        const headScale = this.headScaleNow();
        const libraryActive = !!this.libraryForeground && this.libraryForeground.formId === form.id;
        const explicitForm = libraryActive || (!isDynamicForm(form) && this.behavior !== null);
        const activeScale = explicitForm ? 1 : s;
        this.currentScale = s;
        const locks = new Set<string>([...(spirit?.residualLock ?? []), ...(form.residualLock ?? [])]);
        for (const c of this.activeCases) for (const key of c.residualLock) locks.add(key);
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, locks);
        const face = this.faceId ? this.faces.get(this.faceId) : undefined;
        let norms: Map<string, number>;
        if (spirit) {
            norms = buildSpiritBaseNorms({
                managed: this.managed,
                spirit,
                face,
                faceSpirit: this.faceSpiritForStreamerActor(),
                scale: s,
                headScale,
            });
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
        // 文本说话层：保存「姿态基线 + cases」；说话行为直接以它 + 当前 unit offset 为目标。
        const speechBase = this.usesSpeechPlan() && this.speechBehavior && this.speechBehavior.phase !== "exited"
            ? new Map(norms)
            : null;
        // 形态层级：动作形 > 说话形 > 动态形。说话自带形激活且没有前景动作时，以 speechBodyGain
        // 把动态形相对“姿态基线 + cases”的贡献淡出并贴回基线（动态形保留状态与进度，仅让位）；
        // 沉默/无 overlay 时绝不淡出，动作形（含 legacy）也不走这条路径。
        // 必须用 activeSpeechOverlay() 门控：无语音时 speechBodyGain 也可能升到 1。
        const speechDynamicFade = !this.usesSpeechPlan() && isDynamicForm(form) && this.activeSpeechOverlay() !== null
            ? this.speechBodyGain
            : 0;
        const dynamicBase = speechDynamicFade > 0 ? new Map(norms) : null;
        const path = phase === "enter" ? form.enter.path : phase === "stay" ? form.stay?.path : form.exit.path;
        const headBase = {
            x: norms.get("HeadLine.x") ?? 0,
            y: norms.get("HeadLine.y") ?? 0,
        };
        let actionHeadGain = 1;
        if (this.actionHeadCapped) {
            const cap = this.headBudget?.factor ?? 0;
            const baseForCap = form.mode === "absolute" ? {x: 0, y: 0} : headBase;
            actionHeadGain = actionHeadPathGain(form, baseForCap.x, baseForCap.y, cap);
        }
        const keyScale = !libraryActive && isDynamicForm(form) && form.motion?.pathScale
            ? (key: string) => motionPathScale(form.motion, key)
            : undefined;
        const scaleForKey = (key: string) => {
            if (explicitForm) return isHeadLineKey(key) ? actionHeadGain : 1;
            return isHeadLineKey(key) ? headScale : s;
        };
        if (active.pathPhase !== phase) {
            active.pathPhase = phase;
            active.pathStart = undefined;
            if (phase === "enter" || phase === "exit") {
                const startMap = new Map(norms);
                applyFormPath(startMap, this.managed, path, form.mode, activeScale, 0, keyScale, scaleForKey, form.valueModes);
                active.pathStart = startMap;
            }
        }
        applyFormPath(
            norms,
            this.managed,
            path,
            form.mode,
            activeScale,
            local,
            keyScale,
            scaleForKey,
            form.valueModes,
        );
        const phaseCapture = phase === "enter" ? active.capture : phase === "exit" ? active.exitCapture : undefined;
        if (phaseCapture && active.pathStart) {
            const duration = phase === "enter" ? enterDurationMs(form) : exitDurationMs(form);
            anchorPhaseNorms(norms, phaseCapture, active.pathStart, duration > 0 ? local / duration : 1);
        }
        if ((phase === "enter" || phase === "stay") && path) {
            const headNow = {
                x: norms.get("HeadLine.x") ?? 0,
                y: norms.get("HeadLine.y") ?? 0,
            };
            const headDelta = { x: headNow.x - headBase.x, y: headNow.y - headBase.y };
            const duration = phase === "enter" ? enterDurationMs(form) : stayDurationMs(form);
            const u = duration > 0 ? local / duration : 1;
            const explicitKeys = new Set(Object.keys(path));
            for (const [key, delta] of Object.entries(headCouplingOffsets(headDelta, u))) {
                if (!this.managedByKey.has(key) || explicitKeys.has(key)) continue;
                norms.set(key, clamp((norms.get(key) ?? 0) + delta, -1, 1));
            }
        }
        if (dynamicBase) {
            // 只淡出动态形相对基线的贡献：norms = base + (1 - gain) * dynamicDelta。
            // speech 偏移仍由 writeTargets 按 gain 叠加，gain=1 时精确等于基线 + speech 自带形。
            for (const [key, baseValue] of dynamicBase) {
                const current = norms.get(key);
                if (current === undefined) continue;
                norms.set(key, clamp(baseValue + (current - baseValue) * (1 - speechDynamicFade), -1, 1));
            }
        }
        if (speechBase) this.applySpeechBehavior(norms, speechBase);
        this.writeTargets(norms);
        this.caseRuntime.setPlan({});
    }
    private applyLegacy(): void {
        const spirit = this.spirits.get(this.spiritId);
        if (!spirit) return;
        const active = this.activeForm;
        this.syncExpressionAsset(spirit, active);
        const s = this.scaleNow();
        this.currentScale = s;
        const locks = new Set([...(spirit.residualLock ?? []), ...(active?.form.residualLock ?? [])]);
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, locks);
        const face = this.faceId ? this.faces.get(this.faceId) : undefined;
        const norms = buildLegacyNorms({
            managed: this.managed,
            spirit,
            face,
            active,
            scale: s,
            headScale: this.headScaleNow(),
            formScale: active && !isDynamicForm(active.form) && this.behavior !== null ? 1 : undefined,
        });
        this.writeTargets(norms);
        this.caseRuntime.setPlan({});
    }
    private applyCases(): void {
        if (this.activeForm) {
            this.applyCaseForm();
            return;
        }
        const stack = this.stackId ? this.stacks.get(this.stackId) : undefined;
        const pureStack = !!stack && !stack.baseStyle;
        const spirit = this.spirits.get(this.spiritId);
        if (!spirit && !pureStack) return;
        this.syncCaseExpressionAsset(this.activeCases);
        const s = this.scaleNow();
        this.currentScale = s;
        const locks = new Set<string>();
        for (const c of this.activeCases) for (const key of c.residualLock) locks.add(key);
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, locks);
        const postureCase = this.activeCases.find((c) => c.dimension === "posture");
        const expressionCase = this.activeCases.find((c) => c.dimension === "expression");
        const split = splitLowerTrackKeys(this.managed, postureCase, expressionCase);
        const plan: Record<string, CasePlanEntry> = {};
        const addCasePlan = (c: ResolvedCase | undefined, keys: string[]) => {
            if (!c) return;
            const targets = caseTargetsForScale(c, (_item, key) => this.caseScale(c, key));
            for (const key of keys) {
                if (!this.managedByKey.has(key)) continue;
                if (this.isDofAvailable && !this.isDofAvailable(key)) continue;
                if (!(key in targets)) continue;
                plan[key] = { value: targets[key], durationMs: c.transitionMs };
            }
        };
        addCasePlan(postureCase, split.posture);
        addCasePlan(expressionCase, split.expression);
        this.caseRuntime.setPlan(plan);
        const face = this.faceId ? this.faces.get(this.faceId) : undefined;
        const norms = pureStack
            ? buildRestNorms(this.managed)
            : buildSpiritBaseNorms({
                managed: this.managed,
                spirit: spirit!,
                face,
                faceSpirit: this.faceSpiritForStreamerActor(),
                scale: s,
                headScale: this.headScaleNow(),
            });
        this.writeTargets(norms);
    }
    private applyCaseForm(): void {
        const spirit = this.spirits.get(this.spiritId);
        const active = this.activeForm;
        if (!spirit || !active) return;
        this.syncCaseExpressionAsset(this.activeCases);
        const s = this.scaleNow();
        this.currentScale = s;
        const locks = new Set<string>([...(spirit.residualLock ?? []), ...(active.form.residualLock ?? [])]);
        for (const c of this.activeCases) for (const key of c.residualLock) locks.add(key);
        this.lockKeys = syncDynamicsLocks(this.runtime, this.lockKeys, locks);
        const face = this.faceId ? this.faces.get(this.faceId) : undefined;
        const norms = buildCaseFormNorms({
            managed: this.managed,
            spirit,
            face,
            faceSpirit: this.faceSpiritForStreamerActor(),
            cases: this.activeCases,
            active,
            scale: s,
            headScale: this.headScaleNow(),
            caseScale: (c, key) => this.caseScale(c, key),
        });
        this.writeTargets(norms);
    }
    private completeForm(): void {
        this.completeFormInternal();
        this.pumpIntents();
    }
    private completeFormInternal(): void {
        const active = this.activeForm;
        if (!active) return;
        const handoff = this.displayedNorms();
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
            this.clearVisualSpiritOverride();
            // 前景形已退出：先按 (priority, seq) 泵送队列；队列中有基底意图（如被延后的视觉神/情绪切换）
            // 时由它接手（直接进入目标过渡/低态），不再先回逻辑神再二次过渡。
            this.pumpIntents();
            if (this.hasForegroundForm() || this.isSpiritBusy() || this.lowState) return;
            // F4：低态中启动的动作链可能连续执行多个动作；只要期间没有执行基底意图/新的低态接管，
            // 链尾统一恢复低态（不再只看最后一个动作自己的 wasLowState）。
            if (library.wasLowState || this.lowReturnPending) {
                this.lowReturnPending = false;
                this.enterLowState();
                return;
            }
            if (this.pendingSwitch) {
                const target = this.pendingSwitch;
                this.pendingSwitch = null;
                if (target.targetEmotionId && this.beginSpiritTransition(target, target.priority)) return;
                this.beginFormless(target, target.priority);
                return;
            }
            if (hadVisualOverride && logicalEmotionId) {
                const emotion = this.emotions.get(logicalEmotionId);
                const selection = emotion
                    ? this.selectEmotionForProfile(emotion, logicalLowerIds)
                    : null;
                if (emotion && selection) {
                    const target: PendingSwitch = {
                        targetSpiritId: emotion.id,
                        targetStyleId: selection.styleId,
                        targetEmotionId: emotion.id,
                        targetLowerIds: logicalLowerIds,
                        targetStackId: logicalStackId,
                        targetLowerMemory: logicalLowerMemory,
                        priority: this.spiritPriority,
                    };
                    if (this.beginSpiritTransition(target, this.spiritPriority)) return;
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
            this.mountDefaultDynamicForm(this.spiritPriority, handoff);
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
                if (this.beginSpiritTransition(target, target.priority)) return;
            }
            this.beginFormless(target, target.priority);
            return;
        }
        // legacy 三相位形 exit 完成：若队列里有目标（换神触发的优雅 exit 会把目标放在队列中），
        // 先出队执行（换神→beginFormless、动作→新前景形、低态→enterLowState），不再按原形端点落座。
        this.pumpIntents();
        if (this.hasForegroundForm() || this.isSpiritBusy() || this.lowState) return;
        if (this.lowReturnPending) {
            this.lowReturnPending = false;
            this.enterLowState();
            return;
        }
        if (active.baseEmotion) {
            const emotion = this.emotions.get(active.baseEmotion.emotionId);
            const drawn = emotion ? this.drawLowerForEntry(emotion, active.baseEmotion.lowerIds) : null;
            const selection = drawn?.selection
                ?? (emotion ? this.selectEmotionForProfile(emotion, active.baseEmotion.lowerIds) : null);
            if (selection) {
                this.applyEmotionSelection(selection);
                if (drawn) this.stackId = drawn.stackId;
                this.mountDefaultDynamicForm(this.spiritPriority, handoff);
                this.apply();
                return;
            }
        }
        if (wasDynamic) {
            const to = formToEndpoint(active.form);
            if (to?.kind === "spirit" && this.spirits.has(to.id)) this.spiritId = to.id;
            this.mountDefaultDynamicForm(this.spiritPriority, handoff);
            this.apply();
            return;
        }
        if (isThreePhaseForm(active.form)) {
            const to = formToEndpoint(active.form);
            if (to?.kind === "spirit" && this.spirits.has(to.id)) {
                this.spiritId = to.id;
                const spirit = this.spirits.get(to.id)!;
                const resolved = spirit.cases?.length ? resolveCase(spirit) : null;
                this.activeCases = resolved ? [resolved] : [];
                if (!resolved) this.caseRuntime.clear();
            } else {
                this.spiritId = "formless";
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
            this.mountDefaultDynamicForm(this.spiritPriority, handoff);
            this.apply();
            return;
        }
        const exit = active.form.exit?.toSpirit;
        if (exit && this.spirits.has(exit)) {
            this.spiritId = exit;
            const exitSpirit = this.spirits.get(exit)!;
            const resolved = exitSpirit.cases?.length ? resolveCase(exitSpirit) : null;
            this.activeCases = resolved ? [resolved] : [];
            if (!resolved) this.caseRuntime.clear();
        }
        this.mountDefaultDynamicForm(this.spiritPriority, handoff);
        this.apply();
    }
    private beginFormless(
        target: {
            targetSpiritId: string;
            targetStyleId: string;
            targetEmotionId?: string;
            targetLowerIds?: LowerSlots;
        },
        priority: number,
    ): void {
        this.inspectHold = false;
        this.lowState = false;
        this.lowReturnPending = false;
        this.formless = true;
        this.formlessElapsedMs = 0;
        const pending: PendingSwitch = { ...target, priority };
        this.pendingSwitch = pending;
        this.spiritId = "formless";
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
            if (this.beginSpiritTransition(target, target.priority)) return;
        }
        this.formless = false;
        this.formlessElapsedMs = 0;
        this.pendingSwitch = null;
        let selection: EmotionSelection | null = null;
        if (target?.targetEmotionId) {
            const emotion = this.emotions.get(target.targetEmotionId);
            if (emotion) {
                selection = this.selectEmotionForProfile(
                    emotion,
                    target.targetLowerIds ?? defaultLowerIds(emotion),
                );
            }
        }
        if (target && selection) {
            this.applyEmotionSelection(selection);
            this.spiritPriority = target.priority;
        } else if (target && this.spirits.has(target.targetStyleId)) {
            this.resetEmotionState();
            const spirit = this.spirits.get(target.targetStyleId)!;
            this.spiritId = spirit.id;
            this.spiritPriority = target.priority;
            const resolved = spirit.cases?.length ? resolveCase(spirit) : null;
            this.activeCases = resolved ? [resolved] : [];
            if (!resolved) this.caseRuntime.clear();
        }
        if (this.emotionId !== previousEmotion) this.resetAutoActionScheduler();
        this.mountDefaultDynamicForm(this.spiritPriority);
        this.apply();
        this.pumpIntents();
    }
    private clearActiveMotion(preserveSolo = false): void {
        this.inspectHold = false;
        this.lowState = false;
        this.lowReturnPending = false;
        this.libraryForeground = null;
        this.clearQueue("clear-motion");
        this.visualEmotionId = null;
        this.visualPrevSpiritId = null;
        this.visualPrevCases = [];
        if (this.soloLayer && !preserveSolo) {
            this.soloLayer = null;
            this.soloSavedForm = null;
            this.runtime.setDynamicsEnabled(true);
            this.runtime.setDriversEnabled(true);
        }
        this.endSpiritTransition(true);
        this.assetLayer.stopFormMotion();
        this.assetLayer.stopManualMotion();
        this.assetLayer.manualExpression = null;
        this.activeForm = null;
        this.formless = false;
        this.formlessElapsedMs = 0;
        this.pendingSwitch = null;
        this.assetLayer.clearDegradedMotion();
    }
    setSpirit(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const spirit = this.spirits.get(idOrAlias);
        if (!spirit) return false;
        const resolved = spirit.cases?.length ? resolveCase(spirit) : null;
        if (spirit.cases?.length && !resolved) return false;
        const priority = clampPriority(options.priority ?? 0);
        this.beginManualOverride();
        this.clearActiveMotion();
        this.resetEmotionState();
        this.spiritId = spirit.id;
        this.spiritPriority = priority;
        if (resolved) this.activeCases = [resolved];
        else {
            this.activeCases = [];
            this.caseRuntime.clear();
        }
        this.mountDefaultDynamicForm(this.spiritPriority);
        this.apply();
        return true;
    }
    setSpirits(entries: ActiveSpirit[], options: BodyRequestOptions = {}): boolean {
        const resolved = resolveActiveSpirits(this.spirits, entries);
        if (!resolved) return false;
        const priority = clampPriority(options.priority ?? 0);
        if (resolved.length === 0 && this.activeCases.length === 0) return true;
        const oldPosture = this.activeCases.find((item) => item.dimension === "posture");
        const newPosture = resolved.find((item) => item.dimension === "posture");
        const samePosture = (oldPosture?.spiritId ?? "") === (newPosture?.spiritId ?? "") &&
            (oldPosture?.caseId ?? "") === (newPosture?.caseId ?? "");
        if (this.activeForm && samePosture) {
            this.beginManualOverride();
            this.activeCases = resolved;
            this.spiritPriority = priority;
            this.apply();
            return true;
        }
        this.beginManualOverride();
        this.clearActiveMotion();
        this.resetEmotionState();
        this.activeCases = resolved;
        this.spiritId = resolved.find((c) => c.dimension === "posture")?.spiritId
            ?? resolved[0]?.spiritId
            ?? (this.spirits.has("neutral") ? "neutral" : this.catalog.spirits[0].id);
        this.spiritPriority = priority;
        this.mountDefaultDynamicForm(this.spiritPriority);
        this.apply();
        return true;
    }
    cancelSpirits(): boolean {
        if (this.activeCases.length === 0) return false;
        this.beginManualOverride();
        this.clearActiveMotion();
        this.resetEmotionState();
        this.activeCases = [];
        this.spiritId = this.spirits.has("neutral") ? "neutral" : this.catalog.spirits[0].id;
        this.clearActiveMotion();
        this.mountDefaultDynamicForm(this.spiritPriority);
        this.apply();
        return true;
    }
    /**
     * 「全部归正」：清掉当前前景形 / 换神过渡 / 独显 / 脸与情绪选择，回到中性静止基线。
     * 不依赖调试抽屉的暂停/手动接管；自动选神若已开启，则把手动覆盖的基线留到下一次策略评估再记，
     * 这样自动运行的下一帧不会立刻把旧情绪神写回来，只有情绪策略真正选出不同的神时才重新接管。
     */
    resetToRest(): boolean {
        const neutralId = this.spirits.has("neutral") ? "neutral" : this.catalog.spirits[0]?.id;
        const spirit = neutralId ? this.spirits.get(neutralId) : undefined;
        if (!spirit) return false;
        const resolved = spirit.cases?.length ? resolveCase(spirit) : null;
        if (spirit.cases?.length && !resolved) return false;
        this.clearActiveMotion();
        // 旧姿态/表情 cases 的过渡轨道可能还挂在直接输出层；归正时一并清掉，避免旧偏移盖住静止值。
        this.caseRuntime.clear();
        this.resetEmotionState();
        this.spiritId = spirit.id;
        // 基底优先级回到自动选神同一档（2）：否则之后自动请求（priority 2）会被“当前基底优先级更高”拒绝。
        this.spiritPriority = 2;
        this.faceId = null;
        this.activeCases = resolved ? [resolved] : [];
        if (!resolved) this.caseRuntime.clear();
        if (this.autoSpiritEnabled) {
            this.manualOverride = true;
            this.policyBaseline = null;
        }
        this.mountDefaultDynamicForm(this.spiritPriority);
        this.apply();
        return true;
    }
    /** 直接选择情绪神默认态（UI/调试）；旧 setSpirit 仍为风格库语义。 */
    setEmotionSpirit(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const emotion = this.emotions.get(idOrAlias);
        if (!emotion) return false;
        const priority = clampPriority(options.priority ?? 0);
        const previousEmotion = this.emotionId;
        const drawn = this.drawLowerForEntry(emotion, this.emotionId === emotion.id ? this.lowerIds : defaultLowerIds(emotion));
        if (!drawn) return false;
        this.beginManualOverride();
        this.clearActiveMotion();
        this.applyEmotionSelection(drawn.selection);
        this.stackId = drawn.stackId;
        this.spiritPriority = priority;
        if (this.emotionId !== previousEmotion) this.resetAutoActionScheduler();
        this.mountDefaultDynamicForm(this.spiritPriority);
        this.apply();
        return true;
    }
    /** 独立叠加神：显式 posture + expression，不带情绪默认基座/动态形（除非 stack 指定）。 */
    setStackSpirit(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const stack = this.stacks.get(idOrAlias);
        if (!stack) return false;
        const posture = this.lowers.get(stack.postureId);
        const expression = this.lowers.get(stack.expressionId);
        if (!posture || !expression ||
            posture.technicalDimension !== "posture" ||
            expression.technicalDimension !== "expression") return false;
        const postureSpirit = this.spirits.get(posture.styleId);
        const expressionSpirit = this.spirits.get(expression.styleId);
        if (!postureSpirit || !expressionSpirit) return false;
        const postureCase = resolveCase(postureSpirit, posture.caseId);
        const expressionCase = resolveCase(expressionSpirit, expression.caseId);
        if (!postureCase || !expressionCase) return false;
        const priority = clampPriority(options.priority ?? 0);
        const baseStyle = stack.baseStyle && this.spirits.has(stack.baseStyle) ? stack.baseStyle : null;
        const fallback = this.spirits.has("neutral") ? "neutral" : this.catalog.spirits[0].id;
        const inspectHold = options.staticPose === true;
        if (inspectHold) this.pauseAutoSpirit();
        this.beginManualOverride();
        this.clearActiveMotion(true);
        this.resetEmotionState();
        this.stackId = stack.id;
        this.spiritId = baseStyle ?? fallback;
        this.spiritPriority = priority;
        this.faceId = null;
        this.activeCases = [postureCase, expressionCase];
        this.dynamicOverride = undefined;
        this.inspectHold = inspectHold;
        if (!inspectHold && !this.soloLayer && baseStyle && stack.dynamicId && this.dynamicFormsEnabled) {
            const form = this.forms.get(stack.dynamicId);
            if (form && isDynamicForm(form)) {
                this.activeForm = { form, elapsedMs: 0, priority };
                this.activeForm.capture = this.displayedNorms();
            }
        }
        this.apply();
        return true;
    }
    /** 在当前情绪神内按技术维替换下位神（姿态/表情各一槽）。 */
    setLowerSpirit(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const lower = this.lowers.get(idOrAlias);
        if (!lower) return false;
        const emotion = this.emotions.get(lower.emotionId);
        if (!emotion) return false;
        const priority = clampPriority(options.priority ?? 0);
        const slots: LowerSlots = this.emotionId === emotion.id
            ? { ...this.lowerIds }
            : defaultLowerIds(emotion);
        slots[lower.technicalDimension] = lower.id;
        const selection = this.selectEmotionForProfile(emotion, slots);
        if (!selection) return false;
        const inspectHold = options.staticPose === true;
        if (inspectHold) this.pauseAutoSpirit();
        this.beginManualOverride();
        this.clearActiveMotion(true);
        this.applyEmotionSelection(selection);
        this.spiritPriority = priority;
        this.stackId = null;
        this.inspectHold = inspectHold;
        if (!inspectHold && !this.soloLayer) this.mountDefaultDynamicForm(this.spiritPriority);
        this.apply();
        return true;
    }
    /** 退出静态提线核对，恢复当前情绪神的默认动态形；下位神选择保持不变。 */
    releaseInspectHold(): boolean {
        if (!this.inspectHold) return false;
        this.inspectHold = false;
        this.mountDefaultDynamicForm(this.spiritPriority);
        this.apply();
        return true;
    }
    /** 清掉当前情绪神某个技术槽的下位神（调试面板全局脸等使用）。 */
    clearLowerSpirit(dimension: "posture" | "expression"): boolean {
        if (!this.emotionId) return false;
        const emotion = this.emotions.get(this.emotionId);
        if (!emotion || !this.lowerIds[dimension]) return false;
        const priority = clampPriority(0);
        const slots: LowerSlots = { ...this.lowerIds };
        delete slots[dimension];
        const selection = this.selectEmotionForProfile(emotion, slots);
        if (!selection) return false;
        this.beginManualOverride();
        this.clearActiveMotion(true);
        this.applyEmotionSelection(selection);
        this.spiritPriority = priority;
        if (!this.soloLayer) this.mountDefaultDynamicForm(this.spiritPriority);
        this.apply();
        return true;
    }
    /** 正式情绪神切换：离开当前形/神 → 无形 → 情绪神默认态。 */
    requestEmotionSpirit(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const ok = this.requestEmotionSpiritInternal(idOrAlias, options);
        if (ok) {
            this.clearReject();
            this.beginManualOverride();
        }
        return ok;
    }
    private requestEmotionSpiritInternal(idOrAlias: string, options: BodyRequestOptions = {}, fromQueue = false): boolean {
        const req = this.normalizeRequest(options);
        const emotion = this.emotions.get(idOrAlias);
        if (!emotion) return false;
        if (this.soloLayer) {
            this.recordReject("solo", "独显中不能切换情绪神", { priority: req.priority, source: req.source });
            return false;
        }
        // 调试强制：先结束过渡/无形/抢占前景（不清队列），随后走立即执行路径。
        if (req.debugPreempt && !fromQueue && (this.hasForegroundForm() || this.isSpiritBusy())) {
            this.preemptCurrentForeground(emotion.id);
        }
        // 前景形占用：只入队，不打断当前形；即使目标与当前逻辑神相同也要入队（§8.2：自动 joy(p2) 与手动 calm(p0) 都入队不覆盖）。
        // 基底门禁在出队时重检（被更强基底取代则 superseded）。
        if (this.hasForegroundForm()) {
            if (fromQueue) return false;
            this.enqueueIntent({ kind: "emotion", id: emotion.id, priority: req.priority, source: req.source });
            this.requestLegacyFormExit();
            this.clearReject();
            return true;
        }
        const priority = req.priority;
        // 在途规则（先于基底门禁）：手动立即重定向（最后一次手动生效）；自动仅当 priority <= 在途目标 priority 才可重定向，
        // 否则拒绝 transition_in_progress。在途优先级取更强者（Math.min）。
        const inFlight = this.spiritTransition?.target.priority ?? (this.formless ? this.pendingSwitch?.priority : undefined);
        if (inFlight !== undefined) {
            if (req.source === "auto" && priority > inFlight) {
                this.recordReject("transition_in_progress", "换神过渡/无形进行中，自动请求不能覆盖更强/手动目标", { priority, source: req.source });
                return false;
            }
            const newPriority = Math.min(inFlight, priority);
            const sameTarget = this.spiritTransition
                ? this.spiritTransition.target.targetEmotionId === emotion.id
                : this.pendingSwitch?.targetEmotionId === emotion.id;
            if (sameTarget) {
                const current = this.spiritTransition ? this.spiritTransition.target : this.pendingSwitch;
                if (current) current.priority = newPriority;
                this.clearReject();
                this.apply();
                return true;
            }
            // 目标态在请求时抽一次，但记忆只在过渡真正完成时提交；
            // 被新请求打断的过渡不消耗目标神的类内不放回记忆。
            const sameSpirit = !this.formless && this.emotionId === emotion.id;
            const baseSlots = sameSpirit ? this.lowerIds : defaultLowerIds(emotion);
            const baseMemory: LowerDrawMemory = sameSpirit && this.lowerDrawSpirit === emotion.id
                ? { ...this.lowerDrawMemory }
                : {};
            const drawn = this.drawLowerForEmotion(emotion, baseSlots, baseMemory);
            if (!drawn) return false;
            const target = {
                targetSpiritId: emotion.id,
                targetStyleId: drawn.selection.styleId,
                targetEmotionId: emotion.id,
                targetLowerIds: drawn.selection.lowerIds,
                targetStackId: drawn.stackId,
                targetLowerMemory: baseMemory,
                priority: newPriority,
            };
            if (this.spiritTransition) {
                const ok = this.beginSpiritTransition(target, newPriority);
                if (ok) this.clearReject();
                return ok;
            }
            // formless 在途：只替换 pendingSwitch，不重置 formlessElapsedMs，也不触碰 intentQueue。
            this.pendingSwitch = { ...target };
            this.clearReject();
            this.apply();
            return true;
        }
        // 已在目标情绪神（非无形）：同神请求是 no-op，不重建循环也不受基底门禁影响。
        if (!this.formless && this.emotionId === emotion.id) return true;
        if (priority > this.spiritPriority) {
            this.recordReject("priority", "当前基底优先级更高，情绪神请求被拒绝", { priority, source: req.source });
            return false;
        }
        // 目标态在请求时抽一次，但记忆只在过渡真正完成时提交；
        // 被新请求打断的过渡不消耗目标神的类内不放回记忆。
        const sameSpirit = !this.formless && this.emotionId === emotion.id;
        const baseSlots = sameSpirit ? this.lowerIds : defaultLowerIds(emotion);
        const baseMemory: LowerDrawMemory = sameSpirit && this.lowerDrawSpirit === emotion.id
            ? { ...this.lowerDrawMemory }
            : {};
        const drawn = this.drawLowerForEmotion(emotion, baseSlots, baseMemory);
        if (!drawn) return false;
        const target = {
            targetSpiritId: emotion.id,
            targetStyleId: drawn.selection.styleId,
            targetEmotionId: emotion.id,
            targetLowerIds: drawn.selection.lowerIds,
            targetStackId: drawn.stackId,
            targetLowerMemory: baseMemory,
            priority,
        };
        return this.beginSpiritTransition(target, priority);
    }
    /** 正式神切换：离开形/当前神 → 无形 → 目标神；中途请求先走形 exit，不瞬移。 */
    requestSpirit(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        const ok = this.requestSpiritInternal(idOrAlias, options);
        if (ok) {
            this.clearReject();
            this.beginManualOverride();
        }
        return ok;
    }
    private requestSpiritInternal(idOrAlias: string, options: BodyRequestOptions = {}, fromQueue = false): boolean {
        const req = this.normalizeRequest(options);
        if (this.soloLayer) {
            this.recordReject("solo", "独显中不能切换风格神", { priority: req.priority, source: req.source });
            return false;
        }
        // 调试强制：先结束过渡/无形/抢占前景（不清队列），随后走立即执行路径。
        if (req.debugPreempt && !fromQueue && (this.hasForegroundForm() || this.isSpiritBusy())) {
            this.preemptCurrentForeground(idOrAlias);
        }
        // 前景形占用：只入队，不打断 library 动作；legacy 三相位形走优雅 exit，由队列承接目标。
        if (this.hasForegroundForm()) {
            if (fromQueue) return false;
            const pendingSpirit = this.spirits.get(idOrAlias);
            if (!pendingSpirit) return false;
            if (pendingSpirit.cases?.length && !resolveCase(pendingSpirit)) return false;
            this.enqueueIntent({ kind: "spirit", id: pendingSpirit.id, priority: req.priority, source: req.source });
            this.requestLegacyFormExit();
            this.clearReject();
            return true;
        }
        const spirit = this.spirits.get(idOrAlias);
        if (!spirit) return false;
        const resolved = spirit.cases?.length ? resolveCase(spirit) : null;
        if (spirit.cases?.length && !resolved) return false;
        const priority = req.priority;
        // 在途规则（先于基底门禁）：手动立即重定向（最后一次手动生效）；自动仅当 priority <= 在途目标 priority 才可重定向，
        // 否则拒绝 transition_in_progress。在途优先级取更强者（Math.min）。
        const inFlight = this.spiritTransition?.target.priority ?? (this.formless ? this.pendingSwitch?.priority : undefined);
        if (inFlight !== undefined) {
            if (req.source === "auto" && priority > inFlight) {
                this.recordReject("transition_in_progress", "换神过渡/无形进行中，自动请求不能覆盖更强/手动目标", { priority, source: req.source });
                return false;
            }
            const newPriority = Math.min(inFlight, priority);
            const sameTarget = this.spiritTransition
                ? (this.spiritTransition.target.targetSpiritId === spirit.id || this.spiritTransition.target.targetStyleId === spirit.id)
                : (this.pendingSwitch?.targetSpiritId === spirit.id && !this.pendingSwitch?.targetEmotionId);
            if (sameTarget) {
                const current = this.spiritTransition ? this.spiritTransition.target : this.pendingSwitch;
                if (current) current.priority = newPriority;
                this.clearReject();
                this.apply();
                return true;
            }
            if (this.spiritTransition) {
                // 过渡中换风格神：先结束当前过渡，再经无形到目标（不直接跳变）。
                this.endSpiritTransition(true);
                this.beginFormless({ targetSpiritId: spirit.id, targetStyleId: spirit.id }, newPriority);
                this.clearReject();
                return true;
            }
            // formless 在途：只替换 pendingSwitch，不重置 formlessElapsedMs，也不触碰 intentQueue。
            this.pendingSwitch = { targetSpiritId: spirit.id, targetStyleId: spirit.id, priority: newPriority };
            this.clearReject();
            this.apply();
            return true;
        }
        // 已处于目标神且没有形/无形（或正在播放同神动态形）：请求同神是 no-op，不重建循环也不受基底门禁影响。
        if (!this.emotionId && this.spiritId === spirit.id && !this.spiritTransition && !this.formless &&
            (!this.activeForm || (isDynamicForm(this.activeForm.form) && !this.activeForm.forcedExit))) {
            return true;
        }
        if (priority > this.spiritPriority) {
            this.recordReject("priority", "当前基底优先级更高，风格神请求被拒绝", { priority, source: req.source });
            return false;
        }
        if (this.activeForm) {
            // 仅剩同神动态形/forcedExit 等非常规占用：写 pendingSwitch 并让当前形退出后换神。
            this.pendingSwitch = { targetSpiritId: spirit.id, targetStyleId: spirit.id, priority };
            if (isThreePhaseForm(this.activeForm.form) && !this.activeForm.forcedExit) {
                this.activeForm.exitCapture = this.displayedNorms();
                this.activeForm.forcedExit = true;
                this.activeForm.exitStartMs = this.activeForm.elapsedMs;
            }
            this.apply();
            return true;
        }
        this.beginFormless({ targetSpiritId: spirit.id, targetStyleId: spirit.id }, priority);
        return true;
    }
    /**
     * 请求 legacy 三相位形优雅 exit（不瞬移、不丢目标）：仅非 library、非动态的三相位前景形，
     * 且尚未 forcedExit 时触发；目标由 intentQueue 承接（不写 pendingSwitch）。
     */
    private requestLegacyFormExit(): void {
        const active = this.activeForm;
        if (!active || this.libraryForeground) return;
        if (isDynamicForm(active.form) || !isThreePhaseForm(active.form) || active.forcedExit) return;
        active.exitCapture = this.displayedNorms();
        active.exitStartMs = active.elapsedMs;
        active.forcedExit = true;
        this.apply();
    }
    /**
     * 中止当前前景形/过渡/无形，让位给调试强制请求（allowPreempt:true 且 source:"debug"）。
     * 被抢占的当前形不入队、不执行；已排队的 intentQueue 保留（debug 抢占不清队列）。
     */
    private preemptCurrentForeground(id: string): void {
        const replaced = this.libraryForeground?.templateId
            ?? this.spiritTransition?.target.targetEmotionId
            ?? this.pendingSwitch?.targetSpiritId
            ?? this.activeForm?.form.id
            ?? null;
        console.debug("[body] preempt", {
            by: "debug",
            id,
            replaced,
            queued: this.intentQueue.length,
        });
        this.libraryForeground = null;
        if (this.visualEmotionId !== null) this.clearVisualSpiritOverride();
        this.endSpiritTransition(true);
        this.formless = false;
        this.formlessElapsedMs = 0;
        this.pendingSwitch = null;
        this.activeForm = null;
        this.assetLayer.stopFormMotion();
        this.assetLayer.stopManualMotion();
        this.assetLayer.manualExpression = null;
        this.assetLayer.clearDegradedMotion();
        this.caseRuntime.clear();
    }
    /**
     * 统一处理前景动作请求：独显拒绝；策略/目标校验由调用方完成；前景形/过渡/无形忙时：
     * debug+allowPreempt 抢占（不清队列），auto 拒绝不入队，manual 入队（不打断当前形）；
     * 空闲时直接启动并清理上一次拒绝记录。
     */
    private requestForegroundAction(
        compiled: CompiledLibraryForm,
        options: BodyRequestOptions,
        fromQueue = false,
    ): boolean {
        const req = this.normalizeRequest(options);
        if (this.soloLayer) {
            this.recordReject("solo", "独显中不能启动动作形", { priority: req.priority, source: req.source });
            return false;
        }
        if (this.actionRoundActive && this.actionRoundUsed.has(compiled.templateId)) {
            this.recordReject("round_replay", "本轮已播放过这个形，避免动作复播", {
                priority: req.priority, source: req.source, id: compiled.templateId,
            });
            return false;
        }
        const busy = this.hasForegroundForm() || this.isSpiritBusy();
        if (busy) {
            if (fromQueue) return false;
            if (req.debugPreempt) {
                this.preemptCurrentForeground(compiled.templateId);
            } else if (this.hasForegroundForm()) {
                if (req.source === "auto") {
                    this.recordReject("foreground_busy", "前景形播放中，自动动作被拒绝", { priority: req.priority, source: req.source });
                    return false;
                }
                this.enqueueIntent({
                    kind: "action",
                    id: compiled.templateId,
                    priority: req.priority,
                    source: req.source,
                    ...(options.ignorePolicy === true ? { ignorePolicy: true } : {}),
                });
                this.clearReject();
                return true;
            } else {
                if (req.source === "auto") {
                    this.recordReject("busy", "换神过渡/无形中，自动动作被拒绝", { priority: req.priority, source: req.source });
                    return false;
                }
                this.enqueueIntent({
                    kind: "action",
                    id: compiled.templateId,
                    priority: req.priority,
                    source: req.source,
                    ...(options.ignorePolicy === true ? { ignorePolicy: true } : {}),
                });
                this.clearReject();
                return true;
            }
        }
        const ok = this.startLibraryForeground(compiled, req.priority);
        if (ok) this.clearReject();
        return ok;
    }
    /** 形库动作（前景形）：启动后暂停自动选神/下位重抽，逻辑神保持；完成或取消后归位。 */
    enterLibraryAction(templateId: string, options: BodyRequestOptions = {}): boolean {
        return this.enterLibraryActionInternal(templateId, options, false);
    }
    private enterLibraryActionInternal(
        templateId: string,
        options: BodyRequestOptions = {},
        fromQueue = false,
    ): boolean {
        const req = this.normalizeRequest(options);
        // F7：独显是所有动作请求的第一道门禁，先于策略/模板校验；独显中一律报 solo。
        if (this.soloLayer) {
            this.recordReject("solo", "独显中不能启动动作形", { priority: req.priority, source: req.source });
            return false;
        }
        // 先编译：策略不允许/模板不存在直接拒绝，不进入队列。
        const compiled = compileLibraryForm("action", templateId, this.profile, this.librarySpiritId(), {
            ignorePolicy: options.ignorePolicy === true,
        });
        if (!compiled) {
            this.recordReject("library_unavailable", "当前情绪神或档位不允许该动作，或模板不存在", { priority: req.priority, source: req.source });
            return false;
        }
        return this.requestForegroundAction(compiled, options, fromQueue);
    }
    /**
     * 出队并执行可运行的意图：按 (priority, seq) 升序循环；当前景形/过渡/无形忙时停止等待下一个完成回调。
     * 基底意图出队时重检 priority <= basePriority，被更强/更新的基底结果取代则记 superseded 丢弃并继续。
     */
    private pumpIntents(): void {
        if (this.pumpingIntents || this.soloLayer !== null) return;
        this.pumpingIntents = true;
        try {
            while (!this.hasForegroundForm() && !this.isSpiritBusy() && !this.lowState && this.intentQueue.length > 0) {
                const next = this.pickNextIntent();
                if (!next) break;
                const idx = this.intentQueue.indexOf(next);
                if (idx < 0) break;
                this.intentQueue.splice(idx, 1);
                const id = next.kind === "low" ? "" : next.id;
                console.debug("[body] dequeue", { kind: next.kind, id, priority: next.priority, source: next.source, seq: next.seq });
                if (next.kind === "action") {
                    this.enterLibraryActionInternal(next.id, {
                        priority: next.priority,
                        source: next.source,
                        ...(next.ignorePolicy === true ? { ignorePolicy: true } : {}),
                    }, true);
                    if (this.hasForegroundForm() || this.isSpiritBusy()) break;
                    continue;
                }
                if (next.kind === "legacyForm") {
                    this.enterFormInternal(next.id, { priority: next.priority, source: next.source }, true);
                    if (this.hasForegroundForm() || this.isSpiritBusy()) break;
                    continue;
                }
                // 基底意图：重新校验基底门禁与目标；失败/被取代后继续下一项（不阻塞动作队列）。
                if (next.priority > this.spiritPriority) {
                    this.recordReject("superseded", "队列中的基底意图被更强的基底结果取代", { priority: next.priority, source: next.source });
                    continue;
                }
                if (next.kind === "low") {
                    this.enterLowState();
                    break;
                }
                if (next.kind === "emotion") {
                    this.lastReject = null;
                    const ok = this.requestEmotionSpiritInternal(next.id, { priority: next.priority, source: next.source });
                    if (ok) this.clearReject();
                    if (!ok && !this.lastReject) {
                        this.recordReject("library_unavailable", "队列中的情绪神目标不可用", { priority: next.priority, source: next.source });
                    }
                    if (ok && (this.hasForegroundForm() || this.isSpiritBusy() || this.lowState)) break;
                    continue;
                }
                this.lastReject = null;
                const ok = this.requestSpiritInternal(next.id, { priority: next.priority, source: next.source });
                if (ok) this.clearReject();
                if (!ok && !this.lastReject) {
                    this.recordReject("library_unavailable", "队列中的风格神目标不可用", { priority: next.priority, source: next.source });
                }
                if (ok && (this.hasForegroundForm() || this.isSpiritBusy() || this.lowState)) break;
            }
        } finally {
            this.pumpingIntents = false;
        }
    }
    /** 说话编译归属键：档位或当前形库神变化时需重编译。 */
    private speechOverlayKey(): string {
        return `speech|${this.profile}|${this.speechSpiritId() ?? ""}`;
    }
    /**
     * 按当前档位/情绪神编译说话形并生成指定槽的新叠加层；保留旧槽的 elapsedMs 与 energy，
     * 切换瞬间嘴型与能量不跳变。失败记录一次 speech_compile 并返回 null。
     */
    private compileSpeechOverlay(analyser: AnalyserNode | null, slot: "tts" | "preview"): SpeechOverlay | null {
        const key = this.speechOverlayKey();
        const compiled = this.compileSpeechFn("speech", "speech", this.profile, this.speechSpiritId());
        this.speechCompileKey = key;
        if (!compiled) {
            this.recordReject("speech_compile", "当前档位或情绪神无法编译说话形，保留旧说话叠加");
            return null;
        }
        const next = createSpeechOverlay(compiled, analyser);
        const prev = slot === "tts" ? this.ttsOverlay : this.previewOverlay;
        if (prev) {
            next.elapsedMs = prev.elapsedMs;
            next.energy = prev.energy;
        }
        return next;
    }
    /**
     * 说话槽活跃期间，档位/情绪神变化时重编译并保留槽状态（elapsedMs/energy/analyser）；
     * 失败只记一次 reject 并记下失败 key，后续帧不重复重试；全部槽关闭后清空 key，下次开启再试。
     */
    private syncSpeechCompile(): void {
        if (this.ttsOverlay === null && this.previewOverlay === null) {
            this.speechCompileKey = null;
            return;
        }
        const key = this.speechOverlayKey();
        if (key === this.speechCompileKey) return;
        const compiled = this.compileSpeechFn("speech", "speech", this.profile, this.speechSpiritId());
        this.speechCompileKey = key;
        if (!compiled) {
            this.recordReject("speech_compile", "当前档位或情绪神无法编译说话形，保留旧说话叠加");
            return;
        }
        if (this.ttsOverlay) {
            const prev = this.ttsOverlay;
            const next = createSpeechOverlay(compiled, prev.analyser);
            next.elapsedMs = prev.elapsedMs;
            next.energy = prev.energy;
            this.ttsOverlay = next;
        }
        if (this.previewOverlay) {
            const prev = this.previewOverlay;
            const next = createSpeechOverlay(compiled, null);
            next.elapsedMs = prev.elapsedMs;
            next.energy = prev.energy;
            this.previewOverlay = next;
        }
    }
    /**
     * 真实 TTS 音频驱动说话层；不占用前景形，动作/换神/独显/无形/低态都可共存。
     * cue 可用时启用文本行为计划（三段行为单元）；cue 缺失时退回旧叠加兜底。
     * clock 提供真实音频播放时间，用于按当前语音/文本位置取样与动作打断后的重新进入。
     */
    setSpeechAudio(
        analyser: AnalyserNode | null,
        active: boolean,
        cue: SpeechCueInput | null = null,
        clock?: () => number,
    ): boolean {
        if (!active) {
            this.speechPlanHistory = this.speechPlan?.nextHistory ?? this.speechPlanHistory;
            this.ttsOverlay = null;
            this.speechCue = null;
            this.speechClock = null;
            this.speechBehavior = null;
            this.speechPlan = null;
            this.speechPlanKey = "";
            this.apply();
            return true;
        }
        this.speechCue = cue ? { ...cue } : null;
        this.speechClock = this.speechCue ? (clock ?? null) : null;
        const next = this.compileSpeechOverlay(analyser, "tts");
        if (!next) return false;
        this.ttsOverlay = next;
        this.apply();
        return true;
    }
    /** 调试模拟说话：不带 analyser 的固定包络叠加，同样不占前景。 */
    setSpeechActive(active: boolean): boolean {
        if (!active) {
            this.previewOverlay = null;
            this.speechBehavior = null;
            this.apply();
            return true;
        }
        // 预览/调试无文本，保留旧叠加兜底；不接管文本行为层。
        this.speechCue = null;
        this.speechClock = null;
        const next = this.compileSpeechOverlay(null, "preview");
        if (!next) return false;
        this.previewOverlay = next;
        this.apply();
        return true;
    }
    /** 一次朗读回复开始：清空本轮已播集合；由 ActionCueGate 按 speechExpected 起止调用。 */
    beginActionRound(): void {
        this.actionRoundActive = true;
        this.actionRoundUsed.clear();
    }
    /** 整轮结束 / 打断 / 失败：清空本轮已播集合，下一轮可重新播放同一形。 */
    endActionRound(): void {
        this.actionRoundActive = false;
        this.actionRoundUsed.clear();
    }
    /** 该前景形本轮是否已真正开始过（门控用于提前避让，避免浪费段槽）。 */
    actionPlayedThisRound(id: string): boolean {
        return this.actionRoundActive && this.actionRoundUsed.has(String(id || "").trim());
    }
    cancelLibraryForeground(): boolean {
        // 显式取消：立即丢弃所有待执行意图（不执行积压），当前前景形走优雅退出。
        this.clearQueue("cancel-library");
        if (!this.libraryForeground) {
            this.clearSoloState();
            return false;
        }
        return this.cancelForm();
    }
    libraryActionList(options: { ignorePolicy?: boolean } = {}): LibraryActionInfo[] {
        return listLibraryActions(this.profile, this.librarySpiritId(), options);
    }
    /** 当前前景形库动作/说话快照；供指令桥与调试层判断是否可取消。 */
    libraryForegroundSnapshot(): { formId: string; templateId: string; kind: LibraryFormKind; label: string } | null {
        const fg = this.libraryForeground;
        return fg ? {formId: fg.formId, templateId: fg.templateId, kind: fg.kind, label: fg.label} : null;
    }
    /** 取走自上次调用以来真正开始的形（按启动顺序）；供桥按“最新一条”生成日志。 */
    takeShapeStarts(): ShapeStart[] {
        const starts = this.shapeStarts;
        this.shapeStarts = [];
        return starts;
    }
    /** 最近一次真实开始的形，不移除队列；供命令结果复用同一条事件，避免文案/ID 分叉。 */
    lastShapeStart(): ShapeStart | null {
        return this.shapeStarts.length > 0 ? this.shapeStarts[this.shapeStarts.length - 1] : null;
    }
    /**
     * 动作可用性/策略编译归属神：始终取逻辑神（F5），不被动作自身的 visualSpirit 覆盖带偏；
     * 否则覆盖期间会把仅视觉神允许的动作误入队，覆盖结束后再编译失败。
     */
    private librarySpiritId(): string | null {
        if (this.lowState || this.libraryForeground?.wasLowState) return null;
        if (this.emotionId) return this.emotionId;
        return this.spirits.has(this.spiritId) ? this.spiritId : null;
    }
    /** 说话叠加编译归属神：视觉覆盖神优先（如带 visualSpirit 的动作），其余回退逻辑神（F5）。 */
    private speechSpiritId(): string | null {
        if (this.lowState || this.libraryForeground?.wasLowState) return null;
        if (this.visualEmotionId) return this.visualEmotionId;
        return this.librarySpiritId();
    }
    private startLibraryForeground(compiled: CompiledLibraryForm, priority: number): boolean {
        this.inspectHold = false;
        // F4：低态中的动作链：只要链还没结束且期间没有执行基底意图，后续动作都延续“结束后回低态”。
        const wasLowState = this.libraryForeground?.wasLowState === true || this.lowState || this.lowReturnPending;
        if (wasLowState) this.lowReturnPending = true;
        if (this.lowState) this.lowState = false;
        this.assetLayer.stopFormMotion();
        this.assetLayer.stopManualMotion();
        this.assetLayer.manualExpression = null;
        this.assetLayer.clearDegradedMotion();
        this.caseRuntime.clear();
        this.formless = false;
        this.formlessElapsedMs = 0;
        const form = compiled.form;
        const capture = this.displayedNorms();
        this.activeForm = { form, elapsedMs: 0, priority };
        this.activeForm.capture = capture;
        this.libraryForeground = {
            formId: form.id,
            templateId: compiled.templateId,
            kind: compiled.kind,
            label: compiled.label,
            priority,
            wasLowState,
        };
        if (this.actionRoundActive) this.actionRoundUsed.add(compiled.templateId);
        this.applyVisualSpiritOverride(compiled.visualSpirit ?? null);
        this.apply();
        this.beginFormMotion(this.activeForm);
        if (compiled.kind === "action") {
            // 只有这里（以及下方显式 legacy form 分支）是形真正开始的地方；情绪神/风格神切换、动态形轮播、
            // 自动选神、取消/完成都不记录日志事件。
            const info = this.libraryActionList({ ignorePolicy: true }).find((a) => a.id === compiled.templateId);
            this.shapeStarts.push({
                kind: "action",
                id: compiled.templateId,
                label: compiled.label,
                ...(compiled.category ? {category: compiled.category} : {}),
                ...(info?.summary ? {summary: info.summary} : {}),
                ...(compiled.visualSpirit ? {visualSpirit: compiled.visualSpirit} : {}),
                ...(this.emotionId ? {emotionId: this.emotionId} : {}),
                ...(this.spiritId ? {styleId: this.spiritId} : {}),
            });
        }
        return true;
    }
    enterForm(idOrAlias: string, options: BodyRequestOptions = {}): boolean {
        return this.enterFormInternal(idOrAlias, options, false);
    }
    private enterFormInternal(idOrAlias: string, options: BodyRequestOptions = {}, fromQueue = false): boolean {
        const req = this.normalizeRequest(options);
        const legacy = resolveLegacyFormAlias(idOrAlias);
        if (legacy?.kind === "action") {
            return this.enterLibraryActionInternal(legacy.targetId, options, fromQueue);
        }
        if (legacy?.kind === "emotion") {
            const ok = this.requestEmotionSpiritInternal(legacy.targetId, options, fromQueue);
            if (ok) this.beginManualOverride();
            return ok;
        }
        const form = this.forms.get(idOrAlias);
        if (!form) return false;
        if (this.soloLayer) {
            this.recordReject("solo", "独显中不能启动形", { priority: req.priority, source: req.source });
            return false;
        }
        if (this.actionRoundActive && this.actionRoundUsed.has(form.id)) {
            this.recordReject("round_replay", "本轮已播放过这个形，避免动作复播", {
                priority: req.priority, source: req.source, id: form.id,
            });
            return false;
        }
        const from = formFromEndpoint(form);
        if (!from) return false;
        // 调试强制：先结束过渡/无形/抢占前景（不清队列），随后直接开始 legacy 形。
        if (req.debugPreempt && !fromQueue && (this.hasForegroundForm() || this.isSpiritBusy())) {
            this.preemptCurrentForeground(form.id);
        }
        // 前景形占用：只入队，不硬切当前形；legacy 三相位形随后走优雅 exit，由队列承接目标。
        if (this.hasForegroundForm()) {
            if (fromQueue) return false;
            if (req.source === "auto") {
                this.recordReject("foreground_busy", "前景形播放中，自动形请求被拒绝", { priority: req.priority, source: req.source });
                return false;
            }
            this.enqueueIntent({ kind: "legacyForm", id: form.id, priority: req.priority, source: req.source });
            this.clearReject();
            return true;
        }
        // 过渡/无形期间到达的 legacy 形：auto 拒绝（不积压）；过渡中 manual 保持现有立即开始语义
        // （下方 endSpiritTransition 后开始）；无形中 from=formless 的形直接开始并清 pendingSwitch，
        // 而 from=spirit 且已有待切换目标（pendingSwitch）时只入队，不覆盖在途换神。
        if (this.isSpiritBusy()) {
            if (fromQueue) return false;
            if (req.source === "auto") {
                this.recordReject("busy", "换神过渡/无形中，自动形请求被拒绝", { priority: req.priority, source: req.source });
                return false;
            }
            if (this.formless && this.spiritTransition === null && this.pendingSwitch !== null && from.kind === "spirit") {
                this.enqueueIntent({ kind: "legacyForm", id: form.id, priority: req.priority, source: req.source });
                this.clearReject();
                return true;
            }
        }
        if (this.spiritTransition) this.endSpiritTransition(true);
        const priority = req.priority;
        if (from.kind === "spirit" && from.id !== this.spiritId) return false;
        if (from.kind === "formless") {
            this.spiritId = "formless";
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
        const capture = this.displayedNorms();
        this.activeForm = {
            form,
            elapsedMs: 0,
            priority,
            ...(baseEmotion ? { baseEmotion } : {}),
        };
        this.activeForm.capture = capture;
        if (this.actionRoundActive) this.actionRoundUsed.add(form.id);
        this.assetLayer.clearDegradedMotion();
        this.caseRuntime.clear();
        this.clearReject();
        this.apply();
        this.beginFormMotion(this.activeForm);
        // 显式 legacy 静态形才算形；动态形（natural_flow 等）是持续状态，不记日志。
        if (!isDynamicForm(form)) {
            this.shapeStarts.push({
                kind: "form",
                id: form.id,
                label: form.label || form.id,
                ...(this.emotionId ? {emotionId: this.emotionId} : {}),
                ...(this.spiritId ? {styleId: this.spiritId} : {}),
            });
        }
        return true;
    }
    cancelForm(): boolean {
        // 显式取消：立即清空 intentQueue；三相位/library 形走既有 forcedExit 由 tick 收尾，不执行积压。
        this.clearQueue("cancel-form");
        // 独显中 activeForm 保存在 soloSavedForm：取消清 solo/soloSavedForm，无 activeForm 仍返回 false。
        this.clearSoloState();
        if (!this.activeForm) return false;
        if (isThreePhaseForm(this.activeForm.form)) {
            if (!this.activeForm.forcedExit) {
                this.activeForm.exitCapture = this.displayedNorms();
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
        const previousProfile = this.profile;
        this.profile = profile;
        this.manualOverride = false;
        this.policyBaseline = null;
        this.brainChanges = null;
        this.streamerEvaluated = false;
        this.runtime.setDynamicsProfile(profile);
        if (this.visualEmotionId !== null) this.clearVisualSpiritOverride();
        // 主播档的演员基座固定为 neutral；切入/切出主播档时把当前神按新基座
        // 重新解析一次（不换神、不新增抽签），之后切神仍按情绪突变规则。
        if ((previousProfile === "streamer") !== (profile === "streamer")
            && this.emotionId && !this.spiritTransition && !this.formless && !this.lowState && !this.inspectHold) {
            const emotion = this.emotions.get(this.emotionId);
            const selection = emotion ? this.selectEmotionForProfile(emotion, { ...this.lowerIds }) : null;
            if (selection) this.applyEmotionSelection(selection);
        }
        if (this.autoSpiritEnabled) {
            if (this.profile === "streamer") {
                this.streamerEvaluated = true;
                if (this.emotionValues) {
                    this.applyPolicyChoice(resolveStreamerSpirit(this.emotionValues, null, this.emotionId));
                }
            } else if (this.emotionValues) {
                this.applyPolicyChoice(resolveNaturalSpirit(this.emotionValues, this.emotionId));
            }
        }
        if (!this.spiritTransition && !this.formless && !this.lowState && !this.inspectHold && this.activeForm && isDynamicForm(this.activeForm.form)) {
            const elapsed = this.activeForm.elapsedMs;
            this.mountDefaultDynamicForm(this.spiritPriority);
            if (this.activeForm) this.activeForm.elapsedMs = elapsed;
        }
        this.apply();
        return true;
    }
    setExpressionAsset(id: string | null, options: BodyRequestOptions = {}): boolean {
        void options;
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
        void options;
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
        if (this.autoSpiritEnabled) this.evaluateAutoSpirit();
        this.apply();
    }
    clearEmotions(): void {
        this.behavior = null;
        this.emotionValues = null;
        this.autoSpiritEnabled = false;
        this.manualOverride = false;
        this.policyBaseline = null;
        this.brainChanges = null;
        this.streamerEvaluated = false;
        this.lowState = false;
        this.emotionSelector.reset();
        this.syncDynamicsMods();
        this.apply();
    }
    setAutoSpirit(enabled: boolean): void {
        if (enabled) {
            // 调试手势的 priority:0 只裁定“那一次请求”，不能变成自动选神的永久锁。
            this.spiritPriority = clampPriority(2);
            if (this.activeForm && isDynamicForm(this.activeForm.form)) {
                this.activeForm.priority = 2;
            }
        }
        if (enabled && this.inspectHold) {
            this.inspectHold = false;
            this.mountDefaultDynamicForm(this.spiritPriority);
        }
        this.autoSpiritEnabled = enabled;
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
                this.applyPolicyChoice(resolveStreamerSpirit(this.emotionValues, null, this.emotionId));
            } else if (this.emotionValues) {
                this.applyPolicyChoice(resolveNaturalSpirit(this.emotionValues, this.emotionId));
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
        this.autoSpiritEnabled = false;
        this.emotionSelector.reset();
        this.syncDynamicsMods();
        this.apply();
    }
    setPaused(paused: boolean): void {
        this.paused = paused;
        this.lastClockMs = null;
        if (paused) {
            this.caseRuntime.clear();
        }
        // 即使在暂停期间重复暂停，恢复时也必须重新应用一次：参数调试/标定期间
        // 目标可能已更新，但 apply() 在 paused 时不会写目标；切回皮套动作时若
        // 误以为 paused 未变化而跳过 apply()，神/形的目标就会丢到下一帧甚至永久失效。
        else this.apply();
    }
    setTakeover(takeover: "none" | "manual" | "probe"): void {
        if (this.takeover === takeover) return;
        this.takeover = takeover;
        if (takeover !== "none") {
            this.caseRuntime.clear();
        }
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
        // 单出口：无论走过渡/无形/前景形/调度哪条分支（含提前 return），帧末统一泵送意图队列；
        // 忙时 pumpIntents 立即返回，空闲时才按 (priority, seq) 出队。
        try {
            // 增益推进放在所有分支/提前 return 之前：过渡、无形、三相位、前景形期间也要按帧结算淡出/淡入。
            this.syncSpeechCompile();
            this.syncSpeechChannels(dt);
            this.caseRuntime.advance(dt);
            const overlay = this.activeSpeechOverlay();
            if (overlay) tickSpeechOverlay(overlay, dt);
            // 说话/语音能量随帧同步到 dynamics（供主播档等表演层调速调幅）；不影响优先级/形/表情。
            this.syncDynamicsMods();
            if (this.spiritTransition) {
                const trans = this.spiritTransition;
                trans.elapsedMs += dt;
                if (trans.elapsedMs >= trans.totalMs + this.transitionEyeLandMs(trans)) this.finishSpiritTransition();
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
        } finally {
            this.pumpIntents();
        }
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
        const activeSpirits = this.activeCases.map((c) => ({ spiritId: c.spiritId, caseId: c.caseId, dimension: c.dimension }));
        const newForm = active && isThreePhaseForm(active.form);
        return {
            spirit: this.formless ? "formless" : (this.emotionId ?? this.spiritId),
            ...(this.formless ? {} : { style: this.spiritId }),
            ...(this.emotionId ? { emotionSpirit: this.emotionId, lowerSpirits: this.selectedLowerIds() } : {}),
            visualEmotionSpirit: this.visualEmotionId ?? this.emotionId ?? null,
            ...(activeSpirits.length > 0 ? { activeSpirits } : {}),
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
            dynamicSample: this.activeForm?.dynamicSample ?? null,
            dynamicCycle: this.activeForm?.dynamicCycle ?? null,
            dynamicMode: this.activeForm?.dynamicMode ?? null,
            speechBehavior: this.speechBehaviorView(),
            speechActive: this.activeSpeechOverlay() !== null,
            speechSource: this.speechSource(),
            speechSlots: { tts: this.ttsOverlay !== null, preview: this.previewOverlay !== null },
            mouthOwner: this.mouthOwner(),
            speechBodyGain: this.speechBodyGain,
            ...(this.activeSpeechOverlay()
                ? { speechOverlay: { templateId: this.activeSpeechOverlay()!.compiled.templateId, energy: this.activeSpeechOverlay()!.energy } }
                : {}),
            ...(this.pendingSwitch
                ? { switchTo: this.pendingSwitch.targetSpiritId }
                : this.spiritTransition
                    ? { switchTo: this.spiritTransition.target.targetSpiritId }
                    : {}),
            scale: this.currentScale,
            profile: this.profile,
            expressionAsset: this.assetLayer.applied,
            degradedAssets: this.assetLayer.degradedAssets(),
            ...capabilityDiagnostics(this.runtime),
            takeover: this.takeover,
            face: this.faceId,
            ...(this.stackId ? { stackSpirit: this.stackId } : {}),
            ...(this.soloLayer ? { soloLayer: this.soloLayer } : {}),
            lowState: this.lowState,
            autoSpirit: this.autoSpiritEnabled,
            inspectHold: this.inspectHold,
            manualOverride: this.manualOverride,
            policyBaseline: this.policyBaseline,
            pendingQueue: this.pendingQueueView(),
        };
    }
    debugState(): Record<string, unknown> {
        const activeSpirits = this.activeCases.map((c) => ({ spiritId: c.spiritId, caseId: c.caseId, dimension: c.dimension }));
        return {
            spirit: this.formless ? "formless" : (this.emotionId ?? this.spiritId),
            style: this.spiritId,
            emotionSpirit: this.emotionId,
            visualEmotionSpirit: this.visualEmotionId ?? this.emotionId ?? null,
            lowerSpirits: this.selectedLowerIds(),
            spiritPriority: this.spiritPriority,
            basePriority: this.spiritPriority,
            pendingQueue: this.pendingQueueView(),
            pumpingIntents: this.pumpingIntents,
            activeSpirits,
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
            dynamicSample: this.activeForm?.dynamicSample ?? null,
            dynamicCycle: this.activeForm?.dynamicCycle ?? null,
            dynamicMode: this.activeForm?.dynamicMode ?? null,
            speechBehavior: this.speechBehaviorView(),
            speechActive: this.activeSpeechOverlay() !== null,
            speechSource: this.speechSource(),
            speechSlots: { tts: this.ttsOverlay !== null, preview: this.previewOverlay !== null },
            speechCompileKey: this.speechCompileKey,
            mouthOwner: this.mouthOwner(),
            speechBodyGain: this.speechBodyGain,
            speechBodyTarget: this.speechBodyTarget,
            ...(this.activeSpeechOverlay()
                ? { speechOverlay: { templateId: this.activeSpeechOverlay()!.compiled.templateId, energy: this.activeSpeechOverlay()!.energy } }
                : {}),
            switchTo: this.pendingSwitch?.targetSpiritId ?? this.spiritTransition?.target.targetSpiritId ?? null,
            pendingSwitch: this.pendingSwitch ? { ...this.pendingSwitch } : null,
            scale: this.currentScale,
            headBudget: this.headBudget,
            heldHead: this.heldHead ? { ...this.heldHead } : null,
            headBand: this.runtime.debugDynamics()?.headBand ?? null,
            motionHeadGain: this.runtime.debugDynamics()?.motionHeadGain ?? 1,
            transition: this.spiritTransition
                ? {
                    targetEmotionId: this.spiritTransition.target.targetEmotionId,
                    elapsedMs: this.spiritTransition.elapsedMs,
                    totalMs: this.spiritTransition.totalMs,
                    headNear: this.spiritTransition.headNear,
                    eyeNear: this.spiritTransition.eyeNear,
                    pTrigger: this.spiritTransition.pTrigger,
                    eyeLandMs: this.transitionEyeLandMs(this.spiritTransition),
                    progress: lowerTrackProgress({
                        elapsedMs: this.spiritTransition.elapsedMs,
                        totalMs: this.spiritTransition.totalMs,
                        eyeLandMs: this.transitionEyeLandMs(this.spiritTransition),
                        headLandMs: this.spiritTransition.totalMs,
                    }),
                }
                : null,
            lastReject: this.lastReject ? { ...this.lastReject } : null,
            profile: this.profile,
            face: this.faceId,
            soloLayer: this.soloLayer,
            stackSpirit: this.stackId,
            expressionAsset: this.assetLayer.applied,
            degradedAssets: this.assetLayer.degradedAssets(),
            ...capabilityDiagnostics(this.runtime),
            manualExpression: this.assetLayer.manualExpression,
            manualMotionId: this.assetLayer.manualMotion,
            emotionIntensity: this.emotionIntensity,
            traitBias: this.traitBias,
            emotions: this.emotionValues ? { ...this.emotionValues } : null,
            behavior: this.behavior ? { ...this.behavior } : null,
            autoSpirit: this.autoSpiritEnabled,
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
    recordReject(code: string, reason: string, extra?: { priority?: number; source?: BodyRequestSource; id?: string }): void {
        this.lastReject = { code, reason, ...(extra ?? {}) };
        console.debug("[body] reject", { code, reason, ...(extra ?? {}) });
    }
    clearReject(): void {
        this.lastReject = null;
    }
    isTransitioning(): boolean {
        return this.spiritTransition !== null;
    }
    /** 调试抽屉关闭时恢复进入前的身体状态（含优先级与占用锁）。 */
    debugRestore(state: BodyDebugRestore): boolean {
        this.clearActiveMotion();
        this.caseRuntime.clear();
        this.activeCases = [];
        this.resetEmotionState();
        const emotion = state.emotionSpirit
            ? this.emotions.get(state.emotionSpirit)
            : (this.spirits.has(state.spirit) ? undefined : this.emotions.get(state.spirit));
        let restoredEmotion = false;
        if (emotion) {
            let lowerIds: LowerSlots;
            if (state.lowerSpirits && state.lowerSpirits.length > 0) {
                const slots = makeLowerSlots(this.lowers, state.lowerSpirits, emotion);
                if (!slots) return false;
                lowerIds = slots;
            } else {
                lowerIds = defaultLowerIds(emotion);
            }
            const selection = this.selectEmotionForProfile(emotion, lowerIds);
            if (!selection) return false;
            this.applyEmotionSelection(selection);
            this.spiritPriority = clampPriority(state.spiritPriority);
            restoredEmotion = true;
        } else {
            const styleId = state.style && this.spirits.has(state.style) ? state.style : state.spirit;
            const spirit = this.spirits.get(styleId);
            if (!spirit) return false;
            this.spiritId = spirit.id;
            this.spiritPriority = clampPriority(state.spiritPriority);
        }
        this.emotionValues = state.emotions ? { ...state.emotions } : null;
        this.behavior = this.emotionValues ? computeBehaviorProfile(this.emotionValues) : null;
        this.syncDynamicsMods();
        this.autoSpiritEnabled = state.autoSpirit === true;
        this.manualOverride = false;
        this.policyBaseline = null;
        this.lowState = false;
        this.brainChanges = null;
        this.streamerEvaluated = false;
        this.emotionSelector.reset();
        this.behaviorClockMs = 0;
        this.faceId = state.face && this.faces.has(state.face) ? this.faces.get(state.face)!.id : null;
        if (!restoredEmotion && state.activeSpirits?.length) {
            const resolved = resolveActiveSpirits(this.spirits, state.activeSpirits);
            if (resolved) {
                this.activeCases = resolved;
                this.spiritId = resolved.find((c) => c.dimension === "posture")?.spiritId ?? resolved[0]?.spiritId ?? this.spiritId;
            }
        }
        const restoreForm = state.form ? this.forms.get(state.form) : undefined;
        const from = restoreForm ? formFromEndpoint(restoreForm) : null;
        if (restoreForm && (from?.kind === "spirit" ? from.id === this.spiritId : state.spirit === "formless")) {
            const form = restoreForm;
            this.activeForm = { form, elapsedMs: 0, priority: clampPriority(state.formPriority ?? this.spiritPriority) };
            this.activeForm.capture = this.displayedNorms();
        }
        this.apply();
        if (this.activeForm) this.beginFormMotion(this.activeForm);
        return true;
    }
}

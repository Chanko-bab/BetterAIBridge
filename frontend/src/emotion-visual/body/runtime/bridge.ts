// #身体 · #运行时
/**
 * 职责：Go↔TS 身体桥，上报舞台词汇/快照并执行内核身体命令。
 * 为什么是一个概念：词汇表、快照与命令都服务于同一条“内核 ↔ 身体状态”同步链路；
 * 命令校验与动作执行仍委托 BodyRuntime（优先级、fromSpirit、资产降级都在那里）。
 * 边界：词汇表只报此刻真正存在的资产；事件只在“形”真正开始时由 BodyRuntime 记录，
 *       再翻译成具体行为短句供日志与 prompt 的“刚刚/现在”两行使用。神/风格/表情/姿态/档位等状态变化不产生事件。
 */

import type {Live2DStageHandle} from "../../../live2d/stage/types";
import type {ProfileName} from "../../tether/dynamics/types";
import { isDynamicForm } from "../forms/form-plan";
import { librarySpeechInfo, resolveLegacyFormAlias } from "../forms/form-library";
import { shapeEvent, type ShapeStart } from "./action-log";
import { actionFormDelayMs, isDelayedActionFormCommand } from "./action-delay";
import type { BodyRequestOptions, BodyRequestSource } from "../shared/types";

export interface BodyCommand {
    kind: string;
    id: string;
    /** kind="detail" 时的内部选项 id（由 Go 按作者标签校验后下发，模型不可见）。 */
    value?: string;
    /** >0：自动动作模型的瞬时细节，由立绘页细节层到点恢复，不落盘。 */
    autoRevertMs?: number;
    priority?: number;
    source?: string;
    allowPreempt?: boolean;
    at?: string;
    spiritKind?: string;
    spirit?: string;
    action?: string;
    holdMs?: number;
}

export interface BodyEvent {
    id?: string;
    label: string;
}

export interface BodyVocabEntry {
    kind: string;
    id: string;
    label: string;
    aliases?: string[];
    fromSpirit?: string;
    toSpirit?: string;
    emotion?: string;
    play?: string;
    legacy?: boolean;
}

export interface BodyVocabulary {
    spirits: BodyVocabEntry[];
    styles: BodyVocabEntry[];
    lowerSpirits: BodyVocabEntry[];
    forms: BodyVocabEntry[];
    actions: BodyVocabEntry[];
    speech: BodyVocabEntry[];
    faces: BodyVocabEntry[];
    assets: BodyVocabEntry[];
}

export interface BodySnapshotPayload {
    spirit: string;
    style?: string;
    emotionSpirit?: string;
    lowerSpirits?: string[];
    form: string;
    formElapsedMs?: number;
    scale: number;
    profile: string;
    expressionAsset: string;
    degradedAssets: string[];
    takeover: string;
    face: string;
}

export interface BodyReportPayload {
    snapshot: BodySnapshotPayload;
    vocabulary: BodyVocabulary;
    event?: BodyEvent;
}

export interface ApplyBodyResult {
    ok: boolean;
    event?: BodyEvent;
    code?: string;
    reason?: string;
}

function aliasesOf(spec: {aliases?: string[]}): string[] | undefined {
    return spec.aliases && spec.aliases.length > 0 ? [...spec.aliases] : undefined;
}

/** 按当前舞台实际能力构建词表（神/形/脸来自目录，自带表情/动作来自能力探测）。 */
export function buildBodyVocabulary(stage: Live2DStageHandle): BodyVocabulary {
    const catalog = stage.body().catalog;
    const emotionSpecs = catalog.emotionSpirits ?? [];
    const spirits: BodyVocabEntry[] = (emotionSpecs.length > 0 ? emotionSpecs : catalog.spirits).map((g) => {
        const aliases = aliasesOf(g);
        return {
            kind: "spirit", id: g.id, label: g.label || g.id,
            ...(emotionSpecs.length > 0 ? {emotion: g.id} : {}),
            ...(aliases ? {aliases} : {}),
        };
    });
    const styles: BodyVocabEntry[] = catalog.spirits.map((g) => {
        const aliases = aliasesOf(g);
        return {kind: "style", id: g.id, label: g.label || g.id, ...(aliases ? {aliases} : {})};
    });
    const lowerSpirits: BodyVocabEntry[] = (catalog.lowerSpirits ?? []).map((g) => {
        const aliases = aliasesOf(g);
        return {
            kind: "lower", id: g.id, label: g.label || g.id, emotion: g.emotionId,
            ...(aliases ? {aliases} : {}),
        };
    });
    const forms: BodyVocabEntry[] = catalog.forms.filter((f) => !isDynamicForm(f)).map((f) => {
        const aliases = aliasesOf(f);
        return {
            kind: "form",
            id: f.id,
            label: f.label || f.id,
            legacy: true,
            ...(aliases ? {aliases} : {}),
            ...(f.enter?.fromSpirit ? {fromSpirit: f.enter.fromSpirit} : {}),
            ...(f.exit?.toSpirit ? {toSpirit: f.exit.toSpirit} : {}),
        };
    });
    const body = stage.body();
    const actions: BodyVocabEntry[] = body.libraryActionList().filter((a) => a.allowed && a.executable).map((a) => ({
        kind: "action",
        id: a.id,
        label: a.label,
        aliases: [a.label],
    }));
    const speechInfo = librarySpeechInfo();
    const speech: BodyVocabEntry[] = speechInfo.allowed
        ? [
            {kind: "speech", id: "on", label: "开始说话", aliases: ["开始说话"]},
            {kind: "speech", id: "off", label: "停止说话", aliases: ["停止说话"]},
        ]
        : [];
    const faces: BodyVocabEntry[] = catalog.faces.map((f) => {
        const aliases = aliasesOf(f);
        return {kind: "face", id: f.id, label: f.label || f.id, ...(aliases ? {aliases} : {})};
    });

    const exprLabels = new Map(stage.expressions().map((e) => [e.id, e.label]));
    const caps = stage.capabilities();
    const assets: BodyVocabEntry[] = [];
    for (const e of caps.expressions) {
        if (e.utility) continue;
        assets.push({kind: "expr", id: e.id, label: exprLabels.get(e.id) || e.id, play: "toggle"});
    }
    for (const m of caps.motions) {
        assets.push({kind: "motion", id: m.id, label: m.id, play: "once"});
    }
    return {spirits, styles, lowerSpirits, forms, actions, speech, faces, assets};
}

export function buildBodySnapshot(stage: Live2DStageHandle): BodySnapshotPayload {
    const body = stage.body();
    const s = body.snapshot();
    const activeForm = s.form ? body.catalog.forms.find((f) => f.id === s.form) : undefined;
    const dynamic = activeForm ? isDynamicForm(activeForm) : false;
    return {
        spirit: s.spirit,
        ...(s.style ? {style: s.style} : {}),
        ...(s.emotionSpirit ? {emotionSpirit: s.emotionSpirit} : {}),
        ...(s.lowerSpirits && s.lowerSpirits.length > 0 ? {lowerSpirits: [...s.lowerSpirits]} : {}),
        form: dynamic ? "" : s.form ?? "",
        ...(!dynamic && s.formElapsedMs !== undefined ? {formElapsedMs: s.formElapsedMs} : {}),
        scale: s.scale,
        profile: s.profile,
        expressionAsset: s.expressionAsset ?? "",
        degradedAssets: s.degradedAssets ?? [],
        takeover: s.takeover,
        face: s.face ?? "",
    };
}

function resolveSpirit(stage: Live2DStageHandle, id: string) {
    const cat = stage.body().catalog;
    return cat.spirits.find((g) => g.id === id || (g.aliases || []).includes(id));
}

function resolveEmotionSpirit(stage: Live2DStageHandle, id: string) {
    const cat = stage.body().catalog;
    return (cat.emotionSpirits ?? []).find((g) => g.id === id || (g.aliases || []).includes(id));
}

function resolveLowerSpirit(stage: Live2DStageHandle, id: string) {
    const cat = stage.body().catalog;
    return (cat.lowerSpirits ?? []).find((g) => g.id === id || (g.aliases || []).includes(id));
}

function resolveForm(stage: Live2DStageHandle, id: string) {
    const cat = stage.body().catalog;
    return cat.forms.find((f) => f.id === id || (f.aliases || []).includes(id));
}

function resolveFace(stage: Live2DStageHandle, id: string) {
    const cat = stage.body().catalog;
    return cat.faces.find((f) => f.id === id || (f.aliases || []).includes(id));
}

/**
 * 应用一条身体命令；只做本地执行，上报由调用方负责。
 * 只有真正启动前景形的命令才返回 event（取自 BodyRuntime 的形起点，文案与桥上报一致）；
 * 换神/下位神/脸/自带表情/动作/说话/档位、取消与清空都不产生 [身体] 日志事件。
 */
export function applyBodyCommand(stage: Live2DStageHandle, cmd: BodyCommand): ApplyBodyResult {
    const rawKind = String(cmd?.kind || "").toLowerCase().trim();
    // Deprecated alias: older kernels emitted <<body:god:...>>; accept inbound only.
    const kind = rawKind === "god" ? "spirit" : rawKind;
    const id = String(cmd?.id || "").trim();
    if (!kind || !id) return {ok: false};
    const priority = typeof cmd.priority === "number" && Number.isFinite(cmd.priority) ? cmd.priority : 0;
    // 只有显式标注 debug 来源的请求才可抢占当前前景；其余一律按手动请求处理（忙时入队，绝不抢占）。
    const source: BodyRequestSource = cmd.source === "debug" ? "debug" : "manual";
    const allowPreempt = cmd.source === "debug" && cmd.allowPreempt === true;
    const requestOptions: BodyRequestOptions = {
        priority,
        source,
        allowPreempt,
        ...(source === "debug" ? { ignorePolicy: true } : {}),
    };
    const clear = id === "none" || id === "off" || id === "cancel";
    const body = stage.body();
    const reject = (code: string, reason: string): ApplyBodyResult => {
        body.recordReject(code, reason);
        return {ok: false, code, reason};
    };
    const shapeResult = (shapeKind: "action" | "form", shapeId: string): ApplyBodyResult => {
        const start = body.lastShapeStart();
        return {
            ok: true,
            ...(start && start.kind === shapeKind && start.id === shapeId ? {event: shapeEvent(start)} : {}),
        };
    };
    switch (kind) {
        case "spirit": {
            const emotion = resolveEmotionSpirit(stage, id);
            if (emotion) {
                if (!body.requestEmotionSpirit(emotion.id, requestOptions)) {
                    return reject("emotion_switch_rejected", "当前无法切换到该情绪神");
                }
                body.clearReject();
                return {ok: true};
            }
            const spirit = resolveSpirit(stage, id);
            if (!spirit) return reject("unknown_spirit", "没有这个神");
            if (!body.setSpirit(spirit.id, {priority})) {
                return reject("spirit_switch_rejected", "当前无法切换到该风格神");
            }
            body.clearReject();
            return {ok: true};
        }
        case "lower": {
            const lower = resolveLowerSpirit(stage, id);
            if (!lower) return {ok: false};
            if (!body.setLowerSpirit(lower.id, {priority})) return {ok: false};
            return {ok: true};
        }
        case "form": {
            if (clear) {
                const before = body.snapshot();
                if (!before.form) return {ok: true};
                if (!body.cancelForm()) return {ok: false};
                return {ok: true};
            }
            const legacy = resolveLegacyFormAlias(id);
            if (legacy?.kind === "action") {
                const action = body.libraryActionList().find((a) => a.id === legacy.targetId && a.allowed && a.executable);
                if (!action) return reject("unknown_action", "当前神/档位没有这个动作");
                if (!body.enterLibraryAction(action.id, requestOptions)) {
                    return reject("action_rejected", "当前无法进入该动作");
                }
                body.clearReject();
                return shapeResult("action", action.id);
            }
            if (legacy?.kind === "emotion") {
                const emotion = resolveEmotionSpirit(stage, legacy.targetId);
                if (!emotion) return reject("unknown_spirit", "没有这个神");
                if (!body.requestEmotionSpirit(emotion.id, requestOptions)) {
                    return reject("emotion_switch_rejected", "当前无法切换到该情绪神");
                }
                body.clearReject();
                return {ok: true};
            }
            const form = resolveForm(stage, id);
            if (!form) return {ok: false};
            if (!body.enterForm(form.id, requestOptions)) return {ok: false};
            return shapeResult("form", form.id);
        }
        case "action": {
            if (clear) {
                const before = body.libraryForegroundSnapshot();
                if (!before) return {ok: true};
                if (!body.cancelLibraryForeground()) return {ok: false};
                return {ok: true};
            }
            const action = body.libraryActionList().find((a) => a.id === id && a.allowed && a.executable);
            if (!action) return reject("unknown_action", "当前神/档位没有这个动作");
            if (!body.enterLibraryAction(action.id, requestOptions)) {
                return reject("action_rejected", "当前无法进入该动作");
            }
            body.clearReject();
            return shapeResult("action", action.id);
        }
        case "speech": {
            const on = id === "on" || id === "start" || id === "true";
            if (!on && id !== "off" && id !== "stop" && id !== "false" && !clear) {
                return reject("unknown_speech", "说话指令只接受 on/off");
            }
            if (!body.setSpeechActive(on)) return reject("speech_rejected", "当前无法开启说话叠加层");
            body.clearReject();
            return {ok: true};
        }
        case "face": {
            if (clear) {
                if (!body.setFace(null)) return {ok: false};
                return {ok: true};
            }
            const face = resolveFace(stage, id);
            if (!face) return {ok: false};
            if (!body.setFace(face.id)) return {ok: false};
            return {ok: true};
        }
        case "expr": {
            if (clear) {
                if (!body.setExpressionAsset(null, {priority})) return {ok: false};
                return {ok: true};
            }
            if (!body.setExpressionAsset(id, {priority})) return {ok: false};
            return {ok: true};
        }
        case "motion": {
            if (!body.playMotionAsset(id, {priority})) return {ok: false};
            return {ok: true};
        }
        case "profile": {
            if (id !== "realistic" && id !== "anime" && id !== "streamer") return {ok: false};
            stage.setDynamicsProfile(id as ProfileName);
            return {ok: true};
        }
        default:
            return {ok: false};
    }
}

export interface BodyBridgeOptions {
    stage: Live2DStageHandle;
    baseURL: () => Promise<string> | string;
    fetchImpl?: typeof fetch;
    pollMs?: number;
    onError?: (err: unknown) => void;
    /** 动作形延迟（毫秒）；默认 1–3 秒随机；测试可注入。 */
    actionFormDelay?: () => number;
}

function stateKey(s: BodySnapshotPayload): string {
    return JSON.stringify([
        s.spirit, s.style, s.emotionSpirit, s.lowerSpirits, s.form, s.face,
        s.expressionAsset, s.profile, s.takeover, s.scale, s.degradedAssets,
    ]);
}

/**
 * 身体桥实例：启动后立即上报一次，之后轮询快照变化并 POST。
 * 日志事件只来自 BodyRuntime 记录的“形起点”：自动动作/命令动作/手动动作一视同仁；
 * 轮询只同步快照与词汇，不再从状态差异推断事件。同一上报窗口只发送最新一条形事件，避免陈旧动作刷屏。
 */
export class BodyBridge {
    private readonly stage: Live2DStageHandle;
    private readonly resolveBase: () => Promise<string> | string;
    private readonly fetchImpl?: typeof fetch;
    private readonly pollMs: number;
    private readonly onError?: (err: unknown) => void;
    private readonly actionFormDelay: () => number;
    private timer: ReturnType<typeof setInterval> | null = null;
    private stopped = false;
    private suspended = false;
    private reporting = false;
    private pendingFlush: {force: boolean; event?: BodyEvent} | null = null;
    private basePromise: Promise<string> | null = null;
    private lastSentKey = "";
    /** 上一次形事件上报失败时保留，待下次上报重试；新形事件会覆盖它。 */
    private retryEvent?: BodyEvent;
    /** 等 1–3 秒再播的动作形；新动作形覆盖旧的，避免连续指令堆叠。 */
    private pendingAction: BodyCommand | null = null;
    private pendingActionTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(options: BodyBridgeOptions) {
        this.stage = options.stage;
        this.resolveBase = options.baseURL;
        this.fetchImpl = options.fetchImpl;
        this.pollMs = options.pollMs ?? 1200;
        this.onError = options.onError;
        this.actionFormDelay = options.actionFormDelay ?? (() => actionFormDelayMs());
    }

    start(): void {
        if (this.stopped || this.timer !== null) return;
        // 桥启动前已存在的形起点（如更早的预览/独立调用）不补记日志；首次上报只同步快照与词汇。
        this.discardShapeStarts();
        void this.flush(true);
        this.timer = setInterval(() => {
            void this.flush(false);
        }, this.pollMs);
    }

    stop(): void {
        this.stopped = true;
        this.clearPendingAction();
        if (this.timer !== null) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    /** 调试预览期间暂停上报与命令处理，关闭后强制同步一次。 */
    suspend(): void {
        this.suspended = true;
        this.clearPendingAction();
        this.pendingFlush = null;
        this.discardShapeStarts();
    }

    resume(): void {
        if (!this.suspended) return;
        this.suspended = false;
        // 调试预览期间点选的形不进入真实日志；恢复后只强制同步快照。
        this.discardShapeStarts();
        void this.flush(true);
    }

    async handleCommand(cmd: BodyCommand): Promise<boolean> {
        if (this.stopped || this.suspended) return false;
        // 动作形指令统一随机延迟 1–3 秒再播：先让说话形起势，避免“动作形→说话形→动作形”。
        // 延迟期间其它指令（说话/换神/表情/清空）照常立即执行；清空类动作会撤掉待播动作形。
        if (isDelayedActionFormCommand(cmd)) {
            const delayMs = this.actionFormDelay();
            if (!(delayMs > 0)) return this.runCommand(cmd);
            this.clearPendingAction();
            this.pendingAction = cmd;
            this.pendingActionTimer = setTimeout(() => {
                this.pendingActionTimer = null;
                const queued = this.pendingAction;
                this.pendingAction = null;
                if (!queued || this.stopped || this.suspended) return;
                void this.runCommand(queued);
            }, delayMs);
            return true;
        }
        if (this.isActionClearCommand(cmd)) this.clearPendingAction();
        return this.runCommand(cmd);
    }

    private clearPendingAction(): void {
        if (this.pendingActionTimer !== null) {
            clearTimeout(this.pendingActionTimer);
            this.pendingActionTimer = null;
        }
        this.pendingAction = null;
    }

    private isActionClearCommand(cmd: BodyCommand): boolean {
        const kind = String(cmd?.kind || "").toLowerCase().trim();
        const id = String(cmd?.id || "").trim();
        return (kind === "action" || kind === "form") && (id === "none" || id === "off" || id === "cancel");
    }

    private async runCommand(cmd: BodyCommand): Promise<boolean> {
        const result = applyBodyCommand(this.stage, cmd);
        // 形事件统一从 BodyRuntime 的形起点队列取，命令结果里的 event 仅给直接调用方使用，避免重复上报。
        if (result.ok) await this.flush(true);
        if (!result.ok && result.code && typeof globalThis.dispatchEvent === "function") {
            globalThis.dispatchEvent(new CustomEvent("body:rejected", {
                detail: {
                    command: cmd,
                    code: result.code,
                    reason: result.reason ?? "",
                },
            }));
        }
        return result.ok;
    }

    /** 立即上报（测试与启动时用）；force=false 时仅在快照变化或出现新的形起点时发送。 */
    async flush(force = true, event?: BodyEvent): Promise<void> {
        if (this.stopped || this.suspended) return;
        if (this.reporting) {
            this.pendingFlush = {
                force: (this.pendingFlush?.force ?? false) || force,
                event: event ?? this.pendingFlush?.event,
            };
            return;
        }
        const snapshot = buildBodySnapshot(this.stage);
        const key = stateKey(snapshot);
        // 只取真正开始的形；多个形在同一上报窗口内发生时取最新一条（被顶替/取消/自然结束的形不记日志）。
        const starts = this.takeShapeStarts();
        const shape = starts.length > 0 ? shapeEvent(starts[starts.length - 1]) : undefined;
        const outEvent = event ?? shape ?? this.retryEvent;
        if (!force && !outEvent && key === this.lastSentKey) return;
        this.reporting = true;
        try {
            const payload: BodyReportPayload = {
                snapshot,
                vocabulary: buildBodyVocabulary(this.stage),
                ...(outEvent ? {event: outEvent} : {}),
            };
            await this.post(payload);
            this.lastSentKey = key;
            this.retryEvent = undefined;
        } catch (err) {
            if (outEvent) this.retryEvent = outEvent;
            this.onError?.(err);
        } finally {
            this.reporting = false;
            const next = this.pendingFlush;
            this.pendingFlush = null;
            if (next && !this.stopped) {
                void this.flush(next.force, next.event);
            }
        }
    }

    private takeShapeStarts(): ShapeStart[] {
        const body = this.stage.body() as unknown as { takeShapeStarts?: () => ShapeStart[] };
        return typeof body.takeShapeStarts === "function" ? body.takeShapeStarts() : [];
    }

    private discardShapeStarts(): void {
        this.takeShapeStarts();
    }

    private async base(): Promise<string> {
        if (!this.basePromise) {
            this.basePromise = Promise.resolve(this.resolveBase()).then((raw) => String(raw || "").trim().replace(/\/+$/, ""));
        }
        const base = await this.basePromise;
        if (!base) this.basePromise = null;
        return base;
    }

    private async post(payload: BodyReportPayload): Promise<void> {
        const base = await this.base();
        if (!base) throw new Error("内核地址不可用");
        const doFetch = this.fetchImpl ?? fetch;
        const res = await doFetch(`${base}/body/report`, {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error(`身体上报失败：HTTP ${res.status}`);
    }
}

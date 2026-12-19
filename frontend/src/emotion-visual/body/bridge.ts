/**
 * 职责：Go↔TS 身体桥，上报舞台词汇/快照并执行内核身体命令。
 * 为什么是一个概念：词汇表、快照与命令都服务于同一条“内核 ↔ 身体状态”同步链路；
 * 命令校验与动作执行仍委托 BodyRuntime（优先级、fromSpirit、资产降级都在那里）。
 * 边界：词汇表只报此刻真正存在的资产；事件只报可读短句，供 prompt 的“刚刚/现在”两行使用。
 */

import type {Live2DStageHandle} from "../../live2d/types";
import type {ProfileName} from "../tether/dynamics/types";
import { isDynamicForm } from "./form-plan";
import { librarySpeechInfo, resolveLegacyFormAlias } from "./form-library";

export interface BodyCommand {
    kind: string;
    id: string;
    priority?: number;
    source?: string;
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
        return {kind: "spirit", id: g.id, label: g.label || g.id, ...(aliases ? {aliases} : {})};
    });
    const styles: BodyVocabEntry[] = catalog.spirits.map((g) => {
        const aliases = aliasesOf(g);
        return {kind: "style", id: g.id, label: g.label || g.id, ...(aliases ? {aliases} : {})};
    });
    const lowerSpirits: BodyVocabEntry[] = (catalog.lowerSpirits ?? []).map((g) => {
        const aliases = aliasesOf(g);
        return {kind: "lower", id: g.id, label: g.label || g.id, ...(aliases ? {aliases} : {})};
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
    const actions: BodyVocabEntry[] = body.libraryActionList().filter((a) => a.allowed).map((a) => ({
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

function spiritEvent(stage: Live2DStageHandle, spiritId: string): BodyEvent {
    const emotion = resolveEmotionSpirit(stage, spiritId);
    if (emotion) return {id: `spirit:${emotion.id}`, label: `换成${emotion.label}的神情`};
    const spirit = resolveSpirit(stage, spiritId);
    return {id: `spirit:${spiritId}`, label: spirit ? `摆出${spirit.label}的姿态` : "换了个姿态"};
}

function exprLabel(stage: Live2DStageHandle, id: string): string {
    return stage.expressions().find((e) => e.id === id)?.label || id;
}

/** 应用一条身体命令；只做本地执行，上报由调用方负责。 */
export function applyBodyCommand(stage: Live2DStageHandle, cmd: BodyCommand): ApplyBodyResult {
    const rawKind = String(cmd?.kind || "").toLowerCase().trim();
    // Deprecated alias: older kernels emitted <<body:god:...>>; accept inbound only.
    const kind = rawKind === "god" ? "spirit" : rawKind;
    const id = String(cmd?.id || "").trim();
    if (!kind || !id) return {ok: false};
    const priority = typeof cmd.priority === "number" && Number.isFinite(cmd.priority) ? cmd.priority : 0;
    const clear = id === "none" || id === "off" || id === "cancel";
    const body = stage.body();
    const reject = (code: string, reason: string): ApplyBodyResult => {
        body.recordReject(code, reason);
        return {ok: false, code, reason};
    };
    if (body.isTransitioning() && kind !== "spirit") {
        return reject("body_busy_transition", "换神过渡中，暂不接受其他身体命令");
    }

    switch (kind) {
        case "spirit": {
            const emotion = resolveEmotionSpirit(stage, id);
            if (emotion) {
                if (!body.requestEmotionSpirit(emotion.id, {priority})) {
                    return reject("emotion_switch_rejected", "当前无法切换到该情绪神");
                }
                body.clearReject();
                return {ok: true, event: spiritEvent(stage, emotion.id)};
            }
            const spirit = resolveSpirit(stage, id);
            if (!spirit) return reject("unknown_spirit", "没有这个神");
            if (!body.setSpirit(spirit.id, {priority})) {
                return reject("spirit_switch_rejected", "当前无法切换到该风格神");
            }
            body.clearReject();
            return {ok: true, event: spiritEvent(stage, body.snapshot().spirit)};
        }
        case "lower": {
            const lower = resolveLowerSpirit(stage, id);
            if (!lower) return {ok: false};
            if (!body.setLowerSpirit(lower.id, {priority})) return {ok: false};
            return {ok: true, event: spiritEvent(stage, body.snapshot().spirit)};
        }
        case "form": {
            if (clear) {
                const before = body.snapshot();
                if (!before.form) return {ok: true};
                if (!body.cancelForm()) return {ok: false};
                return {ok: true, event: spiritEvent(stage, body.snapshot().spirit)};
            }
            const legacy = resolveLegacyFormAlias(id);
            if (legacy?.kind === "action") {
                const action = body.libraryActionList().find((a) => a.id === legacy.targetId && a.allowed);
                if (!action) return reject("unknown_action", "当前神/档位没有这个动作");
                if (!body.enterLibraryAction(action.id, {priority})) {
                    return reject("action_rejected", "当前无法进入该动作");
                }
                body.clearReject();
                return {ok: true, event: {id: `action:${action.id}`, label: `做出${action.label}的动作`}};
            }
            if (legacy?.kind === "emotion") {
                const emotion = resolveEmotionSpirit(stage, legacy.targetId);
                if (!emotion) return reject("unknown_spirit", "没有这个神");
                if (!body.requestEmotionSpirit(emotion.id, {priority})) {
                    return reject("emotion_switch_rejected", "当前无法切换到该情绪神");
                }
                body.clearReject();
                return {ok: true, event: spiritEvent(stage, emotion.id)};
            }
            const form = resolveForm(stage, id);
            if (!form) return {ok: false};
            if (!body.enterForm(form.id, {priority})) return {ok: false};
            return {ok: true, event: {id: `form:${form.id}`, label: form.label || form.id}};
        }
        case "action": {
            if (clear) {
                const before = body.libraryForegroundSnapshot();
                if (!before) return {ok: true};
                if (!body.cancelLibraryForeground()) return {ok: false};
                return {ok: true, event: {id: "action:none", label: "收起了动作"}};
            }
            const action = body.libraryActionList().find((a) => a.id === id && a.allowed);
            if (!action) return reject("unknown_action", "当前神/档位没有这个动作");
            if (!body.enterLibraryAction(action.id, {priority})) {
                return reject("action_rejected", "当前无法进入该动作");
            }
            body.clearReject();
            return {ok: true, event: {id: `action:${action.id}`, label: `做出${action.label}的动作`}};
        }
        case "speech": {
            const on = id === "on" || id === "start" || id === "true";
            if (!on && id !== "off" && id !== "stop" && id !== "false" && !clear) {
                return reject("unknown_speech", "说话指令只接受 on/off");
            }
            if (!body.setSpeechActive(on)) return reject("speech_rejected", "当前无法开启说话叠加层");
            body.clearReject();
            return {
                ok: true,
                ...(on ? {event: {id: "speech:on", label: "开始说话"}} : {}),
            };
        }
        case "face": {
            if (clear) {
                const before = body.snapshot().face;
                if (!body.setFace(null)) return {ok: false};
                return {ok: true, ...(before ? {event: {id: "face:none", label: "收起了表情"}} : {})};
            }
            const face = resolveFace(stage, id);
            if (!face) return {ok: false};
            if (!body.setFace(face.id)) return {ok: false};
            return {ok: true, event: {id: `face:${face.id}`, label: face.label || face.id}};
        }
        case "expr": {
            if (clear) {
                const before = body.snapshot().expressionAsset;
                if (!body.setExpressionAsset(null, {priority})) return {ok: false};
                return {ok: true, ...(before ? {event: {id: "expr:none", label: "收起了表情"}} : {})};
            }
            if (!body.setExpressionAsset(id, {priority})) return {ok: false};
            return {ok: true, event: {id: `expr:${id}`, label: `做出${exprLabel(stage, id)}的表情`}};
        }
        case "motion": {
            if (!body.playMotionAsset(id, {priority})) return {ok: false};
            return {ok: true, event: {id: `motion:${id}`, label: "做了个动作"}};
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
}

function stateKey(s: BodySnapshotPayload): string {
    return JSON.stringify([
        s.spirit, s.style, s.emotionSpirit, s.lowerSpirits, s.form, s.face,
        s.expressionAsset, s.profile, s.takeover, s.scale, s.degradedAssets,
    ]);
}

/** 身体桥实例：启动后立即上报一次，之后轮询快照变化并 POST；命令应用后立刻附加事件上报。 */
export class BodyBridge {
    private readonly stage: Live2DStageHandle;
    private readonly resolveBase: () => Promise<string> | string;
    private readonly fetchImpl?: typeof fetch;
    private readonly pollMs: number;
    private readonly onError?: (err: unknown) => void;
    private timer: ReturnType<typeof setInterval> | null = null;
    private stopped = false;
    private suspended = false;
    private reporting = false;
    private pendingFlush: {force: boolean; event?: BodyEvent} | null = null;
    private basePromise: Promise<string> | null = null;
    private lastSentKey = "";
    private lastSentSnapshot: BodySnapshotPayload | null = null;

    constructor(options: BodyBridgeOptions) {
        this.stage = options.stage;
        this.resolveBase = options.baseURL;
        this.fetchImpl = options.fetchImpl;
        this.pollMs = options.pollMs ?? 1200;
        this.onError = options.onError;
    }

    start(): void {
        if (this.stopped || this.timer !== null) return;
        void this.flush(true);
        this.timer = setInterval(() => {
            void this.flush(false);
        }, this.pollMs);
    }

    stop(): void {
        this.stopped = true;
        if (this.timer !== null) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    /** 调试预览期间暂停上报与命令处理，关闭后强制同步一次。 */
    suspend(): void {
        this.suspended = true;
    }

    resume(): void {
        if (!this.suspended) return;
        this.suspended = false;
        void this.flush(true);
    }

    async handleCommand(cmd: BodyCommand): Promise<boolean> {
        if (this.stopped || this.suspended) return false;
        const result = applyBodyCommand(this.stage, cmd);
        if (result.ok) await this.flush(true, result.event);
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

    /** 立即上报（测试与启动时用）；force=false 时仅在快照变化时发送。 */
    async flush(force = true, event?: BodyEvent): Promise<void> {
        if (this.stopped || this.suspended) return;
        const snapshot = buildBodySnapshot(this.stage);
        const key = stateKey(snapshot);
        const prev = this.lastSentSnapshot;
        let outEvent = event;
        if (!outEvent && !force && key !== this.lastSentKey) outEvent = this.deriveEvent(prev, snapshot);
        if (!force && !outEvent && key === this.lastSentKey) return;
        if (this.reporting) {
            this.pendingFlush = {
                force: (this.pendingFlush?.force ?? false) || force,
                event: event ?? this.pendingFlush?.event,
            };
            return;
        }
        this.reporting = true;
        try {
            const payload: BodyReportPayload = {
                snapshot,
                vocabulary: buildBodyVocabulary(this.stage),
                ...(outEvent ? {event: outEvent} : {}),
            };
            await this.post(payload);
            this.lastSentKey = key;
            this.lastSentSnapshot = snapshot;
        } catch (err) {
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

    private deriveEvent(prev: BodySnapshotPayload | null, cur: BodySnapshotPayload): BodyEvent | undefined {
        if (!prev) return undefined;
        if (prev.spirit !== cur.spirit) return spiritEvent(this.stage, cur.spirit);
        if (prev.style !== cur.style || JSON.stringify(prev.lowerSpirits) !== JSON.stringify(cur.lowerSpirits)) {
            return spiritEvent(this.stage, cur.emotionSpirit ?? cur.spirit);
        }
        if (prev.form && !cur.form) return spiritEvent(this.stage, cur.spirit);
        if (prev.face !== cur.face) {
            if (!cur.face) return {id: "face:none", label: "收起了表情"};
            return {id: `face:${cur.face}`, label: resolveFace(this.stage, cur.face)?.label || cur.face};
        }
        if (prev.expressionAsset !== cur.expressionAsset) {
            if (!cur.expressionAsset) return {id: "expr:none", label: "收起了表情"};
            return {id: `expr:${cur.expressionAsset}`, label: `做出${exprLabel(this.stage, cur.expressionAsset)}的表情`};
        }
        if (prev.profile !== cur.profile) return {id: `profile:${cur.profile}`, label: "换了个状态"};
        return undefined;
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

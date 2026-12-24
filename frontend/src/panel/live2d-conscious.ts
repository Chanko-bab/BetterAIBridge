/**
 * 意识机前端执行/说话门控。
 *
 * - ConsciousSpeechGate：只负责“说话段条件”（等自发形结束/第1秒、>3秒、f 由后端抽），
 *   到点调用后端 ConsciousnessSpeechPoint；不做旧自动/主动的字位门控。
 * - createConsciousExecutor：处理后端 conscious/natural 组合指令，保持普通排队（不抢占），
 *   处理临时神 2–3 秒 / 神+形按形时长回正，以及自然行为只选形的执行。
 * 概念名：意识机、意识行为、无意识自然行为、神形、表情神、当前情绪神。
 */
import type {BodyBridge, BodyCommand} from "../emotion-visual/body/bridge";
import type {Live2DStageHandle} from "../live2d-stage";
import type {MouthCue} from "../live2d/mouth-timeline";
import {resolveNaturalSpirit, resolveStreamerSpirit} from "../emotion-visual/body/behavior";

export interface ConsciousSpeechClock {
    playing: boolean;
    cue: MouthCue | null;
    currentTimeMs: number;
}

export interface ConsciousSpeechGateDeps {
    getClock: () => ConsciousSpeechClock;
    /** 当前是否有前景动作形（自发/主动/自然/意识等）。 */
    isForeground: () => boolean;
    /** 到点才调用；windowMs 是距离“剩余 3 秒”还有多久。返回是否派发了指令及是否选了形。 */
    request: (windowMs: number) => Promise<{triggered: boolean; hasForm: boolean}>;
    tickMs?: number;
}

/**
 * 说话段门控：
 * - 有自发形时等它结束；没有就等到第 1 秒；
 * - 该段已过第 1 秒且剩余 >3 秒才请求一次；
 * - 抽不中/分支不做/超时：本段不再试，下一段继续；
 * - 选中神（仅神、无有形的形）：本段不再试；
 * - 选中形：等形播完后，若本段仍满足条件可再按同一规则试；
 * - 不采用 0–2 秒固定接续计时。
 */
export class ConsciousSpeechGate {
    private readonly deps: ConsciousSpeechGateDeps;
    private readonly tickMs: number;
    private timer: number | null = null;
    private lastKey = "";
    private attempted = false;
    private requestInFlight = false;
    private waitingForForm = false;
    private sawForm = false;
    private waitStartedAt = 0;
    private stopped = false;

    constructor(deps: ConsciousSpeechGateDeps) {
        this.deps = deps;
        this.tickMs = deps.tickMs ?? 50;
    }

    start(): void {
        if (this.stopped && this.timer !== null) return;
        this.stopped = false;
        if (this.timer !== null) return;
        this.timer = window.setInterval(() => void this.tick(), this.tickMs);
    }

    stop(): void {
        this.stopped = true;
        if (this.timer !== null) {
            window.clearInterval(this.timer);
            this.timer = null;
        }
        this.resetSegment();
    }

    private resetSegment(): void {
        this.lastKey = "";
        this.attempted = false;
        this.requestInFlight = false;
        this.waitingForForm = false;
        this.sawForm = false;
        this.waitStartedAt = 0;
    }

    private async tick(): Promise<void> {
        if (this.stopped || this.requestInFlight) return;
        const clock = this.deps.getClock();
        const cue = clock.playing ? clock.cue : null;
        if (!cue) {
            // End of audio / interruption: nothing stays pending in this gate.
            this.resetSegment();
            return;
        }
        const key = `${cue.id}:${cue.segmentIndex ?? 0}:${cue.segmentCount ?? 1}`;
        if (key !== this.lastKey) {
            this.resetSegment();
            this.lastKey = key;
        }
        const foreground = this.deps.isForeground();
        if (this.waitingForForm) {
            if (foreground) {
                this.sawForm = true;
                return;
            }
            if (this.sawForm) {
                // 形播完：同一段仍按原规则（过第1秒且剩余>3秒）可再试。
                this.waitingForForm = false;
                this.sawForm = false;
                this.attempted = false;
                return;
            }
            // 指令还在排队或被执行层拒绝；不要无限占住本段。
            if (Date.now() - this.waitStartedAt > 8000) {
                this.waitingForForm = false;
                return;
            }
            return;
        }
        if (this.attempted || foreground) return;
        const duration = Number(cue.durationMs || 0);
        const elapsed = Number(clock.currentTimeMs || 0);
        const remaining = duration - elapsed;
        if (elapsed < 1000 || remaining <= 3000) return;
        this.attempted = true;
        this.requestInFlight = true;
        try {
            const windowMs = Math.max(1, Math.floor(remaining - 3000));
            const result = await this.deps.request(windowMs);
            // 音频段/播放状态在等待期间变了：丢弃迟到结果对门控的影响。
            if (this.stopped || this.lastKey !== key) return;
            if (result?.triggered && result.hasForm) {
                this.waitingForForm = true;
                this.sawForm = false;
                this.waitStartedAt = Date.now();
            }
        } catch (err) {
            console.debug("[live2d][conscious-gate]", err);
        } finally {
            this.requestInFlight = false;
        }
    }
}

/** 当前情绪神（回正目标）；低态/无形时返回 null。 */
export function currentEmotionGod(stage: Live2DStageHandle): string | null {
    try {
        const snap = stage.body().snapshot() as unknown as {
            emotions?: Record<string, number> | null;
            logicalState?: string | null;
            profile?: string;
            brainChanges?: Record<string, number> | null;
        };
        const values = snap.emotions;
        const cur = snap.logicalState || "";
        if (!values || !cur || cur === "low" || cur === "none" || cur === "formless") return null;
        const sel = snap.profile === "streamer"
            ? resolveStreamerSpirit(values as never, snap.brainChanges ?? null, cur)
            : resolveNaturalSpirit(values as never, cur);
        return sel?.spiritId || null;
    } catch {
        return null;
    }
}

export interface ConsciousExecutorDeps {
    stage: Live2DStageHandle;
    bridge: BodyBridge;
}

/**
 * 执行后端 `kind=conscious` 的组合指令：
 * - source=natural：只播形，神完全不动；
 * - source=conscious：神/形/神形；单神保持 holdMs（默认 2–3 秒），
 *   神形保持到形结束；结束回正到当时的当前情绪神；
 * - 全部经 BodyBridge 普通队列，不启用 allowPreempt，不抢当前形。
 */
export function createConsciousExecutor(deps: ConsciousExecutorDeps): {handle: (cmd: BodyCommand) => Promise<void>; stop: () => void} {
    let godToken = 0;
    let stopped = false;
    let godTimer: number | null = null;
    let pollTimer: number | null = null;
    const clearTimers = (): void => {
        if (godTimer !== null) {
            window.clearTimeout(godTimer);
            godTimer = null;
        }
        if (pollTimer !== null) {
            window.clearInterval(pollTimer);
            pollTimer = null;
        }
    };
    const revert = (token: number): void => {
        if (stopped || token !== godToken) return;
        godToken += 1;
        const target = currentEmotionGod(deps.stage);
        if (!target) return;
        void deps.bridge.handleCommand({
            kind: "spirit", id: target, priority: 2, source: "conscious-revert",
        }).catch((err) => console.debug("[live2d][conscious-revert]", err));
    };
    const waitForFormThenRevert = (token: number, actionID: string): void => {
        const start = Date.now();
        let saw = false;
        if (pollTimer !== null) window.clearInterval(pollTimer);
        pollTimer = window.setInterval(() => {
            if (stopped || token !== godToken) {
                if (pollTimer !== null) window.clearInterval(pollTimer);
                pollTimer = null;
                return;
            }
            let templateId = "";
            try {
                const snap = deps.stage.body().snapshot() as unknown as {libraryForm?: {templateId?: string} | null};
                templateId = String(snap.libraryForm?.templateId || "");
            } catch {
                /* ignore */
            }
            if (templateId === actionID) saw = true;
            if (saw && templateId !== actionID) {
                if (pollTimer !== null) window.clearInterval(pollTimer);
                pollTimer = null;
                revert(token);
                return;
            }
            // 形没有出现/一直不结束：不要永久占住回正。
            if (Date.now() - start > 20000) {
                if (pollTimer !== null) window.clearInterval(pollTimer);
                pollTimer = null;
                revert(token);
            }
        }, 60);
    };

    const handleOne = async (cmd: BodyCommand): Promise<void> => {
        if (stopped) return;
        const source = cmd.source === "natural" ? "natural" : "conscious";
        const action = String(cmd.action || "");
        const spirit = String(cmd.spirit || "");
        if (source === "natural") {
            // 无意识自然行为：只选形；神由代码，绝不动神。
            if (action) {
                await deps.bridge.handleCommand({
                    kind: "action", id: action, priority: 2, source: "natural",
                });
            }
            return;
        }
        // conscious with no spirit = just an action form
        if (!spirit) {
            if (action) {
                await deps.bridge.handleCommand({
                    kind: "action", id: action, priority: 2, source: "conscious",
                });
            }
            return;
        }
        const token = ++godToken;
        clearTimers();
        const spiritKind = cmd.spiritKind === "lower" ? "lower" : "spirit";
        await deps.bridge.handleCommand({
            kind: spiritKind, id: spirit, priority: 2, source: "conscious",
        });
        if (stopped || token !== godToken) return;
        if (action) {
            await deps.bridge.handleCommand({
                kind: "action", id: action, priority: 2, source: "conscious",
            });
            if (stopped || token !== godToken) return;
            waitForFormThenRevert(token, action);
            return;
        }
        const hold = Number(cmd.holdMs || 0) > 0 ? Number(cmd.holdMs) : 2500;
        godTimer = window.setTimeout(() => {
            godTimer = null;
            revert(token);
        }, hold);
    };
    // 同一个动作模型分支可能连续派发“神+形”多条指令；按到达顺序串行执行，
    // 不能因为异步 await 让后到指令抢在神切换之前。
    let chain: Promise<void> = Promise.resolve();
    const handle = (cmd: BodyCommand): Promise<void> => {
        chain = chain.then(() => handleOne(cmd)).catch((err) => {
            console.debug("[live2d][conscious-executor]", err);
        });
        return chain;
    };

    const stop = (): void => {
        stopped = true;
        godToken += 1;
        clearTimers();
    };
    return {handle, stop};
}

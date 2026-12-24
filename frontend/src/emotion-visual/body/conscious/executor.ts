/**
 * #意识机 · #神形执行
 * 执行 conscious/natural 指令与回正；全部走普通队列，不抢占。
 */
import type {BodyBridge, BodyCommand} from "../runtime/bridge";
import type {Live2DStageHandle} from "../../../live2d-stage";
import {resolveNaturalSpirit, resolveStreamerSpirit} from "../forms/behavior";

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

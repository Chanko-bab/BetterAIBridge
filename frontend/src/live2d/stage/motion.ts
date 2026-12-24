// #舞台 · #舞台
/**
 * Live2D 动作：播放一次动作、报告是否在播、可中途停止。
 *
 * 只做"什么时候播、播多久"这一件事。表情由 `expression` 概念处理，外壳负责先放表情
 * 再调这里的 `play`。不 import 外壳，避免循环依赖。
 */

/** 播一个动作需要的字段（外壳的 Live2DAction 是它的超集）。 */
export interface MotionAction {
    group?: string;
    index?: number;
    ms?: number;
    /** 动作播完后保持停顿的毫秒数 */
    park?: number;
}

/** 模型上只有这两样是动作播放需要的；用结构类型避免把引擎类型带进来。 */
export interface MotionModel {
    motion(group: string, index: number, priority: number | undefined): Promise<boolean>;
    internalModel: unknown;
}

export interface MotionDeps {
    model: MotionModel;
    engine: {MotionPriority: {FORCE: number | undefined}};
}

export interface Motion {
    /** 有动作在播（含 park 等待） */
    isBusy(): boolean;
    /** 播一个 kind=motion 的动作；中途被 stop/新动作打断时返回 false */
    play(action: MotionAction, ms?: number): Promise<boolean>;
    stop(): void;
}

export interface MotionCapability {
    /** 资产引用格式：group:index */
    id: string;
    group: string;
    index: number;
    count: number;
}

/** 列出模型可用的动作（排除 Idle 组；stage 默认关着 Idle）。 */
export function motionCapabilities(model: MotionModel): MotionCapability[] {
    try {
        const internal = model.internalModel as {
            motionManager?: { motionGroups?: Record<string, unknown> };
        };
        const groups = internal?.motionManager?.motionGroups;
        if (!groups || typeof groups !== "object") return [];
        const out: MotionCapability[] = [];
        for (const group of Object.keys(groups).sort()) {
            if (!group || group.toLowerCase() === "idle") continue;
            const list = groups[group];
            if (!Array.isArray(list) || list.length === 0) continue;
            for (let index = 0; index < list.length; index += 1) {
                out.push({ id: `${group}:${index}`, group, index, count: list.length });
            }
        }
        return out;
    } catch {
        return [];
    }
}

export function parseMotionId(id: string): { group: string; index: number } | null {
    const trimmed = id.trim();
    if (!trimmed) return null;
    const colon = trimmed.lastIndexOf(":");
    if (colon < 0) return { group: trimmed, index: 0 };
    const group = trimmed.slice(0, colon);
    const raw = trimmed.slice(colon + 1);
    if (!group || !/^\d+$/.test(raw)) return null;
    return { group, index: Number(raw) };
}

export function createMotion(deps: MotionDeps): Motion {
    let seq = 0;
    let playing = 0;
    let wake: (() => void) | null = null;

    /** 可被 stop()/新动作唤醒的等待：停止后旧的 play 立即 resolve(false)，不拖到原时长结束。 */
    const wait = (ms: number): Promise<void> => new Promise((resolve) => {
        let done = false;
        const finish = (): void => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (wake === finish) wake = null;
            resolve();
        };
        const timer = setTimeout(finish, ms);
        wake = finish;
    });

    const durationOf = (group: string, index: number): number => {
        try {
            const internal = deps.model.internalModel as unknown as {
                motionManager: {motionGroups: Record<string, {getDuration(): number}[]>};
            };
            const seconds = internal.motionManager.motionGroups[group]?.[index]?.getDuration() ?? 0;
            return seconds > 0.2 ? Math.round(seconds * 1000) : 0;
        } catch {
            return 0;
        }
    };

    const stopAll = (): void => {
        try {
            const internal = deps.model.internalModel as unknown as {
                motionManager: {stopAllMotions(): void};
            };
            internal.motionManager.stopAllMotions();
        } catch {
            /* 引擎未就绪时忽略 */
        }
    };

    const stop = (): void => {
        seq += 1;
        stopAll();
        const current = wake;
        wake = null;
        current?.();
    };

    const play = async (action: MotionAction, ms?: number): Promise<boolean> => {
        stop();
        const mine = seq;
        const group = action.group || "";
        const index = action.index ?? 0;
        // 有些模型动作很短，引擎记录的时长不可用就用调用方的兜底
        const duration = durationOf(group, index) || Math.max(300, action.ms || ms || 2500);
        playing += 1;
        try {
            void deps.model.motion(group, index, deps.engine.MotionPriority.FORCE);
            await wait(duration);
            // 被 stop/新动作打断：立即返回（外部前景在 play 包装的 finally 里同步撤掉）。
            if (mine !== seq) return false;
            // 被新动作打断（seq 变了）就不要停别人的动作
            stopAll();
            if (action.park && action.park > 0) {
                await wait(action.park);
                if (mine !== seq) return false;
            }
            return true;
        } finally {
            playing = Math.max(0, playing - 1);
        }
    };

    return {
        isBusy: () => playing > 0,
        play,
        stop,
    };
}

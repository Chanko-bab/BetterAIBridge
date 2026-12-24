// #舞台 · #舞台
﻿/**
 * Live2D 会话：把第三方引擎调成"我们要的样子"，并提供安全的参数访问。
 *
 * 两个子概念在这里合成一个文件，因为它们被所有表现层（动作/表情/语音/微动/探测）共同依赖：
 *  - 引擎矫正：禁 idle 动作组、关呼吸、关引擎累加式 lip sync；
 *  - 参数访问：id → 下标、本帧参数掩码、真实存在性校验、嘴型接线。
 *
 * 这个文件**不**认识宿主尺寸、不驱动每帧、不碰 UI。
 */

export interface InternalModel {
    lipSync: boolean;
    getIdSafe(id: string): unknown;
    motionManager: { lipSyncIds: string[] };
    on(event: string, fn: () => void): void;
    off(event: string, fn: () => void): void;
    /** 推进一帧（dt 毫秒、now 毫秒）；探测时手动调用，配合 ticker 停摆 */
    update(dt: number, now: number): void;
    idManager: { getId(id: string): unknown };
    coreModel: {
        getParameterIndex(id: unknown): number;
        getParameterValueById(id: unknown): number;
        setParameterValueById(id: unknown, value: number, weight?: number): void;
        getParameterCount(): number;
        getParameterId(index: number): unknown;
        getParameterValueByIndex?(index: number): number;
        setParameterValueByIndex?(index: number, value: number): void;
    };
}

export interface MouthWiring {
    ids: string[];
    set: (value: number) => void;
    read: () => number;
}

/** Cubism 标准参数名字符串。不存 getIdSafe 的句柄对象：句柄 String() 出来全是同一串。 */
export interface ParamIds {
    angleX: string;
    angleY: string;
    angleZ: string;
    bodyZ: string;
    eyeX: string;
    eyeY: string;
    eyeL: string;
    eyeR: string;
}

/** CubismId 句柄转参数名：本引擎的 getName 在 CubismId 上（返回 csmString.s），不在 idManager 上 */
export function idHandleName(h: unknown): string {
    const handle = h as { getString?: () => unknown };
    const v = typeof handle?.getString === "function" ? handle.getString() : h;
    if (typeof v === "string") return v;
    const s = (v as { s?: unknown } | null)?.s;
    if (typeof s === "string") return s;
    return String(v);
}

export interface Session {
    internal: InternalModel;
    /** 嘴型接线；模型没有可写嘴型参数时为 null */
    mouth: MouthWiring | null;
    paramIds: ParamIds;
    /** 本帧已被动作/表情占用的参数下标；微动层看到就不再写 */
    paramMask: Set<number>;
    /** 引擎对不存在的 id 会返 0，必须回读 id 校验才算真的存在 */
    verifiedParamIndex: (id: string) => number;
}

export interface SessionModel {
    internalModel: unknown;
}

const PARAM_IDS: ParamIds = {
    angleX: "ParamAngleX",
    angleY: "ParamAngleY",
    angleZ: "ParamAngleZ",
    bodyZ: "ParamBodyAngleZ",
    eyeX: "ParamEyeBallX",
    eyeY: "ParamEyeBallY",
    eyeL: "ParamEyeLOpen",
    eyeR: "ParamEyeROpen",
};

/**
 * 引擎矫正 + 参数门禁。必须在 boot 之后、任何表现层之前调用一次。
 * `modelURL` 目前不参与会话（表情层自己拼 base），保留参数是为了将来复用到探针。
 */
export function openSession(model: SessionModel): Session {
    // 模型自带 Idle 动作组：部分模型（Hiyori Idle 9 条）在加载后、以及每次动作结束后都会
    // 被引擎自动续播，表现为「常态复播某个动作」，还会和提线抢手参数。默认整组禁掉——
    // 自动动作只是调试功能、不是常驻行为：仅当显式设置 localStorage bab.l2dAutoMotion=1 才放行
    const allowAutoMotion = (() => {
        try {
            return window.localStorage.getItem("bab.l2dAutoMotion") === "1";
        } catch {
            return false;
        }
    })();
    if (!allowAutoMotion) {
        try {
            type MotionManagerLike = {
                groups?: { idle?: string };
                startRandomMotion?: (group: string | undefined, priority?: number) => boolean;
                stopAllMotions?: () => void;
            };
            const mm = (model.internalModel as unknown as { motionManager?: MotionManagerLike }).motionManager;
            if (mm) {
                mm.groups = mm.groups ?? {};
                mm.groups.idle = undefined;
                const origStart = mm.startRandomMotion?.bind(mm);
                if (origStart) {
                    mm.startRandomMotion = (group, priority) =>
                        group === undefined || group === "Idle" ? false : origStart(group, priority);
                }
                mm.stopAllMotions?.();
            }
        } catch {
            // 拿不到内部结构就跳过，不影响正常使用
        }
    }

    // 引擎呼吸（CubismBreath）：每帧对 ParamAngleX/Y/Z、ParamBodyAngleX、ParamBreath 做加法，
    // 峰值 15°/8°/10°/4°/0.5°——直接开着就是持续的点摆身（实测静止 2.5s 变化 56%），
    // 所以默认关掉：参数本身不封死，提线（L4/L9 等）照常直接写这些 Param*，自编行为走提线
    try {
        const im = model.internalModel as unknown as {
            breath?: unknown;
            options?: { breathDepth?: number };
        };
        if (im.options) im.options.breathDepth = 0;
        im.breath = null;
    } catch {
        // 拿不到内部结构就跳过
    }

    const internal = model.internalModel as unknown as InternalModel;

    // 嘴型：引擎自带的 lip sync addParameterValueById（累加），实测一帧就顶到 1 并卡住，
    // 所以关掉它，改在 beforeModelUpdate 里「绝对赋值」。这个事件正好在 model.update() 之前，
    // 参数能参与本帧变形；随后 loadParameters() 会还原基准，不会跨帧累积
    const mouth = ((): MouthWiring | null => {
        if (!internal?.coreModel || !internal.motionManager) return null;
        const wanted = internal.motionManager.lipSyncIds?.length
            ? internal.motionManager.lipSyncIds
            : ["ParamMouthOpenY"];
        const ids = wanted.filter((id) => {
            try {
                return internal.coreModel.getParameterIndex(internal.getIdSafe(id)) >= 0;
            } catch {
                return false;
            }
        });
        if (!ids.length) return null;
        internal.motionManager.lipSyncIds = ids;
        // 关掉引擎的累加式嘴型，避免和下面的绝对赋值打架
        internal.lipSync = false;
        return {
            ids,
            set: (value: number) => {
                for (const id of ids) {
                    try {
                        internal.coreModel.setParameterValueById(internal.getIdSafe(id), value);
                    } catch {
                        // 单个参数失败不影响其它参数
                    }
                }
            },
            read: () => {
                try {
                    return internal.coreModel.getParameterValueById(internal.getIdSafe(ids[0]));
                } catch {
                    return 0;
                }
            },
        };
    })();

    const paramMask = new Set<number>();

    const verifiedParamIndex = (id: string): number => {
        try {
            const safe = internal.getIdSafe(id);
            const core = internal.coreModel as unknown as {
                getParameterIndex(id: unknown): number;
                getParameterId(index: number): unknown;
            };
            const idx = core.getParameterIndex(safe);
            if (idx < 0) return -1;
            return String(core.getParameterId(idx)) === String(safe) ? idx : -1;
        } catch {
            return -1;
        }
    };

    return {internal, mouth, paramIds: PARAM_IDS, paramMask, verifiedParamIndex};
}

// #舞台 · #舞台
/**
 * Live2D 契约：对外类型与舞台句柄形状。
 *
 * 这个文件**只**放类型：不 import 任何运行时模块（`tether/probe` 只取类型），
 * 因此它可以被表现层、空间层、探测层各自引用而不产生循环。
 * 行为实现见 `live2d/stage/boot.ts`（启动）、`live2d/stage/session.ts`（会话）、
 * 以及后续 `motion/expression/voice/micro/space/tether/probe/frame/stage`。
 */

import type { ParamInfo, Shot } from "../../emotion-visual/tether/probe/index";
import type { DofCalib } from "../../emotion-visual/tether/core/coordinateSystem";
import type { DynamicsDebug, ProfileName } from "../../emotion-visual/tether/dynamics/types";
import type { BodyRuntime } from "../../emotion-visual/body";
import type { MouthCue } from "../mouth/mouth-timeline";
import type { MouthDebug } from "../mouth/voice";

export type Live2DStageStatus = "loading" | "ready" | "error";

/** 一次可执行的动作：Go actions.json 描述，前端只负责播 */
export interface StageAction {
    id: string;
    kind: "motion" | "expression";
    group?: string;
    index?: number;
    name?: string;
    preset?: string;
    ms?: number;
    /** 模型自带动作结束后，Idle 前停留的毫秒数 */
    park?: number;
}

export type ExpressionBlend = "Add" | "Multiply" | "Overwrite";

export interface ExpressionParam {
    id: string;
    value: number;
    /** "Add" | "Multiply" | "Overwrite"；绑定层是字符串，这里放宽类型 */
    blend?: string;
}

export interface ViewSettings {
    scale: number;
    offsetX: number;
    offsetY: number;
    /** 微动：随机眨眼、视线、位置漂移（呼吸不做） */
    idleMotion: boolean;
}

export interface ExpressionSpec {
    id: string;
    label: string;
    file?: string;
    params?: ExpressionParam[] | null;
    weight?: number;
    /** 隐藏水印这类工具表情：不进语义栏，挂载时自动应用 */
    utility?: boolean;
    /** 来源级别：vts / cdi / exp / model3 / standard / builtin */
    level?: string;
    /** 来源证据（热键名、文件名或参数名） */
    evidence?: string;
    /** 来源（Go 侧：builtin/standard/exp/model3…） */
    source?: string;
}

export interface DetailSwitchOption {
    id: string;
    label: string;
    params: Record<string, number>;
}

export interface DetailSwitchSpec {
    id: string;
    label: string;
    group: string;
    kind: "toggle" | "choice" | string;
    source?: string;
    options: DetailSwitchOption[];
    defaultState: string;
}

export type DetailState = Record<string, string>;

export interface Live2DStageOptions {
    host: HTMLElement;
    modelURL: string;
    /** 智能体 slug：能力表缓存的读写键（可选，缺省则不读写缓存） */
    slug?: string;
    expressions?: ExpressionSpec[];
    onStatus?: (status: Live2DStageStatus, detail?: string) => void;
}

export interface Live2DStageHandle {
    readonly canvas: HTMLCanvasElement;
    readonly isReady: boolean;
    attach(host: HTMLElement): void;
    detach(): void;
    resize(): void;
    setPaused(paused: boolean): void;
    /**
     * 把正在播放的语音 analyser 交给模型：引擎自己每帧读音量写嘴型参数
     * playing=false 时闭嘴（引擎下一帧把值写 0）。
     * 可选 cue 为文本口型时间轴；缺省或无 analyser 时由嘴型层走原波形回退或保持闭合。
     */
    setVoiceAnalyser(analyser: AnalyserNode | null, playing: boolean, cue?: MouthCue | null): void;
    applyView(view: ViewSettings): void;
    /**
     * 独立立绘窗镜像（O-09）：每帧 update 之后把「最终参数快照」交给 sink（null 取消）。
     * 只是把唯一运行时的一帧结果广播出去，不改变本舞台的模拟/渲染。
     */
    setDisplayFrameSink(sink: ((params: number[]) => void) | null): void;
    /** 当前显示设置（大小/左右/上下/微动）；镜像端据此排布，不参与模拟。 */
    currentView(): ViewSettings;
    /** 捕线造成的整身显示位移，按绘制高度归一化；不是 coreModel 参数，须随帧额外镜像。 */
    displayOffset(): {x: number; y: number};
    /**
     * 独立窗开着但主窗口被隐藏/最小化/被完全遮挡、rAF 停摆时的兜底推进：
     * 若真实帧已停超过阈值，就用同一个 internal.update 手动推进这一帧（唯一运行时不变，
     * 不新建任何东西）；真实帧正常时它是空操作。由 live2d.ts 的镜像定时器调用。
     */
    pumpMirrorWhileStalled(): void;
    /** 播一个动作，播完（或 stopAction 打断）后 resolve */
    playAction(action: StageAction, ms?: number): Promise<boolean>;
    /** 打断正在播的动作与程序化轨迹 */
    stopAction(): void;
    /** 切换表情（互斥、带缓动）。weight=0 等同于清除 */
    setExpression(id: string, weight?: number, ms?: number): void;
    /** 当前生效的表情 id，没有则为空串 */
    readonly activeExpression: string;
    /** 模型可用的表情清单（不含 utility） */
    expressions(): ExpressionSpec[];
    debugExpr(): { id: string; target: number; current: number; ops: number; loading: boolean }[];
    /** 当前嘴型参数值，0 表示闭合，给验收脚本用 */
    debugMouth(): number;
    /** 细节开关：换模型/重进页时传入目录与状态；状态变化只换值，不重建层。 */
    setDetailSwitches(switches: DetailSwitchSpec[], state?: DetailState): void;
    setDetailState(state: DetailState): void;
    /** 调试/验收：当前细节层有效状态、每项最终写入参数与冲突。 */
    debugDetails(): {
        state: DetailState;
        active: Array<{id: string; option: string; label: string; params: Record<string, number>; conflicts: string[]}>;
        conflicts: Record<string, string[]>;
    };
    /** 切动态档位（realistic / anime / streamer） */
    setDynamicsProfile(profile: ProfileName): void;
    /** 锁/放自主残差权威（DOF 键 → 0..1），用于验收和上层锁定 */
    setDynamicsAuthority(authority: Record<string, number>): void;
    /** 动态拟真调试快照（归一化 DOF 空间） */
    debugDynamics(): DynamicsDebug | null;
    /** 阶段 1 身体层：setSpirit/enterForm/setFace/setIntensity/snapshot/debugState */
    body(): BodyRuntime;
    debugMouthRaw(): MouthDebug;
    debugParams(): string[];
    /** 读任一参数当前值，排查表情用 */
    debugParam(id: string): number;
    /** 调试用：直接写一个参数并回读（验证写入通道） */
    debugWriteParam(id: string, value: number): number;
    /** 模型能力探测：哪些参数真实存在、有哪些表情 */
    capabilities(): {
        params: Record<string, boolean>;
        expressions: Array<{ id: string; level: string; source: string; utility?: boolean }>;
        motions: Array<{ id: string; group: string; index: number; count: number }>;
    };
    /** 动态拟真状态，给验收用（gazeX/gazeY 取自动态层驱动采样） */
    debugIdle(): { blinks: number; busy: boolean; gazeX: number; gazeY: number; driftX: number; posX: number; posY: number; baseX: number; baseY: number; dynamics: DynamicsDebug | null };
    /** 头捕：视线目标（像素，舞台坐标系），inputMap 映射到捕线。weight 暂忽略 */
    setHeadCapture(x: number, y: number, weight?: number): void;
    /** 旧名，等价于 setHeadCapture */
    setLookTarget(x: number, y: number, weight?: number): void;
    /** 眼线：注视点（像素，舞台坐标系），经 inputMap 映射到眼线。ms 暂忽略 */
    setGaze(x: number, y: number, ms?: number): void;
    /** 提线层（眉线/笑眼嘴角线等）直写：不走屏幕手势，只写几何值 */
    setTetherDof(lineId: string, dofKey: string, value: number): void;
    /** 几何拖动回调：画布上拖了某行，把新值回传给 UI */
    onTetherDof(cb: (lineId: string, dofKey: string, value: number) => void): void;
    /** 调试/验收：当前几何值快照（"LineId.dofKey" → 值） */
    debugTetherState(): Record<string, number>;
    /** 参数调试改成 Popover：由调用方给容器，自己不再挂到画布上 */
    mountDebugOverlay(host: HTMLElement): void;
    setDebugVisible(visible: boolean): void;
    /** 调试抽屉的「皮套动作」预览：解除暂停与手动接管。 */
    setBodyPreview(enabled: boolean): void;
    /** 只读的尺寸指标（调试用）：模型与画布的宽高、缩放、基准点 */
    metrics(): Record<string, number>;
    /**
     * 提线探测的渲染侧能力（预提取 / 深提取用）
     * 只给事实：参数定义点、渲染一帧、活动区；判定与建表在 tether/probe/index.ts
     */
    probe: {
      /** 接管一帧：停 ticker、挂 beforeModelUpdate 末尾，保证探测写值不被微动覆写 */
      begin(): void;
      /** 还原（清写值、摘监听、恢复 ticker） */
      end(): void;
      /** 参数 min/max/default 直读核心层；不存在返 null */
      info(id: string): ParamInfo | null;
      /** 模型全部参数 id */
      ids(): string[];
      /** 渲染一帧（只写给定参数，其余复位到定义点）并返回像素 */
      shot(writes: Record<string, number>): Shot;
      /** 头捕活动区（像素） */
      headRegion(): { x: number; y: number; w: number; h: number };
      /** 深提取分析区：头 bbox（shot 坐标，给 probe.ts 的 signalOf 用） */
      headBand(): { x0: number; y0: number; x1: number; y1: number };
    };
    /**
     * 对接：热替换标定表（lineId.dofKey → {e,f,g,pol}）
     * 传空对象 = 退回旧增益/偏移模式；注入后 tick 走分段仿射
     */
    setCalib(calib: Record<string, DofCalib>): void;
    /** 当前是否已对接标定表 */
    readonly calibrated: boolean;
    dispose(): void;
}

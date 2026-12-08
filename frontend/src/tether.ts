/**
 * 提线（Tether）：用参数自己驱动「头动 + 视线」。
 *
 * 层级（16 姿态 = 头线 4 档 × 眼线 4 档）：
 *   头捕 HeadCapture —— 头的位置（基准角 + 位移），低频、150 ms 时间常数；
 *   头线 HeadLine    —— 头的角度（角度轨道，offset / absolute），排队播放；
 *   眼线 EyeLine     —— 眼的朝向（saccade 跳变），头线的子级；只显式驱动，无随机游走。
 * 头捕与头线平级，都在活动区（红框）下移动；眼线在头线的坐标下移动。
 *
 * 本文件只做纯计算与参数写入，不认识 PIXI、不认识 DOM，方便单测。
 */
import { headState } from "./tether-presets";
import { LINE_REGISTRY, resolveParam, type LineId, type ResolvedLine } from "./lines";
import { DEFAULT_COUPLING, DEFAULT_LIMITS, type Coupling, type Limits, type ParamTable } from "./capability";

export type TetherLevel = "full" | "noRoll" | "eyesOnly" | "offsetOnly";

export interface TetherCaps {
    angleX: boolean;
    angleY: boolean;
    angleZ: boolean;
    eyeBallX: boolean;
    eyeBallY: boolean;
    /** 有头部位移参数时为 true（PositionX / ParamPositionX1 …）。 */
    posX: boolean;
    posY: boolean;
    /** 有「躯干俯仰」参数 ParamBodyAngleY（胸腔 Y 轴，带动整个上半身）时为 true。 */
    bodyPitch: boolean;
    /** position：写位置参数；lean：倾身近似；offset：整体位移兜底。 */
    mode: "position" | "lean" | "offset";
    level: TetherLevel;
}

export interface TetherRect {
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface TetherKey {
    /** 毫秒，相对这条头线的起点。 */
    t: number;
    /** 角度（度）。 */
    v: number;
}

export interface PoseSpec {
    id: string;
    label: string;
    yaw: number;
    pitch: number;
    roll?: number;
    eyeX: number;
    eyeY: number;
    ms?: number;
}

export interface PoseState {
    id: string;
    active: boolean;
}

export interface HeadLine {
    /** 调试用名字，可空。 */
    id?: string;
    axis: "yaw" | "pitch" | "roll";
    /** offset：叠加在头捕基准上；absolute：直接指定角度，暂时压过基准。 */
    mode: "offset" | "absolute";
    keys: TetherKey[];
    /** 可选第二轴（对角/路径行为）：与 keys 共享同一时间轴，仅 offset 模式生效。 */
    axis2?: "yaw" | "pitch" | "roll";
    keys2?: TetherKey[];
    ease?: "linear" | "outCubic" | "inOutCubic";
}

export interface TetherDebug {
    enabled: boolean;
    paused: boolean;
    level: TetherLevel;
    target: { x: number; y: number; weight: number };
    base: { yaw: number; pitch: number; roll: number };
    line: { yaw: number; pitch: number; roll: number };
    /** 手动角度（拖蓝框「头线」写入的那份）。 */
    manual: { yaw: number; pitch: number; roll: number };
    /** 当前头线状态（九参考点里最近的一个：C/N/NE/E/SE/S/SW/W/NW）。 */
    headState: string;
    /** 16 姿态当前角度（setPose 缓动后的值）。 */
    pose: { yaw: number; pitch: number; roll: number };
    /** 手动视线（灰点），蓝框坐标 -1..1（蓝框中心 = 正前方锚点；正=右/上）。 */
    gaze: { x: number; y: number };
    out: { yaw: number; pitch: number; roll: number; eyeX: number; eyeY: number };
    /** 头捕写出的位置（-1..1，仅 mode=position 时有意义）。 */
    pos: { x: number; y: number };
    /** 头捕 θ 滚转（度，平滑后）。 */
    theta: number;
    /** 头捕 d 前倾（度，平滑后）。 */
    depth: number;
    /** 绿圈半径 r(d)（像素）。 */
    headRadius: number;
    /** 头捕活动区（舞台像素，左上角为 0,0；x/y 是中心点）。 */
    region: TetherRect;
    /** 当前可执行的角度天花板（头捕靠近边缘时会收窄），调试叠层用它画黄框。 */
    ceilYaw: number;
    ceilPitch: number;
    mode: TetherCaps["mode"];
    headLine: { id: string; elapsed: number; duration: number } | null;
    queued: number;
    /** 每帧解析后的提线值（L0..L11 中当前参与的子集），调试层同源读取。 */
    lines: ResolvedLine[];
    /** HUD 是否可见（调试层单独折叠；Ctrl+Shift+T 管总开关）。 */
    hud: boolean;
}

/** 提线需要宿主提供的最小能力。 */
export interface TetherHost {
    width(): number;
    height(): number;
    hasParam(id: string): boolean;
    writeParam(id: string, value: number): void;
    /** 可选：读参数当前值（引擎独占线的「基线 + 偏移」用，呼吸/眨眼）。 */
    readParam?(id: string): number | null;
    /** 可选：用整体位移实现头捕（模型没有可用的 Position 参数时）。 */
    setOffset?(x: number, y: number): void;
}

export const TETHER_PARAMS = {
    angleX: "ParamAngleX",
    angleY: "ParamAngleY",
    angleZ: "ParamAngleZ",
    eyeBallX: "ParamEyeBallX",
    eyeBallY: "ParamEyeBallY",
    /** 躯干俯仰（胸腔 Y 轴）：前倾/后仰要带动整个上半身（含头），LeanInput 只驱动布料物理，不能用。 */
    bodyPitch: "ParamBodyAngleY",
} as const;

/** 头部位移参数的候选名，按优先级（大肥鱼 PositionX，小幽灵 ParamPositionX1）。 */
export const TETHER_POSITION = {
    x: ["PositionX", "ParamPositionX1", "ParamPositionX"],
    y: ["PositionY", "ParamPositionY1", "ParamPositionY"],
} as const;

/** 位移参数一般是 -1..1，写 0.85 就够到边，留一点余量防穿模。 */
const POSITION_GAIN = 0.85;

/** 时序/动画常量（非治理；治理数值全部来自 ParamTable.limits/coupling，见 capability.ts DEFAULT_LIMITS）。 */
export const TETHER_LIMITS = {
    /** 头捕位置跟手的时间常数（越小越快）；拖动时另走 captureImmediate。 */
    capturePosTau: 0.03,
    /** 头捕角度（倾身/滚转）的时间常数，略慢于位置，避免头抖。 */
    captureAngleTau: 0.05,
    saccadeMs: 80,
    absoluteBlendMs: 90,
    /** 两条头线之间的最小间隔，避免连点叠成一段抖动。 */
    lineGapMs: 80,
    /** 排队上限，超出丢弃最旧的一条。 */
    lineQueueMax: 3,
    /** 绝对头线结束后的淡回时长。 */
    releaseMs: 300,
} as const;

/** 头捕修饰：θ 每档 8°（-2..+2 → -16..+16）。 */
export const THETA_DEG_PER_TIER = 8;
/** 头捕修饰：d 每档 4°（-2..+2 → -8..+8，试标）。 */
export const DEPTH_DEG_PER_TIER = 4;
/** 绿圈系数：r(d) = r0 * (1 - DEPTH_RADIUS_K * d角度)；d 正（前倾）→ 圈收缩。 */
export const DEPTH_RADIUS_K = 0.025;
/** d 满档（±2 档 = ±8°）对应的躯干俯仰满幅（ParamBodyAngleY 范围 ±30）。 */
export const DEPTH_PITCH_FULL = 30;
/** 俯仰方向：实测 ParamBodyAngleY = -30 为前倾（头/上半身压低前探），前倾=负值。 */
export const LEAN_SIGN = -1;
/** θ/d 档位平滑时间常数（秒）。 */
export const THETA_DEPTH_TAU = 0.06;

/** 把档位夹到 -2..+2，允许 0.5 步进（点击柄）。 */
const tierIndex = (tier: number): number => clamp(Math.round(Number.isFinite(tier) ? tier * 2 : 0) / 2, -2, 2);

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const applyEase = (name: HeadLine["ease"], t: number): number => {
    if (name === "outCubic") return easeOutCubic(t);
    if (name === "inOutCubic") return easeInOutCubic(t);
    return t;
};

/** 指数平滑系数：dt 秒、时间常数 tau 秒。 */
export const lerpExp = (current: number, target: number, dt: number, tau: number): number => {
    if (dt <= 0) return current;
    const k = 1 - Math.exp(-dt / Math.max(0.001, tau));
    return current + (target - current) * k;
};

const nowMs = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

export class Tether {
    private readonly host: TetherHost;

    private enabled = true;
    private paused = false;

    private caps: TetherCaps;
    private region: TetherRect;

    private target = { x: 0, y: 0, weight: 0 };
    private base = { yaw: 0, pitch: 0, roll: 0 };

    private line = { yaw: 0, pitch: 0, roll: 0 };
    private active: HeadLine | null = null;
    private activeStart = 0;
    private activeDuration = 0;
    private activeCurrent = 0;
    private queue: HeadLine[] = [];
    /** 下一条头线最早开始的时刻。 */
    private nextLineAt = 0;
    /** 绝对头线结束后的淡回状态。 */
    private release: { axis: "yaw" | "pitch" | "roll"; value: number; start: number } | null = null;

    /** 头线（蓝框）直接给的角度，保持到被清除。 */
    private manual = { yaw: 0, pitch: 0, roll: 0 };
    /** 执行动作前的回正：manual 朝目标缓动，manualMs 为过渡时长。 */
    private manualTarget = { yaw: 0, pitch: 0, roll: 0 };
    private manualMs = 0;
    /** 底色姿态：动作与手动之下的一层，可保持。 */
    private pose = { yaw: 0, pitch: 0, roll: 0 };
    private poseTarget = { yaw: 0, pitch: 0, roll: 0, eyeX: 0, eyeY: 0, ms: 260 };
    /** 姿态线性过渡：起点、起始时刻、时长（ms）；到位后 t 恒为 1。 */
    private poseFrom = { yaw: 0, pitch: 0, roll: 0 };
    private poseT0 = 0;
    private poseDurMs = 0;
    private poseId = "";
    /** 头捕立即生效（拖动/校准用）；false 时按 capturePosTau / captureAngleTau 平滑。 */
    private captureImmediate = false;
    /** HUD 面板显隐（调试层单独折叠，Ctrl+Shift+T 管总开关）。 */
    private hudOn = true;
    /** 头捕跟随度 0.2..1：动作越强，头越少跟着走。 */
    private captureGain = 1;
    /** 头捕算出的位置，-1..1。 */
    private basePos = { x: 0, y: 0 };

    /** 眼线（灰点）= 眼睛在眼眶里的偏移 e，蓝框坐标 -1..1；0=眼睛正中=视线对正前方。
     *  单一真源：姿态设置它、拖动改写它、回正清零它；头线移动不改变它。 */
    private eye = { x: 0, y: 0 };
    private eyeTarget = { x: 0, y: 0 };
    /** 眼线线性过渡起点/起始时刻/时长（与姿态同步）。 */
    private eyeFrom = { x: 0, y: 0 };
    private eyeT0 = 0;
    private eyeDurMs = 0;

    /** 头捕 θ 滚转档位（-2..+2 整数）与平滑值（度，写 ParamAngleZ）。 */
    private thetaTier = 0;
    private theta = 0;
    /** 头捕 d 前倾档位（-2..+2 整数）与平滑值（度，写 ParamBodyAngleY，正值=后仰）。 */
    private depthTier = 0;
    private depth = 0;

    /** L0 身线手动通道（度，±10）：x=左右倒，z=扭转；y 由 d 档位（depth）驱动，不另设。 */
    private body = { x: 0, z: 0 };
    /** L1 肩线手动通道（-1..1，正=耸肩）。 */
    private shoulder = 0;
    private arm = { la: 0, ra: 0, lb: 0, rb: 0, hl: 0, hr: 0 };
    /** L9 呼吸偏移（±0.2）：引擎独占参数只做「基线 + 偏移」。 */
    private breathOffset = 0;
    /** L10 眨眼偏移（±0.2，负=眯）：双眼联动。 */
    private eyeOpenOffset = 0;

    /** 每个参数上一次写入值（跳过「一直是 0」的写入，避免压掉引擎 Idle 的自主摆动）。 */
    private lastWritten = new Map<string, number>();

    /** 引擎独占线（呼吸/眨眼）的偏移状态：冻结基线 + 当前已写偏移。 */
    private offsetBase = new Map<string, number>();
    private offsetWritten = new Map<string, number>();

    /** 能力自检结果（探测抓到的确切参数表）；null = 未探测，按注册表静态绑定。 */
    private capability: ParamTable | null = null;

    /** 治理层限位 + 耦合边（B4：全部来自 ParamTable.limits/coupling，治理零硬编码数字）。 */
    private limits: Limits = DEFAULT_LIMITS;
    private coupling: Coupling[] = DEFAULT_COUPLING;

    private lastTick = 0;
    private dropDuringLine = false;
    private lineCooldownUntil = 0;
    private absFrom = 0;
    /** 测试用：把时钟钉在某个值上。 */
    private forcedNow: number | null = null;
    private clock(): number {
        return this.forcedNow ?? nowMs();
    }

    constructor(host: TetherHost, caps?: TetherCaps) {
        this.host = host;
        this.caps = caps ?? this.probe();
        this.region = this.defaultRegion();
        this.lastTick = this.clock();
    }

    // ---------- 探测 ----------

    probe(): TetherCaps {
        const angleX = this.host.hasParam(TETHER_PARAMS.angleX);
        const angleY = this.host.hasParam(TETHER_PARAMS.angleY);
        const angleZ = this.host.hasParam(TETHER_PARAMS.angleZ);
        const eyeBallX = this.host.hasParam(TETHER_PARAMS.eyeBallX);
        const eyeBallY = this.host.hasParam(TETHER_PARAMS.eyeBallY);

        const posX = TETHER_POSITION.x.some((id) => this.host.hasParam(id));
        const posY = TETHER_POSITION.y.some((id) => this.host.hasParam(id));
        const bodyPitch = this.host.hasParam(TETHER_PARAMS.bodyPitch);

        let level: TetherLevel;
        if (angleX && angleY && angleZ) level = "full";
        else if (angleX && angleY) level = "noRoll";
        else if (eyeBallX || eyeBallY) level = "eyesOnly";
        else level = "offsetOnly";

        const mode = posX || posY ? "position" : angleX || angleY ? "lean" : "offset";
        return { angleX, angleY, angleZ, eyeBallX, eyeBallY, posX, posY, bodyPitch, mode, level };
    }

    capabilities(): TetherCaps {
        return { ...this.caps };
    }

    /**
     * 应用能力表（效果探测结果）。null = 清空，回到注册表静态绑定。
     * 表里 available:false 的线在 apply 里被彻底切断（不写任何参数）。
     */
    setCapability(table: ParamTable | null): void {
        this.capability = table;
        this.limits = table?.limits ?? DEFAULT_LIMITS;
        this.coupling = table?.coupling ?? DEFAULT_COUPLING;
        // 绑定可能整体换名：清掉写入记忆，避免旧参数上的残留值/基线串到新绑定。
        this.lastWritten.clear();
        this.offsetWritten.clear();
        this.offsetBase.clear();
    }

    /** 当前能力表（调试/展示用）。 */
    capabilityTable(): ParamTable | null {
        return this.capability;
    }

    // ---------- 控制 ----------

    setEnabled(on: boolean): void {
        this.enabled = on;
        if (!on) this.line = { yaw: 0, pitch: 0, roll: 0 };
    }

    isEnabled(): boolean {
        return this.enabled;
    }

    /** 模型动作播放期间整体冻结，结束后再淡入。 */
    /** 硬复位内部平滑状态（首帧 NaN、窗口重载后调用）。 */
    resetSmoothing(): void {
        this.basePos.x = 0;
        this.basePos.y = 0;
        this.base.yaw = 0;
        this.base.pitch = 0;
        this.base.roll = 0;
        this.manual.yaw = 0;
        this.manual.pitch = 0;
        this.manual.roll = 0;
        this.manualTarget = { yaw: 0, pitch: 0, roll: 0 };
        this.manualMs = 0;
        this.line.yaw = 0;
        this.line.pitch = 0;
        this.line.roll = 0;
        this.theta = 0;
        this.depth = 0;
        this.body.x = 0;
        this.body.z = 0;
        this.shoulder = 0;
        this.arm = { la: 0, ra: 0, lb: 0, rb: 0, hl: 0, hr: 0 };
        this.breathOffset = 0;
        this.eyeOpenOffset = 0;
        this.lastWritten.clear();
        this.offsetBase.clear();
        this.offsetWritten.clear();
    }

    setCaptureImmediate(on: boolean): void {
        this.captureImmediate = on;
    }

    /** 调试层 HUD 面板显隐（独立于 Ctrl+Shift+T 总开关）。 */
    setHudVisible(on: boolean): void {
        this.hudOn = on;
    }

    /** 头捕跟随度：动作越强，头越少跟着身体走。 */
    setCaptureGain(gain: number): void {
        const g = Number.isFinite(gain) ? gain : 1;
        this.captureGain = Math.max(0.2, Math.min(1, g));
    }

    /** 头捕 θ：滚转档位（-2..+2，5 档），唯一 roll 来源。 */
    setThetaTier(tier: number): void {
        this.thetaTier = tierIndex(tier);
    }

    thetaTierValue(): number {
        return this.thetaTier;
    }

    /** 头捕 d：前倾档位（-2..+2，5 档），写 ParamBodyAngleY 并改变绿圈半径。 */
    setDepthTier(tier: number): void {
        this.depthTier = tierIndex(tier);
    }

    depthTierValue(): number {
        return this.depthTier;
    }

    /** L0 身线手动：x=左右倒、z=扭转（度，±10）；y（前倾）由 d 档位驱动。 */
    setBody(p: { x?: number; z?: number }): void {
        if (Number.isFinite(p.x)) this.body.x = clamp(p.x as number, -10, 10);
        if (Number.isFinite(p.z)) this.body.z = clamp(p.z as number, -10, 10);
    }

    bodyValue(): { x: number; y: number; z: number } {
        return { x: this.body.x, y: this.depth, z: this.body.z };
    }

    /** L1 肩线手动：−1..+1，正=耸肩（模型无 ParamShoulderY 时静默跳过）。 */
    setShoulder(v: number): void {
        if (Number.isFinite(v)) this.shoulder = clamp(v, -1, 1);
    }

    shoulderValue(): number {
        return this.shoulder;
    }

    /** L2 臂线手动：la/ra=上臂前后摆，lb/rb=前臂抬起，hl/hr=手腕；各 ±1，缺参数由别名兜底。 */
    setArm(p: { la?: number; ra?: number; lb?: number; rb?: number; hl?: number; hr?: number }): void {
        const put = (k: "la" | "ra" | "lb" | "rb" | "hl" | "hr") => {
            const v = p[k];
            if (Number.isFinite(v)) this.arm[k] = clamp(v as number, -1, 1);
        };
        put("la");
        put("ra");
        put("lb");
        put("rb");
        put("hl");
        put("hr");
    }

    armValue(): { la: number; ra: number; lb: number; rb: number; hl: number; hr: number } {
        return { ...this.arm };
    }

    /** L9 呼吸偏移（±0.2）：只偏移引擎基线，不覆盖 Idle。 */
    setBreathOffset(v: number): void {
        if (Number.isFinite(v)) this.breathOffset = clamp(v, -0.2, 0.2);
    }

    breathOffsetValue(): number {
        return this.breathOffset;
    }

    /** L10 眨眼偏移（±0.2，负=眯）：双眼联动。 */
    setEyeOpenOffset(v: number): void {
        if (Number.isFinite(v)) this.eyeOpenOffset = clamp(v, -0.2, 0.2);
    }

    eyeOpenOffsetValue(): number {
        return this.eyeOpenOffset;
    }

    /** 绿圈半径 r(d)：基准 region.h/4，前倾（d>0）头肩缩短 → 圈变小（系数 0.80~1.20）。 */
    greenRadius(): number {
        return Math.max(12, (this.region.h / 4) * (1 - DEPTH_RADIUS_K * this.depth));
    }

    setPaused(paused: boolean): void {
        this.paused = paused;
    }

    setRegion(rect: TetherRect): void {
        if (rect.w > 0 && rect.h > 0) {
            this.region = rect;
            // 头捕点没有输入时停在区域中心：叠层的静止位就是它。
            if (this.target.weight <= 0.001) this.target = { x: rect.x, y: rect.y, weight: 0 };
        }
    }

    /** 当前活动区（舞台像素），叠层与位移幅度都按它换算。 */
    getRegion(): TetherRect {
        return { ...this.region };
    }

    /** 舞台坐标；weight 0 表示「不看」（回正前方）。 */
    /** 兼容旧名：等价于 setHeadCapture。 */
    setLookTarget(x: number, y: number, weight = 1): void {
        this.setHeadCapture(x, y, weight);
    }

    /** 头捕：独立通道，只驱动头部基准角。 */
    setHeadCapture(x: number, y: number, weight = 1): void {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        this.target = { x, y, weight: clamp(weight, 0, 1) };
    }

    /** 底色姿态：写一层可保持的偏移，动作叠加在它上面。 */
    setPose(spec: PoseSpec, opts?: { ms?: number }): void {
        const ms = Math.max(1, opts?.ms ?? spec.ms ?? 260);
        const now = this.clock();
        // 线性过渡：起点取当前值，目标取姿态值，ms 内匀速到位（不传送）。
        this.poseFrom = { ...this.pose };
        this.poseT0 = now;
        this.poseDurMs = ms;
        this.poseTarget = {
            yaw: spec.yaw,
            pitch: spec.pitch,
            roll: spec.roll ?? 0,
            eyeX: spec.eyeX,
            eyeY: spec.eyeY,
            ms,
        };
        this.poseId = spec.id;
        // 姿态 = 绝对头线状态：拖拽残留（manual）随姿态过渡线性回流到 0，而不是瞬清。
        // 头捕不属于头线：θ/d 提线一律不动（头捕与头线平级）。
        this.manualTarget = { yaw: 0, pitch: 0, roll: 0 };
        this.manualMs = ms;
        // 眼线也是姿态的一部分：同样线性过渡到姿态眼态。
        this.eyeFrom = { ...this.eye };
        this.eyeT0 = now;
        this.eyeDurMs = ms;
        const eyeGainX = LINE_REGISTRY.L7.axes.x.binding?.gain ?? 1;
        const eyeGainY = LINE_REGISTRY.L7.axes.y.binding?.gain ?? 1;
        this.eyeTarget = {
            x: clamp(spec.eyeX / eyeGainX, -1, 1),
            y: clamp(spec.eyeY / eyeGainY, -1, 1),
        };
    }

    clearPose(opts?: { ms?: number }): void {
        const ms = Math.max(1, opts?.ms ?? 260);
        const now = this.clock();
        this.poseFrom = { ...this.pose };
        this.poseT0 = now;
        this.poseDurMs = ms;
        this.poseTarget = { yaw: 0, pitch: 0, roll: 0, eyeX: 0, eyeY: 0, ms };
        this.poseId = "";
        this.eyeFrom = { ...this.eye };
        this.eyeT0 = now;
        this.eyeDurMs = ms;
        this.eyeTarget = { x: 0, y: 0 };
    }

    currentPose(): PoseState | null {
        return this.poseId ? { id: this.poseId, active: true } : null;
    }

    /** 头线：直接给角度（度），保持到 clearHeadLine 或 stopLines。 */
    setHeadLine(yaw: number, pitch: number, roll = 0): void {
        if (!Number.isFinite(yaw)) yaw = 0;
        if (!Number.isFinite(pitch)) pitch = 0;
        if (!Number.isFinite(roll)) roll = 0;
        // 钳到「当前可执行上限」：蓝框拖不出真实能转到的位置，免得显示与头脱节。
        const ceil = this.angleCeilings();
        const next = {
            yaw: clamp(Number(yaw) || 0, -ceil.yaw, ceil.yaw),
            pitch: clamp(Number(pitch) || 0, -ceil.pitch, ceil.pitch),
            roll: clamp(Number(roll) || 0, -ceil.roll, ceil.roll),
        };
        this.manual = next;
        this.manualTarget = { ...next };
        this.manualMs = 0;
    }

    clearHeadLine(): void {
        this.manual = { yaw: 0, pitch: 0, roll: 0 };
        this.manualTarget = { yaw: 0, pitch: 0, roll: 0 };
        this.manualMs = 0;
    }

    /** 头线/头捕平级：角度天花板是固定自然极限，不随头捕位置收窄。
     *  动作撞红框由「锁线 + 执行前退回」解决，与头捕位置无关。 */
    angleCeilings(): { yaw: number; pitch: number; roll: number } {
        const e = this.limits.headEllipsoid;
        return { yaw: e[0], pitch: e[1], roll: e[2] };
    }

    /** 执行动作前的回正：manual 在 ms 内缓回 0（不占动作忙闸门，不碰姿态）。 */
    recenterHeadline(ms = 200): void {
        this.manualTarget = { yaw: 0, pitch: 0, roll: 0 };
        this.manualMs = Math.max(16, ms);
    }

    /** 动作执行前的「退回」：只退到刚好给动作留出空间的边界（贴住黄线），不回正中心。
     *  amp 是该动作在各轴上的关键帧偏移（含正负），没有的轴按 0 处理。
     *  返回这次退回需要移动的最大幅度（0 表示当前位置本来就能装下这个动作）。 */
    retractHeadline(amp: { yaw?: number; pitch?: number; roll?: number } = {}, ms = 200): number {
        const ceil = this.angleCeilings();
        const rest = {
            yaw: this.pose.yaw + this.line.yaw,
            pitch: this.pose.pitch + this.line.pitch,
            roll: this.pose.roll + this.line.roll,
        };
        const cur = {
            yaw: rest.yaw + this.manual.yaw,
            pitch: rest.pitch + this.manual.pitch,
            roll: rest.roll + this.manual.roll,
        };
        const want = { yaw: 0, pitch: 0, roll: 0 };
        (["yaw", "pitch", "roll"] as const).forEach((axis) => {
            const limit = ceil[axis];
            const peak = Math.abs(amp[axis] || 0);
            const room = Math.max(0, limit - peak);
            if (room <= 0.001) {
                want[axis] = 0;
                return;
            }
            want[axis] = clamp(clamp(cur[axis], -room, room), -limit, limit);
        });
        this.manualTarget = {
            yaw: clamp(want.yaw - rest.yaw, -ceil.yaw, ceil.yaw),
            pitch: clamp(want.pitch - rest.pitch, -ceil.pitch, ceil.pitch),
            roll: clamp(want.roll - rest.roll, -ceil.roll, ceil.roll),
        };
        this.manualMs = Math.max(16, ms);
        return Math.max(
            Math.abs(this.manualTarget.yaw - this.manual.yaw),
            Math.abs(this.manualTarget.pitch - this.manual.pitch),
            Math.abs(this.manualTarget.roll - this.manual.roll),
        );
    }

    /** 眼线锁线：给定头线方向 h（归一化 -1..1），返回眼偏移可达到范围（入侵公式，每轴）。 */
    /** 当前头线（pose+line+manual）归一化的头向，与蓝框投影同源。 */
    private headNormalized(): { x: number; y: number } {
        const c = this.angleCeilings();
        return {
            x: clamp((this.pose.yaw + this.line.yaw + this.manual.yaw) / c.yaw, -1, 1),
            y: clamp((this.pose.pitch + this.line.pitch + this.manual.pitch) / c.pitch, -1, 1),
        };
    }

    /** 视线（蓝框坐标 -1..1）经入侵公式钳到当前头线可达范围后的实际值（灰点应显示这个）。 */
    effectiveGaze(): { x: number; y: number } {
        const h = this.headNormalized();
        const reach = this.eyeReach(h.x, h.y);
        return {
            x: clamp(this.eye.x, reach.x[0], reach.x[1]),
            y: clamp(this.eye.y, reach.y[0], reach.y[1]),
        };
    }

    /** 查耦合边强度：无该边 = 0（该耦合未启用）。治理耦合全部来自 ParamTable.coupling。 */
    private couplingK(from: string, to: string, kind: "lockline" | "shrink"): number {
        const e = this.coupling.find((c) => c.from === from && c.to === to && c.kind === kind);
        return e ? e.k : 0;
    }

    private eyeReach(headNx: number, headNy: number): { x: [number, number]; y: [number, number] } {
        // 入侵公式（L4→L7 lockline）：视线可达 [h-1, h+1]；眯眼收窄（L10→L7 shrink）：半宽缩到 squintReach（提线治理 §2.8）。
        const lock = this.couplingK("L4", "L7", "lockline") > 0;
        const squint = this.eyeOpenOffset <= -0.15 && this.couplingK("L10", "L7", "shrink") > 0;
        const half = squint ? this.limits.squintReach : 1;
        const hx = lock ? headNx : 0;
        const hy = lock ? headNy : 0;
        return {
            x: [Math.max(-1, hx - half), Math.min(1, hx + half)],
            y: [Math.max(-1, hy - half), Math.min(1, hy + half)],
        };
    }

    /** 眼线（灰点）：蓝框坐标 -1..1，蓝框中心 = 眼睛正中。直接写这份唯一真源。
     *  钳到当前头线的可达范围（入侵公式），ms<=0 时立即到位。 */
    setGaze(x: number, y: number, ms?: number): void {
        const c = this.angleCeilings();
        const cx = clamp((this.pose.yaw + this.line.yaw + this.manual.yaw) / c.yaw, -1, 1);
        const cy = clamp((this.pose.pitch + this.line.pitch + this.manual.pitch) / c.pitch, -1, 1);
        const r = this.eyeReach(cx, cy);
        this.eyeFrom = { ...this.eye };
        this.eyeT0 = this.clock();
        this.eyeDurMs = Math.max(0, ms ?? 0);
        this.eyeTarget = { x: clamp(x, r.x[0], r.x[1]), y: clamp(y, r.y[0], r.y[1]) };
        if (this.eyeDurMs <= 0) this.eye = { ...this.eyeTarget };
    }

    enqueue(line: HeadLine): boolean {
        if (!line || !line.keys.length) return false;
        const keys = [...line.keys].sort((a, b) => a.t - b.t);
        const duration = Math.max(1, keys[keys.length - 1].t);
        const normalized: HeadLine = { ...line, keys, ease: line.ease ?? "outCubic" };
        if (this.queue.length >= TETHER_LIMITS.lineQueueMax) this.queue.shift();
        if (this.active || this.release) {
            // 冷却模式：动作进行中/刚结束的直接丢弃，避免连点叠成连续抖动。
            if (this.dropDuringLine || this.clock() < this.lineCooldownUntil) return false;
            this.queue.push(normalized);
            return true;
        }
        this.startLine(normalized, duration);
        return true;
    }

    /** 冷却模式：一条头线播完前，新来的头线直接丢弃。 */
    setLineCooldown(enabled: boolean): void {
        this.dropDuringLine = enabled;
    }

    /** 是否正在播头线或处于冷却尾段。 */
    get lineBusy(): boolean {
        return !!this.active || !!this.release || this.clock() < this.lineCooldownUntil;
    }

    /** 立即停止头线与眼线，回到头捕。 */
    stopLines(): void {
        this.active = null;
        this.queue = [];
        this.release = null;
        this.nextLineAt = 0;
        this.line = { yaw: 0, pitch: 0, roll: 0 };
    }

    // ---------- 每帧 ----------

    update(dt?: number, at?: number): void {
        if (at !== undefined) this.forcedNow = at;
        const now = this.clock();
        const delta = dt ?? Math.min(0.1, Math.max(0, (now - this.lastTick) / 1000));
        this.lastTick = now;

        // 底色姿态线性过渡（ms 内匀速到位），动作与手动在其上叠加。
        const poseT = this.poseDurMs > 0 ? clamp((now - this.poseT0) / this.poseDurMs, 0, 1) : 1;
        this.pose.yaw = this.poseFrom.yaw + (this.poseTarget.yaw - this.poseFrom.yaw) * poseT;
        this.pose.pitch = this.poseFrom.pitch + (this.poseTarget.pitch - this.poseFrom.pitch) * poseT;
        this.pose.roll = this.poseFrom.roll + (this.poseTarget.roll - this.poseFrom.roll) * poseT;
        // 眼线线性过渡：姿态设目标、拖动改写目标，都收敛到这同一份眼偏移。
        const eyeT = this.eyeDurMs > 0 ? clamp((now - this.eyeT0) / this.eyeDurMs, 0, 1) : 1;
        this.eye.x = this.eyeFrom.x + (this.eyeTarget.x - this.eyeFrom.x) * eyeT;
        this.eye.y = this.eyeFrom.y + (this.eyeTarget.y - this.eyeFrom.y) * eyeT;
        // 头捕 θ/d 档位平滑（0.06s）：滚轮跳档不硬切。档位 × 每档角度 = 目标角。
        const thetaTarget = this.thetaTier * THETA_DEG_PER_TIER;
        const depthTarget = this.depthTier * DEPTH_DEG_PER_TIER;
        this.theta = Math.abs(thetaTarget - this.theta) < 0.01 ? thetaTarget : lerpExp(this.theta, thetaTarget, delta, THETA_DEPTH_TAU);
        this.depth = Math.abs(depthTarget - this.depth) < 0.01 ? depthTarget : lerpExp(this.depth, depthTarget, delta, THETA_DEPTH_TAU);
        // 执行前回正：只把「拖蓝框」那份缓回 0，16 姿态底色不动。
        if (this.manualMs > 0) {
            const manualTau = Math.max(0.03, this.manualMs / 3000);
            const nearTarget =
                Math.abs(this.manual.yaw - this.manualTarget.yaw) +
                Math.abs(this.manual.pitch - this.manualTarget.pitch) +
                Math.abs(this.manual.roll - this.manualTarget.roll) < 0.01;
            if (nearTarget) {
                this.manual = { ...this.manualTarget };
                this.manualMs = 0;
            } else {
                this.manual.yaw = lerpExp(this.manual.yaw, this.manualTarget.yaw, delta, manualTau);
                this.manual.pitch = lerpExp(this.manual.pitch, this.manualTarget.pitch, delta, manualTau);
                this.manual.roll = lerpExp(this.manual.roll, this.manualTarget.roll, delta, manualTau);
            }
        }

        if (!this.enabled) return;

        // 暂停只冻结「追目标」的两条通道；头线仍然推进，否则动作会被自己的暂停掐掉。
        if (!this.paused) {
            this.updateCapture(delta);
        }
        this.updateLines(now);

        this.apply(this.resolve());
    }

    debug(): TetherDebug {
        const ceil = this.angleCeilings();
        return {
            enabled: this.enabled,
            paused: this.paused,
            level: this.caps.level,
            target: { ...this.target },
            base: { ...this.base },
            line: { ...this.line },
            manual: { ...this.manual },
            pose: { ...this.pose },
            gaze: this.effectiveGaze(),
            headState: (() => {
                const h = this.headNormalized();
                return headState(h.x, h.y);
            })(),
            out: this.compose(),
            pos: { ...this.basePos },
            theta: this.theta,
            depth: this.depth,
            headRadius: this.greenRadius(),
            region: { ...this.region },
            ceilYaw: ceil.yaw,
            ceilPitch: ceil.pitch,
            mode: this.caps.mode,
            headLine: this.active
                ? {
                      id: this.active.id ?? this.active.axis,
                      elapsed: Math.round(this.activeCurrent),
                      duration: Math.round(this.activeDuration),
                  }
                : null,
            queued: this.queue.length,
            lines: this.resolve(),
            hud: this.hudOn,
        };
    }

    // ---------- 内部 ----------

    private defaultRegion(): TetherRect {
        const w = this.host.width();
        const h = this.host.height();
        return { x: w / 2, y: h / 2, w: w * 0.6, h: h * 0.55 };
    }

    private updateCapture(dt: number): void {
        if (!Number.isFinite(this.target.x) || !Number.isFinite(this.target.y) ||
            !Number.isFinite(this.region.x) || !Number.isFinite(this.region.y) ||
            !Number.isFinite(this.region.w) || !Number.isFinite(this.region.h)) {
            return;
        }
        if (this.target.weight <= 0.001) {
            this.base.yaw = lerpExp(this.base.yaw, 0, dt, TETHER_LIMITS.captureAngleTau);
            this.base.pitch = lerpExp(this.base.pitch, 0, dt, TETHER_LIMITS.captureAngleTau);
            return;
        }

        const halfW = Math.max(1, this.region.w * 0.3);
        const halfH = Math.max(1, this.region.h * 0.275);
        const rawU = clamp((this.target.x - this.region.x) / halfW, -1, 1) * this.target.weight * this.captureGain;
        const rawV = clamp((this.target.y - this.region.y) / halfH, -1, 1) * this.target.weight * this.captureGain;
        const u = Number.isFinite(rawU) ? rawU : 0;
        const v = Number.isFinite(rawV) ? rawV : 0;

        // 头捕 = 头的位置。有位移参数就直接写位置，头跟着点走；
        // 没有时退回倾身（lean）或整体位移（offset），角度只作为近似。
        this.basePos.x = this.captureImmediate ? u * POSITION_GAIN : lerpExp(this.basePos.x, u * POSITION_GAIN, dt, TETHER_LIMITS.capturePosTau);
        // v 是屏幕坐标（向下为正）；参数 Y 向上为正，这里不加负号会让“往下拖=往上抬头”。
        this.basePos.y = this.captureImmediate ? v * POSITION_GAIN : lerpExp(this.basePos.y, v * POSITION_GAIN, dt, TETHER_LIMITS.capturePosTau);

        // NaN 自愈：任何一次非法写入都不能把 basePos 永久污染。
        if (!Number.isFinite(this.basePos.x)) this.basePos.x = u * POSITION_GAIN;
        if (!Number.isFinite(this.basePos.y)) this.basePos.y = v * POSITION_GAIN;

        const soft = 1.4;
        const headEll = this.limits.headEllipsoid;
        const leanYaw = this.caps.mode === "position" ? 0 : Math.tanh(soft * u) * headEll[0];
        const leanPitch = this.caps.mode === "position" ? 0 : -Math.tanh(soft * v) * headEll[1];

        this.base.yaw = lerpExp(this.base.yaw, this.caps.angleX ? leanYaw : 0, dt, TETHER_LIMITS.captureAngleTau);
        this.base.pitch = lerpExp(this.base.pitch, this.caps.angleY ? leanPitch : 0, dt, TETHER_LIMITS.captureAngleTau);
    }

    private startLine(line: HeadLine, duration: number): void {
        this.active = line;
        // 用上一帧的时间做起点：enqueue 可能发生在两帧之间，直接取 clock() 会拿到墙钟。
        this.activeStart = this.lastTick || this.clock();
        this.activeDuration = duration;
        this.activeCurrent = 0;
        // 绝对头线从「当前角度」起步，避免第一帧瞬移。
        const axis = line.axis;
        this.absFrom = this.base[axis] + this.line[axis];
    }

    private updateLines(now: number): void {
        this.line = { yaw: 0, pitch: 0, roll: 0 };

        if (this.active) {
            const elapsed = Math.max(0, now - this.activeStart);
            this.activeCurrent = elapsed;
            if (elapsed < this.activeDuration) {
                const value = this.sampleLine(elapsed);
                this.line[this.active.axis] = value;
                if (this.active.axis2 && this.active.keys2) {
                    this.line[this.active.axis2] = this.sampleKeys(this.active.keys2, elapsed);
                }
                return;
            }
            // 到点收尾：绝对头线先记下最后姿态，再做淡回，避免瞬移。
            const last = this.sampleLine(this.activeDuration);
            if (this.active.mode === "absolute") {
                this.release = { axis: this.active.axis, value: last, start: now };
            }
            this.active = null;
            this.nextLineAt = now + TETHER_LIMITS.lineGapMs;
            return;
        }

        if (this.release) {
            const k = (now - this.release.start) / TETHER_LIMITS.releaseMs;
            if (k >= 1) {
                this.release = null;
            } else {
                const e = 1 - Math.pow(1 - Math.max(0, k), 2);
                this.line[this.release.axis] = this.release.value * (1 - e);
                return;
            }
        }

        if (now < this.nextLineAt) return;
        if (!this.queue.length) return;
        const next = this.queue.shift()!;
        this.nextLineAt = 0;
        this.startLine(next, Math.max(1, next.keys[next.keys.length - 1].t));
        this.line[next.axis] = this.sampleLine(0);
    }

    private sampleLine(elapsed: number): number {
        if (!this.active) return 0;
        const raw = this.sampleKeys(this.active.keys, elapsed);
        if (this.active.mode !== "absolute") return raw;
        const blend = Math.min(1, elapsed / TETHER_LIMITS.absoluteBlendMs);
        const value = this.absFrom + (raw - this.absFrom) * blend;
        return value - this.base[this.active.axis];
    }

    private sampleKeys(keys: TetherKey[], elapsed: number): number {
        if (elapsed <= keys[0].t) return keys[0].v;
        for (let i = 1; i < keys.length; i += 1) {
            const prev = keys[i - 1];
            const next = keys[i];
            if (elapsed <= next.t) {
                const span = Math.max(1, next.t - prev.t);
                const t = applyEase(this.active?.ease, (elapsed - prev.t) / span);
                return prev.v + (next.v - prev.v) * t;
            }
        }
        return keys[keys.length - 1].v;
    }

    /** B4 组合治理：合成结果先过「头部椭球 + 总俯仰」组合上限，再进入眼线锁线/蓝框投影。
     *  数值全部来自 this.limits（ParamTable.limits），治理层零硬编码。 */
    private govern(yaw: number, pitch: number, tilt: number): { yaw: number; pitch: number; tilt: number } {
        const L = this.limits;
        // 头部椭球：(yaw/a)² + (pitch/b)² + (roll/c)² ≤ 1，超出按比例缩量（三轴不同时满幅）。
        const [a, b, c] = L.headEllipsoid;
        const q = (yaw / a) ** 2 + (pitch / b) ** 2 + (tilt / c) ** 2;
        let yy = yaw;
        let pp = pitch;
        let tt = tilt;
        if (q > 1) {
            const s = 1 / Math.sqrt(q);
            yy = yaw * s;
            pp = pitch * s;
            tt = tilt * s;
        }
        // 总俯仰（L0→L4 shrink）：|ParamBodyAngleY(视觉°) + ParamAngleY(pitch)| ≤ totalPitch。
        // ParamBodyAngleY = depth(档 ±2) × DEPTH_DEG_PER_TIER(4) × gain(3.75) = depth × 15（视觉 ±30°）。
        if (this.couplingK("L0", "L4", "shrink") > 0) {
            const bodyDeg = this.depth * DEPTH_DEG_PER_TIER * (LINE_REGISTRY.L0.axes.y.binding?.gain ?? 1);
            const total = Math.abs(bodyDeg + pp);
            if (total > L.totalPitch && total > 0) {
                pp *= L.totalPitch / total;
            }
        }
        return { yaw: yy, pitch: pp, tilt: tt };
    }

    /** 解析：每帧把各通道合成为「提线值」（归一单位），应用层与调试层同源使用。 */
    private resolve(): ResolvedLine[] {
        // 无 eyeLead：头捕(基准)+姿态+头线+手动四层相加；眼线只在眼睛通道，不带动头。
        // 天花板统一走 angleCeilings()：钳制、蓝框投影、手动钳制三处同源。
        const ceil = this.angleCeilings();
        // B4 组合治理：先过「头部椭球 + 总俯仰」，再进眼线锁线/投影。
        const g = this.govern(
            clamp(this.base.yaw + this.pose.yaw + this.line.yaw + this.manual.yaw, -ceil.yaw, ceil.yaw),
            clamp(this.base.pitch + this.pose.pitch + this.line.pitch + this.manual.pitch, -ceil.pitch, ceil.pitch),
            clamp(this.theta + this.pose.roll + this.line.roll + this.manual.roll, -ceil.roll, ceil.roll),
        );
        const yaw = g.yaw;
        const pitch = g.pitch;
        const tilt = g.tilt;

        // 眼线 = 头线子级偏移（头相对）。灰点位置就是眼睛偏移 e，单一真源在 this.eye。
        // 眼线锁线入侵公式：头线方向 h = (pose+line+manual)/天花板；眼可达 [max(-1,h-1), min(1,h+1)]。
        const headNx = clamp((this.pose.yaw + this.line.yaw + this.manual.yaw) / ceil.yaw, -1, 1);
        const headNy = clamp((this.pose.pitch + this.line.pitch + this.manual.pitch) / ceil.pitch, -1, 1);
        const reach = this.eyeReach(headNx, headNy);
        const eyeNx = clamp(this.eye.x, reach.x[0], reach.x[1]);
        const eyeNy = clamp(this.eye.y, reach.y[0], reach.y[1]);

        // 臂上摆上限（L1→L2 shrink）：耸肩越满，臂可上摆越小（提线治理 §2.5）。
        const armUpCap = this.couplingK("L1", "L2", "shrink") > 0
            ? Math.max(0, 1 - this.limits.armUpUnderShoulder * Math.abs(this.shoulder))
            : 1;

        const ny = (v: number) => (Number.isFinite(v) ? v : 0);
        return [
            // 身体层：身线 x/z 手动、y 由 d（前倾档位）驱动；肩/臂暂无手动驱动（0 = 中性）。
            { id: "L0", axes: { x: ny(this.body.x), y: ny(this.depth), z: ny(this.body.z) }, source: "manual" },
            { id: "L1", axes: { y: ny(this.shoulder) }, source: "manual" },
            { id: "L2", axes: { ...this.arm, la: clamp(ny(this.arm.la), 0, armUpCap), ra: clamp(ny(this.arm.ra), 0, armUpCap), lb: ny(this.arm.lb), rb: ny(this.arm.rb), hl: ny(this.arm.hl), hr: ny(this.arm.hr) }, source: "manual" },
            { id: "L3", axes: { x: ny(this.basePos.x), y: ny(this.basePos.y) }, source: "manual" },
            { id: "L4", axes: { yaw: ny(yaw), pitch: ny(pitch) }, source: "manual" },
            { id: "L5", axes: { tilt: ny(tilt) }, source: "manual" },
            { id: "L6", axes: { lean: ny(this.depth) }, source: "manual" },
            { id: "L7", axes: { x: ny(eyeNx - headNx), y: ny(eyeNy - headNy) }, source: "manual" },
            // 引擎独占线：值 = 偏移量，应用层读基线后叠加（不覆盖 Idle / 微动）。
            { id: "L9", axes: { offset: ny(this.breathOffset) }, source: "engine" },
            { id: "L10", axes: { left: ny(this.eyeOpenOffset), right: ny(this.eyeOpenOffset) }, source: "engine" },
        ];
    }

    /** 兼容旧名：由提线值合成最终参数（参数单位），供 debug 与单测。 */
    private compose(): { yaw: number; pitch: number; roll: number; eyeX: number; eyeY: number } {
        const lines = this.resolve();
        const l4 = lines.find((l) => l.id === "L4")!;
        const l5 = lines.find((l) => l.id === "L5")!;
        const l7 = lines.find((l) => l.id === "L7")!;
        return {
            yaw: l4.axes.yaw,
            pitch: l4.axes.pitch,
            roll: l5.axes.tilt,
            // 眼参数 = 视线(e) − 头向(h)：灰点在蓝框中心(e=0)时眼睛反向补偿头转角，视线始终正视前方。
            eyeX: clamp(l7.axes.x, -1, 1) * (LINE_REGISTRY.L7.axes.x.binding?.gain ?? 1),
            eyeY: clamp(l7.axes.y, -1, 1) * (LINE_REGISTRY.L7.axes.y.binding?.gain ?? 1),
        };
    }

    /** 应用：按注册表把提线值写成参数（增益/极性/别名/可用性都在这里）。 */
    private apply(lines: ResolvedLine[]): void {
        const byId = new Map<LineId, ResolvedLine>(lines.map((l) => [l.id, l] as [LineId, ResolvedLine]));
        const capOf = (lineId: LineId) => this.capability?.lines?.[lineId] ?? null;
        const write = (lineId: LineId, axis: string) => {
            const def = LINE_REGISTRY[lineId];
            const a = def.axes[axis];
            const binding = a?.binding;
            if (!binding) return;
            const v = byId.get(lineId)?.axes[axis];
            if (!Number.isFinite(v)) return;
            // 能力表优先：探测抓到的确切参数；available=false 的线彻底切断（「无」）。
            const lc = capOf(lineId);
            if (lc) {
                if (!lc.available) return;
                const ov = lc.axes?.[axis];
                if (ov) {
                    if (!this.host.hasParam(ov.param)) return;
                    const prev0 = this.lastWritten.get(ov.param) ?? 0;
                    // 写入契约 §7：raw = restOffset + v*gain*pol；v=0 时写 restOffset（出厂姿态），
                    // 修复「探测/registry 写 0 把出厂姿态顶偏」的小幽灵/大肥鱼 bug。
                    const next0 = (ov.restOffset ?? 0) + (v as number) * ov.gain * ov.pol;
                    if (Math.abs(next0) < 1e-6 && Math.abs(prev0) < 1e-6) return;
                    this.lastWritten.set(ov.param, next0);
                    this.host.writeParam(ov.param, next0);
                    return;
                }
            }
            const id = this.host.hasParam(binding.param)
                ? binding.param
                : (binding.alias ?? []).find((n) => this.host.hasParam(n));
            if (!id) return;
            // 不打扰引擎：值一直是 0 时完全不写，保留引擎 Idle 的自主摆动（如 ParamBodyAngleX/Z）。
            const prev = this.lastWritten.get(id) ?? 0;
            const next = (v as number) * (binding.gain ?? 1) * (a.pol ?? 1);
            if (Math.abs(next) < 1e-6 && Math.abs(prev) < 1e-6) return;
            this.lastWritten.set(id, next);
            this.host.writeParam(id, next);
        };
        // 引擎独占线：读当前值（引擎/微动刚写过的基线）后叠加偏移，只偏移不覆盖。
        const writeBaseline = (lineId: LineId, axis: string) => {
            const def = LINE_REGISTRY[lineId];
            const a = def.axes[axis];
            const binding = a?.binding;
            if (!binding || !this.host.readParam) return;
            const v = byId.get(lineId)?.axes[axis];
            if (!Number.isFinite(v)) return;
            // 能力表优先：override 参数/增益/极性；available=false 彻底切断。
            const lc = capOf(lineId);
            let gain = binding.gain ?? 1;
            let pol = a.pol ?? 1;
            let forcedParam: string | null = null;
            if (lc) {
                if (!lc.available) return;
                const ov = lc.axes?.[axis];
                if (ov) {
                    gain = ov.gain;
                    pol = ov.pol;
                    forcedParam = ov.param;
                }
            }
            const id = forcedParam ?? resolveParam(binding, (n) => this.host.hasParam(n));
            if (!id) return;
            if (forcedParam && !this.host.hasParam(forcedParam)) return;
            const prevOff = this.offsetWritten.get(id) ?? 0;
            if (Math.abs(v as number) < 1e-6) {
                // 偏移归零：若之前写过偏移，用「冻结的基线」还原一次，之后不再干预引擎。
                if (Math.abs(prevOff) > 1e-6) {
                    const base0 = this.offsetBase.get(id);
                    if (base0 != null) {
                        this.host.writeParam(id, clamp(base0, -1, 1));
                    }
                }
                this.offsetWritten.delete(id);
                this.offsetBase.delete(id);
                return;
            }
            if (prevOff === 0) {
                // 偏移起步：冻结当前引擎基线（之后每帧 base + offset，避免把上帧的写入当基线）。
                const live = this.host.readParam(id);
                if (live == null || !Number.isFinite(live)) return;
                this.offsetBase.set(id, live);
            }
            const base0 = this.offsetBase.get(id);
            if (base0 == null) return;
            this.offsetWritten.set(id, v as number);
            const next = base0 + (v as number) * gain * pol;
            this.host.writeParam(id, clamp(next, -1, 1));
        };
        // 身体层：L0 身线（x/z 手动、y=d）、L1 肩线、L2 臂线；缺参数由别名兜底并静默跳过。
        write("L0", "x");
        write("L0", "y");
        write("L0", "z");
        write("L1", "y");
        for (const axis of ["la", "ra", "lb", "rb", "hl", "hr"]) write("L2", axis);
        // 语义约定：yaw 正 = 观众视角的「向右看」。实测大肥鱼 ParamAngleX 正 = 屏幕右，不取反。
        write("L4", "yaw");
        write("L4", "pitch");
        write("L5", "tilt");
        // L6 d 不再单独写 ParamBodyAngleY：d 是 L0.y 的手动输入，统一由 L0 写（避免双写）。
        write("L7", "x");
        write("L7", "y");
        // 引擎独占：L9 呼吸偏移、L10 眨眼偏移（基线 + 偏移）。
        writeBaseline("L9", "offset");
        writeBaseline("L10", "left");
        writeBaseline("L10", "right");
        // L3 头捕：所有模式都把位移交给舞台（lean 模型同时还有角度通道）。
        const l3 = byId.get("L3");
        if (l3 && this.host.setOffset) this.host.setOffset(l3.axes.x, l3.axes.y);
        if (this.caps.mode === "position") {
            // 有 Position 参数但常被物理占用：统一用整体位移兜底（观感就是人平移）。
            return;
        }
        if (this.caps.posX) {
            const id = TETHER_POSITION.x.find((n) => this.host.hasParam(n));
            if (id) this.host.writeParam(id, l3?.axes.x ?? 0);
        }
        if (this.caps.posY) {
            const id = TETHER_POSITION.y.find((n) => this.host.hasParam(n));
            if (id) this.host.writeParam(id, l3?.axes.y ?? 0);
        }
    }
}

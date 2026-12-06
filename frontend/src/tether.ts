/**
 * 提线（Tether）：用参数自己驱动「头动 + 视线」。
 *
 * 三条线：
 *   头捕 HeadCapture —— 头朝向哪里（基准角），低频、150 ms 时间常数；
 *   头线 HeadLine    —— 头做哪个动作（角度轨道，offset / absolute），排队播放；
 *   眼线 EyeLine     —— 眼看哪里（saccade 跳变），并把 15% 带动到头部。
 *
 * 本文件只做纯计算与参数写入，不认识 PIXI、不认识 DOM，方便单测。
 */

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
    ease?: "linear" | "outCubic" | "inOutCubic";
}

export interface TetherDebug {
    enabled: boolean;
    paused: boolean;
    level: TetherLevel;
    target: { x: number; y: number; weight: number };
    base: { yaw: number; pitch: number; roll: number };
    line: { yaw: number; pitch: number; roll: number };
    eye: { x: number; y: number };
    out: { yaw: number; pitch: number; roll: number; eyeX: number; eyeY: number };
    /** 头捕写出的位置（-1..1，仅 mode=position 时有意义）。 */
    pos: { x: number; y: number };
    mode: TetherCaps["mode"];
    headLine: { id: string; elapsed: number; duration: number } | null;
    queued: number;
}

/** 提线需要宿主提供的最小能力。 */
export interface TetherHost {
    width(): number;
    height(): number;
    hasParam(id: string): boolean;
    writeParam(id: string, value: number): void;
    /** 可选：用整体位移实现头捕（模型没有可用的 Position 参数时）。 */
    setOffset?(x: number, y: number): void;
}

export const TETHER_PARAMS = {
    angleX: "ParamAngleX",
    angleY: "ParamAngleY",
    angleZ: "ParamAngleZ",
    eyeBallX: "ParamEyeBallX",
    eyeBallY: "ParamEyeBallY",
} as const;

/** 头部位移参数的候选名，按优先级（大肥鱼 PositionX，小幽灵 ParamPositionX1）。 */
export const TETHER_POSITION = {
    x: ["PositionX", "ParamPositionX1", "ParamPositionX"],
    y: ["PositionY", "ParamPositionY1", "ParamPositionY"],
} as const;

/** 位移参数一般是 -1..1，写 0.85 就够到边，留一点余量防穿模。 */
const POSITION_GAIN = 0.85;

export const TETHER_LIMITS = {
    yaw: 22,
    pitch: 12,
    roll: 4,
    clampYaw: 28,
    clampPitch: 16,
    clampRoll: 10,
    eyeX: 0.95,
    eyeY: 0.75,
    eyeLead: 0.15,
    captureTau: 0.15,
    saccadeMs: 80,
    holdMin: 1500,
    holdMax: 4000,
    eyeLeadYaw: 22,
    eyeLeadPitch: 12,
    absoluteBlendMs: 90,
    /** 两条头线之间的最小间隔，避免连点叠成一段抖动。 */
    lineGapMs: 80,
    /** 排队上限，超出丢弃最旧的一条。 */
    lineQueueMax: 3,
    /** 绝对头线结束后的淡回时长。 */
    releaseMs: 300,
} as const;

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
    /** 底色姿态：动作与手动之下的一层，可保持。 */
    private pose = { yaw: 0, pitch: 0, roll: 0 };
    private poseEye = { x: 0, y: 0 };
    private poseTarget = { yaw: 0, pitch: 0, roll: 0, eyeX: 0, eyeY: 0, ms: 260 };
    private poseId = "";
    /** 头捕算出的位置，-1..1。 */
    private basePos = { x: 0, y: 0 };

    private eye = { x: 0, y: 0 };
    private eyeTarget = { x: 0, y: 0 };
    private eyeWander = true;
    private eyeSaccadeUntil = 0;
    private eyeHoldUntil = 0;
    private eyeRandomUntil = 0;
    private eyeManualUntil = 0;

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
        this.scheduleEyeRandom();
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

        let level: TetherLevel;
        if (angleX && angleY && angleZ) level = "full";
        else if (angleX && angleY) level = "noRoll";
        else if (eyeBallX || eyeBallY) level = "eyesOnly";
        else level = "offsetOnly";

        const mode = posX || posY ? "position" : angleX || angleY ? "lean" : "offset";
        return { angleX, angleY, angleZ, eyeBallX, eyeBallY, posX, posY, mode, level };
    }

    capabilities(): TetherCaps {
        return { ...this.caps };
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
        this.line.yaw = 0;
        this.line.pitch = 0;
        this.line.roll = 0;
    }

    setCaptureImmediate(on: boolean): void {
        this.captureImmediate = on;
    }

    /** 头捕跟随度：动作越强，头越少跟着身体走。 */
    setCaptureGain(gain: number): void {
        const g = Number.isFinite(gain) ? gain : 1;
        this.captureGain = Math.max(0.2, Math.min(1, g));
    }

    setPaused(paused: boolean): void {
        this.paused = paused;
    }

    setRegion(rect: TetherRect): void {
        if (rect.w > 0 && rect.h > 0) this.region = rect;
    }

    /** 舞台坐标；weight 0 表示「不看」（回正前方）。 */
    /** 兼容旧名：等价于 setHeadCapture。 */
    setLookTarget(x: number, y: number, weight = 1): void {
        this.setHeadCapture(x, y, weight);
    }

    /** 眼线随机游走开关：关掉后只保留 setEyeLine 的显式驱动。 */
    setEyeWander(enabled: boolean): void {
        this.eyeWander = enabled;
        this.eyeTarget = { x: this.eye.x, y: this.eye.y };
        this.eyeManualUntil = this.clock() + 1e9;
    }

    /** 头捕：独立通道，只驱动头部基准角。 */
    setHeadCapture(x: number, y: number, weight = 1): void {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        this.target = { x, y, weight: clamp(weight, 0, 1) };
    }

    /** 底色姿态：写一层可保持的偏移，动作叠加在它上面。 */
    setPose(spec: PoseSpec, opts?: { ms?: number }): void {
        this.poseTarget = {
            yaw: spec.yaw,
            pitch: spec.pitch,
            roll: spec.roll ?? 0,
            eyeX: spec.eyeX,
            eyeY: spec.eyeY,
            ms: opts?.ms ?? spec.ms ?? 260,
        };
        this.poseId = spec.id;
    }

    clearPose(opts?: { ms?: number }): void {
        this.poseTarget = { yaw: 0, pitch: 0, roll: 0, eyeX: 0, eyeY: 0, ms: opts?.ms ?? 260 };
        this.poseId = "";
    }

    currentPose(): PoseState | null {
        return this.poseId ? { id: this.poseId, active: true } : null;
    }

    /** 头线：直接给角度（度），保持到 clearHeadLine 或 stopLines。 */
    setHeadLine(yaw: number, pitch: number, roll = 0): void {
        if (!Number.isFinite(yaw)) yaw = 0;
        if (!Number.isFinite(pitch)) pitch = 0;
        if (!Number.isFinite(roll)) roll = 0;
        this.manual = {
            yaw: clamp(Number(yaw) || 0, -TETHER_LIMITS.clampYaw, TETHER_LIMITS.clampYaw),
            pitch: clamp(Number(pitch) || 0, -TETHER_LIMITS.clampPitch, TETHER_LIMITS.clampPitch),
            roll: clamp(Number(roll) || 0, -TETHER_LIMITS.clampRoll, TETHER_LIMITS.clampRoll),
        };
    }

    clearHeadLine(): void {
        this.manual = { yaw: 0, pitch: 0, roll: 0 };
    }

    /** 显式眼线（打断随机游走 3 秒）。 */
    setEyeLine(x: number, y: number, ms: number = TETHER_LIMITS.saccadeMs): void {
        const nx = clamp(x, -TETHER_LIMITS.eyeX, TETHER_LIMITS.eyeX);
        const ny = clamp(y, -TETHER_LIMITS.eyeY, TETHER_LIMITS.eyeY);
        this.eyeTarget = { x: nx, y: ny };
        this.eyeSaccadeUntil = this.clock() + Math.max(16, ms);
        this.eyeManualUntil = this.clock() + 3000;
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

        // 底色姿态缓动（260 ms 量级），动作与手动在其上叠加。
        const poseTau = Math.max(0.05, this.poseTarget.ms / 3000);
        this.pose.yaw = lerpExp(this.pose.yaw, this.poseTarget.yaw, delta, poseTau);
        this.pose.pitch = lerpExp(this.pose.pitch, this.poseTarget.pitch, delta, poseTau);
        this.pose.roll = lerpExp(this.pose.roll, this.poseTarget.roll, delta, poseTau);
        this.poseEye.x = lerpExp(this.poseEye.x, this.poseTarget.eyeX, delta, poseTau);
        this.poseEye.y = lerpExp(this.poseEye.y, this.poseTarget.eyeY, delta, poseTau);

        if (!this.enabled) return;

        // 暂停只冻结「追目标」的两条通道；头线仍然推进，否则动作会被自己的暂停掐掉。
        if (!this.paused) {
            this.updateCapture(delta);
        }
        this.updateLines(now);

        if (!this.paused) {
            this.updateEye(now, delta);
        }

        const out = this.compose();
        this.write(out);
    }

    debug(): TetherDebug {
        return {
            enabled: this.enabled,
            paused: this.paused,
            level: this.caps.level,
            target: { ...this.target },
            base: { ...this.base },
            line: { ...this.line },
            eye: { ...this.eye },
            out: this.compose(),
            pos: { ...this.basePos },
            mode: this.caps.mode,
            headLine: this.active
                ? {
                      id: this.active.id ?? this.active.axis,
                      elapsed: Math.round(this.activeCurrent),
                      duration: Math.round(this.activeDuration),
                  }
                : null,
            queued: this.queue.length,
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
            this.base.yaw = lerpExp(this.base.yaw, 0, dt, TETHER_LIMITS.captureTau);
            this.base.pitch = lerpExp(this.base.pitch, 0, dt, TETHER_LIMITS.captureTau);
            this.base.roll = lerpExp(this.base.roll, 0, dt, TETHER_LIMITS.captureTau);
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
        this.basePos.x = this.captureImmediate ? u * POSITION_GAIN : lerpExp(this.basePos.x, u * POSITION_GAIN, dt, TETHER_LIMITS.captureTau);
        // v 是屏幕坐标（向下为正）；参数 Y 向上为正，这里不加负号会让“往下拖=往上抬头”。
        this.basePos.y = this.captureImmediate ? v * POSITION_GAIN : lerpExp(this.basePos.y, v * POSITION_GAIN, dt, TETHER_LIMITS.captureTau);

        // NaN 自愈：任何一次非法写入都不能把 basePos 永久污染。
        if (!Number.isFinite(this.basePos.x)) this.basePos.x = u * POSITION_GAIN;
        if (!Number.isFinite(this.basePos.y)) this.basePos.y = v * POSITION_GAIN;

        const soft = 1.4;
        const leanYaw = this.caps.mode === "position" ? 0 : Math.tanh(soft * u) * TETHER_LIMITS.yaw;
        const leanPitch = this.caps.mode === "position" ? 0 : -Math.tanh(soft * v) * TETHER_LIMITS.pitch;
        const roll = Math.tanh(soft * u) * TETHER_LIMITS.roll;

        this.base.yaw = lerpExp(this.base.yaw, this.caps.angleX ? leanYaw : 0, dt, TETHER_LIMITS.captureTau);
        this.base.pitch = lerpExp(this.base.pitch, this.caps.angleY ? leanPitch : 0, dt, TETHER_LIMITS.captureTau);
        this.base.roll = lerpExp(this.base.roll, this.caps.angleZ ? roll : 0, dt, TETHER_LIMITS.captureTau);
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

    private updateEye(now: number, dt: number): void {
        const randomAllowed = this.eyeWander && now > this.eyeManualUntil;
        if (randomAllowed && now >= this.eyeRandomUntil) this.scheduleEyeRandom();
        if (randomAllowed && now >= this.eyeHoldUntil) this.pickRandomEye();

        if (now < this.eyeSaccadeUntil) {
            const k = 0.35;
            this.eye.x += (this.eyeTarget.x - this.eye.x) * k;
            this.eye.y += (this.eyeTarget.y - this.eye.y) * k;
        } else {
            this.eye.x = lerpExp(this.eye.x, this.eyeTarget.x, dt, 0.05);
            this.eye.y = lerpExp(this.eye.y, this.eyeTarget.y, dt, 0.05);
        }
    }

    private scheduleEyeRandom(): void {
        this.eyeRandomUntil = this.clock() + TETHER_LIMITS.holdMin + Math.random() * (TETHER_LIMITS.holdMax - TETHER_LIMITS.holdMin);
        this.eyeHoldUntil = this.eyeRandomUntil;
    }

    private pickRandomEye(): void {
        const x = (Math.random() * 2 - 1) * 0.8;
        const y = (Math.random() * 2 - 1) * 0.5;
        this.eyeTarget = { x, y };
        this.eyeSaccadeUntil = this.clock() + TETHER_LIMITS.saccadeMs;
    }

    private compose(): { yaw: number; pitch: number; roll: number; eyeX: number; eyeY: number } {
        const eyeLeadX = this.eye.x * TETHER_LIMITS.eyeLead * TETHER_LIMITS.eyeLeadYaw;
        const eyeLeadY = this.eye.y * TETHER_LIMITS.eyeLead * TETHER_LIMITS.eyeLeadPitch;

        const yaw = clamp(this.base.yaw + this.pose.yaw + this.line.yaw + this.manual.yaw + eyeLeadX, -TETHER_LIMITS.clampYaw, TETHER_LIMITS.clampYaw);
        const pitch = clamp(this.base.pitch + this.pose.pitch + this.line.pitch + this.manual.pitch + eyeLeadY, -TETHER_LIMITS.clampPitch, TETHER_LIMITS.clampPitch);
        const roll = clamp(this.base.roll + this.pose.roll + this.line.roll + this.manual.roll, -TETHER_LIMITS.clampRoll, TETHER_LIMITS.clampRoll);

        const eyeX = clamp(this.eye.x + this.poseEye.x, -TETHER_LIMITS.eyeX, TETHER_LIMITS.eyeX);
        const eyeY = clamp(this.eye.y + this.poseEye.y, -TETHER_LIMITS.eyeY, TETHER_LIMITS.eyeY);

        const ny = (v: number) => (Number.isFinite(v) ? v : 0);
        return {
            yaw: ny(yaw),
            pitch: ny(pitch),
            roll: ny(roll),
            eyeX: ny(eyeX),
            eyeY: ny(eyeY),
        };
    }

    private write(out: { yaw: number; pitch: number; roll: number; eyeX: number; eyeY: number }): void {
        if (this.caps.angleX) this.host.writeParam(TETHER_PARAMS.angleX, out.yaw);
        if (this.caps.angleY) this.host.writeParam(TETHER_PARAMS.angleY, out.pitch);
        if (this.caps.angleZ) this.host.writeParam(TETHER_PARAMS.angleZ, out.roll);
        if (this.caps.eyeBallX) this.host.writeParam(TETHER_PARAMS.eyeBallX, out.eyeX);
        if (this.caps.eyeBallY) this.host.writeParam(TETHER_PARAMS.eyeBallY, out.eyeY);
        if (this.host.setOffset && this.caps.mode === "position") {
            // 有 Position 参数但常被物理占用：统一用整体位移兜底（观感就是人平移）。
            this.host.setOffset(this.basePos.x, this.basePos.y);
            return;
        }
        if (this.caps.posX) {
            const id = TETHER_POSITION.x.find((n) => this.host.hasParam(n));
            if (id) this.host.writeParam(id, this.basePos.x);
        }
        if (this.caps.posY) {
            const id = TETHER_POSITION.y.find((n) => this.host.hasParam(n));
            if (id) this.host.writeParam(id, this.basePos.y);
        }
    }
}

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
    headLine: { id: string; elapsed: number; duration: number } | null;
    queued: number;
}

/** 提线需要宿主提供的最小能力。 */
export interface TetherHost {
    width(): number;
    height(): number;
    hasParam(id: string): boolean;
    writeParam(id: string, value: number): void;
}

export const TETHER_PARAMS = {
    angleX: "ParamAngleX",
    angleY: "ParamAngleY",
    angleZ: "ParamAngleZ",
    eyeBallX: "ParamEyeBallX",
    eyeBallY: "ParamEyeBallY",
} as const;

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

    private eye = { x: 0, y: 0 };
    private eyeTarget = { x: 0, y: 0 };
    private eyeWander = true;
    private eyeSaccadeUntil = 0;
    private eyeHoldUntil = 0;
    private eyeRandomUntil = 0;
    private eyeManualUntil = 0;

    private lastTick = 0;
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

        let level: TetherLevel;
        if (angleX && angleY && angleZ) level = "full";
        else if (angleX && angleY) level = "noRoll";
        else if (eyeBallX || eyeBallY) level = "eyesOnly";
        else level = "offsetOnly";

        return { angleX, angleY, angleZ, eyeBallX, eyeBallY, level };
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
            this.queue.push(normalized);
            return true;
        }
        this.startLine(normalized, duration);
        return true;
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
        if (this.target.weight <= 0.001) {
            this.base.yaw = lerpExp(this.base.yaw, 0, dt, TETHER_LIMITS.captureTau);
            this.base.pitch = lerpExp(this.base.pitch, 0, dt, TETHER_LIMITS.captureTau);
            this.base.roll = lerpExp(this.base.roll, 0, dt, TETHER_LIMITS.captureTau);
            return;
        }

        const halfW = Math.max(1, this.region.w * 0.3);
        const halfH = Math.max(1, this.region.h * 0.275);
        const u = clamp((this.target.x - this.region.x) / halfW, -1, 1) * this.target.weight;
        const v = clamp((this.target.y - this.region.y) / halfH, -1, 1) * this.target.weight;

        const soft = 1.4;
        const yaw = Math.tanh(soft * u) * TETHER_LIMITS.yaw;
        const pitch = -Math.tanh(soft * v) * TETHER_LIMITS.pitch;
        const roll = Math.tanh(soft * u) * TETHER_LIMITS.roll;

        this.base.yaw = lerpExp(this.base.yaw, this.caps.angleX ? yaw : 0, dt, TETHER_LIMITS.captureTau);
        this.base.pitch = lerpExp(this.base.pitch, this.caps.angleY ? pitch : 0, dt, TETHER_LIMITS.captureTau);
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

        const yaw = clamp(this.base.yaw + this.line.yaw + eyeLeadX, -TETHER_LIMITS.clampYaw, TETHER_LIMITS.clampYaw);
        const pitch = clamp(this.base.pitch + this.line.pitch + eyeLeadY, -TETHER_LIMITS.clampPitch, TETHER_LIMITS.clampPitch);
        const roll = clamp(this.base.roll + this.line.roll, -TETHER_LIMITS.clampRoll, TETHER_LIMITS.clampRoll);

        const eyeX = clamp(this.eye.x, -TETHER_LIMITS.eyeX, TETHER_LIMITS.eyeX);
        const eyeY = clamp(this.eye.y, -TETHER_LIMITS.eyeY, TETHER_LIMITS.eyeY);

        return { yaw, pitch, roll, eyeX, eyeY };
    }

    private write(out: { yaw: number; pitch: number; roll: number; eyeX: number; eyeY: number }): void {
        if (this.caps.angleX) this.host.writeParam(TETHER_PARAMS.angleX, out.yaw);
        if (this.caps.angleY) this.host.writeParam(TETHER_PARAMS.angleY, out.pitch);
        if (this.caps.angleZ) this.host.writeParam(TETHER_PARAMS.angleZ, out.roll);
        if (this.caps.eyeBallX) this.host.writeParam(TETHER_PARAMS.eyeBallX, out.eyeX);
        if (this.caps.eyeBallY) this.host.writeParam(TETHER_PARAMS.eyeBallY, out.eyeY);
    }
}

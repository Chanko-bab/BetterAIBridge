/**
 * Live2D 舞台。
 *
 * 只做一件事：把一个已安装的模型渲染成 canvas，并负责它的尺寸、暂停与释放。
 * 不认智能体、不认页面、不碰 AppService，立绘页怎么摆由 main.ts 决定。
 *
 * 尺寸由挂载的宿主元素驱动（ResizeObserver），而不是 Pixi 的 resizeTo：
 * 控制面板切页时宿主会被整块替换，canvas 需要能从一个宿主搬到另一个宿主。
 *
 * 常量说明：
 * - FIT_RATIO：模型缩到舞台的 94%，留一点呼吸空间。
 * - MAX_DPR：4K 屏上不再乘 3，避免把 4096 贴图又放大一遍。
 * - MEMORY_MB：Cubism 堆，大肥鱼的 moc3 就有 15.7 MiB，默认 16 MB 不够。
 */

import { Tether, type PoseSpec, type PoseState } from "./tether";
import { headLineFor, pickWeighted, poseByPreset, uniformIn } from "./tether-presets";

export type Live2DStageStatus = "loading" | "ready" | "error";

/** 一次可执行的动作：由 Go 的 actions.json 描述，前端只负责播。 */
export interface StageAction {
    id: string;
    kind: "motion" | "expression" | "procedural" | "pose";
    group?: string;
    index?: number;
    name?: string;
    preset?: string;
    ms?: number;
    /** 模型自带动作结束后，回 Idle 前停留的毫秒数。 */
    park?: number;
}

export type ExpressionBlend = "Add" | "Multiply" | "Overwrite";

export interface ExpressionParam {
    id: string;
    value: number;
    /** "Add" | "Multiply" | "Overwrite"；绑定层是字符串，这里放宽类型。 */
    blend?: string;
}

export interface ViewSettings {
    scale: number;
    offsetX: number;
    offsetY: number;
    exprWeight: number;
    ampScale: number;
    /** 微动：随机眨眼、视线、位置漂移（呼吸不做）。 */
    idleMotion: boolean;
}

export interface ExpressionSpec {
    id: string;
    label: string;
    file?: string;
    params?: ExpressionParam[] | null;
    weight?: number;
    /** 隐藏水印这类工具表情：不进语义栏，挂载时自动应用。 */
    utility?: boolean;
    /** 来源级别：vts / cdi / exp / model3 / standard / builtin */
    level?: string;
    /** 来源证据（热键名、文件名或参数名） */
    evidence?: string;
}

export interface Live2DStageOptions {
    host: HTMLElement;
    modelURL: string;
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
     * 把正在播放的语音 analyser 交给模型：引擎自己每帧读音量写嘴型参数。
     * playing=false 时闭嘴（引擎下一帧把值写回 0）。
     */
    setVoiceAnalyser(analyser: AnalyserNode | null, playing: boolean): void;
    applyView(view: ViewSettings): void;
    /** 播一个动作，播完（或被 stopAction 打断）后 resolve。 */
    playAction(action: StageAction, ms?: number): Promise<boolean>;
    /** 打断正在播的动作与程序化轨迹。 */
    stopAction(): void;
    /** 切换表情（互斥、带缓动）。weight=0 等同于清除。 */
    setExpression(id: string, weight?: number, ms?: number): void;
    /** 当前生效的表情 id，没有则为空串。 */
    readonly activeExpression: string;
    /** 模型可用的表情清单（含 utility）。 */
    expressions(): ExpressionSpec[];
    debugExpr(): { id: string; target: number; current: number; ops: number; loading: boolean }[];
    /** 当前嘴型参数值，0～1，给验收脚本用。 */
    debugMouth(): number;
    debugMouthRaw(): { rms: number; db: number; target: number; level: number };
    debugParams(): string[];
    /** 读任一参数当前值，排查表情用。 */
    debugParam(id: string): number;
    /** 模型能力探测：哪些参数真实存在、有哪些表情。 */
    capabilities(): { params: Record<string, boolean>; expressions: Array<{ id: string; level: string }> };
    /** 微动状态，给验收用。 */
    debugIdle(): { blinks: number; busy: boolean; gazeX: number; gazeY: number; driftX: number; posX: number; posY: number; baseX: number; baseY: number };
    /** 头捕：视线目标（像素，舞台坐标系）。weight=0 表示回正。 */
    /** 头捕（独立通道，非鼠标）：只驱动头部基准角。 */
    setHeadCapture(x: number, y: number, weight?: number): void;
    /** 旧名，等价于 setHeadCapture。 */
    setLookTarget(x: number, y: number, weight?: number): void;
    /** 眼线：把注视点移到归一化坐标（-1..1），ms 为 saccade 时长。 */
    setEyeLine(x: number, y: number, ms?: number): void;
    /** 底色姿态（16 姿态）：写一层可保持的偏移，动作叠加在它上面。 */
    setPose(spec: PoseSpec, opts?: { ms?: number }): void;
    /** 清除姿态，回到头捕基准。 */
    clearPose(opts?: { ms?: number }): void;
    /** 当前姿态 id，没有则为 null。 */
    currentPose(): PoseState | null;
    tetherDebug(): Record<string, unknown>;
    tetherCaps(): { level: string; params: Record<string, boolean> };
    dispose(): void;
}

const CORE_TIMEOUT_MS = 3000;
const FIT_RATIO = 0.94;
const MAX_DPR = 2;
const MEMORY_MB = 128;
// 嘴型：默认 1.5 增益会把普通说话推到满张，降到 1.2；权重提到 0.85 更跟手。

let pluginRegistered = false;

async function waitForCore(): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < CORE_TIMEOUT_MS) {
        const core = (window as unknown as { Live2DCubismCore?: unknown }).Live2DCubismCore;
        if (core) return;
        await new Promise((resolve) => setTimeout(resolve, 80));
    }
    throw new Error("Live2D 运行时没有就绪");
}

/** 只做一次预检：没有 WebGL2 就别去加载那 800 KB 的渲染包。 */
export function isLive2DSupported(): boolean {
    try {
        return !!document.createElement("canvas").getContext("webgl2");
    } catch {
        return false;
    }
}

export async function mountLive2DStage(options: Live2DStageOptions): Promise<Live2DStageHandle> {
    options.onStatus?.("loading");

    if (!isLive2DSupported()) {
        throw new Error("这台机器的 WebView2 不支持 WebGL2");
    }
    await waitForCore();

    const [PIXI, engine] = await Promise.all([
        import("pixi.js"),
        import("untitled-pixi-live2d-engine/cubism"),
    ]);

    // 渲染管线只能注册一次，重复 add 会把同一套管线叠两遍。
    if (!pluginRegistered) {
        PIXI.extensions.add(engine.Live2DPlugin);
        pluginRegistered = true;
    }
    engine.configureCubismSDK({ memorySizeMB: MEMORY_MB });

    const canvas = document.createElement("canvas");
    canvas.className = "l2d-canvas";

    // 提线三框调试叠层：红框活动区 / 绿圈头捕 / 蓝框头线 / 灰点眼线。
    // 只画不拦事件，定位跟随真身 tether 的实时状态；Ctrl+Shift+T 开关，选择记忆在 localStorage。
    const debugLayer = document.createElement("div");
    debugLayer.className = "l2d-tether-debug";
    debugLayer.innerHTML =
        '<div class="td-region"></div><div class="td-head"></div><div class="td-line"></div><div class="td-eye"></div>';
    const tdRegion = debugLayer.children[0] as HTMLElement;
    const tdHead = debugLayer.children[1] as HTMLElement;
    const tdLine = debugLayer.children[2] as HTMLElement;
    const tdEye = debugLayer.children[3] as HTMLElement;
    let tetherDebugOn = (() => {
        try {
            return localStorage.getItem("bab.tetherDebug") !== "0";
        } catch {
            return true;
        }
    })();
    const applyDebugLayer = () => {
        debugLayer.classList.toggle("on", tetherDebugOn);
    };
    const onDebugKey = (ev: KeyboardEvent) => {
        if (!ev.ctrlKey || !ev.shiftKey) return;
        if (ev.key !== "T" && ev.key !== "t") return;
        ev.preventDefault();
        tetherDebugOn = !tetherDebugOn;
        try {
            localStorage.setItem("bab.tetherDebug", tetherDebugOn ? "1" : "0");
        } catch {
            // 存不了就只在本次会话生效。
        }
        applyDebugLayer();
    };
    window.addEventListener("keydown", onDebugKey);
    applyDebugLayer();

    // ---- 拖动：绿圈 = 头捕（头的位置），蓝框 = 头线（头部角度），灰点 = 眼线（眼睛视线）。----
    tdHead.dataset.kind = "head";
    tdLine.dataset.kind = "line";
    tdEye.dataset.kind = "eye";
    const clampNum = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    const lastCap = { x: 0, y: 0 };
    const lastBox = { x: 0, y: 0 };
    let dragKind: "head" | "line" | "eye" | null = null;
    const stagePoint = (ev: PointerEvent): { x: number; y: number } => {
        const rc = canvas.getBoundingClientRect();
        return {
            x: ((ev.clientX - rc.left) * app.screen.width) / Math.max(1, rc.width),
            y: ((ev.clientY - rc.top) * app.screen.height) / Math.max(1, rc.height),
        };
    };
    const onDragDown = (ev: PointerEvent) => {
        if (!tetherDebugOn) return;
        const kind = (ev.currentTarget as HTMLElement).dataset.kind;
        dragKind = kind === "head" || kind === "line" ? kind : "eye";
        try {
            (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
        } catch {
            // 捕获失败也继续拖，只是可能丢帧。
        }
        ev.preventDefault();
        ev.stopPropagation();
    };
    const onDragMove = (ev: PointerEvent) => {
        if (!dragKind) return;
        const p = stagePoint(ev);
        if (dragKind === "head") {
            // 头捕：半径限制——整圆不能离开红框。
            const r = tether.getRegion();
            const rad = r.h / 4; // 绿圈半径 = 蓝框高 / 2 = 红框高 / 4
            tether.setHeadCapture(
                clampNum(p.x, r.x - r.w / 2 + rad, r.x + r.w / 2 - rad),
                clampNum(p.y, r.y - r.h / 2 + rad, r.y + r.h / 2 - rad),
                1,
            );
            return;
        }
        if (dragKind === "line") {
            // 头线：把指针在红框内的位置换算成目标角度，反解出手动通道。
            const r = tether.getRegion();
            const nx = clampNum((p.x - r.x) / Math.max(1, r.w / 2 - r.w / 4), -1, 1);
            const ny = clampNum((p.y - r.y) / Math.max(1, r.h / 2 - r.h / 4), -1, 1);
            const d = tether.debug();
            tether.setHeadLine(
                nx * 22 - d.line.yaw - d.pose.yaw,
                -ny * 12 - d.line.pitch - d.pose.pitch,
            );
            return;
        }
        // 眼线：蓝框子级，按蓝框内位置反算 eyeball。
        const r = tether.getRegion();
        const kx = Math.max(1, r.w / 4 - 6.5);
        const ky = Math.max(1, r.h / 4 - 6.5);
        tether.setEyeLine(
            clampNum((p.x - lastBox.x) / kx, -0.95, 0.95),
            clampNum(-(p.y - lastBox.y) / ky, -0.75, 0.75),
            60,
        );
    };
    const onDragUp = () => {
        dragKind = null;
    };
    tdHead.addEventListener("pointerdown", onDragDown);
    tdLine.addEventListener("pointerdown", onDragDown);
    tdEye.addEventListener("pointerdown", onDragDown);
    tdEye.addEventListener("dblclick", () => {
        tether.setEyeLine(0, 0, 120);
    });
    tdHead.addEventListener("dblclick", () => {
        const r = tether.getRegion();
        tether.setHeadCapture(r.x, r.y, 1);
    });
    tdLine.addEventListener("dblclick", () => {
        // 双击蓝框 = 清掉手动角度（蓝框回到「动作线 + 姿态」的合成位置）。
        tether.setHeadLine(0, 0);
    });
    window.addEventListener("pointermove", onDragMove);
    window.addEventListener("pointerup", onDragUp);

    const app = new PIXI.Application();
    await app.init({
        canvas,
        width: Math.max(1, options.host.clientWidth),
        height: Math.max(1, options.host.clientHeight),
        autoDensity: true,
        resolution: Math.min(window.devicePixelRatio || 1, MAX_DPR),
        backgroundAlpha: 0,
        antialias: true,
        preference: "webgl",
        autoStart: false,
    });

    const model = await engine.Live2DModel.from(options.modelURL, {
        textureOptions: { lod: "single-auto" },
        anchorMode: "drawable",
        autoInteract: false,
        // 眨眼由微动层自己驱动：引擎的间隔既不可控，也没法在动作/表情占用眼睛时让位。
        eyeBlink: false,
        motionPreload: engine.MotionPreloadStrategy.IDLE,
    });

    model.anchor.set(0.5, 1);
    app.stage.addChild(model);

    // 嘴型：引擎自带的 lip sync 用 addParameterValueById（累加），实测一帧就顶到 1 并卡住，
    // 所以关掉它，改在 beforeModelUpdate 里「绝对赋值」。这个事件正好在 model.update() 之前，
    // 参数能参与本帧变形；随后 loadParameters() 会还原基准，不会跨帧累积。
    type MouthWiring = {
        ids: string[];
        set: (value: number) => void;
        read: () => number;
    };
    const internal = model.internalModel as unknown as {
        lipSync: boolean;
        getIdSafe(id: string): unknown;
        motionManager: { lipSyncIds: string[] };
        on(event: string, fn: () => void): void;
        idManager: { getString(id: unknown): string };
        coreModel: {
            getParameterIndex(id: unknown): number;
            getParameterValueById(id: unknown): number;
            setParameterValueById(id: unknown, value: number, weight?: number): void;
            getParameterCount(): number;
            getParameterId(index: number): unknown;
        };
    };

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
        // 关掉引擎的累加式嘴型，避免和下面的绝对赋值打架。
        internal.lipSync = false;
        return {
            ids,
            set: (value: number) => {
                for (const id of ids) {
                    try {
                        internal.coreModel.setParameterValueById(internal.getIdSafe(id), value);
                    } catch {
                        // 单个参数失败不影响其它参数。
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

    const paramIds = {
        angleX: String(internal.getIdSafe("ParamAngleX")),
        angleY: String(internal.getIdSafe("ParamAngleY")),
        angleZ: String(internal.getIdSafe("ParamAngleZ")),
        bodyZ: String(internal.getIdSafe("ParamBodyAngleZ")),
        eyeX: String(internal.getIdSafe("ParamEyeBallX")),
        eyeY: String(internal.getIdSafe("ParamEyeBallY")),
        eyeL: String(internal.getIdSafe("ParamEyeLOpen")),
        eyeR: String(internal.getIdSafe("ParamEyeROpen")),
    };
    // 本帧已被动作/表情占用的参数下标；微动层看到就不再写。
    const paramMask = new Set<number>();
    // 引擎对未知 id 的 getParameterIndex 会返回 0，必须回读 id 校验才算真的存在。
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
    const hasParam = (id: unknown): boolean => verifiedParamIndex(String(id)) >= 0;
    const setParam = (id: unknown, value: number) => {
        try {
            internal.coreModel.setParameterValueById(id, value);
        } catch {
            // 单参数失败不影响别的。
        }
    };

    /** 程序化微动作：一条缓动轨迹，t 从 0 到 1。 */
    let procedural: {
        until: number;
        ms: number;
        fn: (t: number) => void;
        nudge?: (t: number) => { dx: number; dy: number };
    } | null = null;
    // 每次 playAction 递增；被 stopAction 打断时旧调用返回 false。
    let actionSeq = 0;
    // 正在播的动作/表情数量，微动据此让位。
    let actionPlaying = 0;
    let actionNudge: { dx: number; dy: number } | null = null;

    type ProcShape = "pulse" | "wave2";
    type ProcPreset = {
        axis: string;
        amp: number;
        ampRange: [number, number];
        burst: number;
        dur: number;
        durRange: [number, number];
        attack: [number, number];
        shape: ProcShape;
        eye?: string;
        eyeAmp?: number;
        axis2?: string;
        axis2Amp?: number;
    };

    // 基准值按「一眼能看出、但不夸张」定；每次播放再在范围内采样。
    const proceduralPresets: Record<string, ProcPreset> = {
        nod: { axis: paramIds.angleY, amp: -10, ampRange: [0.72, 1.18], burst: 0.15, dur: 420, durRange: [0.82, 1.25], attack: [0.3, 0.45], shape: "pulse" },
        shake: { axis: paramIds.angleX, amp: 13, ampRange: [0.75, 1.15], burst: 0.1, dur: 620, durRange: [0.85, 1.2], attack: [0.2, 0.3], shape: "wave2" },
        look_left: { axis: paramIds.angleX, amp: -18, ampRange: [0.8, 1.1], burst: 0.05, dur: 900, durRange: [0.9, 1.15], attack: [0.35, 0.5], shape: "pulse", eye: paramIds.eyeX, eyeAmp: -0.7 },
        look_right: { axis: paramIds.angleX, amp: 18, ampRange: [0.8, 1.1], burst: 0.05, dur: 900, durRange: [0.9, 1.15], attack: [0.35, 0.5], shape: "pulse", eye: paramIds.eyeX, eyeAmp: 0.7 },
        tilt: { axis: paramIds.angleZ, amp: 3.6, ampRange: [0.7, 1.1], burst: 0.1, dur: 700, durRange: [0.9, 1.15], attack: [0.3, 0.45], shape: "pulse" },
    sway: { axis: paramIds.bodyZ, amp: 9, ampRange: [0.7, 1.25], burst: 0.2, dur: 1400, durRange: [0.85, 1.2], attack: [0.25, 0.4], shape: "wave2", axis2: paramIds.angleZ, axis2Amp: 4 },
    };

    const limits = new Map<string, { min: number; max: number }>();
    const limitFor = (id: string) => {
        if (!id) return { min: -180, max: 180 };
        const hit = limits.get(id);
        if (hit) return hit;
        let min = -180;
        let max = 180;
        try {
            const raw = internal.coreModel as unknown as {
                getParameterIndex(x: unknown): number;
                getParameterMinimumValueByIndex(i: number): number;
                getParameterMaximumValueByIndex(i: number): number;
            };
            const idx = raw.getParameterIndex(internal.getIdSafe(id));
            if (idx >= 0) {
                min = raw.getParameterMinimumValueByIndex(idx);
                max = raw.getParameterMaximumValueByIndex(idx);
            }
        } catch {
            // 参数读不到就用默认角度，不打断动作。
        }
        const value = { min, max };
        limits.set(id, value);
        return value;
    };
    const writeParam = (id: string, value: number) => {
        if (!id || !hasParam(id)) return;
        const { min, max } = limitFor(id);
        const pad = (max - min) * 0.06;
        setParam(id, Math.max(min + pad, Math.min(max - pad, value)));
    };

    let lastProcSig = "";

    // 幅度三档（小/中/大）与拍数概率：同一种点头/摇头每次都不完全一样。
    const AMP_TIERS = [
        { lo: 0.72, hi: 0.9, w: 0.55 },
        { lo: 0.9, hi: 1.06, w: 0.3 },
        { lo: 1.06, hi: 1.18, w: 0.15 },
    ] as const;
    const BEAT_WEIGHTS: Record<string, Array<[number, number]>> = {
        nod: [[1, 0.6], [2, 0.3], [3, 0.1]],
        shake: [[1, 0.3], [2, 0.45], [3, 0.25]],
    };
    /** 拍数越多、动作越长（索引 = 拍数 - 1）。 */
    const BEAT_DUR: Record<string, number[]> = {
        nod: [1, 1.75, 2.4],
        shake: [1, 1.8, 2.5],
    };

    const planProcedural = (preset: ProcPreset, name: string) => {
        const tierIdx = pickWeighted(
            AMP_TIERS.map((tier, i) => ({ value: i, weight: tier.w })),
            Math.random(),
        );
        const tier = AMP_TIERS[tierIdx];
        const amp = preset.amp * uniformIn(tier.lo, tier.hi, Math.random()) * view.ampScale;
        const beatTable = BEAT_WEIGHTS[name];
        const beats = beatTable
            ? pickWeighted(
                  beatTable.map(([b, w]) => ({ value: b, weight: w })),
                  Math.random(),
              )
            : 1;
        const beatDur = BEAT_DUR[name]?.[beats - 1] ?? 1;
        let dur = Math.round(
            preset.dur * beatDur * (1 + 0.06 * tierIdx) * uniformIn(0.95, 1.05, Math.random()),
        );
        let sig = `${Math.round(amp)}:${beats}:${dur}`;
        for (let i = 0; i < 3 && sig === lastProcSig; i += 1) {
            dur = Math.round(
                preset.dur * beatDur * (1 + 0.06 * tierIdx) * uniformIn(0.95, 1.05, Math.random()),
            );
            sig = `${Math.round(amp)}:${beats}:${dur}`;
        }
        lastProcSig = sig;
        const attack = uniformIn(preset.attack[0], preset.attack[1], Math.random());
        const ratio = amp / preset.amp;
        const eyeAmp = preset.eyeAmp ? preset.eyeAmp * ratio : 0;
        const axis2Amp = preset.axis2Amp ? preset.axis2Amp * ratio : 0;
        const fn = (t: number) => {
            // 起手快、回落慢：t < attack 时升，之后回落，四分之一正弦收口。
            const ramp = t < attack ? t / attack : (1 - t) / (1 - attack);
            const e = Math.sin((Math.PI / 2) * Math.max(0, Math.min(1, ramp)));
            const wave = preset.shape === "wave2" ? Math.sin(2 * Math.PI * t) : 1;
            writeParam(preset.axis, amp * e * wave);
            if (preset.eye) writeParam(preset.eye, eyeAmp * e);
            if (preset.axis2) writeParam(preset.axis2, axis2Amp * e * wave);
        };
        return { dur, fn, amp, attack, beats };
    };

    let voiceAnalyser: AnalyserNode | null = null;
    let voicePlaying = false;
    let mouthLevel = 0;
    // 静音计时：连续 120 ms 没有音量就直接闭嘴，不等缓动衰减。
    let silentSince = 0;
    let lastDebug = { rms: 0, db: -120, target: 0, level: 0 };
    let mouthSamples: Float32Array<ArrayBuffer> | null = null;

    /** 读 analyser 的时域 RMS：语音大概 0.02～0.15，乘 8 后落在 0.16～1。 */
    const readVoiceLevel = (): number => {
        if (!voicePlaying || !voiceAnalyser) return 0;
        try {
            if (!mouthSamples || mouthSamples.length !== voiceAnalyser.fftSize) {
                mouthSamples = new Float32Array(voiceAnalyser.fftSize);
            }
            voiceAnalyser.getFloatTimeDomainData(mouthSamples);
            let sum = 0;
            for (let i = 0; i < mouthSamples.length; i += 1) sum += mouthSamples[i] * mouthSamples[i];
            const rms = Math.sqrt(sum / mouthSamples.length);
            if (rms < 1e-5) {
                lastDebug = { rms, db: -120, target: 0, level: mouthLevel };
                return 0;
            }
            // 人声的 RMS 跨度很大，直接线性放大会一直顶到 1；改按 dBFS 映射：
            // -46 dB 以下闭嘴，-46～-6 dB 线性张开，再往上封顶。
            const db = 20 * Math.log10(rms);
            const target = Math.min(1, Math.max(0, (db + 46) / 40));
            lastDebug = { rms, db, target, level: mouthLevel };
            return target;
        } catch {
            return 0;
        }
    };

    internal.on("beforeModelUpdate", () => {
        if (procedural) {
            const now = performance.now();
            if (now >= procedural.until) {
                procedural = null;
                actionNudge = null;
            } else {
                const t = 1 - (procedural.until - now) / procedural.ms;
                const clamped = Math.max(0, Math.min(1, t));
                procedural.fn(clamped);
                actionNudge = procedural.nudge ? procedural.nudge(clamped) : null;
            }
        }
    });

    // ---- 表情层：语义 id → exp3 参数 / 标准参数，互斥、带缓动。 ----
    const exprSpecs = options.expressions ?? [];
    type ExprState = { ops: ExpressionParam[] | null; target: number; current: number; ms: number; loading: boolean };
    const exprState = new Map<string, ExprState>();
    const modelBase = options.modelURL.slice(0, options.modelURL.lastIndexOf("/") + 1);

    const exprParamIndex = (id: string): number => verifiedParamIndex(id);
    const exprReadParam = (idx: number): number => {
        try {
            const core = internal.coreModel as unknown as { getParameterValueByIndex(i: number): number };
            return core.getParameterValueByIndex(idx);
        } catch {
            return 0;
        }
    };
    const exprWriteParam = (idx: number, value: number): void => {
        try {
            const core = internal.coreModel as unknown as { setParameterValueByIndex(i: number, v: number): void };
            core.setParameterValueByIndex(idx, value);
        } catch {
            // 写不进去就保持原状，不能影响整帧。
        }
    };

    const loadExpressionOps = async (id: string, spec: ExpressionSpec) => {
        const st = exprState.get(id);
        if (!st || !spec.file || st.loading) return;
        st.loading = true;
        try {
            const res = await fetch(modelBase + spec.file);
            if (!res.ok) throw new Error("HTTP " + res.status);
            const raw = (await res.json()) as { Parameters?: Array<{ Id?: string; Value?: number; Blend?: string }> };
            const ops: ExpressionParam[] = [];
            for (const item of raw.Parameters ?? []) {
                if (!item.Id || typeof item.Value !== "number") continue;
                const blend = item.Blend === "Multiply" || item.Blend === "Overwrite" ? item.Blend : "Add";
                ops.push({ id: item.Id, value: item.Value, blend: blend as ExpressionBlend });
            }
            st.ops = ops;
        } catch (err) {
            // 表情文件坏了不该影响模型：留空并记一笔。
            st.ops = [];
            console.warn("live2d: 表情读取失败", spec.id, err);
        } finally {
            st.loading = false;
        }
    };

    let lastExprAt = performance.now();
    internal.on("beforeModelUpdate", () => {
        if (exprState.size === 0) return;
        const now = performance.now();
        const dt = Math.min(0.1, (now - lastExprAt) / 1000);
        lastExprAt = now;
        type Acc = { add: number; mul: number; over: number | null };
        const acc = new Map<number, Acc>();
        for (const st of exprState.values()) {
            if (Math.abs(st.target - st.current) < 0.002) {
                st.current = st.target;
                if (st.current === 0) continue;
            } else {
                const tau = Math.max(0.05, st.ms / 3000);
                st.current += (st.target - st.current) * (1 - Math.exp(-dt / tau));
            }
            if (!st.ops) continue;
            for (const op of st.ops) {
                const idx = exprParamIndex(op.id);
                if (idx < 0) continue;
                const slot = acc.get(idx) ?? { add: 0, mul: 1, over: null };
                if (op.blend === "Multiply") {
                    slot.mul *= 1 + (op.value - 1) * st.current;
                } else if (op.blend === "Overwrite") {
                    const prev = slot.over ?? 0;
                    slot.over = prev * (1 - st.current) + op.value * st.current;
                } else {
                    slot.add += op.value * st.current;
                }
                acc.set(idx, slot);
            }
        }
        for (const [idx, slot] of acc) {
            let value = exprReadParam(idx);
            if (slot.over !== null) value = slot.over;
            value = (value + slot.add) * slot.mul;
            exprWriteParam(idx, value);
            paramMask.add(idx);
        }
    });

    if (mouth) {
        internal.on("beforeModelUpdate", () => {
            const target = readVoiceLevel();
            // 起口快、收口也快：0.32 约 150 ms 归零，避免停顿处半张嘴。
            mouthLevel += (target - mouthLevel) * (target > mouthLevel ? 0.6 : 0.32);
            if (target > 0.01) silentSince = 0;
            else if (!silentSince) silentSince = performance.now();
            if (target === 0 && silentSince && performance.now() - silentSince >= 120) mouthLevel = 0;
            if (mouthLevel < 0.004) mouthLevel = 0;
            mouth.set(mouthLevel);
        });
    }

    let view: ViewSettings = { scale: 1, offsetX: 0, offsetY: 0, exprWeight: 1, ampScale: 1, idleMotion: true };

    // ---- 微动层：眨眼、视线、位置漂移（呼吸不做，位置漂移可在「显示」里关） ----
    const rand = (a: number, b: number) => a + Math.random() * (b - a);
    const eyeL = exprParamIndex(paramIds.eyeL);
    const eyeR = exprParamIndex(paramIds.eyeR);
    const micro = {
        blinks: 0,
        blinkAt: 0,
        blinkStart: -1,
        blinkDur: 0,
        blinkNext: 0,
        gazeAt: 0,
        gazeStart: 0,
        gazeFromX: 0,
        gazeFromY: 0,
        gazeToX: 0,
        gazeToY: 0,
        driftAt: 0,
        driftStart: 0,
        driftDur: 0,
        driftX: 0,
        driftY: 0,
    };
    const motionBusy = (): boolean => actionPlaying > 0;
    const writeIdx = (idx: number, value: number) => {
        if (idx < 0 || paramMask.has(idx)) return;
        try {
            (internal.coreModel as unknown as { setParameterValueByIndex(i: number, v: number): void }).setParameterValueByIndex(idx, value);
            paramMask.add(idx);
        } catch {
            // 写不进去就算了，不能影响整帧。
        }
    };

    // ---- 提线：头捕 / 眼线 ----
    // 活动区按模型上半身算：三个头宽、头顶到胸口，换模型/改大小都跟着走。
    const headRegion = () => {
        // 活动区 = 头部范围，比例对齐手绘图：高 = 绘制高 × 0.28、宽 = 高 × 1.25，上沿贴住绘制顶。
        // 绘制高 = 舞台高 × 0.94（fit 的约定）；用 baseX/baseY（滑杆基准）而不是 model.position，
        // 拖动头捕时红框不会跟着跑。
        const H = app.screen.height * 0.94;
        const h = Math.max(120, Math.min(H * 0.28, app.screen.width * 0.72));
        return {
            x: baseX || app.screen.width / 2,
            y: (baseY || app.screen.height) - H + h / 2,
            w: h * 1.25,
            h,
        };
    };
    const tether = new Tether({
        width: () => app.screen.width,
        height: () => app.screen.height,
        hasParam: (id) => exprParamIndex(id) >= 0,
        writeParam: (id, v) => writeIdx(exprParamIndex(id), v),
        // 模型没有接骨架的位置参数时，用整体位移兜底（与调试台同一套）。
        setOffset: (x, y) => { tetherOffsetX = x; tetherOffsetY = y; },
    });
    tether.setLineCooldown(true);
    let tetherLast = performance.now();

    internal.on("beforeModelUpdate", () => {
        const now = performance.now();
        if (view.idleMotion) {
            const busy = motionBusy();

            // 眨眼：2.5～6.5 秒一次，15% 概率连眨；闭合 60 ms、张开 80 ms。
            if (!busy && now >= micro.blinkAt) {
                micro.blinks += 1;
                micro.blinkStart = now;
                micro.blinkDur = 140;
                micro.blinkNext = now + rand(2500, 6500);
                if (Math.random() < 0.15) micro.blinkNext = now + micro.blinkDur + rand(180, 260);
                micro.blinkAt = micro.blinkNext;
            }
            if (micro.blinkStart >= 0) {
                const t = (now - micro.blinkStart) / micro.blinkDur;
                if (t >= 1) {
                    micro.blinkStart = -1;
                    if (eyeL >= 0) writeIdx(eyeL, 1);
                    if (eyeR >= 0) writeIdx(eyeR, 1);
                } else {
                    // 60/140 时间闭合，其余张开。
                    const close = t < 0.43 ? t / 0.43 : 1 - (t - 0.43) / 0.57;
                    const v = Math.max(0, 1 - close);
                    if (eyeL >= 0) writeIdx(eyeL, v);
                    if (eyeR >= 0) writeIdx(eyeR, v);
                }
            }

            // 位置漂移：10～20 秒一次，4 秒正弦往返，幅度 ±1.5% 宽 / ±1% 高。
            if (now >= micro.driftAt) {
                micro.driftAt = now + rand(10000, 20000);
                micro.driftStart = now;
                micro.driftDur = 4000;
                micro.driftX = rand(-0.02, 0.02) * app.screen.width;
                micro.driftY = rand(-0.012, 0.012) * app.screen.height;
            }
        } else if (micro.blinkStart >= 0) {
            micro.blinkStart = -1;
        }
        // 头捕 / 眼线交给提线层：放在微动分支外，关掉「微动」后拖动依然生效。
        const tdt = Math.max(0, Math.min(0.1, (now - tetherLast) / 1000));
        tetherLast = now;
        tether.setPaused(motionBusy());
        tether.update(tdt, now);
        // 位置：漂移 + 动作位移 + 提线头捕位移，每帧绝对写一次。
        placeModel(now);
        drawTetherDebug();
        // 掩码每帧清空：下一帧由各层重新声明自己占用的参数。
        paramMask.clear();
    });

    const capabilities = () => {
        const params: Record<string, boolean> = {};
        for (const id of ["ParamEyeLOpen", "ParamEyeROpen", "ParamEyeBallX", "ParamEyeBallY", "ParamAngleX", "ParamAngleY", "ParamAngleZ", "ParamBodyAngleZ", "ParamMouthOpenY"]) {
            params[id] = exprParamIndex(id) >= 0;
        }
        return {
            params,
            expressions: exprSpecs.map((x) => ({ id: x.id, level: x.level ?? "" })),
        };
    };

    // 模型自身高度（scale=1 时），每次 resize 只按高度重算缩放。
    const baseHeight = Math.max(1, model.height);

    let baseX = 0;
    let baseY = 0;
    let tetherOffsetX = 0;
    let tetherOffsetY = 0;
    const fit = () => {
        const width = app.screen.width;
        const height = app.screen.height;
        if (!width || !height) return;
        // 只按高度适配：大小滑杆只改舞台高度，舞台宽度保持列宽不变。
        const scale = (height / baseHeight) * FIT_RATIO;
        model.scale.set(scale);
        baseX = width / 2 + view.offsetX;
        baseY = height + view.offsetY;
        model.position.set(baseX, baseY);
    };

    // 位置合成：滑杆基准 + 漂移（仅微动开）+ 动作位移 + 头捕位移（±12% 宽 / ±6% 高）。
    const placeModel = (now: number) => {
        const dt2 = Math.min(1, Math.max(0, (now - micro.driftStart) / micro.driftDur));
        const env = view.idleMotion && dt2 < 1 ? Math.sin(Math.PI * dt2) : 0;
        const ndx = actionNudge?.dx ?? 0;
        const ndy = actionNudge?.dy ?? 0;
        // 位移幅度跟活动区走：拖到红框边缘 = 头走到红框边缘（随立绘大小同步放大/缩小）。
        const region = tether.getRegion();
        const ox = tetherOffsetX * (region.w / 2);
        const oy = tetherOffsetY * (region.h / 2);
        model.position.set(baseX + micro.driftX * env + ndx + ox, baseY + micro.driftY * env + ndy + oy);
    };

    // 提线三框叠层：直接用 tether.debug() 的实时状态摆四个元素。
    // 层级：灰点 > 绿圈 > 蓝框 > 红框（红框只当边界，不接指针）。
    // 眼线是头线的子级：灰点画在蓝框内，随蓝框（角度）一起移动。
    const drawTetherDebug = () => {
        if (!tetherDebugOn || !host) return;
        const d = tether.debug();
        const r = d.region;
        tdRegion.style.left = `${r.x - r.w / 2}px`;
        tdRegion.style.top = `${r.y - r.h / 2}px`;
        tdRegion.style.width = `${r.w}px`;
        tdRegion.style.height = `${r.h}px`;

        // 蓝框「头线」：红框的一半（面积 1/4）。位置 = 红框中心 + 角度合成值在红框内的投影，
        // 合成值 = 手动 + 动作线 + 姿态（头捕 base 不归蓝框管，归绿圈）。
        const bw = r.w / 2;
        const bh = r.h / 2;
        const nx = clampNum((d.manual.yaw + d.line.yaw + d.pose.yaw) / 22, -1, 1);
        const ny = clampNum(-(d.manual.pitch + d.line.pitch + d.pose.pitch) / 12, -1, 1);
        const bx = r.x + nx * (r.w / 2 - bw / 2);
        const by = r.y + ny * (r.h / 2 - bh / 2);
        lastBox.x = bx;
        lastBox.y = by;
        tdLine.style.left = `${bx - bw / 2}px`;
        tdLine.style.top = `${by - bh / 2}px`;
        tdLine.style.width = `${bw}px`;
        tdLine.style.height = `${bh}px`;

        // 绿圈「头捕」：直径 = 蓝框高（短边），中心 = 头捕点（CSS translate(-50%,-50%) 居中）。
        lastCap.x = d.target.x;
        lastCap.y = d.target.y;
        tdHead.style.left = `${lastCap.x}px`;
        tdHead.style.top = `${lastCap.y}px`;
        tdHead.style.width = `${bh}px`;
        tdHead.style.height = `${bh}px`;

        // 灰点「眼线」：蓝框子级。eyeX 向右、eyeY 向上（屏幕 y 向下，纵向取负）。
        const m = 6.5;
        const ex = bx + clampNum(d.out.eyeX / 0.95, -1, 1) * (bw / 2 - m);
        const ey = by - clampNum(d.out.eyeY / 0.75, -1, 1) * (bh / 2 - m);
        tdEye.style.left = `${ex}px`;
        tdEye.style.top = `${ey}px`;
    };

    // 初始按暂停算：attach() 里的 setPaused(false) 负责真正启动 ticker。
    let paused = true;
    let disposed = false;
    let host: HTMLElement | null = null;

    // 舞台高度由画布撑开（不再固定）。基准高度只在挂载/窗口尺寸变化时量一次：
    // 用 getBoundingClientRect().top 每次实时算会被页面滚动带偏，形成「越滚越高」的正反馈。
    // 1.0 = 铺满舞台宽度、需要向下滚动查看的观感（等价于之前的 1.6 绝对尺寸）。
    const BASE_SCALE = 1.6;

    let baseHeightCache = 0;
    const stageBaseHeight = () => {
        if (baseHeightCache > 0) return baseHeightCache;
        const top = host ? host.getBoundingClientRect().top : 0;
        baseHeightCache = Math.max(300, Math.round(window.innerHeight - top - 16));
        return baseHeightCache;
    };

    const applySize = () => {
        if (disposed || !host) return;
        // 宽度铺满舞台；高度 = 基准高 × scale，超出部分交给外层页面滚，不在舞台里滚。
        const width = Math.max(160, Math.round(host.clientWidth));
        const height = Math.max(240, Math.round(stageBaseHeight() * BASE_SCALE * view.scale));
        if (width < 2 || height < 2) return;
        app.renderer.resize(width, height);
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
        fit();
        tether.setRegion(headRegion());
    };

    const observer = new ResizeObserver(() => applySize());
    const onWindowResize = () => { baseHeightCache = 0; applySize(); };
    window.addEventListener("resize", onWindowResize);

    const handle: Live2DStageHandle = {
        canvas,
        get isReady() {
            return !disposed;
        },
        attach(target: HTMLElement) {
            if (disposed) return;
            host = target;
            if (canvas.parentElement !== target) target.appendChild(canvas);
            if (debugLayer.parentElement !== target) target.appendChild(debugLayer);
            observer.disconnect();
            observer.observe(target);
            handle.setPaused(false);
            applySize();
        },
        detach() {
            if (disposed) return;
            handle.setPaused(true);
            observer.disconnect();
            host = null;
            canvas.remove();
            debugLayer.remove();
        },
        resize() {
            applySize();
        },
        setPaused(value: boolean) {
            if (disposed || paused === value) return;
            paused = value;
            if (value) app.ticker.stop();
            else app.ticker.start();
        },
        applyView(next: ViewSettings) {
            view = {
                scale: Math.max(0.6, Math.min(1.6, next.scale || 1)),
                offsetX: Math.max(-120, Math.min(120, next.offsetX || 0)),
                offsetY: Math.max(-120, Math.min(120, next.offsetY || 0)),
                exprWeight: Math.max(0.3, Math.min(1, next.exprWeight || 1)),
                ampScale: Math.max(0.6, Math.min(1.5, next.ampScale || 1)),
                idleMotion: next.idleMotion !== false,
            };
            applySize();
        },
        async playAction(action: StageAction, ms?: number) {
            if (disposed) return false;
            handle.stopAction();
            const seq = actionSeq;
            if (action.kind === "procedural") {
                const preset = action.preset || action.id;
                const def = proceduralPresets[preset];
                if (!def) return false;
                const plan = planProcedural(def, preset);
                // 程序化动作的时长完全由 plan 决定（拍数/幅度/速度），actions.json 的 ms 只作展示参考。
                const duration = plan.dur;
                // 头类预设统一走提线的头线通道；sway 这类身体动作仍由 plan.fn 直接写。
                const headline = headLineFor(preset, plan);
                if (headline) tether.enqueue(headline);
                // 有些模型（VTube 导出）参数存在但没接进骨架，写 ParamAngle 不动；
                // 这里给一个几像素的整体位移做兜底，保证「点了有反应」。
                const nudge = (t: number) => {
                    const e = Math.sin(Math.PI * Math.min(1, Math.max(0, t)));
                    switch (preset) {
                        case "nod": return { dx: 0, dy: 6 * e };
                        case "shake": return { dx: 7 * Math.sin(2 * Math.PI * t) * e, dy: 0 };
                        case "look_left": return { dx: -6 * e, dy: 0 };
                        case "look_right": return { dx: 6 * e, dy: 0 };
                        case "sway": return { dx: 8 * e, dy: 0 };
                        default: return { dx: 0, dy: 0 };
                    }
                };
                const track = { until: performance.now() + duration, ms: duration, fn: headline ? () => {} : plan.fn, nudge };
                procedural = track;
                actionPlaying += 1;
                try {
                    await new Promise((resolve) => setTimeout(resolve, duration));
                } finally {
                    actionPlaying = Math.max(0, actionPlaying - 1);
                }
                // 不用 procedural === track 判断：到点那一帧 rAF 会先把 procedural 清掉。
                const completed = actionSeq === seq;
                if (completed) procedural = null;
                return completed;
            }
            if (action.kind === "pose") {
                // 保持型姿态：状态语义，立刻生效，不占忙闸门。
                if (!action.preset || action.preset === "none") {
                    tether.clearPose();
                    return true;
                }
                const spec = poseByPreset(action.preset);
                if (!spec) return false;
                tether.setPose(spec);
                return true;
            }
            if (action.kind === "motion") {
                const group = action.group || "";
                if (!group) return false;
                let played = false;
                try {
                    played = await model.motion(group, action.index ?? 0, engine.MotionPriority.FORCE);
                } catch {
                    return false;
                }
                if (!played) return false;
                // model.motion() 在动作开始时 resolve，不会在结束时通知；
                // 时长取 Motion 对象自己的 getDuration()（秒），循环动作返回 -1 时退回 actions.json 的快照。
                let duration = Math.max(300, action.ms || ms || 2500);
                try {
                    const mm = (internal as unknown as {
                        motionManager?: { motionGroups?: Record<string, Array<{ getDuration?: () => number }>> };
                    }).motionManager;
                    const list = mm?.motionGroups?.[group];
                    const motion = list?.[action.index ?? 0];
                    const seconds = motion?.getDuration?.();
                    if (typeof seconds === "number" && seconds > 0.2) duration = Math.round(seconds * 1000);
                } catch {
                    // 拿不到就用快照值。
                }
                actionPlaying += 1;
                try {
                    await new Promise((resolve) => setTimeout(resolve, duration));
                    // 动作文件自带 Loop:true（Hiyori 的 TapBody 就是），引擎会一直转；
                    // exec 类动作按「一次性」处理，到点主动停掉，交给 Idle。
                    if (actionSeq === seq) {
                        try {
                            (internal as unknown as { motionManager?: { stopAllMotions(): void } })
                                .motionManager?.stopAllMotions();
                        } catch {
                            // 停不掉就让它转完这一轮。
                        }
                    }
                } finally {
                    actionPlaying = Math.max(0, actionPlaying - 1);
                }
                if (action.park && action.park > 0) {
                    await new Promise((resolve) => setTimeout(resolve, action.park));
                }
                return actionSeq === seq;
            }
            if (action.kind === "expression") {
                // 表情是状态，立刻返回，不占忙。
                const wanted = action.name ?? action.id;
                const spec = exprSpecs.find((x) => x.id === wanted || x.label === wanted);
                if (spec) {
                    handle.setExpression(spec.id, 1, 260);
                    return true;
                }
                try {
                    await model.expression(wanted);
                    return true;
                } catch {
                    return false;
                }
            }
            return false;
        },
        stopAction() {
            if (disposed) return;
            actionSeq += 1;
            procedural = null;
            actionNudge = null;
            try {
                (model.internalModel as unknown as { motionManager?: { stopAllMotions(): void } }).motionManager?.stopAllMotions();
            } catch {
                // 停不下来也不该影响页面。
            }
        },
        setExpression(id: string, weight = 1, ms = 260) {
            if (disposed) return;
            const spec = exprSpecs.find((x) => x.id === id);
            for (const [key, other] of exprState) {
                if (key === id) continue;
                // 工具表情（隐藏水印）不参与互斥，必须一直保持。
                if (exprSpecs.find((x) => x.id === key)?.utility) continue;
                other.target = 0;
            }
            let st = exprState.get(id);
            if (!st) {
                st = { ops: spec?.params ?? null, target: 0, current: 0, ms, loading: false };
                exprState.set(id, st);
            }
            st.ms = Math.max(60, ms);
            st.target = spec?.utility ? 1 : spec ? Math.max(0, Math.min(1, weight * (spec.weight ?? 1) * view.exprWeight)) : 0;
            if (spec?.file && st.ops === null) void loadExpressionOps(id, spec);
        },
        get activeExpression() {
            let best = "";
            let top = 0.02;
            for (const [id, st] of exprState) {
                // 工具表情（隐藏水印）常驻，不作为“当前表情”。
                if (exprSpecs.find((x) => x.id === id)?.utility) continue;
                if (st.target > top) {
                    top = st.target;
                    best = id;
                }
            }
            return best;
        },
        expressions() {
            return exprSpecs.slice();
        },
        debugExpr() {
            return [...exprState].map(([id, st]) => ({ id, target: st.target, current: st.current, ops: st.ops ? st.ops.length : -1, loading: st.loading }));
        },
        setVoiceAnalyser(analyser: AnalyserNode | null, playing: boolean) {
            if (disposed) return;
            voiceAnalyser = analyser;
            voicePlaying = playing && !!analyser;
            if (!voicePlaying) mouthLevel = 0;
        },
        debugMouth() {
            if (disposed || !mouth) return 0;
            const param = Math.max(0, Math.min(1, mouth.read()));
            return Math.max(param, mouthLevel);
        },
        debugMouthRaw() {
            return lastDebug;
        },
        debugParam(id: string) {
            return exprReadParam(exprParamIndex(id));
        },
        debugParams() {
            if (disposed) return [];
            const out: string[] = [];
            try {
                const count = internal.coreModel.getParameterCount();
                for (let i = 0; i < count; i += 1) {
                    out.push(internal.idManager.getString(internal.coreModel.getParameterId(i)));
                }
            } catch {
                // 枚举失败就返回空，调用方按无力自处。
            }
            return out;
        },
        capabilities,
        debugIdle() {
            return {
                blinks: micro.blinks,
                busy: motionBusy(),
                gazeX: micro.gazeToX,
                gazeY: micro.gazeToY,
                driftX: micro.driftX,
                posX: model.position.x,
                posY: model.position.y,
                baseX,
                baseY,
            };
        },
        setHeadCapture(x: number, y: number, weight = 1) {
            tether.setHeadCapture(x, y, weight);
        },
        setLookTarget(x: number, y: number, weight = 1) {
            tether.setHeadCapture(x, y, weight);
        },
        setEyeLine(x: number, y: number, ms = 80) {
            tether.setEyeLine(x, y, ms);
        },
        setPose(spec: PoseSpec, opts?: { ms?: number }) {
            tether.setPose(spec, opts);
        },
        clearPose(opts?: { ms?: number }) {
            tether.clearPose(opts);
        },
        currentPose(): PoseState | null {
            return tether.currentPose();
        },
        tetherDebug() {
            return tether.debug() as unknown as Record<string, unknown>;
        },
        tetherCaps(): { level: string; params: Record<string, boolean> } {
            const caps = tether.capabilities();
            return {
                level: caps.level,
                params: {
                    angleX: caps.angleX,
                    angleY: caps.angleY,
                    angleZ: caps.angleZ,
                    eyeBallX: caps.eyeBallX,
                    eyeBallY: caps.eyeBallY,
                },
            };
        },
        dispose() {
            if (disposed) return;
            window.removeEventListener("resize", onWindowResize);
            window.removeEventListener("keydown", onDebugKey);
            window.removeEventListener("pointermove", onDragMove);
            window.removeEventListener("pointerup", onDragUp);
            disposed = true;
            observer.disconnect();
            host = null;
            voiceAnalyser = null;
            voicePlaying = false;
            mouthLevel = 0;
            try {
                app.ticker.stop();
                model.destroy();
            } catch {
                // 销毁失败不该影响退出流程。
            }
            try {
                app.destroy({ removeView: true }, { children: true });
            } catch {
                // 同上。
            }
            canvas.remove();
            debugLayer.remove();
        },
    };

    const lost = (event: Event) => {
        event.preventDefault();
        options.onStatus?.("error", "渲染上下文丢失");
        handle.setPaused(true);
    };
    canvas.addEventListener("webglcontextlost", lost);

    // 工具表情（隐藏水印等）在挂载时自动应用，权重 1、无缓动。
    for (const spec of exprSpecs) {
        if (spec.utility) handle.setExpression(spec.id, 1, 1);
    }

    handle.attach(options.host);
    options.onStatus?.("ready");
    return handle;
}

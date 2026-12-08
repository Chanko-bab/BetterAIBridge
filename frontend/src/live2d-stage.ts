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
import { LINE_ORDER, LINE_REGISTRY, POL_SEMANTICS, PROBE_CANDIDATES, PROBE_PRIORITY, SEMANTIC_POS, resolveParam, type LineId, type ResolvedLine, type SemanticPos } from "./lines";
import { headLineFor, pickWeighted, poseByPreset, uniformIn } from "./tether-presets";
import { buildParamTable, classifyAxis, directionSignal, polFromDirection, DEFAULT_LIMITS, DEFAULT_COUPLING, candidateBindings, confirmCandidate, type AxisBinding, type EvidenceDirection, type EvidenceParamDump, type EvidenceZeroDiff, type LineCapability, type ParamEvidence, type ParamTable, type QuarantineItem, type QuarantineVerdict } from "./capability";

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
    /** 智能体 slug：能力表缓存的读写键（可选，缺省则不读写缓存）。 */
    slug?: string;
    expressions?: ExpressionSpec[];
    onStatus?: (status: Live2DStageStatus, detail?: string) => void;
    /** 参数表被确认写回后回调（HUD 二值确认用），宿主据此落盘能力表。 */
    onCapabilityConfirm?: (table: ParamTable) => void;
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
    /** 调试用：直接写一个参数并回读（验证写入通道）。 */
    debugWriteParam(id: string, value: number): number;
    /** 模型能力探测：哪些参数真实存在、有哪些表情。 */
    capabilities(): { params: Record<string, boolean>; expressions: Array<{ id: string; level: string }> };
    /** 微动状态，给验收用。 */
    debugIdle(): { blinks: number; busy: boolean; gazeX: number; gazeY: number; driftX: number; posX: number; posY: number; baseX: number; baseY: number };
    /** 头捕：视线目标（像素，舞台坐标系）。weight=0 表示回正。 */
    /** 头捕（独立通道，非鼠标）：只驱动头部基准角。 */
    setHeadCapture(x: number, y: number, weight?: number): void;
    /** 旧名，等价于 setHeadCapture。 */
    setLookTarget(x: number, y: number, weight?: number): void;
    /** 眼线：把注视点移到世界坐标（-1..1，正=屏幕右/上），ms 为 saccade 时长。 */
    setGaze(x: number, y: number, ms?: number): void;
    /** 底色姿态（16 姿态）：写一层可保持的偏移，动作叠加在它上面。 */
    setPose(spec: PoseSpec, opts?: { ms?: number }): void;
    /** 清除姿态，回到头捕基准。 */
    clearPose(opts?: { ms?: number }): void;
    /** 头线归零（回正按钮用：姿态、头线、眼线一起归位）。 */
    clearHeadLine(): void;
    /** 当前姿态 id，没有则为 null。 */
    currentPose(): PoseState | null;
    tetherDebug(): Record<string, unknown>;
    /** 应用能力表（探测结果）；null = 清空，回到注册表静态绑定。 */
    applyCapability(table: ParamTable | null): void;
    /** 当前能力表（未探测/未加载缓存时为 null）。 */
    capabilityTable(): ParamTable | null;
    /** 跑一次参数表落表（P0 语义 + P1 元信息 + P3 方向观测），返回 schema 2 表（失败返回 null）。modelHash 用于绑定缓存。 */
    probeParamTable(modelHash: string, opts?: { onProgress?: (msg: string) => void }): Promise<ParamTable | null>;
    /** 取证：产出阶段 A 证据包（D1 参数清单 / D2 方向比对 / D3 零位差分），D4 由 scripts/probe-evidence.ts 编排。 */
    dumpParamEvidence(modelHash: string): Promise<ParamEvidence | null>;
    /** 最近一次探测失败的原因（空串 = 没失败），排查用。 */
    capabilityError(): string;
    /** 最近一次探测的逐轴诊断，排查用。 */
    capabilityDiagnostics(): string[];
    /** 隔离区：所有待二值确认的 candidate 参数（含满幅可见位移 vis）。 */
    quarantine(): QuarantineItem[];
    /** 一次二值确认（对/反/无感）写回表；返回更新后的表（无此参数返回原表）。 */
    confirmParam(lineId: LineId, axis: string, verdict: QuarantineVerdict): ParamTable | null;
    /** 只读的尺寸指标（调试用）：模型与画布的宽高、缩放、基准点。 */
    metrics(): Record<string, number>;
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

    // 提线叠层：红框 = 最大活动范围；绿圈 = 头捕（头的位置）、蓝框 = 头线（头的角度），两者平级；
    // 灰点 = 眼线（头线的子级）；黄框 = 锁线（只在动作执行时出现）。
    // 只画不拦事件，定位跟随真身 tether 的实时状态；Ctrl+Shift+T 开关，选择记忆在 localStorage。
    const debugLayer = document.createElement("div");
    debugLayer.className = "l2d-tether-debug";
    debugLayer.innerHTML =
        '<div class="td-region"></div><div class="td-lock"></div><div class="td-line"></div>' +
        '<div class="td-eyelock td-eyelock-x"></div><div class="td-eyelock td-eyelock-y"></div>' +
        '<div class="td-cross"><div class="td-vline"></div><div class="td-hline"></div></div>' +
        '<div class="td-head"></div><div class="td-step td-step-theta">θ</div>' +
        '<div class="td-step td-step-depth">d</div><div class="td-eye"></div>' +
        '<div class="td-hud"><div class="td-hud-head"><span class="td-hud-title">提线</span>' +
        '<button type="button" class="td-hud-toggle td-hud-export">导出</button>' +
        '<button type="button" class="td-hud-toggle">收起</button></div>' +
        '<div class="td-hud-body"></div></div>' +
        // 身体层（L0 身线十字 + 抓柄 / L1 肩线 / L2 臂骨架）与引擎独占线抓柄（呼/眨）。
        '<div class="td-l0cross"><div class="td-l0v"></div><div class="td-l0h"></div></div>' +
        '<div class="td-l0knob"></div><div class="td-l1seg"></div><div class="td-l1arrow"></div>' +
        '<svg class="td-l2svg td-l2l" width="240" height="240"><path></path><circle r="3"></circle></svg>' +
        '<svg class="td-l2svg td-l2r" width="240" height="240"><path></path><circle r="3"></circle></svg>' +
        '<div class="td-l9knob">呼</div><div class="td-l10knob">眨</div>';
    const tdRegion = debugLayer.children[0] as HTMLElement;
    const tdLock = debugLayer.children[1] as HTMLElement;
    const tdLine = debugLayer.children[2] as HTMLElement;
    const tdEyeLockX = debugLayer.children[3] as HTMLElement;
    const tdEyeLockY = debugLayer.children[4] as HTMLElement;
    const tdCross = debugLayer.children[5] as HTMLElement;
    const tdVLine = tdCross.children[0] as HTMLElement;
    const tdHLine = tdCross.children[1] as HTMLElement;
    const tdHead = debugLayer.children[6] as HTMLElement;
    const tdStepTheta = debugLayer.children[7] as HTMLElement;
    const tdStepDepth = debugLayer.children[8] as HTMLElement;
    const tdEye = debugLayer.children[9] as HTMLElement;
    const tdHud = debugLayer.children[10] as HTMLElement;
    const tdL0Cross = debugLayer.children[11] as HTMLElement;
    const tdL0Knob = debugLayer.children[12] as HTMLElement;
    const tdL1Seg = debugLayer.children[13] as HTMLElement;
    const tdL1Arrow = debugLayer.children[14] as HTMLElement;
    const tdL2L = debugLayer.children[15] as SVGSVGElement;
    const tdL2R = debugLayer.children[16] as SVGSVGElement;
    const tdL9Knob = debugLayer.children[17] as HTMLElement;
    const tdL10Knob = debugLayer.children[18] as HTMLElement;
    const tdHudBody = tdHud.querySelector(".td-hud-body") as HTMLElement;
    const tdHudToggle = tdHud.querySelector(".td-hud-toggle:not(.td-hud-export)") as HTMLButtonElement;
    const tdHudExport = tdHud.querySelector(".td-hud-export") as HTMLButtonElement;
    // HUD：12 根线逐行显示（值 + 来源驱动）；没接线的行显示灰态「无参数」；行首眼睛单独显隐几何。
    const lineVisible = new Map<LineId, boolean>();
    const hudRows = new Map<string, { val: HTMLElement; src: HTMLElement; eye: HTMLButtonElement }>();
    const applyLineVisible = () => {
        const groups: Partial<Record<LineId, HTMLElement[]>> = {
            L0: [tdL0Cross, tdL0Knob],
            L1: [tdL1Seg, tdL1Arrow],
            L2: [tdL2L as unknown as HTMLElement, tdL2R as unknown as HTMLElement],
            L3: [tdHead],
            L4: [tdLine],
            L7: [tdEye],
            L9: [tdL9Knob],
            L10: [tdL10Knob],
        };
        for (const [id, els] of Object.entries(groups) as Array<[LineId, HTMLElement[]]>) {
            const on = lineVisible.get(id) ?? true;
            for (const el of els) el.style.display = on ? "" : "none";
            const row = hudRows.get(id);
            row?.eye.classList.toggle("off", !on);
        }
    };
    for (const id of LINE_ORDER) {
        const def = LINE_REGISTRY[id];
        const row = document.createElement("div");
        row.className = "td-hud-row";
        row.dataset.id = id;
        row.style.setProperty("--line-color", def.render.color);
        const eye = document.createElement("button");
        eye.type = "button";
        eye.className = "td-hud-eye";
        eye.title = "显示/隐藏该线几何";
        eye.textContent = "●";
        const name = document.createElement("span");
        name.className = "td-hud-name";
        name.textContent = `${id} ${def.name}`;
        const val = document.createElement("span");
        val.className = "td-hud-val";
        const src = document.createElement("span");
        src.className = "td-hud-src";
        eye.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            lineVisible.set(id, !(lineVisible.get(id) ?? true));
            applyLineVisible();
        });
        row.append(eye, name, val, src);
        tdHudBody.appendChild(row);
        hudRows.set(id, { val, src, eye });
        lineVisible.set(id, true);
    }
    applyLineVisible();
    // B5 隔离区：candidate 参数逐条预览 + 二值确认（对/反/无感）。容器先建，
    // 渲染函数在 capability 可用后（mount 后期）再绑定。
    const quarantineBox = document.createElement("div");
    quarantineBox.className = "td-quarantine";
    tdHudBody.appendChild(quarantineBox);
    let renderQuarantine: () => void = () => {
        quarantineBox.style.display = "none";
    };
    // 导出当前 12 线值（录屏取证）：优先剪贴板，失败退回控制台。
    tdHudExport.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const lines = tether.debug().lines as ResolvedLine[];
        const text = lines
            .map((l) => {
                const axes = Object.entries(l.axes)
                    .map(([k, v]) => `${k} ${(v as number).toFixed(3)}`)
                    .join(" ");
                return `${l.id} ${LINE_REGISTRY[l.id].name} | ${axes} | ${l.source}`;
            })
            .join("\n");
        try {
            await navigator.clipboard.writeText(text);
            tdHudExport.textContent = "已复制";
        } catch {
            console.log("[提线导出]\n" + text);
            tdHudExport.textContent = "见控制台";
        }
        window.setTimeout(() => { tdHudExport.textContent = "导出"; }, 1200);
    });
    // HUD 单独折叠（与 Ctrl+Shift+T 总开关相互独立）。
    let hudCollapsed = (() => {
        try {
            return localStorage.getItem("bab.tetherHud") === "0";
        } catch {
            return false;
        }
    })();
    const applyHudState = () => {
        tdHud.classList.toggle("collapsed", hudCollapsed);
        tdHudToggle.textContent = hudCollapsed ? "展开" : "收起";
    };
    tdHudToggle.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        hudCollapsed = !hudCollapsed;
        try {
            localStorage.setItem("bab.tetherHud", hudCollapsed ? "0" : "1");
        } catch {
            // 存不了就只在本次会话生效。
        }
        applyHudState();
    });
    applyHudState();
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

    /** 正在播放的动作在 yaw / pitch 轴上的峰值幅度（0 = 没有动作在跑），锁线按它收窄。 */
    let lockAmp = { yaw: 0, pitch: 0 };
    /** 锁线保持到什么时候：动作期间一直画，结束再留 240ms 便于观察。 */
    let lockUntil = 0;

    // ---- 拖动：绿圈 = 头捕（圆夹红框），蓝框 = 头线（按角度反解 manual，蓝框中心夹红框），
    //      灰点 = 眼线（蓝框子级，矩形夹蓝框内）。三者平级/子级关系与渲染一致。----
    tdHead.dataset.kind = "head";
    tdLine.dataset.kind = "line";
    tdEye.dataset.kind = "eye";
    tdStepTheta.dataset.kind = "stepTheta";
    tdStepDepth.dataset.kind = "stepDepth";
    tdL0Knob.dataset.kind = "body";
    tdL1Seg.dataset.kind = "shoulder";
    tdL2L.dataset.kind = "arml";
    tdL2R.dataset.kind = "armr";
    tdL9Knob.dataset.kind = "breath";
    tdL10Knob.dataset.kind = "eyes";
    const clampNum = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    let lastCap = { x: 0, y: 0 };
    let lastBox = { x: 0, y: 0 };
    /** 身体层几何锚点（绘制时更新，拖动时反解）。 */
    let lastTorso = { x: 0, y: 0 };
    let lastShoulderY = 0;
    let lastArmStart = { x: 0, y: 0 };
    let armDragBase = { la: 0, ra: 0, lb: 0, rb: 0, hl: 0, hr: 0 };
    let lastBreathY = 0;
    let lastEyesY = 0;
    let dragKind: "head" | "line" | "eye" | "stepTheta" | "stepDepth" | "body" | "shoulder" | "arml" | "armr" | "breath" | "eyes" | null = null;
    // 拖完抓柄后浏览器还会补一个 click：用时间戳把这次 click 吃掉，避免拖动完又循环一档。
    let suppressClickUntil = 0;
    /** 蓝框边长（红框的一半）：投影、夹取、拖动共用同一份几何。 */
    const boxSide = (r: { w: number; h: number }) => ({ w: r.w / 2, h: r.h / 2 });
    const stagePoint = (ev: PointerEvent): { x: number; y: number } => {
        const rc = canvas.getBoundingClientRect();
        return {
            x: ((ev.clientX - rc.left) * app.screen.width) / Math.max(1, rc.width),
            y: ((ev.clientY - rc.top) * app.screen.height) / Math.max(1, rc.height),
        };
    };
    const onDragDown = (ev: PointerEvent) => {
        if (!tetherDebugOn) return;
        const raw = (ev.currentTarget as HTMLElement).dataset.kind ?? "";
        const kinds = ["line", "eye", "stepTheta", "stepDepth", "body", "shoulder", "arml", "armr", "breath", "eyes"] as const;
        dragKind = (kinds as readonly string[]).includes(raw)
            ? (raw as (typeof kinds)[number])
            : "head";
        if (dragKind === "arml" || dragKind === "armr") {
            lastArmStart = stagePoint(ev);
            armDragBase = tether.armValue();
        }
        // 拖动期间头捕直达：否则 capturePosTau 的平滑会让绿圈「慢半拍」。
        tether.setCaptureImmediate(true);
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
        const r = tether.getRegion();
        const box = boxSide(r);
        const yawLimit = Math.max(1, DEFAULT_LIMITS.headEllipsoid[0]);
        const pitchLimit = Math.max(1, DEFAULT_LIMITS.headEllipsoid[1]);
        const reachX = Math.max(1, r.w / 2 - box.w / 2);
        const reachY = Math.max(1, r.h / 2 - box.h / 2);
        if (dragKind === "head") {
            // 头捕：绿圈半径 r(d) 随前倾档位变化，整圆留在红框内（半径夹取）。
            const rad = Math.max(12, tether.debug().headRadius);
            tether.setHeadCapture(
                clampNum(p.x, r.x - r.w / 2 + rad, r.x + r.w / 2 - rad),
                clampNum(p.y, r.y - r.h / 2 + rad, r.y + r.h / 2 - rad),
                1,
            );
            return;
        }
        if (dragKind === "line") {
            // 头线：只反解 manual 通道；line/pose 保持原样，灰点被蓝框整体带过去。
            const nx = clampNum((p.x - r.x) / reachX, -1, 1);
            const ny = clampNum(-(p.y - r.y) / reachY, -1, 1);
            tether.setHeadLine(nx * yawLimit, ny * pitchLimit, 0);
            return;
        }
        if (dragKind === "stepTheta" || dragKind === "stepDepth") {
            // 抓柄 → 档位：θ 看指针相对头捕点的偏角（竖直向上为 0），d 看横向距离。
            suppressClickUntil = Date.now() + 300;
            const head = tether.debug().target;
            if (dragKind === "stepTheta") {
                const deg = (Math.atan2(p.x - head.x, head.y - p.y) * 180) / Math.PI;
                tether.setThetaTier(clampNum(deg / 8, -2, 2));
            } else {
                const R = Math.max(40, tether.debug().headRadius);
                tether.setDepthTier(clampNum(-(p.x - head.x) / (R * 0.35), -2, 2));
            }
            return;
        }
        // 眼线 = 头线子级：以蓝框中心 lastBox 为原点，映射到 -1..1（正=右/上）。
        const dot = Math.max(12, Math.min(40, r.h * 0.1));
        const rx = Math.max(1, box.w / 2 - dot / 2);
        const ry = Math.max(1, box.h / 2 - dot / 2);
        if (dragKind === "body") {
            // L0 身线：十字抓柄 2D 拖动 → x（左右倒）/ z（扭转），±10°。
            tether.setBody({
                x: clampNum((p.x - lastTorso.x) / 36, -1, 1) * 10,
                z: clampNum((p.y - lastTorso.y) / 36, -1, 1) * 10,
            });
            return;
        }
        if (dragKind === "shoulder") {
            // L1 肩线：上下拖 → 耸肩 −1..+1（模型无参数时静默）。
            tether.setShoulder(clampNum(-(p.y - lastShoulderY) / 12, -1, 1));
            return;
        }
        if (dragKind === "arml" || dragKind === "armr") {
            // L2 臂线：横向 → 上臂前后摆（la/ra），向上 → 前臂抬起（lb/rb），±1；从按下点起算增量。
            const dx = (p.x - lastArmStart.x) / 36;
            const dy = -(p.y - lastArmStart.y) / 36;
            if (dragKind === "arml") {
                tether.setArm({
                    la: clampNum(armDragBase.la + dx, -1, 1),
                    lb: clampNum(armDragBase.lb + dy, -1, 1),
                });
            } else {
                tether.setArm({
                    ra: clampNum(armDragBase.ra + dx, -1, 1),
                    rb: clampNum(armDragBase.rb + dy, -1, 1),
                });
            }
            return;
        }
        if (dragKind === "breath") {
            // L9 呼吸：上下拖 → 偏移 ±0.2。
            tether.setBreathOffset(clampNum(-(p.y - lastBreathY) / 20, -1, 1) * 0.2);
            return;
        }
        if (dragKind === "eyes") {
            // L10 眨眼：上下拖 → 偏移 ±0.2（负=眯）。
            tether.setEyeOpenOffset(clampNum(-(p.y - lastEyesY) / 20, -1, 1) * 0.2);
            return;
        }
        tether.setGaze(
            clampNum((p.x - lastBox.x) / rx, -1, 1),
            clampNum(-(p.y - lastBox.y) / ry, -1, 1),
            60,
        );
    };
    const onDragUp = () => {
        dragKind = null;
        tether.setCaptureImmediate(false);
    };
    tdHead.addEventListener("pointerdown", onDragDown);
    tdLine.addEventListener("pointerdown", onDragDown);
    tdEye.addEventListener("pointerdown", onDragDown);
    tdStepTheta.addEventListener("pointerdown", onDragDown);
    tdStepDepth.addEventListener("pointerdown", onDragDown);
    tdL0Knob.addEventListener("pointerdown", onDragDown);
    tdL1Seg.addEventListener("pointerdown", onDragDown);
    tdL2L.addEventListener("pointerdown", onDragDown);
    tdL2R.addEventListener("pointerdown", onDragDown);
    tdL9Knob.addEventListener("pointerdown", onDragDown);
    tdL10Knob.addEventListener("pointerdown", onDragDown);
    /** 点击柄：每次 +0.5 档，到 +2 后回到 -2。 */
    const stepTier = (cur: number) => (cur + 0.5 > 2 ? -2 : cur + 0.5);
    tdStepTheta.addEventListener("click", () => {
        if (Date.now() < suppressClickUntil) return;
        if (tetherDebugOn) tether.setThetaTier(stepTier(tether.thetaTierValue()));
    });
    tdStepDepth.addEventListener("click", () => {
        if (Date.now() < suppressClickUntil) return;
        if (tetherDebugOn) tether.setDepthTier(stepTier(tether.depthTierValue()));
    });
    tdEye.addEventListener("dblclick", () => {
        tether.setGaze(0, 0, 120);
    });
    tdHead.addEventListener("dblclick", () => {
        const r = tether.getRegion();
        tether.setHeadCapture(r.x, r.y, 1);
    });
    tdLine.addEventListener("dblclick", () => {
        if (tetherDebugOn) tether.clearHeadLine();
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

    // 模型自带 Idle 动作组：部分模型（Hiyori 的 Idle 有 9 条）在加载后、以及每次动作结束后都会被
    // 引擎自动续播，表现为「常态复播某个动作」，还会和提线抢头/身/手参数。默认整组禁用 ——
    // 自动动作只是调试功能、不是常驻行为：仅当显式把 localStorage 的 bab.l2dAutoMotion 置 1 才放行。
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
            // 拿不到内部结构就跳过，不影响正常使用。
        }
    }

    // 引擎呼吸（CubismBreath）：每帧给 ParamAngleX/Y/Z、ParamBodyAngleX、ParamBreath 做加法，
    // 峰值 15°/8°/10°/4°/0.5°——直接开着就是持续的点头/摆身（实测静置 2.5s 变化 56%），
    // 所以默认关掉：参数本身不封死，提线（L4/L9 等）照常直接写这些 Param*，自编行为走提线。
    try {
        const im = model.internalModel as unknown as {
            breath?: unknown;
            options?: { breathDepth?: number };
        };
        if (im.options) im.options.breathDepth = 0;
        im.breath = null;
    } catch {
        // 拿不到内部结构就跳过。
    }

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
        idManager: { getId(id: string): unknown };
        coreModel: {
            getParameterIndex(id: unknown): number;
            getParameterValueById(id: unknown): number;
            setParameterValueById(id: unknown, value: number, weight?: number): void;
            getParameterCount(): number;
            getParameterId(index: number): unknown;
        };
    };

    /** CubismId 句柄转参数名：本引擎 getName 在 CubismId 上（返回 csmString.s），不在 idManager 上。 */
    const idHandleName = (h: unknown): string => {
        const handle = h as { getString?: () => unknown };
        const v = typeof handle?.getString === "function" ? handle.getString() : h;
        if (typeof v === "string") return v;
        const s = (v as { s?: unknown } | null)?.s;
        if (typeof s === "string") return s;
        return String(v);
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
        // 用 Cubism 标准参数名字符串，不用 getIdSafe 的句柄对象：
        // 句柄 String() 出来全是同一串，会让 nod/shake 的轴判断串味（nod 被当成 yaw）。
        angleX: "ParamAngleX",
        angleY: "ParamAngleY",
        angleZ: "ParamAngleZ",
        bodyZ: "ParamBodyAngleZ",
        eyeX: "ParamEyeBallX",
        eyeY: "ParamEyeBallY",
        eyeL: "ParamEyeLOpen",
        eyeR: "ParamEyeROpen",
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
        nod: { axis: paramIds.angleY, amp: -10, ampRange: [0.72, 1.18], burst: 0.15, dur: 620, durRange: [0.82, 1.25], attack: [0.3, 0.45], shape: "pulse" },
        shake: { axis: paramIds.angleX, amp: 13, ampRange: [0.75, 1.15], burst: 0.1, dur: 900, durRange: [0.85, 1.2], attack: [0.2, 0.3], shape: "wave2" },
        look_left: { axis: paramIds.angleX, amp: -18, ampRange: [0.8, 1.1], burst: 0.05, dur: 1100, durRange: [0.9, 1.15], attack: [0.35, 0.5], shape: "pulse", eye: paramIds.eyeX, eyeAmp: -0.7 },
        look_right: { axis: paramIds.angleX, amp: 18, ampRange: [0.8, 1.1], burst: 0.05, dur: 1100, durRange: [0.9, 1.15], attack: [0.35, 0.5], shape: "pulse", eye: paramIds.eyeX, eyeAmp: 0.7 },
        sway: { axis: paramIds.bodyZ, amp: 9, ampRange: [0.7, 1.25], burst: 0.2, dur: 2000, durRange: [0.85, 1.2], attack: [0.25, 0.4], shape: "wave2", axis2: paramIds.angleZ, axis2Amp: 4 },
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
        // 活动区 = 头部范围，比例对齐手绘图：高 = 绘制高 × 0.28、宽 = 高 × 1.25，上沿贴住头顶。
        // 用「实际绘制高」（模型高 × 当前缩放），「大小」滑杆一动，红框和模型一起等比缩放。
        // Pixi 的 model.height 读取时已经乘过缩放，就是屏幕上的绘制高；再乘 scale 会重复缩放
        // （之前的 bug：大模型被算成 120px，线框变得很小且不跟着「大小」走）。
        const drawnH = Math.max(120, model.height || app.screen.height);
        const h = Math.max(90, Math.min(drawnH * 0.28, app.screen.height * 0.72));
        const top = (baseY || app.screen.height) - drawnH;
        return {
            x: baseX || app.screen.width / 2,
            y: top + h / 2,
            w: h * 1.25,
            h,
        };
    };
    const tether = new Tether({
        width: () => app.screen.width,
        height: () => app.screen.height,
        hasParam: (id) => exprParamIndex(id) >= 0,
        writeParam: (id, v) => writeIdx(exprParamIndex(id), v),
        // 引擎独占线（呼吸/眨眼）要「读基线 + 叠加偏移」：只读不写。
        readParam: (id) => {
            const idx = exprParamIndex(id);
            if (idx < 0) return null;
            try {
                return internal.coreModel.getParameterValueById(internal.getIdSafe(id));
            } catch {
                return null;
            }
        },
        // 模型没有接骨架的位置参数时，用整体位移兜底（与调试台同一套）。
        setOffset: (x, y) => { tetherOffsetX = x; tetherOffsetY = y; },
    });
    tether.setLineCooldown(true);
    let tetherLast = performance.now();

    // ---- 能力自检：效果探测（设计见 提线能力自检与参数抓取-方案.md） ----
    // 探测期间整套自写（提线/微动/位移）全部让路，只有探测自己的写入生效；
    // beforeModelUpdate 里的主循环看到 probing=true 直接返回。
    let probing = false;
    let capability: ParamTable | null = null;
    /** 最近一次探测失败的原因（空串 = 没失败）。 */
    let capabilityError = "";
    /** 最近一次探测的逐轴诊断（排查用，最多保留几十行）。 */
    let capabilityDiag: string[] = [];

    const setRawParam = (name: string, value: number) => {
        try {
            internal.coreModel.setParameterValueById(internal.getIdSafe(name), value);
        } catch {
            // 单参数失败不影响探测其它参数。
        }
    };
    const readParamMeta = (name: string): { min: number; max: number; default: number; type: number } | null => {
        try {
            const raw = internal.coreModel as unknown as {
                getParameterIndex(x: unknown): number;
                getParameterMinimumValue(i: number): number;
                getParameterMaximumValue(i: number): number;
                getParameterDefaultValue(i: number): number;
                getParameterType(i: number): number;
            };
            const idx = raw.getParameterIndex(internal.getIdSafe(name));
            if (idx < 0) return null;
            return {
                min: raw.getParameterMinimumValue(idx),
                max: raw.getParameterMaximumValue(idx),
                default: raw.getParameterDefaultValue(idx),
                type: raw.getParameterType(idx),
            };
        } catch {
            return null;
        }
    };
    /**
     * 抓整张舞台像素：渲成纹理后返回 { px, w, h }。
     * 不用 generateTexture(frame)：frame 的坐标系在缩放模型上不可靠；
     * extract.pixels 返回的是 { pixels, width, height }，不是裸数组。
     */
    const captureScreen = (): { px: Uint8Array; w: number; h: number } | null => {
        try {
            const r = app.renderer as unknown as {
                generateTexture(options: unknown): { width: number; height: number; destroy(deep?: boolean): void };
                extract: { pixels(options: unknown): Uint8Array | { pixels?: Uint8Array } };
            };
            const tex = r.generateTexture({ target: app.stage });
            try {
                const got = r.extract.pixels(tex);
                const px = (Array.isArray(got) ? got : (got as { pixels?: Uint8Array })?.pixels) as Uint8Array | undefined;
                const w = Math.round(tex.width);
                const h = Math.round(tex.height);
                if (!px || !w || !h) return null;
                return { px, w, h };
            } finally {
                tex.destroy(true);
            }
        } catch {
            return null;
        }
    };
    /** 整屏差分（抽样 1/4 像素，便宜且对「整脸/整身动」敏感）。 */
    const diffRatioScreen = (a: { px: Uint8Array; w: number; h: number }, b: { px: Uint8Array; w: number; h: number }): number => {
        const n = Math.min(a.px.length, b.px.length);
        let changed = 0;
        let total = 0;
        for (let i = 0; i + 12 < n; i += 16) {
            total += 1;
            if (
                Math.abs(a.px[i] - b.px[i]) > 12 ||
                Math.abs(a.px[i + 1] - b.px[i + 1]) > 12 ||
                Math.abs(a.px[i + 2] - b.px[i + 2]) > 12 ||
                Math.abs(a.px[i + 3] - b.px[i + 3]) > 12
            ) {
                changed += 1;
            }
        }
        return total ? changed / total : 0;
    };

    // ---- B3：噪声地板 ε + 回环（方案 §9 Task B3）----
    // 阈值单位 = 逐像素最大通道差（0..255）。
    const EPS_MAX = 16;      // ε 超此值 = 冻结不干净（呼吸/物理/动作仍在动）
    const LOOP_EPS_MIN = 6;  // 回环阈值下限：ε≈0 时仍给浮点/物理残余留余量

    /** 逐像素最大通道差取 p99（抽样 1/4 像素，与 diffRatioScreen 同采样）。 */
    const pixelDiffP99 = (a: { px: Uint8Array; w: number; h: number }, b: { px: Uint8Array; w: number; h: number }): number => {
        const n = Math.min(a.px.length, b.px.length);
        const vals: number[] = [];
        for (let i = 0; i + 12 < n; i += 16) {
            let m = Math.abs(a.px[i] - b.px[i]);
            m = Math.max(m, Math.abs(a.px[i + 1] - b.px[i + 1]));
            m = Math.max(m, Math.abs(a.px[i + 2] - b.px[i + 2]));
            m = Math.max(m, Math.abs(a.px[i + 3] - b.px[i + 3]));
            vals.push(m);
        }
        if (!vals.length) return Infinity;
        vals.sort((x, y) => x - y);
        return vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.99))];
    };

    /** 噪声地板：同输入连渲两帧的 p99 差分。>0 说明冻结不干净（还有呼吸/物理/动作在动）。 */
    const measureNoise = (): number => {
        model.update(1000 / 60);
        const a = captureScreen();
        model.update(1000 / 60);
        const b = captureScreen();
        if (!a || !b) return Infinity;
        return pixelDiffP99(a, b);
    };

    /** 冻结探测环境：停 ticker + 停动作 + 停物理（呼吸已在模型初始化时全局关：im.breath=null）。 */
    const stopMotionAll = (): void => {
        try {
            (internal as unknown as { motionManager?: { stopAllMotions(): void } }).motionManager?.stopAllMotions?.();
        } catch {
            // 拿不到内部结构就跳过。
        }
    };

    /** 满幅可见位移（像素）：写 min 抓一帧、写 max 抓一帧的 p99 差分；不可测返回 undefined。 */
    const measureVis = (param: string, meta: { min: number; max: number; default: number }): number | undefined => {
        setRawParam(param, meta.min);
        model.update(1000 / 60);
        const a = captureScreen();
        setRawParam(param, meta.max);
        model.update(1000 / 60);
        const b = captureScreen();
        setRawParam(param, meta.default);
        model.update(1000 / 60);
        if (!a || !b) return undefined;
        return pixelDiffP99(a, b);
    };

    const applyCapability = (table: ParamTable | null) => {
        capability = table;
        tether.setCapability(table);
        renderQuarantine();
    };

    /** 隔离区：所有待二值确认的 candidate 参数。 */
    const quarantine = (): QuarantineItem[] => (capability ? candidateBindings(capability) : []);

    /** 一次二值确认写回（对/反/无感）；更新内存表 + tether，并经 onCapabilityConfirm 通知宿主落盘。 */
    const confirmParam = (lineId: LineId, axis: string, verdict: QuarantineVerdict): ParamTable | null => {
        if (!capability) return null;
        const next = confirmCandidate(capability, lineId, axis, verdict);
        capability = next;
        tether.setCapability(next);
        options.onCapabilityConfirm?.(next);
        renderQuarantine();
        return next;
    };

    // 绑定隔离区渲染：能力表就绪后逐条显示 candidate（含 vis）+ 对/反/无感按钮。
    renderQuarantine = () => {
        const items = quarantine();
        if (!items.length) {
            quarantineBox.replaceChildren();
            quarantineBox.style.display = "none";
            return;
        }
        quarantineBox.style.display = "";
        const title = document.createElement("div");
        title.className = "td-quarantine-title";
        title.textContent = `隔离区（${items.length}）`;
        const list = document.createElement("div");
        for (const item of items) {
            const row = document.createElement("div");
            row.className = "td-quarantine-row";
            const name = document.createElement("span");
            name.className = "td-quarantine-name";
            name.textContent = `${item.lineId}.${item.axis} ${item.binding.param}${item.binding.vis === undefined ? "" : ` vis=${item.binding.vis.toFixed(2)}px`}`;
            row.appendChild(name);
            for (const v of ["对", "反", "无感"] as QuarantineVerdict[]) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "td-quarantine-btn";
                btn.textContent = v;
                btn.addEventListener("click", (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    confirmParam(item.lineId, item.axis, v);
                });
                row.appendChild(btn);
            }
            list.appendChild(row);
        }
        quarantineBox.replaceChildren(title, list);
    };
    renderQuarantine();

    /** 该线.轴的「语义正方向」锚点：候选里第一个带 SEMANTIC_POS 的标准参数（P3 方向观测用）。 */
    const axisSemantic = (lineId: LineId, axis: string): { param: string; pos: SemanticPos } | null => {
        const axes = PROBE_CANDIDATES[lineId];
        if (!axes) return null;
        for (const param of axes[axis] ?? []) {
            const pos = SEMANTIC_POS[param];
            if (pos) return { param, pos };
        }
        return null;
    };

    /**
     * 参数表落表（方案 §6/§9 B1）：P0 语义 + P1 元信息 + P3 方向观测，产出 schema 2。
     * 替代旧的像素扫描探测（probeCapability：按幅度判极性 + gain 重探，已废弃）。
     * - 候选命中 POL_SEMANTICS 且 lineId/axis 一致 → 语义落表（gain 用 registry 值，pol 用惯例）。
     * - 否则对候选里首个带 SEMANTIC_POS 的标准参数做方向观测（rest±1 全屏）→ probed。
     */
    const probeParamTable = async (modelHash: string, opts?: { onProgress?: (msg: string) => void }): Promise<ParamTable | null> => {
        if (disposed || probing) return capability;
        capabilityError = "";
        capabilityDiag = [];
        const present = new Set<string>();
        try {
            const count = internal.coreModel.getParameterCount();
            for (let i = 0; i < count; i += 1) {
                present.add(idHandleName(internal.coreModel.getParameterId(i)));
            }
        } catch (err) {
            capabilityError = `枚举参数失败：${err instanceof Error ? err.message : String(err)}`;
            return null;
        }
        if (!present.size) {
            capabilityError = "模型没有参数";
            return null;
        }
        probing = true;
        const prevPhysics = (internal as unknown as { physics?: unknown }).physics;
        const wasPaused = paused;
        capabilityDiag.push(`params=${present.size}`);
        app.ticker.stop();
        stopMotionAll();
        try {
            (internal as unknown as { physics?: unknown }).physics = undefined;

            // B3：噪声地板 ε + 回环门。冻结不干净或参数不可逆 → envUnstable 整批不落表。
            const eps = measureNoise();
            capabilityDiag.push(`ε=${Number.isFinite(eps) ? eps.toFixed(2) : "∞"}`);
            if (!Number.isFinite(eps) || eps > EPS_MAX) {
                capabilityError = `envUnstable：噪声地板 ε=${Number.isFinite(eps) ? eps.toFixed(2) : "∞"} 超 ${EPS_MAX}（冻结不干净，呼吸/物理/动作仍在动）`;
                return null;
            }
            const loopMeta = new Map<string, { min: number; max: number; default: number }>();
            for (const id of present) {
                const m = readParamMeta(id);
                if (m && m.max > m.min) loopMeta.set(id, { min: m.min, max: m.max, default: m.default });
            }
            const loopBase = captureScreen();
            for (const [id, m] of loopMeta) setRawParam(id, m.max);
            model.update(1000 / 60);
            for (const [id, m] of loopMeta) setRawParam(id, m.min);
            model.update(1000 / 60);
            for (const [id, m] of loopMeta) setRawParam(id, m.default);
            model.update(1000 / 60);
            const loopEnd = captureScreen();
            if (loopBase && loopEnd) {
                const d = pixelDiffP99(loopBase, loopEnd);
                const thr = Math.max(eps * 2, LOOP_EPS_MIN);
                capabilityDiag.push(`回环 d=${d.toFixed(2)} thr=${thr.toFixed(2)} n=${loopMeta.size}`);
                if (d > thr) {
                    capabilityError = `envUnstable：回环差分 ${d.toFixed(2)} ≥ 阈值 ${thr.toFixed(2)}（参数不可逆/环境不稳定）`;
                    return null;
                }
            }

            const lines: Partial<Record<LineId, LineCapability>> = {};
            for (const lineId of PROBE_PRIORITY) {
                const axes = PROBE_CANDIDATES[lineId];
                const def = LINE_REGISTRY[lineId];
                if (!axes || !def) continue;
                const lineCap: LineCapability = { available: false, axes: {}, source: "none" };
                for (const axis of Object.keys(axes)) {
                    const axisDef = def.axes[axis];
                    const candidates = axes[axis];
                    if (!axisDef || !candidates?.length) continue;
                    // P0 语义落表：候选命中 POL_SEMANTICS 且 lineId/axis 一致。
                    const semanticParam = candidates.find((p) => {
                        const sem = POL_SEMANTICS[p];
                        return sem && sem.lineId === lineId && sem.axis === axis && present.has(p);
                    });
                    if (semanticParam) {
                        const sem = POL_SEMANTICS[semanticParam];
                        const meta = readParamMeta(semanticParam);
                        const binding: AxisBinding = {
                            param: semanticParam,
                            gain: axisDef.binding?.gain ?? 1,
                            pol: sem.pol,
                            restOffset: meta?.default ?? 0,
                            range: meta ? [meta.min, meta.max] : [axisDef.min, axisDef.max],
                            status: "verified",
                            consent: "semantic",
                        };
                        // B5：default 落在声明量程外 → candidate 进隔离区（不静默写坏），并测满幅 vis。
                        if (meta && meta.max > meta.min && (meta.default < meta.min || meta.default > meta.max)) {
                            binding.status = "candidate";
                            binding.vis = measureVis(semanticParam, meta);
                        }
                        lineCap.axes[axis] = binding;
                        lineCap.available = true;
                        lineCap.source = "semantic";
                        capabilityDiag.push(`${lineId}.${axis} semantic ← ${semanticParam} pol=${sem.pol} gain=${binding.gain} meta=[${meta ? `${meta.min},${meta.max},${meta.default},t${meta.type}` : "?"}]${binding.status === "candidate" ? ` vis=${binding.vis === undefined ? "?" : binding.vis.toFixed(2)}` : ""}`);
                        continue;
                    }
                    // P3 方向观测（别名/自定义参数兜底）：绑定候选里首个存在的参数，
                    // 方向参考用候选里首个带 SEMANTIC_POS 的标准参数（该线语义正方向）。
                    const anchor = axisSemantic(lineId, axis);
                    const presentCandidate = candidates.find((p) => present.has(p));
                    if (anchor && presentCandidate) {
                        const meta = readParamMeta(presentCandidate);
                        if (meta && meta.max > meta.min) {
                            setRawParam(presentCandidate, meta.default - 1);
                            model.update(1000 / 60);
                            const shotA = captureScreen();
                            setRawParam(presentCandidate, meta.default + 1);
                            model.update(1000 / 60);
                            const shotB = captureScreen();
                            setRawParam(presentCandidate, meta.default);
                            model.update(1000 / 60);
                            if (shotA && shotB) {
                                const sig = directionSignal(shotA, shotB, classifyAxis(lineId, axis));
                                const pol = polFromDirection(sig, anchor.pos);
                                const binding: AxisBinding = {
                                    param: presentCandidate,
                                    gain: axisDef.binding?.gain ?? 1,
                                    pol,
                                    restOffset: meta.default,
                                    range: [meta.min, meta.max],
                                    status: "verified",
                                    consent: "probed",
                                };
                                // B5：default 落在声明量程外 → candidate 进隔离区，并测满幅 vis。
                                if (meta.default < meta.min || meta.default > meta.max) {
                                    binding.status = "candidate";
                                    binding.vis = measureVis(presentCandidate, meta);
                                }
                                lineCap.axes[axis] = binding;
                                lineCap.available = true;
                                lineCap.source = "probed";
                                capabilityDiag.push(`${lineId}.${axis} probed ← ${presentCandidate} pol=${pol} sig=[${sig.dx},${sig.dy},${sig.roll},${sig.morph}] meta=[${meta.min},${meta.max},${meta.default},t${meta.type}]${binding.status === "candidate" ? ` vis=${binding.vis === undefined ? "?" : binding.vis.toFixed(2)}` : ""}`);
                                continue;
                            }
                        }
                    }
                    capabilityDiag.push(`${lineId}.${axis} 无命中 candidates=[${candidates.join(",")}]`);
                }
                if (lineCap.available) lines[lineId] = lineCap;
            }
            opts?.onProgress?.(`落表完成：${Object.keys(lines).length}/${PROBE_PRIORITY.length} 线`);
            return buildParamTable(modelHash, lines, DEFAULT_LIMITS, DEFAULT_COUPLING);
        } catch (err) {
            capabilityError = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
            return null;
        } finally {
            (internal as unknown as { physics?: unknown }).physics = prevPhysics;
            probing = false;
            if (!wasPaused) app.ticker.start();
        }
    };

    /**
     * 取证入口（阶段 A）：产出 D1 参数清单 / D2 方向比对 / D3 零位差分，
     * 供 scripts/probe-evidence.ts 组装证据包（D4 幂等）。纯数据采集，不改探测主循环。
     */
    const dumpParamEvidence = async (modelHash: string): Promise<ParamEvidence | null> => {
        if (disposed || probing) return null;
        const present = new Set<string>();
        try {
            const count = internal.coreModel.getParameterCount();
            for (let i = 0; i < count; i += 1) {
                present.add(idHandleName(internal.coreModel.getParameterId(i)));
            }
        } catch {
            return null;
        }
        if (!present.size) return null;

        const candidateSet = new Set<string>();
        for (const axes of Object.values(PROBE_CANDIDATES)) {
            for (const list of Object.values(axes)) {
                for (const p of list) candidateSet.add(p);
            }
        }

        probing = true;
        const prevPhysics = (internal as unknown as { physics?: unknown }).physics;
        const wasPaused = paused;
        app.ticker.stop();
        stopMotionAll();
        try {
            (internal as unknown as { physics?: unknown }).physics = undefined;

            // D1 参数清单（不写参数）。
            const d1: EvidenceParamDump[] = [];
            const metaByName = new Map<string, { min: number; max: number; default: number; type: number }>();
            for (const id of present) {
                const meta = readParamMeta(id);
                if (!meta) continue;
                metaByName.set(id, meta);
                d1.push({
                    id,
                    min: meta.min,
                    max: meta.max,
                    default: meta.default,
                    type: meta.type,
                    semantic: id in POL_SEMANTICS,
                    candidate: candidateSet.has(id),
                });
            }

            // D3 零位差分：F0 必须在任何写入前抓（刚加载 = 出厂姿态）。
            const F0 = captureScreen();
            for (const [id, meta] of metaByName) setRawParam(id, meta.default);
            model.update(1000 / 60);
            const F1 = captureScreen();
            for (const [id] of metaByName) setRawParam(id, 0);
            model.update(1000 / 60);
            const F2 = captureScreen();
            const d3: EvidenceZeroDiff = {
                diffF0F1: F0 && F1 ? diffRatioScreen(F0, F1) : -1,
                diffF0F2: F0 && F2 ? diffRatioScreen(F0, F2) : -1,
            };

            // D2 方向实测：每个命中 POL_SEMANTICS 的签名参数写 restOffset±1，跑方向观测器。
            const d2: EvidenceDirection[] = [];
            for (const [id, sem] of Object.entries(POL_SEMANTICS)) {
                if (!present.has(id)) continue;
                const meta = readParamMeta(id);
                const semantic = SEMANTIC_POS[id];
                if (!meta || !semantic) continue;
                const cls = classifyAxis(sem.lineId, sem.axis);
                const rest = meta.default;
                setRawParam(id, rest - 1);
                model.update(1000 / 60);
                const B = captureScreen();
                setRawParam(id, rest + 1);
                model.update(1000 / 60);
                const P = captureScreen();
                setRawParam(id, rest);
                if (!B || !P) {
                    d2.push({ id, lineId: sem.lineId, axis: sem.axis, conventionPol: sem.pol, measuredPol: sem.pol, consistent: true, error: "capture:null" });
                    continue;
                }
                const measuredPol = polFromDirection(directionSignal(B, P, cls), semantic);
                d2.push({ id, lineId: sem.lineId, axis: sem.axis, conventionPol: sem.pol, measuredPol, consistent: measuredPol === sem.pol });
            }

            // 复位：全写 default，保持 restOffset 假设的干净态。
            for (const [id, meta] of metaByName) setRawParam(id, meta.default);
            model.update(1000 / 60);

            return { modelHash, generatedAt: new Date().toISOString(), d1, d2, d3 };
        } catch (err) {
            capabilityError = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
            return null;
        } finally {
            (internal as unknown as { physics?: unknown }).physics = prevPhysics;
            probing = false;
            if (!wasPaused) app.ticker.start();
        }
    };

    internal.on("beforeModelUpdate", () => {
        if (probing) return;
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

    // 模型自身宽高（scale=1 时）；固定宽度模式只按宽度重算缩放。
    const baseWidth = Math.max(1, model.width);

    let baseX = 0;
    let baseY = 0;
    let tetherOffsetX = 0;
    let tetherOffsetY = 0;
    const fit = () => {
        const width = app.screen.width;
        if (!width) return;
        // 固定宽度：只按宽度铺满，高度随模型走（纵向滚动）。1.0 = 铺满不裁切。
        const byWidth = (width / baseWidth) * FIT_RATIO;
        const base = Math.max(0.05, byWidth);
        model.scale.set(base * view.scale);
        baseX = width / 2 + view.offsetX;
        // baseY 在 applySize 里按「绘制高 + offsetY」定，模型底部贴画布底。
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

    // 提线叠层（注册表驱动）：颜色/尺寸规格读 LINE_REGISTRY[id].render，数值统一取 tether.debug().lines；
    // 红框 = 活动区；蓝框 = 头线 L4；绿圈 = 头捕 L3；十字/θ 抓柄 = L5；d 抓柄 = L6；灰点/眼锁 = L7；
    // L0/L1/L2/L8..L11 暂无几何，只进 HUD。Ctrl+Shift+T 总开关，HUD 头部按钮单独折叠。
    const drawTetherDebug = () => {
        if (!tetherDebugOn || !host) return;
        const d = tether.debug();
        const r = d.region;
        const byId = new Map<LineId, ResolvedLine>(d.lines.map((l) => [l.id, l] as [LineId, ResolvedLine]));
        const colorOf = (id: LineId): string => LINE_REGISTRY[id].render.color;
        const withAlpha = (hex: string, a: number): string => {
            const n = parseInt(hex.slice(1), 16);
            return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
        };
        tdRegion.style.left = `${r.x - r.w / 2}px`;
        tdRegion.style.top = `${r.y - r.h / 2}px`;
        tdRegion.style.width = `${r.w}px`;
        tdRegion.style.height = `${r.h}px`;

        // 蓝框「头线」：头线 + 头捕平级，蓝框随角度合成移动；尺寸 = 红框一半（面积 1/4）。
        const box = boxSide(r);
        const yawLimit = Math.max(1, DEFAULT_LIMITS.headEllipsoid[0]);
        const pitchLimit = Math.max(1, DEFAULT_LIMITS.headEllipsoid[1]);
        const reachX = Math.max(1, r.w / 2 - box.w / 2);
        const reachY = Math.max(1, r.h / 2 - box.h / 2);
        const nx = Math.max(-1, Math.min(1, (d.manual.yaw + d.line.yaw + d.pose.yaw) / yawLimit));
        const ny = Math.max(-1, Math.min(1, -(d.manual.pitch + d.line.pitch + d.pose.pitch) / pitchLimit));
        const bx = r.x + nx * reachX;
        const by = r.y + ny * reachY;
        lastBox.x = bx;
        lastBox.y = by;
        tdLine.style.left = `${bx - box.w / 2}px`;
        tdLine.style.top = `${by - box.h / 2}px`;
        tdLine.style.width = `${box.w}px`;
        tdLine.style.height = `${box.h}px`;
        // 颜色由注册表 L4.render.color 驱动（虚线透明度沿用旧值）。
        tdLine.style.borderColor = withAlpha(colorOf("L4"), 0.55);

        // 绿圈「头捕」：半径 r(d)（d 改变半径），中心 = 头捕点。
        const headR = Math.max(12, d.headRadius);
        lastCap.x = d.target.x;
        lastCap.y = d.target.y;
        tdHead.style.left = `${d.target.x}px`;
        tdHead.style.top = `${d.target.y}px`;
        tdHead.style.width = `${headR * 2}px`;
        tdHead.style.height = `${headR * 2}px`;
        // 颜色由注册表 L3.render.color 驱动。
        tdHead.style.borderColor = withAlpha(colorOf("L3"), 0.9);

        // 十字线：竖尾贴蓝框上下边，横尾左贴蓝框左边、右到绿圈右缘；整体随 θ 绕头捕点转。
        tdCross.style.left = `${d.target.x}px`;
        tdCross.style.top = `${d.target.y}px`;
        tdCross.style.transform = `rotate(${d.theta}deg)`;
        const cvTop = by - box.h / 2 - d.target.y;
        const cvBot = by + box.h / 2 - d.target.y;
        tdVLine.style.left = "-1px";
        tdVLine.style.top = `${cvTop}px`;
        tdVLine.style.width = "2px";
        tdVLine.style.height = `${Math.max(8, cvBot - cvTop)}px`;
        const chLeft = bx - box.w / 2 - d.target.x;
        tdHLine.style.left = `${chLeft}px`;
        tdHLine.style.top = "-1px";
        tdHLine.style.width = `${Math.max(8, headR - chLeft)}px`;
        tdHLine.style.height = "2px";

        // 抓柄：θ 在绿圈顶、d 在绿圈右——**随 θ 一起绕头捕点转动**（灰线不画，转动由抓柄体现）。
        const knobRad = (d.theta * Math.PI) / 180;
        const knobCos = Math.cos(knobRad);
        const knobSin = Math.sin(knobRad);
        tdStepTheta.style.left = `${d.target.x + headR * knobSin}px`;
        tdStepTheta.style.top = `${d.target.y - headR * knobCos}px`;
        tdStepDepth.style.left = `${d.target.x + headR * knobCos}px`;
        tdStepDepth.style.top = `${d.target.y + headR * knobSin}px`;

        // 灰点「眼线」：头线子级，画在蓝框坐标里（蓝框中心=目视前方）。
        // 显示的是视线 e（不是眼参数 e−h）：拖头线时灰点在框内相对位置不变、视线不变。
        const dot = Math.max(12, Math.min(40, r.h * 0.1));
        tdEye.style.width = `${dot}px`;
        tdEye.style.height = `${dot}px`;
        const exN = Math.max(-1, Math.min(1, d.gaze.x));
        const eyN = Math.max(-1, Math.min(1, d.gaze.y));
        const rxg = Math.max(1, box.w / 2 - dot / 2);
        const ryg = Math.max(1, box.h / 2 - dot / 2);
        tdEye.style.left = `${bx + exN * rxg}px`;
        tdEye.style.top = `${by - eyN * ryg}px`;

        // 眼线锁线（被锁住、不可到达的区域）= 蓝框内两轴 blocked 半带之 union。
        // 头线方向 h：hnx>0 = 头右 → 锁左半；hny>0 = 头下（屏幕）→ 锁上半。与入侵公式补集一致。
        const hnx = Math.max(-1, Math.min(1, (d.manual.yaw + d.line.yaw + d.pose.yaw) / yawLimit));
        const hny = Math.max(-1, Math.min(1, -(d.manual.pitch + d.line.pitch + d.pose.pitch) / pitchLimit));
        const L = bx - box.w / 2;
        const R = bx + box.w / 2;
        const T = by - box.h / 2;
        const B = by + box.h / 2;
        // X 带（全高）
        let xl = 0, xw = 0;
        if (hnx > 0.01) { xl = L; xw = (hnx * box.w) / 2; }
        else if (hnx < -0.01) { xw = (-hnx * box.w) / 2; xl = R - xw; }
        // Y 带（避开 X 带，保证 union 内 alpha 均匀）
        let yt = 0, yh = 0, yl = L, yw = box.w;
        if (hny > 0.01) { yt = T; yh = (hny * box.h) / 2; }
        else if (hny < -0.01) { yh = (-hny * box.h) / 2; yt = B - yh; }
        if (xw > 1 && yh > 1) {
            if (hnx > 0) { yl = xl + xw; yw = R - yl; }
            else { yl = L; yw = xl - L; }
        }
        tdEyeLockX.style.left = `${xl}px`;
        tdEyeLockX.style.top = `${T}px`;
        tdEyeLockX.style.width = `${xw}px`;
        tdEyeLockX.style.height = `${box.h}px`;
        tdEyeLockX.style.display = xw > 1 ? "block" : "none";
        tdEyeLockY.style.left = `${yl}px`;
        tdEyeLockY.style.top = `${yt}px`;
        tdEyeLockY.style.width = `${yw}px`;
        tdEyeLockY.style.height = `${yh}px`;
        tdEyeLockY.style.display = yh > 1 ? "block" : "none";

        // 黄框「锁线」：只在动作期间露脸，尺寸按当次动作峰值收窄（幅度越大框越小）。
        // 锁线是「整个蓝框都落在里面」的区域：半宽 = 蓝框半宽 + 蓝框中心允许的行程。
        const reachXA = box.w / 2 + reachX * (1 - Math.max(0, lockAmp.yaw) / yawLimit);
        const reachYA = box.h / 2 + reachY * (1 - Math.max(0, lockAmp.pitch) / pitchLimit);
        const show = performance.now() < lockUntil && Math.abs(lockAmp.yaw) + Math.abs(lockAmp.pitch) > 0.5;
        tdLock.classList.toggle("on", show);
        if (show) {
            tdLock.style.left = `${r.x - reachXA}px`;
            tdLock.style.top = `${r.y - reachYA}px`;
            tdLock.style.width = `${reachXA * 2}px`;
            tdLock.style.height = `${reachYA * 2}px`;
        }

        // ---- 身体层：L0 身线（胸腔十字 + 2D 抓柄）/ L1 肩线（水平双肩线 + 抓柄）/ L2 臂骨架 ----
        // 锚点：脊线 = 画面下 62%（红框中心正下方，胸腔高度）。
        const torsoX = r.x;
        // 脊线锚点：胸腔 = 距画面底部 62%（即距顶部 38%），再保底压在红框下缘之下。
        const torsoY = Math.min(app.screen.height - 40, Math.max(r.y + r.h, app.screen.height * 0.38));
        lastTorso = { x: torsoX, y: torsoY };
        const l0 = byId.get("L0");
        const l0x = l0 ? l0.axes.x : 0;
        const l0z = l0 ? l0.axes.z : 0;
        const l0c = withAlpha(colorOf("L0"), 0.75);
        tdL0Cross.style.left = `${torsoX}px`;
        tdL0Cross.style.top = `${torsoY}px`;
        // 扭转弧：z 转动整条十字（视觉即「胸腔顺时针扭」）。
        tdL0Cross.style.transform = `rotate(${-l0z * 2}deg)`;
        const l0v = tdL0Cross.children[0] as HTMLElement;
        const l0h = tdL0Cross.children[1] as HTMLElement;
        l0v.style.left = "-1px";
        l0v.style.top = "-40px";
        l0v.style.width = "2px";
        l0v.style.height = "80px";
        l0v.style.background = l0c;
        l0h.style.left = "-40px";
        l0h.style.top = "-1px";
        l0h.style.width = "80px";
        l0h.style.height = "2px";
        l0h.style.background = l0c;
        // L0 抓柄：2D 位置 = (x/10*36, z/10*36)。
        tdL0Knob.style.left = `${torsoX + (l0x / 10) * 36}px`;
        tdL0Knob.style.top = `${torsoY + (l0z / 10) * 36}px`;
        tdL0Knob.style.borderColor = colorOf("L0");
        // L1 肩线：双肩水平线段随 ShoulderY 升降（−1..+1 → ±12px），中央升降箭头指示方向。
        const l1 = byId.get("L1");
        const sh = l1 ? l1.axes.y : 0;
        const shY = torsoY - 44 - sh * 12;
        lastShoulderY = shY;
        tdL1Seg.style.left = `${torsoX - r.w * 0.28}px`;
        tdL1Seg.style.top = `${shY}px`;
        tdL1Seg.style.width = `${r.w * 0.56}px`;
        tdL1Seg.style.borderColor = colorOf("L1");
        tdL1Arrow.style.left = `${torsoX}px`;
        tdL1Arrow.style.top = `${shY}px`;
        tdL1Arrow.style.borderBottomColor = colorOf("L1");
        tdL1Arrow.style.transform = `rotate(${sh >= 0 ? 0 : 180}deg)`;
        // L2 臂骨架：肩 → 肘 → 腕三段（+末端圆）；无参数时仅示意，不可拖。
        const l2c = withAlpha(colorOf("L2"), 0.8);
        const armLen = Math.max(44, r.w * 0.34);
        for (const [el, sign] of [[tdL2L, -1], [tdL2R, 1]] as Array<[SVGSVGElement, number]>) {
            const arm = byId.get("L2");
            const aVal = sign < 0 ? arm?.axes.la ?? 0 : arm?.axes.ra ?? 0;
            const bVal = sign < 0 ? arm?.axes.lb ?? 0 : arm?.axes.rb ?? 0;
            const ox = aVal * 12;
            const oy = -bVal * 12;
            const sx = torsoX + sign * r.w * 0.26;
            const sy = shY + 6;
            const a1 = (sign * 38) * (Math.PI / 180);
            const ex = sx + Math.sin(a1) * armLen * 0.55;
            const ey = sy + Math.cos(a1) * armLen * 0.55;
            const a2 = (sign * 16) * (Math.PI / 180);
            const wx = ex + Math.sin(a2) * armLen * 0.45;
            const wy = ey + Math.cos(a2) * armLen * 0.45;
            el.style.left = `${sx}px`;
            el.style.top = `${sy}px`;
            const path = el.querySelector("path") as SVGPathElement;
            path.setAttribute("d", `M0,0 L${ex - sx + ox},${ey - sy + oy} L${wx - sx + ox},${wy - sy + oy}`);
            path.setAttribute("stroke", l2c);
            const dot = el.querySelector("circle") as SVGCircleElement;
            dot.setAttribute("cx", String(wx - sx + ox));
            dot.setAttribute("cy", String(wy - sy + oy));
            dot.setAttribute("fill", l2c);
        }
        // L9 呼吸抓柄：胸腔左下，竖向拖（±0.2）。
        const breath = byId.get("L9");
        const bo = breath ? breath.axes.offset : 0;
        lastBreathY = torsoY + 26;
        tdL9Knob.style.left = `${torsoX - r.w * 0.3}px`;
        tdL9Knob.style.top = `${lastBreathY - (bo / 0.2) * 10}px`;
        tdL9Knob.style.borderColor = colorOf("L9");
        // L10 眨眼抓柄：胸腔右上，竖向拖（±0.2，负=眯）。
        const eyes = byId.get("L10");
        const eo = eyes ? eyes.axes.left : 0;
        lastEyesY = torsoY - 14;
        tdL10Knob.style.left = `${torsoX + r.w * 0.3}px`;
        tdL10Knob.style.top = `${lastEyesY - (eo / 0.2) * 10}px`;
        tdL10Knob.style.borderColor = colorOf("L10");

        // HUD：与几何取同一份 ResolvedLine[]；未接线的行显示灰态「无参数」。
        tdHud.style.display = d.hud ? "" : "none";
        if (d.hud) {
            for (const id of LINE_ORDER) {
                const row = hudRows.get(id);
                if (!row) continue;
                const line = byId.get(id);
                const def = LINE_REGISTRY[id];
                // 模型是否真的接了这条线：任一轴能找到参数（标准名或别名）才算「有参数」。
                const wired = Object.values(def.axes).some(
                    (a) => !a.binding || resolveParam(a.binding, (n) => exprParamIndex(n) >= 0) !== null,
                );
                if (!line || !wired) {
                    row.val.textContent = "无参数";
                    row.val.classList.add("none");
                    row.src.textContent = "";
                    continue;
                }
                row.val.classList.remove("none");
                const unit = def.unit === "deg" ? "°" : "";
                const fix = def.unit === "deg" ? 1 : 2;
                row.val.textContent = Object.entries(line.axes)
                    .map(([axis, val]) => `${axis} ${val >= 0 ? "+" : ""}${(val as number).toFixed(fix)}${unit}`)
                    .join("  ");
                row.src.textContent = line.source;
            }
        }
    };

    // 初始按暂停算：attach() 里的 setPaused(false) 负责真正启动 ticker。
    let paused = true;
    let disposed = false;
    let host: HTMLElement | null = null;

    const applySize = () => {
        if (disposed || !host) return;
        // 画布宽 = 舞台宽；画布高 = 模型绘制高（Pixi 的 model.height 已乘缩放），
        // 模型多高画布多高 → 页面竖向滚动。「大小」只作为模型缩放倍率在 fit() 里应用。
        const width = Math.max(160, Math.round(host.clientWidth));
        fit();
        const drawnH = Math.max(240, Math.round(model.height));
        baseY = drawnH + view.offsetY;
        model.position.set(baseX, baseY);
        app.renderer.resize(width, drawnH);
        canvas.style.width = `${width}px`;
        canvas.style.height = `${drawnH}px`;
        tether.setRegion(headRegion());
        // 红框随「大小」缩放后，头捕点可能落到新红框外：把绿圈整体夹回框内，避免绿圈半个身子出界。
        {
            const r = tether.getRegion();
            const rad = Math.max(12, tether.debug().headRadius);
            const t = tether.debug().target;
            tether.setHeadCapture(
                Math.max(r.x - r.w / 2 + rad, Math.min(r.x + r.w / 2 - rad, t.x)),
                Math.max(r.y - r.h / 2 + rad, Math.min(r.y + r.h / 2 - rad, t.y)),
                1,
            );
        }
    };

    const observer = new ResizeObserver(() => applySize());
    const onWindowResize = () => applySize();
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
            const ns = Math.max(0.2, Math.min(1.6, next.scale || 1));
            const nx = Math.max(-100, Math.min(100, next.offsetX || 0));
            const ny = Math.max(-100, Math.min(100, next.offsetY || 0));
            const oldScale = Math.max(0.2, view.scale || 1);
            const k = ns / oldScale;
            const dx = nx - view.offsetX;
            const dy = ny - view.offsetY;
            // 头捕点是模型头上的屏幕坐标：模型缩放以脚下锚点 (baseX, baseY) 为准，
            // 所以「大小」绕锚点缩放、「左右/上下」再平移，否则绿圈会脱节或跑到框边。
            const t = tether.debug().target;
            if (t.weight > 0.001 && (k !== 1 || dx !== 0 || dy !== 0)) {
                const tx = baseX + (t.x - baseX) * k + dx;
                const ty = baseY + (t.y - baseY) * k + dy;
                tether.setHeadCapture(tx, ty, t.weight);
            }
            view = {
                scale: ns,
                offsetX: nx,
                offsetY: ny,
                exprWeight: Math.max(0.3, Math.min(1, next.exprWeight || 1)),
                ampScale: Math.max(0.2, Math.min(2, next.ampScale || 1)),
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
                // 先定下这次的动作形状（幅度/拍数），退回与播放必须用同一份 plan。
                const plan = planProcedural(def, preset);
                const axis =
                    def.axis === paramIds.angleX ? "yaw"
                    : def.axis === paramIds.angleY ? "pitch"
                    : def.axis === paramIds.angleZ ? "roll" : null;
                // 头类预设统一走提线的头线通道；sway 这类身体动作仍由 plan.fn 直接写。
                const headline = headLineFor(preset, plan);
                // 执行前「退回」：动作峰值会顶出黄框（可执行范围）时，只把超出部分线性退回，
                // 让头线贴着黄线、留出这次动作需要的空间再播——不是回正中心。
                const amp: { yaw?: number; pitch?: number; roll?: number } = {};
                if (axis && headline) {
                    amp[axis] = Math.max(...headline.keys.map((k) => Math.abs(k.v)));
                }
                if (axis) {
                    const cur = tether.debug();
                    const ceil = tether.angleCeilings();
                    const sum = cur.manual[axis] + cur.pose[axis] + cur.line[axis];
                    const peak = Math.abs(amp[axis] || 0);
                    const margin = Math.max(0.5, ceil[axis] * 0.05);
                    if (Math.abs(sum) + peak >= ceil[axis] - margin) {
                        const moved = tether.retractHeadline(amp, 200);
                        // 只退一点点就不必等满 220ms，避免每次点动作都慢半拍。
                        if (moved > 0.3) {
                            await new Promise((resolve) => setTimeout(resolve, 220));
                            if (actionSeq !== seq) return false;
                        }
                    }
                }
                // 程序化动作的时长完全由 plan 决定（拍数/幅度/速度），actions.json 的 ms 只作展示参考。
                const duration = plan.dur;
                // 锁线：本动作在两个角度轴上的峰值决定黄框大小，动作期间一直显示。
                lockAmp = { yaw: Math.abs(amp.yaw || 0), pitch: Math.abs(amp.pitch || 0) };
                lockUntil = performance.now() + duration + 240;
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
                if (completed) {
                    procedural = null;
                    // 动作结束：黄框再留 240ms 让用户看清，然后自动隐去。
                    lockUntil = Math.min(lockUntil, performance.now() + 240);
                }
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
            lockAmp = { yaw: 0, pitch: 0 };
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
        /** 调试用：直接写一个参数并回读（验证写入通道是否真的生效）。 */
        debugWriteParam(id: string, value: number) {
            setRawParam(id, value);
            return exprReadParam(exprParamIndex(id));
        },
        debugParams() {
            if (disposed) return [];
            const out: string[] = [];
            try {
                const count = internal.coreModel.getParameterCount();
                for (let i = 0; i < count; i += 1) {
                    out.push(idHandleName(internal.coreModel.getParameterId(i)));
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
        setGaze(x: number, y: number, ms = 80) {
            tether.setGaze(x, y, ms);
        },
        setPose(spec: PoseSpec, opts?: { ms?: number }) {
            tether.setPose(spec, opts);
        },
        clearPose(opts?: { ms?: number }) {
            tether.clearPose(opts);
        },
        clearHeadLine() {
            tether.clearHeadLine();
            // 回正按钮 = 全回正：θ/d 也归零。
            tether.setThetaTier(0);
            tether.setDepthTier(0);
        },
        currentPose(): PoseState | null {
            return tether.currentPose();
        },
        tetherDebug() {
            return tether.debug() as unknown as Record<string, unknown>;
        },
        applyCapability(table: ParamTable | null) {
            applyCapability(table);
        },
        capabilityTable(): ParamTable | null {
            return capability;
        },
        probeParamTable(modelHash: string, opts?: { onProgress?: (msg: string) => void }) {
            return probeParamTable(modelHash, opts);
        },
        dumpParamEvidence(modelHash: string) {
            return dumpParamEvidence(modelHash);
        },
        capabilityError(): string {
            return capabilityError;
        },
        capabilityDiagnostics(): string[] {
            return capabilityDiag.slice();
        },
        quarantine(): QuarantineItem[] {
            return quarantine();
        },
        confirmParam(lineId: LineId, axis: string, verdict: QuarantineVerdict): ParamTable | null {
            return confirmParam(lineId, axis, verdict);
        },
        metrics() {
            return {
                w: model.width,
                h: model.height,
                sx: model.scale.x,
                sy: model.scale.y,
                cw: app.screen.width,
                ch: app.screen.height,
                baseX,
                baseY,
            };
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

/**
 * 提线探测（probe）：预提取 / 深提取的「渲染侧」。
 *
 * 只提供事实：参数量程与定义点、渲染一帧、取像素；判定与建表全在 `tether/probe.ts`（纯函数）。
 * 探测期的铁律：整帧只由本次写值决定——微动/接线/摆位都不许参与，否则同一组参数两次渲染
 * 就不同（实测 5%，足以把方向量成噪声）。所以 begin 会停 ticker、接管 beforeModelUpdate，
 * shot 用定帧时间戳手动推进。
 */

import type { BootedRenderer } from "./boot";
import type { InternalModel } from "./session";
import type { ParamInfo, Shot } from "../tether/probe";

/** 定帧时间戳：固定值即可，只用于喂引擎（此处不推进时间） */
const PROBE_CLOCK = 1000;

export interface ProbeDeps {
    internal: InternalModel;
    app: BootedRenderer["app"];
    /** 参数 id → 核心层下标（<0 表示模型没有这个参数） */
    paramIndex(id: string): number;
    /** 按核心层 id 句柄取可读名字 */
    idName(handle: unknown): string;
    /** 直接写参数（不做掩码），探测需要在任意层之上落值 */
    setRawParam(id: string, value: number): void;
    /** 停自动帧：探测期只由 shot 手动推进 */
    stopTicker(): void;
    /** 恢复自动帧（外壳自己判断是否 paused） */
    startTicker(): void;
    /** 收尾未完成的眨眼，避免残值留在眼开合参数上 */
    resetMicro(): void;
}

export interface Probe {
    begin(): void;
    end(): void;
    info(id: string): ParamInfo | null;
    ids(): string[];
    shot(writes: Record<string, number>): Shot;
    /** 当前是否在探测会话中（帧处理器据此整帧跳过） */
    on(): boolean;
}

export function createProbe(deps: ProbeDeps): Probe {
    const {internal, app} = deps;

    // 参数 id → 定义点；跨帧累积，保证这一批没写的参数不会停在上一次的值
    const probeDefaults = new Map<string, number>();
    let probeWrites: Record<string, number> = {};
    let probeOn = false;

    // 探测期最后一层写参：注册在微运行时之后（注册顺序即调用顺序），保证写值一定参与本帧变形
    const probeHandler = () => {
        for (const id of Object.keys(probeWrites)) deps.setRawParam(id, probeWrites[id]);
    };

    const reset = () => {
        // 把「本次探测会话里写过的全部参数」复位到定义点（不删表：表跨帧累积）
        for (const [id, value] of probeDefaults) deps.setRawParam(id, value);
        probeWrites = {};
    };

    /** 参数元信息：min/max/default 直读核心层，不猜 */
    const info = (id: string): ParamInfo | null => {
        const idx = deps.paramIndex(id);
        if (idx < 0) return null;
        try {
            const core = internal.coreModel as unknown as {
                getParameterMinimumValue(i: number): number;
                getParameterMaximumValue(i: number): number;
                getParameterDefaultValue(i: number): number;
            };
            return {
                id,
                min: core.getParameterMinimumValue(idx),
                max: core.getParameterMaximumValue(idx),
                def: core.getParameterDefaultValue(idx),
            };
        } catch {
            return null;
        }
    };

    /** 枚举模型全部参数 id（按核心层下标顺序） */
    const ids = (): string[] => {
        const out: string[] = [];
        try {
            const core = internal.coreModel as unknown as {
                getParameterCount(): number;
                getParameterId(index: number): unknown;
            };
            const count = core.getParameterCount();
            for (let i = 0; i < count; i += 1) out.push(deps.idName(core.getParameterId(i)));
        } catch {
            // 枚举失败就当没有
        }
        return out;
    };

    /**
     * 渲染一帧并取像素。writes 之外的探测参数先复位到定义点，
     * 保证每帧基准一致（loadParameters 会把上一帧的写值当基准带下来，必须自己清）。
     */
    const shot = (writes: Record<string, number>): Shot => {
        // 先把「本次探测会话里写过的所有参数」复位到定义点，再写本帧的值：
        // 只复位上一批的话，本批没写的参数会残留（实测眼 y 被眼 x 污染）
        reset();
        for (const id of Object.keys(writes)) {
            if (!probeDefaults.has(id)) probeDefaults.set(id, info(id)?.def ?? 0);
        }
        probeWrites = {...writes};
        for (const id of Object.keys(probeWrites)) deps.setRawParam(id, probeWrites[id]);
        // 定帧：dt 0、时间戳固定 —— 只按「当前参数」算一次变形，不推进物理动作/淡入淡出。
        // 用真实时间或 16.666 会让同一组写值的两帧肉眼可见地不同（头发惯性、动作淡出），
        // 方向判定就会被当噪声（实测同参数两帧差异 5%）。（2026-12-09 修）
        internal.update(0, PROBE_CLOCK);
        app.renderer.render(app.stage);
        // 像素提取是 Float32（每像素 16 字节），画布过大会把内存吃穿，宁可明确报错也别抛 RangeError
        const area = app.screen.width * app.screen.height;
        if (area > 8_000_000) {
            throw new Error(`画布过大${app.screen.width}×${app.screen.height}），无法做像素比对`);
        }
        const out = app.renderer.extract.pixels({target: app.stage});
        const buf = out.pixels as unknown as Uint8Array;
        return {
            px: new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)),
            w: out.width,
            h: out.height,
        };
    };

    return {
        begin() {
            if (probeOn) return;
            probeOn = true;
            // 新会话：清空复位表（参数 id 定义点）
            probeDefaults.clear();
            probeWrites = {};
            // 把「全部参数」拉回定义点：begin 之前微动/运行拖拽已经写过一批值，
            // 不清的话这些残值会一直带进每一帧（实测能让手臂的方向判定翻转）
            for (const id of ids()) {
                const meta = info(id);
                if (meta) deps.setRawParam(id, meta.def);
            }
            // 收尾未完成的眨眼：微动被 probeOn 挡掉后，残值会一直留在眼开合参数上
            deps.resetMicro();
            // ticker：帧只由 shot 手动推进，避免两次取帧之间被 ticker 插入
            deps.stopTicker();
            internal.on("beforeModelUpdate", probeHandler);
        },
        end() {
            if (!probeOn) return;
            probeOn = false;
            internal.off("beforeModelUpdate", probeHandler);
            reset();
            deps.startTicker();
        },
        info,
        ids,
        shot,
        on: () => probeOn,
    };
}

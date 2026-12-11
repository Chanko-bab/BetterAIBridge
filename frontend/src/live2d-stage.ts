/**
 * Live2D 舞台（外壳）：对外入口与装配。
 *
 * 拆分后这里只剩"接线"：boot 建渲染器、session 做引擎矫正、
 * 其余概念（motion / expression / voice / micro / space / tether / probe / frame）见 `live2d/`。
 * 不认智能体、不认页面、不认 AppService，立绘页怎么摆由调用方决定。
 */

import { CoordRuntime } from "./tether/runtime";
import { makeStageAdapter } from "./tether/stageAdapter";
import { mapHeadCapture, mapGaze, type RegionSpec } from "./tether/inputMap";
import { mountDebugOverlay } from "./tether/debugOverlay";
import type { ParamInfo, Shot } from "./tether/probe";
import type { DofCalib } from "./tether/coordinateSystem";
import { bootRenderer, isLive2DSupported, prefetchLive2D } from "./live2d/boot";
import { idHandleName, openSession } from "./live2d/session";
import type {
    ExpressionBlend,
    ExpressionParam,
    ExpressionSpec,
    Live2DStageHandle,
    Live2DStageOptions,
    StageAction,
    ViewSettings,
} from "./live2d/types";

export { isLive2DSupported, prefetchLive2D };
export type {
    ExpressionBlend,
    ExpressionParam,
    ExpressionSpec,
    Live2DStageHandle,
    Live2DStageOptions,
    Live2DStageStatus,
    StageAction,
    ViewSettings,
} from "./live2d/types";

// 模型缩到舞台的 94%，留一点呼吸空间（任务 4 会随 space 层迁走）
const FIT_RATIO = 0.94;

export async function mountLive2DStage(options: Live2DStageOptions): Promise<Live2DStageHandle> {
    options.onStatus?.("loading");
    const {app, canvas, model, engine} = await bootRenderer(options.host, options.modelURL);
    const {internal, mouth, paramIds, paramMask, verifiedParamIndex} = openSession(model);

    // 每次 playAction 递增；被 stopAction 打断时旧调用返回 false
    let actionSeq = 0;
    // 正在播的动作/表情数量，微动据此让位
    let actionPlaying = 0;

    let voiceAnalyser: AnalyserNode | null = null;
    let voicePlaying = false;
    let mouthLevel = 0;
    // 静音计时：连120 ms 没有音量就直接闭嘴，不等缓动衰减
    let silentSince = 0;
    let lastDebug = { rms: 0, db: -120, target: 0, level: 0 };
    let mouthSamples: Float32Array<ArrayBuffer> | null = null;

    /** analyser 的时RMS：语音大0.02.15，乘 8 后落0.16*/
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
            // 人声RMS 跨度很大，直接线性放大会一直顶1；改dBFS 映射
            // -46 dB 以下闭嘴466 dB 线性张开，再往上封顶
            const db = 20 * Math.log10(rms);
            const target = Math.min(1, Math.max(0, (db + 46) / 40));
            lastDebug = { rms, db, target, level: mouthLevel };
            return target;
        } catch {
            return 0;
        }
    };

    // ---- 表情层：语义 id exp3 参数 / 标准参数，互斥、带缓动----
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
            // 写不进去就保持原状，不能影响整帧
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
            // 表情文件坏了不该影响模型：留空并记一笔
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
            // 起口快、收口也快：0.32 150 ms 归零，避免停顿处半张嘴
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
    // 调试期关闭自动眨眼：避免微动层每帧写 ParamEyeLOpen/ROpen 覆盖眼线/眨眼线
    const AUTO_BLINK = false;
    const motionBusy = (): boolean => actionPlaying > 0;
    const writeIdx = (idx: number, value: number) => {
        if (idx < 0 || paramMask.has(idx)) return;
        try {
            (internal.coreModel as unknown as { setParameterValueByIndex(i: number, v: number): void }).setParameterValueByIndex(idx, value);
            paramMask.add(idx);
        } catch {
            // 写不进去就算了，不能影响整帧
        }
    };

    // ---- 提线：头/ 眼线 ----
    // 活动区按模型上半身算：三个头宽、头顶到胸口，换模型/改大小都跟着走
    const headRegion = () => {
        // 活动= 头部范围，比例对齐手绘图：高 = 绘制× 0.28、宽 = × 1.25，上沿贴住头顶
        // 用「实际绘制高」（模型× 当前缩放），「大小」滑杆一动，红框和模型一起等比缩放
        // Pixi model.height 读取时已经乘过缩放，就是屏幕上的绘制高；再乘 scale 会重复缩
        // （之前的 bug：大模型被算120px，线框变得很小且不跟着「大小」走）
        const drawnH = Math.max(120, model.height || app.screen.height);
        const h = Math.max(90, Math.min(drawnH * 0.28, app.screen.height * 0.72));
        const top = (baseY || app.screen.height) - drawnH;
        return {
            x: baseX || app.screen.width / 2,
            y: top + h / 2,
            w: h * 1.5,
            h,
        };
    };
    const runtime = new CoordRuntime(makeStageAdapter({
        hasParam: (id) => exprParamIndex(id) >= 0,
        writeParam: (id, v) => writeIdx(exprParamIndex(id), v),
        // 模型没有接骨架的位置参数时，用整体位移兜底（与调试台同一套）
        // 屏幕 y 向下、du y 向上 translate.y 取反026-12-08 修「上拖往下」倒反
      setOffset: (x, y) => { tetherOffsetX = (x - 0.5) * 2; tetherOffsetY = (0.5 - y) * 2; },
    }));
    const regionSpec = (): RegionSpec => {
        const r = headRegion();
        return { cx: r.x, cy: r.y, halfW: r.w / 2, halfH: r.h / 2 };
    };
    // 调试叠层：拖动每条线，直接驱runtime（姿行为/表情留待后期）
    // onDof 回调：右侧「参数调试」Drawer 要跟着滑条走（几何拖了，滑条也得动）。
    let dofListener: ((lineId: string, dofKey: string, value: number) => void) | null = null;
    const overlay = mountDebugOverlay({
        runtime,
        activeRegion: regionSpec,
        canvas,
        onDof: (lineId, dofKey, value) => dofListener?.(lineId, dofKey, value),
    });
    // 几何框架挂在舞台层（画布上方），默认隐藏；首次点亮时才 attach，避免在模型加载完成前刷新框架。

    const setRawParam = (name: string, value: number) => {
        try {
            internal.coreModel.setParameterValueById(internal.getIdSafe(name), value);
        } catch {
            // 单参数失败不影响探测其它参数
        }
    };

    // ---- 提线探测：预提取 / 深提取的「渲染侧----
    // 只提供事实：参数量程/定义点、渲染一帧、活动区；判定与建表全在 tether/probe.ts（纯函数）
    const probeDefaults = new Map<string, number>();
    let probeWrites: Record<string, number> = {};
    let probeOn = false;
    // 定帧时间戳：固定值即可，只用于喂引擎（此处不推进时间）
    const PROBE_CLOCK = 1000;
    // 探测期最后一层写参：注册在微运行时之后（注册顺序即调用顺序），保证写值一定参与本帧变形
    const probeHandler = () => {
        for (const id of Object.keys(probeWrites)) setRawParam(id, probeWrites[id]);
    };
    const probeReset = () => {
        // 把「本次探测会话里写过的全部参数」复位到定义点（不删表：表跨帧累积，
        // 保证这一批没写的参数不会停在上一次的值）
        for (const [id, value] of probeDefaults) setRawParam(id, value);
        probeWrites = {};
    };
    /** 参数元信息：min/max/default 直读核心层，不猜*/
    const probeParamInfo = (id: string): ParamInfo | null => {
        const idx = exprParamIndex(id);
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
    /** 枚举模型全部参数 id（按核心层下标顺序）*/
    const probeParamIds = (): string[] => {
        const ids: string[] = [];
        try {
            const core = internal.coreModel as unknown as {
                getParameterCount(): number;
                getParameterId(index: number): unknown;
            };
            const count = core.getParameterCount();
            for (let i = 0; i < count; i += 1) ids.push(idHandleName(core.getParameterId(i)));
        } catch {
            // 枚举失败就当没有
        }
        return ids;
    };
    /**
     * 渲染一帧并取像素。writes 之外的探测参数先复位到定义点
     * 保证每帧基准一致（loadParameters 会把上一帧的写值当基准带下来，必须自己清）
     */
    const probeShot = (writes: Record<string, number>): Shot => {
        // 先把「本次探测会话里写过的所有参数」复位到定义点，再写本帧的值：
        // 只复位上一批的话，本批没写的参数会残留（实测眼y 被眼x 污染）
        probeReset();
        for (const id of Object.keys(writes)) {
            if (!probeDefaults.has(id)) probeDefaults.set(id, probeParamInfo(id)?.def ?? 0);
        }
        probeWrites = { ...writes };
        for (const id of Object.keys(probeWrites)) setRawParam(id, probeWrites[id]);
        // 定帧：dt 0、时间戳固定 —只按「当前参数」算一次变形，不推进物动作/淡入淡出
        // 用真实时间或 16.666 会让同一组写值的两帧肉眼可见地不同（头发惯性、动作淡出）
        // 方向判定就会被当噪声（实测同参数两帧差异 5%）。（2026-12-09 修）
        internal.update(0, PROBE_CLOCK);
        app.renderer.render(app.stage);
        // 像素提取Float32（每像素 16 字节），画布过大会把内存吃穿，宁可明确报错也别抛 RangeError
        const area = app.screen.width * app.screen.height;
        if (area > 8_000_000) {
            throw new Error(`画布过大{app.screen.width}×${app.screen.height}），无法做像素比对`);
        }
        const out = app.renderer.extract.pixels({ target: app.stage });
        const buf = out.pixels;
        return {
            px: new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)),
            w: out.width,
            h: out.height,
        };
    };


    internal.on("beforeModelUpdate", () => {
        // 探测期整帧必须只probeShot 的写值决定：微动（眨漂移performance.now + 随机数）
        // 运行时接线、摆位一旦参与，同一组参数两次渲染就不同（实5%，足以把方向量成噪声）
        if (probeOn) return;
        const now = performance.now();
        if (view.idleMotion) {
            const busy = motionBusy();

            // 眨眼.5.5 秒一次，15% 概率连眨；闭60 ms、张开 80 ms
            if (AUTO_BLINK && !busy && now >= micro.blinkAt) {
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
                    // 60/140 时间闭合，其余张开
                    const close = t < 0.43 ? t / 0.43 : 1 - (t - 0.43) / 0.57;
                    const v = Math.max(0, 1 - close);
                    if (eyeL >= 0) writeIdx(eyeL, v);
                    if (eyeR >= 0) writeIdx(eyeR, v);
                }
            }

            // 位置漂移00 秒一次，4 秒正弦往返，幅度 ±1.5% / ±1% 高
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
        // 静止锁：先清掩码，运行时把全部参数重写一遍，覆盖微动分支的写入
        paramMask.clear();
        // 头捕 / 眼线交给运行时：放在微动分支外，关掉「微动」后拖动依然生效
        runtime.tick();
        // 位置：漂+ 提线头捕位移，每帧绝对写一次
        placeModel();
        // 掩码每帧清空：下一帧由各层重新声明自己占用的参数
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

    // 模型自身宽高（scale=1 时）；固定宽度模式只按宽度重算缩放
    const baseWidth = Math.max(1, model.width);

    let baseX = 0;
    let baseY = 0;
    let tetherOffsetX = 0;
    let tetherOffsetY = 0;
    const fit = () => {
        const width = app.screen.width;
        if (!width) return;
        // 固定宽度：只按宽度铺满，高度随模型走（纵向滚动）.0 = 铺满不裁切
        const byWidth = (width / baseWidth) * FIT_RATIO;
        const base = Math.max(0.05, byWidth);
        model.scale.set(base * view.scale);
        baseX = width / 2 + view.offsetX;
        // baseY applySize 里按「绘制高 + offsetY」定，模型底部贴画布底
    };

    // 位置合成：滑杆基+ 漂移（仅微动开 动作位移 + 头捕位移（2% / ±6% 高）
    // 自微动位置漂移已停（限制留待「动态拟真」）：位置只由提线驱动
    const placeModel = () => {
        // 位移幅度跟活动区走：拖到红框边缘 = 头走到红框边缘（随立绘大小同步放缩小）
        const region = headRegion();
        const ox = tetherOffsetX * (region.w / 2);
        const oy = tetherOffsetY * (region.h / 2);
        model.position.set(baseX + ox, baseY + oy);
    };

    // 初始按暂停算：attach() 里的 setPaused(false) 负责真正启动 ticker
    let paused = true;
    let disposed = false;
    let host: HTMLElement | null = null;

    const applySize = () => {
        if (disposed || !host) return;
        // 画布= 舞台宽；画布= 模型绘制高（Pixi model.height 已乘缩放），
        // 模型多高画布多高 页面竖向滚动。「大小」只作为模型缩放倍率fit() 里应用
        const width = Math.max(160, Math.round(host.clientWidth));
        fit();
        let drawnH = Math.max(240, Math.round(model.height));
        // 极端素材兜底：有的包基准尺寸极大（实测一width.2e4 的模型，按宽拟合后画布高
        // 19 万像素），画布本身能画，但像素提取要 1.8 GB，深提取直接 RangeError
        // 超过上限就按高度反推缩放（宽度方向相应变窄，居中），保证画布高可控
        const MAX_DRAWN_H = 6000;
        if (drawnH > MAX_DRAWN_H) {
            const k = MAX_DRAWN_H / drawnH;
            model.scale.set(model.scale.x * k);
            baseX = width / 2 + view.offsetX;
            drawnH = Math.max(240, Math.round(model.height));
        }
        baseY = drawnH + view.offsetY;
        model.position.set(baseX, baseY);
        app.renderer.resize(width, drawnH);
        canvas.style.width = `${width}px`;
        canvas.style.height = `${drawnH}px`;
        overlay.refresh();
    };

    const observer = new ResizeObserver(() => applySize());
    const onWindowResize = () => applySize();
    window.addEventListener("resize", onWindowResize);

    const handle: Live2DStageHandle = {
        canvas,
        get isReady() {
            return !disposed;
        },
        /** 提线层直写入口：托条拖一= 一setDof + tick（与调试浮层同路径）*/
        setTetherDof(lineId: string, dofKey: string, value: number) {
            if (disposed) return;
            runtime.setDof(lineId as never, dofKey, value);
            runtime.tick();
        },
        /** 几何拖动回调注册：画布上拖了某行，把新值回传给 UI（Drawer 滑条）*/
        onTetherDof(cb: (lineId: string, dofKey: string, value: number) => void) {
            dofListener = cb;
        },
        /** 调试/验收：当前 24 行几何值的扁平快照（"LineId.dofKey" → 值）*/
        debugTetherState() {
            const out: Record<string, number> = {};
            const st = runtime.state();
            for (const lineId of Object.keys(st)) {
                const row = st[lineId as keyof typeof st] as Record<string, number> | undefined;
                if (!row) continue;
                for (const k of Object.keys(row)) out[`${lineId}.${k}`] = row[k];
            }
            return out;
        },
        mountDebugOverlay(popHost: HTMLElement) {
            if (disposed) return;
            overlay.attach(popHost);
            // 默认隐藏：几何框架只在「参数调试」弹出时显示，隐藏时 display:none 不可选中/拖动。
            overlay.setVisible(false);
        },
        setDebugVisible(visible: boolean) {
            if (disposed) return;
            if (visible) overlay.attach(options.host);
            overlay.setVisible(visible);
            if (visible) overlay.refresh();
        },
        attach(target: HTMLElement) {
            if (disposed) return;
            host = target;
            if (canvas.parentElement !== target) target.appendChild(canvas);
            observer.disconnect();
            observer.observe(target);
            handle.setPaused(false);
            applySize();
            // Popover Ը㲻ٹһ main.ts İťҵ
        },
        detach() {
            if (disposed) return;
            handle.setPaused(true);
            observer.disconnect();
            host = null;
            canvas.remove();
            overlay.setVisible(false);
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
                // model.motion() 在动作开始时 resolve，不会在结束时通知
                // 时长Motion 对象自己getDuration()（秒），循环动作返回 -1 时退actions.json 的快照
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
                    // 拿不到就用快照值
                }
                actionPlaying += 1;
                try {
                    await new Promise((resolve) => setTimeout(resolve, duration));
                    // 动作文件自带 Loop:true（Hiyori TapBody 就是），引擎会一直转
                    // exec 类动作按「一次性」处理，到点主动停掉，交Idle
                    if (actionSeq === seq) {
                        try {
                            (internal as unknown as { motionManager?: { stopAllMotions(): void } })
                                .motionManager?.stopAllMotions();
                        } catch {
                            // 停不掉就让它转完这一轮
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
                // 表情是状态，立刻返回，不占忙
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
            try {
                (model.internalModel as unknown as { motionManager?: { stopAllMotions(): void } }).motionManager?.stopAllMotions();
            } catch {
                // 停不下来也不该影响页面
            }
        },
        setExpression(id: string, weight = 1, ms = 260) {
            if (disposed) return;
            const spec = exprSpecs.find((x) => x.id === id);
            for (const [key, other] of exprState) {
                if (key === id) continue;
                // 工具表情（隐藏水印）不参与互斥，必须一直保持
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
                // 工具表情（隐藏水印）常驻，不作为“当前表情”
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
        /** 调试用：直接写一个参数并回读（验证写入通道是否真的生效）*/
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
                // 枚举失败就返回空，调用方按无力自处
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
            runtime.setMany(mapHeadCapture(x, y, regionSpec()));
            runtime.tick();
        },
        setLookTarget(x: number, y: number, weight = 1) {
            this.setHeadCapture(x, y, weight);
        },
        setGaze(x: number, y: number, ms = 80) {
            runtime.setMany(mapGaze(x, y, regionSpec()));
            runtime.tick();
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
        probe: {
            begin() {
                if (disposed || probeOn) return;
                probeOn = true;
                // 新会话：清空复位表（参数 id 定义点）
                probeDefaults.clear();
                probeWrites = {};
                // 把「全部参数」拉回定义点：begin 之前微动/运行拖拽已经写过一批值，
                // 不清的话这些残值会一直带进每一帧（实测能让手臂的方向判定翻转）
                for (const id of probeParamIds()) {
                    const info = probeParamInfo(id);
                    if (info) setRawParam(id, info.def);
                }
                // 收尾未完成的眨眼：微动被 probeOn 挡掉后，残值会一直留在眼开合参数上
                micro.blinkStart = -1;
                if (eyeL >= 0) writeIdx(eyeL, 1);
                if (eyeR >= 0) writeIdx(eyeR, 1);
                // ticker：帧只由 probeShot 手动推进，避免两次取帧之间被 ticker 插入
                app.ticker.stop();
                internal.on("beforeModelUpdate", probeHandler);
            },
            end() {
                if (!probeOn) return;
                probeOn = false;
                internal.off("beforeModelUpdate", probeHandler);
                probeReset();
                if (!paused) app.ticker.start();
            },
            info: (id: string) => probeParamInfo(id),
            ids: () => probeParamIds(),
            shot: (writes: Record<string, number>) => probeShot(writes),
            headRegion: () => headRegion(),
            // 深提取的像素分析区域（shot 坐标 = canvas 坐标）：头部 bbox，头/歪头行只在这个区域里测，
            // 免得背景和身体把局部位移稀释掉
            headBand: () => {
                const r = headRegion();
                return { x0: r.x - r.w / 2, y0: r.y - r.h / 2, x1: r.x + r.w / 2, y1: r.y + r.h / 2 };
            },
        },
        setCalib(calib: Record<string, DofCalib>) {
            runtime.setCalib(calib);
        },
        get calibrated() {
            return runtime.calibrated;
        },
        dispose() {
            if (disposed) return;
            window.removeEventListener("resize", onWindowResize);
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
                // 销毁失败不该影响退出流程
            }
            try {
                app.destroy({ removeView: true }, { children: true });
            } catch {
                // 同上
            }
            canvas.remove();
            overlay.dispose();
        },
    };

    const lost = (event: Event) => {
        event.preventDefault();
        options.onStatus?.("error", "渲染上下文丢失");
        handle.setPaused(true);
    };
    canvas.addEventListener("webglcontextlost", lost);

    // 工具表情（隐藏水印等）在挂载时自动应用，权重 1、无缓动
    for (const spec of exprSpecs) {
        if (spec.utility) handle.setExpression(spec.id, 1, 1);
    }

    handle.attach(options.host);
    options.onStatus?.("ready");
    return handle;
}


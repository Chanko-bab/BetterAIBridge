/**
 * Live2D 舞台（外壳）：对外入口与装配。
 *
 * 拆分后这里只剩"接线"：boot 建渲染器、session 做引擎矫正、
 * 其余概念（motion / expression / voice / micro / space / tether / probe / frame）见 `live2d/`。
 * 不认智能体、不认页面、不认 AppService，立绘页怎么摆由调用方决定。
 */

import { mapHeadCapture, mapGaze } from "./tether/inputMap";
import type { ParamInfo, Shot } from "./tether/probe";
import type { DofCalib } from "./tether/coordinateSystem";
import { bootRenderer, isLive2DSupported, prefetchLive2D } from "./live2d/boot";
import { idHandleName, openSession } from "./live2d/session";
import { createExpression } from "./live2d/expression";
import { createMicro } from "./live2d/micro";
import { createMotion } from "./live2d/motion";
import { createSpace } from "./live2d/space";
import { createTether } from "./live2d/tether";
import { createVoice } from "./live2d/voice";
import type {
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

export async function mountLive2DStage(options: Live2DStageOptions): Promise<Live2DStageHandle> {
    options.onStatus?.("loading");
    const {app, canvas, model, engine} = await bootRenderer(options.host, options.modelURL);
    const {internal, mouth, paramIds, paramMask, verifiedParamIndex} = openSession(model);

    // ---- 表情层：语义 id / 标准参数，互斥、带缓动（逻辑在 live2d/expression.ts） ----
    const exprSpecs = options.expressions ?? [];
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

    let view: ViewSettings = { scale: 1, offsetX: 0, offsetY: 0, exprWeight: 1, ampScale: 1, idleMotion: true };
    const expression = createExpression({
        specs: exprSpecs,
        base: modelBase,
        paramIndex: exprParamIndex,
        read: exprReadParam,
        write: exprWriteParam,
        mask: (idx) => paramMask.add(idx),
        weight: () => view.exprWeight,
    });
    internal.on("beforeModelUpdate", () => expression.tick());

    if (mouth) internal.on("beforeModelUpdate", () => voice.tick());

    const eyeL = exprParamIndex(paramIds.eyeL);
    const eyeR = exprParamIndex(paramIds.eyeR);
    const writeIdx = (idx: number, value: number) => {
        if (idx < 0 || paramMask.has(idx)) return;
        try {
            (internal.coreModel as unknown as { setParameterValueByIndex(i: number, v: number): void }).setParameterValueByIndex(idx, value);
            paramMask.add(idx);
        } catch {
            // 写不进去就算了，不能影响整帧
        }
    };

    // ---- 表现层：动作 / 语音 / 微动 ----
    const motion = createMotion({model, engine});
    const voice = createVoice(mouth);
    const micro = createMicro({
        now: () => performance.now(),
        screen: () => ({width: app.screen.width, height: app.screen.height}),
        write: (idx, value) => writeIdx(idx, value),
        eyeL,
        eyeR,
        busy: () => motion.isBusy(),
    });

    // ---- 空间与提线 ----
    // 空间：缩放 / 摆位 / 头部活动区；提线：24 行几何动 + 调试叠层。
    // 两者互相调用，用 setOffset / setRefresh 两个晚绑定函数破解，模块之间没有 import 循环。
    const space = createSpace({app, canvas, model, view: () => view});
    const tether = createTether({
        internal,
        paramIndex: (id) => exprParamIndex(id),
        writeParam: (id, value) => writeIdx(exprParamIndex(id), value),
        canvas,
        debugHost: options.host,
        regionSpec: () => space.regionSpec(),
        setOffset: (x, y) => space.setOffset(x, y),
    });
    space.setRefresh(() => tether.refresh());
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
        // 探测期整帧必须只由 probeShot 的写值决定：微动（眨眼/漂移用 performance.now + 随机数）、
        // 运行时接线、摆位一旦参与，同一组参数两次渲染就不同（实测 5%，足以把方向量成噪声）
        if (probeOn) return;
        micro.tick(view.idleMotion);
        // 静止锁：先清掩码，运行时把全部参数重写一遍，覆盖微动分支的写入
        paramMask.clear();
        // 头捕 / 眼线交给运行时：放在微动分支外，关掉「微动」后拖动依然生效
        tether.tick();
        // 位置：基座 + 提线头捕位移，每帧绝对写一次
        space.placeModel();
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

    // 初始按暂停算：attach() 里的 setPaused(false) 负责真正启动 ticker
    let paused = true;
    let disposed = false;
    let host: HTMLElement | null = null;

    // 外壳只负责「拿宿主宽度 + 守卫」，尺寸计算全在 space
    const resizeNow = () => {
        if (disposed || !host) return;
        space.applySize(host.clientWidth);
    };

    const observer = new ResizeObserver(() => resizeNow());
    const onWindowResize = () => resizeNow();
    window.addEventListener("resize", onWindowResize);

    const handle: Live2DStageHandle = {
        canvas,
        get isReady() {
            return !disposed;
        },
        /** 提线层直写入口：托条拖一 = setDof + tick（与调试浮层同路径）*/
        setTetherDof(lineId: string, dofKey: string, value: number) {
            if (disposed) return;
            tether.setDof(lineId, dofKey, value);
        },
        /** 几何拖动回调注册：画布上拖了某行，把新值回传给 UI（Drawer 滑条）*/
        onTetherDof(cb: (lineId: string, dofKey: string, value: number) => void) {
            tether.onDof(cb);
        },
        /** 调试/验收：当前 24 行几何值的扁平快照（"LineId.dofKey" → 值）*/
        debugTetherState() {
            return tether.debugState();
        },
        mountDebugOverlay(popHost: HTMLElement) {
            if (disposed) return;
            tether.mountOverlay(popHost);
        },
        setDebugVisible(visible: boolean) {
            if (disposed) return;
            tether.setVisible(visible);
        },
        attach(target: HTMLElement) {
            if (disposed) return;
            host = target;
            if (canvas.parentElement !== target) target.appendChild(canvas);
            observer.disconnect();
            observer.observe(target);
            handle.setPaused(false);
            resizeNow();
            // Popover Ը㲻ٹһ main.ts İťҵ
        },
        detach() {
            if (disposed) return;
            handle.setPaused(true);
            observer.disconnect();
            host = null;
            canvas.remove();
            tether.setVisible(false);
        },
        resize() {
            resizeNow();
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
            resizeNow();
        },
        async playAction(action: StageAction, ms?: number) {
            if (disposed) return false;
            handle.stopAction();
            if (action.kind === "motion") {
                if (!action.group) return false;
                return motion.play(action, ms);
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
            motion.stop();
        },
        setExpression(id: string, weight = 1, ms = 260) {
            if (disposed) return;
            expression.set(id, weight, ms);
        },
        get activeExpression() {
            return expression.active();
        },
        expressions() {
            return expression.list();
        },
        debugExpr() {
            return expression.debug();
        },
        setVoiceAnalyser(analyser: AnalyserNode | null, playing: boolean) {
            if (disposed) return;
            voice.setAnalyser(analyser, playing);
        },
        debugMouth() {
            if (disposed || !mouth) return 0;
            return voice.level();
        },
        debugMouthRaw() {
            return voice.raw();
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
                ...micro.debug(),
                busy: motion.isBusy(),
                posX: model.position.x,
                posY: model.position.y,
                baseX: space.baseX(),
                baseY: space.baseY(),
            };
        },
        setHeadCapture(x: number, y: number, weight = 1) {
            tether.runtime.setMany(mapHeadCapture(x, y, space.regionSpec()));
            tether.tick();
        },
        setLookTarget(x: number, y: number, weight = 1) {
            this.setHeadCapture(x, y, weight);
        },
        setGaze(x: number, y: number, ms = 80) {
            tether.runtime.setMany(mapGaze(x, y, space.regionSpec()));
            tether.tick();
        },
        metrics() {
            return space.metrics();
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
                micro.reset();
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
            headRegion: () => space.headRegion(),
            // 深提取的像素分析区域（shot 坐标 = canvas 坐标）：头部 bbox，头/歪头行只在这个区域里测，
            // 免得背景和身体把局部位移稀释掉
            headBand: () => {
                const r = space.headRegion();
                return { x0: r.x - r.w / 2, y0: r.y - r.h / 2, x1: r.x + r.w / 2, y1: r.y + r.h / 2 };
            },
        },
        setCalib(calib: Record<string, DofCalib>) {
            tether.setCalib(calib);
        },
        get calibrated() {
            return tether.calibrated;
        },
        dispose() {
            if (disposed) return;
            window.removeEventListener("resize", onWindowResize);
            disposed = true;
            observer.disconnect();
            host = null;
            voice.setAnalyser(null, false);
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
            tether.dispose();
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


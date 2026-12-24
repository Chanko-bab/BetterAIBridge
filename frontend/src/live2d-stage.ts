// #舞台 · #装配
/**
 * Live2D 舞台（外壳）：对外入口与装配。
 *
 * 拆分后这里只剩"接线"：boot 建渲染器、session 做引擎矫正、
 * 其余概念（motion / expression / voice / micro / space / tether / probe / frame）见 `live2d/`。
 * 不认智能体、不认页面、不认 AppService，立绘页怎么摆由调用方决定。
 */

import { mapHeadCapture, mapGaze } from "./emotion-visual/tether/core/inputMap";
import type { DofCalib } from "./emotion-visual/tether/core/coordinateSystem";
import { bootRenderer, isLive2DSupported, prefetchLive2D } from "./live2d/stage/boot";
import { idHandleName, openSession } from "./live2d/stage/session";
import { createExpression } from "./live2d/stage/expression";
import { createMotion, motionCapabilities } from "./live2d/stage/motion";
import { createBodyAssetPort } from "./emotion-visual/body/runtime/assets";
import { createFrame } from "./live2d/stage/frame";
import { createProbe } from "./live2d/stage/probe";
import { createDetailLayer } from "./live2d/stage/details";
import { createShell } from "./live2d/stage/shell";
import { createSpace } from "./live2d/stage/space";
import { createTether } from "./live2d/stage/tether";
import { createVoice } from "./live2d/mouth/voice";
import { resolveMouthWrite } from "./emotion-visual/body/runtime/speech-layer";
import { readCoreParams, type CoreParamsLike } from "./live2d/stage/params-snapshot";
import type { MouthCue } from "./live2d/mouth/mouth-timeline";
import type {
    DetailState,
    DetailSwitchSpec,
    Live2DStageHandle,
    Live2DStageOptions,
    StageAction,
    ViewSettings,
} from "./live2d/stage/types";

export { isLive2DSupported, prefetchLive2D };
export type {
    ExpressionBlend,
    ExpressionParam,
    ExpressionSpec,
    DetailState,
    DetailSwitchSpec,
    Live2DStageHandle,
    Live2DStageOptions,
    Live2DStageStatus,
    StageAction,
    ViewSettings,
} from "./live2d/stage/types";

export async function mountLive2DStage(options: Live2DStageOptions): Promise<Live2DStageHandle> {
    options.onStatus?.("loading");
    const {app, canvas, model, engine} = await bootRenderer(options.host, options.modelURL);
    const {internal, mouth, paramMask, verifiedParamIndex} = openSession(model);

    // ---- 表情层：语义 id / 标准参数，互斥、带缓动（逻辑在 live2d/stage/expression.ts） ----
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

    let view: ViewSettings = { scale: 1, offsetX: 0, offsetY: 0, idleMotion: true };
    const expression = createExpression({
        specs: exprSpecs,
        base: modelBase,
        paramIndex: exprParamIndex,
        read: exprReadParam,
        write: exprWriteParam,
        mask: (idx) => paramMask.add(idx),
    });

    const writeIdx = (idx: number, value: number) => {
        if (idx < 0 || paramMask.has(idx)) return;
        try {
            (internal.coreModel as unknown as { setParameterValueByIndex(i: number, v: number): void }).setParameterValueByIndex(idx, value);
            paramMask.add(idx);
        } catch {
            // 写不进去就算了，不能影响整帧
        }
    };

    // ---- 表现层：动作 / 语音；常驻驱动由动态拟真层负责 ----
    const motion = createMotion({model, engine});
    // 嘴型由 tether.body.mouthOwner() 唯一裁决：voice 先写入缓冲值，帧末 tickVoice 再按 owner 决定是否落到引擎。
    let voicePending = 0;
    const voice = createVoice(mouth ? {
        ids: mouth.ids,
        read: mouth.read,
        set: (value: number) => { voicePending = value; },
    } : null);
    const bodyAssets = createBodyAssetPort({
        expressions: () => exprSpecs,
        motions: () => motionCapabilities(model),
        setExpression: (id, weight, ms) => expression.set(id, weight, ms),
        setEngineExpression: (id, weight, ms) => expression.set(id, weight, ms, "engine"),
        playMotion: (group, index) => motion.play({ group, index }),
        stopMotion: () => motion.stop(),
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
        assets: bodyAssets,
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

    // ---- 宿主壳：生命周期与尺寸变化（挂在哪个宿主、暂停与否）----
    const shell = createShell({
        canvas,
        onResize: (width) => space.applySize(width),
        onPause: (value) => {
            if (value) app.ticker.stop();
            else app.ticker.start();
        },
        onDetach: () => tether.setVisible(false),
    });

    // ---- 提线探测：渲染侧（判定与建表在 tether/probe/index.ts，纯函数）----
    const probe = createProbe({
        internal,
        app,
        paramIndex: (id) => exprParamIndex(id),
        idName: (handle) => idHandleName(handle as never),
        setRawParam: (id, value) => setRawParam(id, value),
        stopTicker: () => app.ticker.stop(),
        startTicker: () => {
            if (!shell.paused()) app.ticker.start();
        },
    });
    const detail = createDetailLayer({
        paramIndex: (id) => exprParamIndex(id),
        paramInfo: (id) => probe.info(id),
        mask: paramMask,
        write: (idx, value) => writeIdx(idx, value),
    });

    // ---- 帧管线：单一整帧回调，探测期整帧让出（顺序见 frame.ts）----
    // 两层写入，覆盖两种相反的 physics3 拓扑：
    //   1) 引擎 update 前推进各层一次并写参：physics 把这些参数当「输入」的模型（小幽灵：
    //      ParamAngleX -> ParamAngleX1）在本帧 physics.evaluate 读到新值，派生输出跟随；
    //   2) beforeModelUpdate 再原样落一次本帧写值：physics 把标准参数当「最终输出」的模型
    //      （大肥鱼：ParamAngleX 由 AngleX 物理输出）不会被物理结果顶回去。
    // 层只在 1) 推进一次，2) 不推进、不重复缓动/弹簧；探测期两层都让给 probe。
    let frameWrites: Array<[number, number]> = [];
    let frameActive = true;
    // 仅在 internal.update 的 rawUpdate 内为真：用于在 beforeModelUpdate（物理/姿态/重写之后、
    // coreModel.update 之前）读“这一帧真正拿去绘制的最终参数”，而不是 update 末尾被还原的基线。
    let frameWriting = false;
    // 独立窗镜像：只有有人接（sink != null）才采参数，约 30fps；没人接时零额外开销。
    let displaySink: ((params: number[]) => void) | null = null;
    let displayLastAt = -Infinity;
    // 主窗口隐藏/最小化时 rAF 会停：独立窗仍开则用镜像定时器手动推进同一 internal.update。
    let lastRealFrameAt = 0;
    let lastManualPumpAt = 0;
    let manualPump = false;
    const frame = createFrame({
        onBeforeUpdate: (callback) => {
            const rawUpdate = internal.update.bind(internal);
            (internal as unknown as { update(dt: number, now: number): void }).update = (dt, now) => {
                // 只有真实推进的帧（dt>0、非探测）才走两层；probe 的 0 秒复位帧必须保持纯设置。
                const writing = !probe.on() && dt > 0;
                frameActive = writing;
                if (writing) callback();
                frameWriting = writing;
                try {
                    rawUpdate(dt, now);
                } finally {
                    frameWriting = false;
                    frameActive = true;
                }
            };
        },
        onUpdate: (callback) => {
            internal.on("beforeModelUpdate", callback);
        },
        probing: () => probe.on() || !frameActive,
        advance: () => {
            paramMask.clear();
            tether.tick();
            expression.tick();
            if (mouth) {
                voice.tick();
                const value = resolveMouthWrite(tether.body.mouthOwner(), voicePending, tether.body.previewMouthLevel());
                if (value !== null) {
                    mouth.set(value);
                    for (const id of mouth.ids) {
                        const idx = exprParamIndex(id);
                        if (idx >= 0) paramMask.add(idx);
                    }
                }
            }
            // 细节开关放在最后：非默认项每帧绝对写；回默认只补写一帧就释放。
            detail.apply();
            space.placeModel();
            frameWrites = [];
            for (const idx of paramMask) {
                if (idx >= 0) frameWrites.push([idx, exprReadParam(idx)]);
            }
            paramMask.clear();
        },
        reapply: () => {
            const core = internal.coreModel as unknown as { setParameterValueByIndex(i: number, v: number): void };
            for (const [idx, value] of frameWrites) {
                try {
                    core.setParameterValueByIndex(idx, value);
                } catch {
                    // 单参数回写失败不能影响整帧
                }
            }
            paramMask.clear();
        },
    });
    // 必须在 createFrame 注册的 reapply 之后采：after updateMotions/表情/呼吸 → saveParameters →
    // physics/pose → beforeModelUpdate（本回调重写本帧表情/嘴型等 → 此处读取真正显示值）→
    // coreModel.update → loadParameters 还原。若在 rawUpdate 返回后才读，拿到的是还原后的物理前基线，
    // 物理输出/最终重写不会送到独立窗，动作看起来不跟主舞台。
    const captureDisplayFrame = () => {
        if (!frameWriting) return;
        const t = performance.now();
        if (!manualPump) lastRealFrameAt = t;
        if (!displaySink || t - displayLastAt < 30) return;
        displayLastAt = t;
        const params = readCoreParams(internal.coreModel as unknown as CoreParamsLike);
        if (params.length > 0) displaySink(params);
    };
    internal.on("beforeModelUpdate", captureDisplayFrame);

    const capabilities = () => {
        const params: Record<string, boolean> = {};
        for (const id of ["ParamEyeLOpen", "ParamEyeROpen", "ParamEyeBallX", "ParamEyeBallY", "ParamAngleX", "ParamAngleY", "ParamAngleZ", "ParamBodyAngleZ", "ParamMouthOpenY"]) {
            params[id] = exprParamIndex(id) >= 0;
        }
        return {
            params,
            expressions: exprSpecs.map((x) => ({
                id: x.id,
                level: x.level ?? "",
                source: x.source ?? "",
                utility: x.utility,
            })),
            motions: motionCapabilities(model),
        };
    };

    const handle: Live2DStageHandle = {
        canvas,
        get isReady() {
            return !shell.isDisposed();
        },
        /** 提线层直写入口：托条拖一 = setDof + tick（与调试浮层同路径）*/
        setTetherDof(lineId: string, dofKey: string, value: number) {
            if (shell.isDisposed()) return;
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
            if (shell.isDisposed()) return;
            tether.mountOverlay(popHost);
        },
        setDebugVisible(visible: boolean) {
            if (shell.isDisposed()) return;
            // 关掉调试/回到皮套预览时必须终止残留探测；探测帧会把整条 tether 帧
            // 管线短路，结果就是手动 setTetherDof 能动，神/形目标却永远不提交。
            if (!visible) probe.end();
            tether.setVisible(visible);
        },
        setBodyPreview(enabled: boolean) {
            if (shell.isDisposed()) return;
            if (enabled) probe.end();
            tether.setBodyPreview(enabled);
        },
        attach(target: HTMLElement) {
            shell.attach(target);
        },
        detach() {
            shell.detach();
        },
        resize() {
            shell.resize();
        },
        setPaused(value: boolean) {
            shell.setPaused(value);
        },
        applyView(next: ViewSettings) {
            const ns = Math.max(0.2, Math.min(1.6, next.scale || 1));
            const nx = Math.max(-100, Math.min(100, next.offsetX || 0));
            const ny = Math.max(-100, Math.min(100, next.offsetY || 0));
            view = {
                scale: ns,
                offsetX: nx,
                offsetY: ny,
                idleMotion: next.idleMotion !== false,
            };
            // 提线面板的「空闲动作」总开关：控制动态层的常驻驱动（呼吸/眨眼/视线/重心）
            tether.setDriversEnabled(view.idleMotion);
            shell.resize();
        },
        setDisplayFrameSink(sink: ((params: number[]) => void) | null) {
            if (shell.isDisposed()) {
                displaySink = null;
                return;
            }
            displaySink = sink;
            displayLastAt = -Infinity;
        },
        currentView() {
            return {...view};
        },
        displayOffset() {
            return space.captureOffset();
        },
        pumpMirrorWhileStalled() {
            if (shell.isDisposed() || probe.on()) return;
            const now = performance.now();
            // 真实 ticker 还在跑（<80ms 内有帧）：不插手，避免一帧推进两次。
            if (now - lastRealFrameAt < 80) return;
            let dt = now - lastManualPumpAt;
            if (!Number.isFinite(dt) || dt <= 0) dt = 16;
            dt = Math.max(8, Math.min(50, dt));
            lastManualPumpAt = now;
            manualPump = true;
            try {
                // 同一个 internal.update：会走 advance/物理/reapply 与上面的镜像快照，唯一运行时不变。
                (internal as unknown as {update(dt: number, now: number): void}).update(dt, now);
            } catch {
                // 兜底推进失败不能打断定时器/影响主窗口恢复
            } finally {
                manualPump = false;
            }
        },
        async playAction(action: StageAction, ms?: number) {
            if (shell.isDisposed()) return false;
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
            if (shell.isDisposed()) return;
            motion.stop();
        },
        setExpression(id: string, weight = 1, ms = 260) {
            if (shell.isDisposed()) return;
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
        setVoiceAnalyser(analyser: AnalyserNode | null, playing: boolean, cue: MouthCue | null = null) {
            if (shell.isDisposed()) return;
            voice.setAnalyser(analyser, playing, cue);
        },
        debugMouth() {
            if (shell.isDisposed() || !mouth) return 0;
            return voice.level();
        },
        debugMouthRaw() {
            return voice.raw();
        },
        setDetailSwitches(switches: DetailSwitchSpec[], state?: DetailState) {
            if (shell.isDisposed()) return;
            detail.setSpecs(switches, state);
        },
        setDetailState(state: DetailState) {
            if (shell.isDisposed()) return;
            detail.setState(state);
        },
        debugDetails() {
            return detail.debugState();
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
            if (shell.isDisposed()) return [];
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
            const dyn = tether.debugDynamics();
            const gaze = dyn?.drivers?.gaze ?? {};
            return {
                blinks: 0,
                busy: motion.isBusy(),
                gazeX: gaze.x ?? 0,
                gazeY: gaze.y ?? 0,
                driftX: 0,
                posX: model.position.x,
                posY: model.position.y,
                baseX: space.baseX(),
                baseY: space.baseY(),
                dynamics: dyn,
            };
        },
        setHeadCapture(x: number, y: number, weight = 1) {
            // 只写语义目标 S；动态层下一帧经弹簧+耦合落到线上
            tether.runtime.setMany(mapHeadCapture(x, y, space.regionSpec()));
        },
        setLookTarget(x: number, y: number, weight = 1) {
            this.setHeadCapture(x, y, weight);
        },
        setGaze(x: number, y: number, ms = 80) {
            tether.runtime.setMany(mapGaze(x, y, space.regionSpec()));
        },
        setDynamicsProfile(profile) {
            if (shell.isDisposed()) return;
            tether.setDynamicsProfile(profile);
        },
        setDynamicsAuthority(authority) {
            if (shell.isDisposed()) return;
            tether.setDynamicsAuthority(authority);
        },
        debugDynamics() {
            return tether.debugDynamics();
        },
        body() {
            return tether.body;
        },
        metrics() {
            return space.metrics();
        },
        probe: {
            begin() {
                if (shell.isDisposed()) return;
                probe.begin();
            },
            end() {
                probe.end();
            },
            info: (id: string) => probe.info(id),
            ids: () => probe.ids(),
            shot: (writes: Record<string, number>) => probe.shot(writes),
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
            if (shell.isDisposed()) return;
            displaySink = null;
            try {
                internal.off("beforeModelUpdate", captureDisplayFrame);
            } catch {
                // 引擎已卸载时忽略
            }
            probe.end();
            frame.stop();
            shell.dispose();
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

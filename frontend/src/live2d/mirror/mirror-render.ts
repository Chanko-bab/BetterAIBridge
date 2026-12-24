// #舞台 · #镜像窗
/**
 * 独立立绘窗的渲染端（只做镜像，不跑模拟）。
 *
 * 生命周期：bootRenderer 载入同一份模型 → openSession 关掉引擎 idle/呼吸/累加嘴型 →
 * 每帧在 beforeModelUpdate（物理之后、coreModel.update 之前）把主窗口发来的全参数快照原样写入。
 * 这里没有 BodyRuntime / CoordRuntime / DynamicsLayer / ActionScheduler / 情绪轮询 / 随机源。
 */
import {bootRenderer} from "../stage/boot";
import {openSession} from "../stage/session";
import {writeCoreParams, type CoreParamsLike} from "../stage/params-snapshot";
import type {ViewSettings} from "../stage/types";
import {STAGE_BASE_OFFSET_Y} from "../view/view-settings";

/** 满幅覆盖：不再预留 6% 空边；按较短边都铺满的方式放大，保持比例、允许纵向裁掉超出部分。 */
export const MIRROR_FIT_RATIO = 1;

export type MirrorPlacement = {scale: number; x: number; y: number};

/**
 * 独立窗布局：按窗口宽高做 cover 适配（max(w/bw,h/bh)），再叠主页面「大小/左右/上下」。
 * 横向居中、模型顶边在窗口顶部（= offsetY），超出的部分向下延伸被窗口裁掉；这样脸和上身
 * 默认看得清，窗口横向与高度都不再因旧的 94% 留边而空一圈。缩放=1、偏移=0时两条轴都覆盖。
 */
export function mirrorPlacement(input: {
    windowWidth: number;
    windowHeight: number;
    baseWidth: number;
    baseHeight: number;
    view: {scale: number; offsetX: number; offsetY: number};
    /** 捕线造成的整身位移（按绘制高度归一化）；缺省 0。 */
    capture?: {x: number; y: number};
}): MirrorPlacement {
    const w = Math.max(1, Number(input.windowWidth) || 1);
    const h = Math.max(1, Number(input.windowHeight) || 1);
    const bw = Math.max(1, Number(input.baseWidth) || 1);
    const bh = Math.max(1, Number(input.baseHeight) || 1);
    const rawScale = Number(input.view.scale);
    const viewScale = Number.isFinite(rawScale) ? Math.max(0.2, Math.min(1.6, rawScale)) : 1;
    const rawX = Number(input.view.offsetX);
    const rawY = Number(input.view.offsetY);
    const offsetX = Number.isFinite(rawX) ? Math.max(-100, Math.min(100, rawX)) : 0;
    const offsetY = Number.isFinite(rawY) ? Math.max(-100, Math.min(100, rawY)) : 0;
    const fit = Math.max(w / bw, h / bh) * MIRROR_FIT_RATIO;
    const scale = Math.max(0.01, fit * viewScale);
    const rawCapX = Number(input.capture?.x);
    const rawCapY = Number(input.capture?.y);
    const capX = Number.isFinite(rawCapX) ? Math.max(-1, Math.min(1, rawCapX)) : 0;
    const capY = Number.isFinite(rawCapY) ? Math.max(-1, Math.min(1, rawCapY)) : 0;
    const drawnH = bh * scale;
    // 顶边 = 默认下移基线 + offsetY（与主舞台同义）；底边放到 drawnH + 基线 + offsetY，超过窗口的部分裁掉。
    return {scale, x: w / 2 + offsetX + capX * drawnH, y: drawnH + STAGE_BASE_OFFSET_Y + offsetY + capY * drawnH};
}

export type MirrorModelHandle = {
    /** 模型参数总数（与主窗口同一模型时应一致；不一致的帧会被忽略）。 */
    readonly paramCount: number;
    /** 写入一帧最终参数并（若给了 view）重排；首帧成功后才把画布显现。 */
    applyFrame(params: readonly number[], view?: ViewSettings, capture?: {x: number; y: number}): boolean;
    dispose(): void;
};

type MirrorModelLike = {
    width: number;
    height: number;
    scale: {set(x: number, y?: number): void};
    position: {set(x: number, y: number): void};
    destroy?: () => void;
};

export async function mountMirrorModel(opts: {
    host: HTMLElement;
    modelURL: string;
    initialView?: ViewSettings;
    onFirstFrame?: () => void;
}): Promise<MirrorModelHandle> {
    const {app, canvas, model: rawModel} = await bootRenderer(opts.host, opts.modelURL);
    // bootRenderer 只创建 canvas（主舞台由 shell.attach 挂）；独立窗自己负责挂进 host。
    // 之前漏了这一行：模型其实在渲染，但 canvas 不在 DOM 里 → 真机只看到背景/灰窗。
    opts.host.appendChild(canvas);
    const model = rawModel as unknown as MirrorModelLike;
    // 镜像只显示主窗已经算完的最终参数，不能再用自己的 physics 对同一组角度二次仿真。
    const mirrorInternal = (rawModel as unknown as {internalModel?: {physics?: unknown}}).internalModel;
    if (mirrorInternal) mirrorInternal.physics = undefined;
    const session = openSession(rawModel as unknown as {internalModel: unknown});
    const core = session.internal.coreModel as unknown as CoreParamsLike;
    const paramCount = (() => {
        try {
            return Math.max(0, Math.trunc(Number(core.getParameterCount()) || 0));
        } catch {
            return 0;
        }
    })();
    const baseWidth = Math.max(1, Number(model.width) || 1);
    const baseHeight = Math.max(1, Number(model.height) || 1);
    let view: ViewSettings = {
        scale: opts.initialView?.scale ?? 1,
        offsetX: opts.initialView?.offsetX ?? 0,
        offsetY: opts.initialView?.offsetY ?? 0,
        idleMotion: opts.initialView?.idleMotion ?? true,
    };
    let latest: number[] | null = null;
    let capture = {x: 0, y: 0};
    let lastW = 0;
    let lastH = 0;
    let disposed = false;
    let shown = false;

    // 首帧到达前整窗透明（不闪一帧默认姿态）。
    canvas.style.opacity = "0";
    canvas.style.transition = "opacity .16s ease";

    const place = () => {
        if (disposed) return;
        // getBoundingClientRect 保留小数 CSS px（高 DPI/125% 时比 clientWidth 更准确，避免边缘露缝）。
        const rect = opts.host.getBoundingClientRect();
        const w = Math.max(1, Math.round((rect.width || opts.host.clientWidth) * 100) / 100);
        const h = Math.max(1, Math.round((rect.height || opts.host.clientHeight) * 100) / 100);
        if (w !== lastW || h !== lastH) {
            lastW = w;
            lastH = h;
            try {
                app.renderer.resize(w, h);
            } catch {
                // 渲染器还没就绪时下一帧再算
            }
            canvas.style.width = `${w}px`;
            canvas.style.height = `${h}px`;
        }
        const p = mirrorPlacement({windowWidth: w, windowHeight: h, baseWidth, baseHeight, view, capture});
        model.scale.set(p.scale);
        model.position.set(p.x, p.y);
    };

    // beforeModelUpdate：物理之后、coreModel.update 之前，把主窗口的最终参数原样压回去。
    const applyLatest = () => {
        if (disposed || !latest) return;
        writeCoreParams(core, latest);
    };
    session.internal.on("beforeModelUpdate", applyLatest);
    window.addEventListener("resize", place);
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
        // 视口尺寸变化即使没新一轮帧（主窗隐藏/暂停）也要立即按新宽高重排，不能等 window.resize 偶然触发。
        resizeObserver = new ResizeObserver(() => place());
        resizeObserver.observe(opts.host);
    }
    place();
    app.ticker.start();

    return {
        get paramCount() {
            return paramCount;
        },
        applyFrame(params, nextView, nextCapture) {
            if (disposed || !params || params.length === 0 || params.length !== paramCount) return false;
            latest = Array.from(params);
            let changed = false;
            if (nextView) {
                const next = {
                    scale: nextView.scale,
                    offsetX: nextView.offsetX,
                    offsetY: nextView.offsetY,
                    idleMotion: nextView.idleMotion !== false,
                };
                changed = next.scale !== view.scale || next.offsetX !== view.offsetX
                    || next.offsetY !== view.offsetY || next.idleMotion !== view.idleMotion;
                view = next;
            }
            if (nextCapture) {
                const nx = Number.isFinite(Number(nextCapture.x)) ? Math.max(-1, Math.min(1, Number(nextCapture.x))) : 0;
                const ny = Number.isFinite(Number(nextCapture.y)) ? Math.max(-1, Math.min(1, Number(nextCapture.y))) : 0;
                if (nx !== capture.x || ny !== capture.y) {
                    capture = {x: nx, y: ny};
                    changed = true;
                }
            }
            // 正常镜像帧的 view 不变；只有捕线整身位移每帧变，只重设模型 transform，不重复 resize。
            if (changed) {
                place();
            }
            if (!shown) {
                shown = true;
                canvas.style.opacity = "1";
                opts.onFirstFrame?.();
            }
            return true;
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            window.removeEventListener("resize", place);
            resizeObserver?.disconnect();
            resizeObserver = null;
            try {
                session.internal.off("beforeModelUpdate", applyLatest);
            } catch {
                // 引擎已卸载时忽略
            }
            try {
                app.ticker.stop();
            } catch {
                // 同上
            }
            try {
                rawModel.destroy?.();
                app.destroy({removeView: true}, {children: true});
            } catch {
                // 同上
            }
            canvas.remove();
        },
    };
}

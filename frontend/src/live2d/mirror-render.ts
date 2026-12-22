/**
 * 独立立绘窗的渲染端（只做镜像，不跑模拟）。
 *
 * 生命周期：bootRenderer 载入同一份模型 → openSession 关掉引擎 idle/呼吸/累加嘴型 →
 * 每帧在 beforeModelUpdate（物理之后、coreModel.update 之前）把主窗口发来的全参数快照原样写入。
 * 这里没有 BodyRuntime / CoordRuntime / DynamicsLayer / ActionScheduler / 情绪轮询 / 随机源。
 */
import {bootRenderer} from "./boot";
import {openSession} from "./session";
import {writeCoreParams, type CoreParamsLike} from "./params-snapshot";
import type {ViewSettings} from "./types";

/** 与主舞台同口径：模型缩到窗口的 94%，留一点呼吸空间。 */
export const MIRROR_FIT_RATIO = 0.94;

export type MirrorPlacement = {scale: number; x: number; y: number};

/**
 * 独立窗布局：按窗口宽高做 contain 适配，再叠主页面「大小/左右/上下」作为倍率与像素偏移。
 * 底边对齐窗口底、水平居中（与主舞台底边对齐画布底、水平居中一致）。
 */
export function mirrorPlacement(input: {
    windowWidth: number;
    windowHeight: number;
    baseWidth: number;
    baseHeight: number;
    view: {scale: number; offsetX: number; offsetY: number};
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
    const fit = Math.min(w / bw, h / bh) * MIRROR_FIT_RATIO;
    return {scale: Math.max(0.01, fit * viewScale), x: w / 2 + offsetX, y: h + offsetY};
}

export type MirrorModelHandle = {
    /** 模型参数总数（与主窗口同一模型时应一致；不一致的帧会被忽略）。 */
    readonly paramCount: number;
    /** 写入一帧最终参数并（若给了 view）重排；首帧成功后才把画布显现。 */
    applyFrame(params: readonly number[], view?: ViewSettings): boolean;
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
    let disposed = false;
    let shown = false;

    // 首帧到达前整窗透明（不闪一帧默认姿态）。
    canvas.style.opacity = "0";
    canvas.style.transition = "opacity .16s ease";

    const place = () => {
        if (disposed) return;
        const w = Math.max(1, opts.host.clientWidth);
        const h = Math.max(1, opts.host.clientHeight);
        try {
            app.renderer.resize(w, h);
        } catch {
            // 渲染器还没就绪时下一帧再算
        }
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        const p = mirrorPlacement({windowWidth: w, windowHeight: h, baseWidth, baseHeight, view});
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
    place();
    app.ticker.start();

    return {
        get paramCount() {
            return paramCount;
        },
        applyFrame(params, nextView) {
            if (disposed || !params || params.length === 0 || params.length !== paramCount) return false;
            latest = Array.from(params);
            if (nextView) {
                view = {
                    scale: nextView.scale,
                    offsetX: nextView.offsetX,
                    offsetY: nextView.offsetY,
                    idleMotion: nextView.idleMotion !== false,
                };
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

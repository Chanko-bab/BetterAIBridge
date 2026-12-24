// #舞台 · #舞台
/**
 * Live2D 启动：预检、等运行时、装引擎、建 app、载模型。
 *
 * 这个文件**不**做引擎矫正（idle 组 / 呼吸 / 嘴型在 `session.ts`），
 * 也**不**认宿主尺寸与布局（`space.ts` 的职责）。它只回答一件事：
 * "把渲染器和模型给我建起来，失败就报清楚哪一步失败"。
 */

const CORE_TIMEOUT_MS = 3000;

export const MAX_DPR = 2;

const MEMORY_MB = 128;

let pluginRegistered = false;

type PixiModule = typeof import("pixi.js");
type EngineModule = typeof import("untitled-pixi-live2d-engine/cubism");
export type Live2DModel = InstanceType<EngineModule["Live2DModel"]>;

export interface BootedRenderer {
    PIXI: PixiModule;
    engine: EngineModule;
    app: InstanceType<PixiModule["Application"]>;
    canvas: HTMLCanvasElement;
    model: Live2DModel;
}

async function waitForCore(): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < CORE_TIMEOUT_MS) {
        const core = (window as unknown as { Live2DCubismCore?: unknown }).Live2DCubismCore;
        if (core) return;
        await new Promise((resolve) => setTimeout(resolve, 80));
    }
    throw new Error("Live2D 运行时没有就绪");
}

/** 只做一次预检：没有 WebGL2 就别去加载那 800 KB 的渲染包 */
export function isLive2DSupported(): boolean {
    try {
        return !!document.createElement("canvas").getContext("webgl2");
    } catch {
        return false;
    }
}

/** 空闲/悬停预取：立绘页第一次进入时省掉 1.2 MB 引擎的下载与解析等待。 */
export const prefetchLive2D = (): void => {
    void import("pixi.js").catch(() => undefined);
    void import("untitled-pixi-live2d-engine/cubism").catch(() => undefined);
};

/**
 * 建渲染器 + 载模型。
 * `host` 只用来取初始画布尺寸，之后尺寸由 space 层接管。
 */
export async function bootRenderer(host: HTMLElement, modelURL: string): Promise<BootedRenderer> {
    if (!isLive2DSupported()) {
        throw new Error("这台机器的 WebView2 不支持 WebGL2");
    }
    await waitForCore();

    const [PIXI, engine] = await Promise.all([
        import("pixi.js"),
        import("untitled-pixi-live2d-engine/cubism"),
    ]);

    // 渲染管线只能注册一次，重复 add 会把同一套管线叠两遍
    if (!pluginRegistered) {
        PIXI.extensions.add(engine.Live2DPlugin);
        pluginRegistered = true;
    }
    engine.configureCubismSDK({ memorySizeMB: MEMORY_MB });

    const canvas = document.createElement("canvas");
    canvas.className = "l2d-canvas";

    const app = new PIXI.Application();
    await app.init({
        canvas,
        width: Math.max(1, host.clientWidth),
        height: Math.max(1, host.clientHeight),
        autoDensity: true,
        resolution: Math.min(window.devicePixelRatio || 1, MAX_DPR),
        backgroundAlpha: 0,
        antialias: true,
        preference: "webgl",
        autoStart: false,
    });

    const model = await engine.Live2DModel.from(modelURL, {
        textureOptions: { lod: "single-auto" },
        anchorMode: "drawable",
        autoInteract: false,
        // 眨眼由微动层自己驱动：引擎的间隔既不可控，也没法在表情占用眼睛时让位
        eyeBlink: false,
        motionPreload: engine.MotionPreloadStrategy.IDLE,
    });

    model.anchor.set(0.5, 1);
    app.stage.addChild(model);

    return {PIXI, engine, app, canvas, model};
}

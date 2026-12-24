// #舞台 · #舞台
/**
 * 空间（space）：模型缩放、摆位、头部活动区。
 *
 * 固定宽度拟合：画布宽度铺满，画布高度随模型绘制高（页面竖向滚动）；「大小」滑杆
 * 只作为缩放倍率。头部活动区（headRegion）是提线、探测、红框共用的事实来源。
 *
 * 与 tether 的互相调用用两个晚绑定函数破解，模块之间没有 import 循环：
 * - `setOffset`：提线兜底位移（归一化 0..1）写进本空间；
 * - `setRefresh`：本空间改完画布尺寸后，回调提线的叠层刷新（overlay.refresh）。
 */

import type { RegionSpec } from "../../emotion-visual/tether/core/inputMap";
import type { ViewSettings } from "./types";
import { STAGE_BASE_OFFSET_Y } from "../view/view-settings";

/** 模型缩到舞台的 94%，留一点呼吸空间 */
export const FIT_RATIO = 0.94;

export interface StageModelLike {
    width: number;
    height: number;
    scale: {x: number; y: number; set(x: number, y?: number): void};
    position: {x: number; y: number; set(x: number, y: number): void};
}

export interface SpaceDeps {
    app: {
        screen: {width: number; height: number};
        renderer: {resize(w: number, h: number): void};
    };
    canvas: HTMLCanvasElement;
    model: StageModelLike;
    /** 每次调用都取最新的视图设置（缩放/偏移/微动开关） */
    view(): ViewSettings;
}

export interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface Space {
    /** 只重算缩放与 baseX；applySize 内部第一步 */
    fit(): void;
    /** 外壳给宿主宽度：fit → 极端高反推 → renderer.resize → canvas 样式 → 刷新叠层 */
    applySize(width: number): void;
    headRegion(): Rect;
    regionSpec(): RegionSpec;
    placeModel(): void;
    /** 提线位移兜底：入参 0..1 归一化，内部按屏幕坐标反号存 */
    setOffset(x: number, y: number): void;
    /** 晚绑定提线的 overlay.refresh；未注入时是空操作 */
    setRefresh(fn: () => void): void;
    baseX(): number;
    baseY(): number;
    /** 提线捕线造成的整身位移，按当前绘制高度归一化（供独立窗原样跟手）。 */
    captureOffset(): {x: number; y: number};
    metrics(): {w: number; h: number; sx: number; sy: number; cw: number; ch: number; baseX: number; baseY: number};
}

export function createSpace(deps: SpaceDeps): Space {
    const {app, canvas, model, view} = deps;

    // 模型自身宽高（scale=1 时）；固定宽度模式只按宽度重算缩放
    const baseWidth = Math.max(1, model.width);

    let baseX = 0;
    let baseY = 0;
    let tetherOffsetX = 0;
    let tetherOffsetY = 0;
    let refresh: () => void = () => {};

    const fit = (width = app.screen.width) => {
        if (!width) return;
        // 固定宽度：只按宽度铺满，高度随模型走（纵向滚动）0.94 = 不裁切、留边
        const byWidth = (width / baseWidth) * FIT_RATIO;
        const base = Math.max(0.05, byWidth);
        model.scale.set(base * view().scale);
        baseX = width / 2 + view().offsetX;
        // baseY 由 applySize 按「绘制高 + offsetY + 默认下移基线」定
    };

    // 活动区按模型上半身算：三个头宽、头顶到胸口，换模型/改大小都跟着走
    const headRegion = (): Rect => {
        // 活动 = 头部范围，比例对齐手绘图：高 = 绘制 × 0.28、宽 = × 1.5，上沿贴住头顶
        // 用「实际绘制高」（模型 × 当前缩放），「大小」滑杆一动，红框和模型一起等比缩放
        // Pixi model.height 读取时已经乘过缩放，就是屏幕上的绘制高；再乘 scale 会重复缩
        // （之前的 bug：大模型被算成 120px，线框变得很小且不跟着「大小」走）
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

    const regionSpec = (): RegionSpec => {
        const r = headRegion();
        return {cx: r.x, cy: r.y, halfW: r.w / 2, halfH: r.h / 2};
    };

    // 位置合成：基座 + 提线位移（幅度跟活动区走：拖到红框边缘 = 头走到红框边缘）
    // 自微动的位置漂移已停（限制留待「动态拟真」）：位置只由提线驱动
    const placeModel = () => {
        const region = headRegion();
        const ox = tetherOffsetX * (region.w / 2);
        const oy = tetherOffsetY * (region.h / 2);
        model.position.set(baseX + ox, baseY + oy);
    };

    const setOffset = (x: number, y: number) => {
        // 屏幕 y 向下、du y 向上，translate.y 取反（2026-12-08 修「上拖往下」倒反）
        tetherOffsetX = (x - 0.5) * 2;
        tetherOffsetY = (0.5 - y) * 2;
    };

    const captureOffset = (): {x: number; y: number} => {
        const r = headRegion();
        const drawnH = Math.max(1, model.height || 1);
        return {
            x: (tetherOffsetX * (r.w / 2)) / drawnH,
            y: (tetherOffsetY * (r.h / 2)) / drawnH,
        };
    };

    const applySize = (width: number) => {
        // 画布宽 = 舞台宽；画布高 = 模型绘制高（Pixi model.height 已乘缩放），
        // 模型多高画布多高，页面竖向滚动。「大小」只作为模型缩放倍率，在 fit() 里应用
        const w = Math.max(160, Math.round(width));
        // 必须用本次宿主宽度算 fit：app.screen.width 还是旧画布宽度，
        // 窗口缩小时会先按旧宽缩放模型，随后画布已缩小 → 模型过大、错位。
        fit(w);
        let drawnH = Math.max(240, Math.round(model.height));
        // 极端素材兜底：有的包基准尺寸极大（实测一个 width 2.2e4 的模型，按宽拟合后画布高
        // 19 万像素），画布本身能画，但像素提取要 1.8 GB，深提取直接 RangeError
        // 超过上限就按高度反推缩放（宽度方向相应变窄，居中），保证画布高可控
        const MAX_DRAWN_H = 6000;
        if (drawnH > MAX_DRAWN_H) {
            const k = MAX_DRAWN_H / drawnH;
            model.scale.set(model.scale.x * k);
            baseX = w / 2 + view().offsetX;
            drawnH = Math.max(240, Math.round(model.height));
        }
        baseY = drawnH + view().offsetY + STAGE_BASE_OFFSET_Y;
        model.position.set(baseX, baseY);
        app.renderer.resize(w, drawnH);
        canvas.style.width = `${w}px`;
        canvas.style.height = `${drawnH}px`;
        // 叠层（红框）依赖画布尺寸，必须最后刷新
        refresh();
    };

    return {
        fit,
        applySize,
        headRegion,
        regionSpec,
        placeModel,
        setOffset,
        setRefresh(fn: () => void) {
            refresh = fn;
        },
        baseX: () => baseX,
        baseY: () => baseY,
        captureOffset,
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
    };
}

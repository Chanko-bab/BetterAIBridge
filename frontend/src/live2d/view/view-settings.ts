// #舞台 · #视图
/**
 * 立绘显示设置（O-06 清理后只剩：大小 / 左右 / 上下 / 微动）。
 *
 * - `readViewSettings`：把 `Live2DView` 返回值（含旧版多出来的表情强度/动作幅度/背景字段）
 *   收窄成当前真正消费的字段，旧字段一律忽略，不参与渲染也不作为隐藏配置；
 * - `viewSavePayload`：保存时只写这几个字段，不再把已删除的字段写回 view.json。
 */
import type {ViewSettings} from "../stage/types";

export const DEFAULT_VIEW_SETTINGS: ViewSettings = {
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    idleMotion: true,
};

/** 「上下=0」的默认视觉基线：立绘整体再向下 100（滑杆值仍保持 0..±100 语义）。 */
export const STAGE_BASE_OFFSET_Y = 100;

function finiteOr(value: unknown, fallback: number): number {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}

function clamp(value: number, lo: number, hi: number): number {
    return value < lo ? lo : value > hi ? hi : value;
}

/** 只读当前字段并夹到合法区间；缺失/旧字段/坏值回落默认（旧数据读入不崩）。 */
export function readViewSettings(raw: unknown): ViewSettings {
    const got = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    return {
        scale: clamp(finiteOr(got.scale, DEFAULT_VIEW_SETTINGS.scale), 0.2, 1.6),
        offsetX: clamp(finiteOr(got.offsetX, DEFAULT_VIEW_SETTINGS.offsetX), -100, 100),
        offsetY: clamp(finiteOr(got.offsetY, DEFAULT_VIEW_SETTINGS.offsetY), -100, 100),
        idleMotion: got.idleMotion !== false,
    };
}

/** 保存载荷：只包含当前字段（不再写已删除的表情强度/动作幅度/背景字段）。 */
export function viewSavePayload(view: ViewSettings): ViewSettings {
    return {
        scale: view.scale,
        offsetX: view.offsetX,
        offsetY: view.offsetY,
        idleMotion: view.idleMotion,
    };
}

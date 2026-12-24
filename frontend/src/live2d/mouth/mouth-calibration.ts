// #舞台 · #口型
/**
 * 嘴型分层幅度校准（纯函数、无模块级可变状态）。
 *
 * 这是嘴型唯一一档幅度配置：只作用于 live2d/mouth/voice.ts 写入 MouthWiring（ParamMouthOpenY）的值；
 * 不改说话形 11 条线（speech-layer.ts 不导入本模块），不新增设置项/UI/持久化。
 * 全局默认改 `MOUTH_CALIBRATION_DEFAULTS.mainGain`（须保持在 0.90~0.95）；
 * 按调用点临时覆盖：`createVoice(mouth, { mainGain: 0.90 })`。
 */

export interface MouthCalibration {
    /** 嘴型主幅度增益：文本模式 open、纯波形非平波、纯波形平波非静音都乘它；允许 0.90~0.95 */
    mainGain: number;
    /** 纯波形回退时平波微振的相对深度增益：d' = 0.28 * flatSpeechGain；不影响文本模式，也不改主峰 */
    flatSpeechGain: number;
    /** 纯波形回退时平波静音基线（0.1 + 0.18*wave）的整体增益；不乘 mainGain */
    silentGain: number;
}

export const MOUTH_CALIBRATION_DEFAULTS: Readonly<MouthCalibration> = Object.freeze({
    mainGain: 0.92, // 默认缩小 8%，落在 0.90~0.95 中间值
    flatSpeechGain: 1.0,
    silentGain: 1.0,
});

export const MOUTH_MAIN_GAIN_RANGE = [0.90, 0.95] as const;
export const MOUTH_AUX_GAIN_RANGE = [0, 2] as const;

function resolveGain(value: number | undefined, fallback: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return fallback;
    const v = value as number;
    if (v < min) return min;
    if (v > max) return max;
    return v;
}

/** 解析并夹取三档增益；每次返回全新的普通对象，不修改冻结的默认值。 */
export function resolveMouthCalibration(overrides?: Partial<MouthCalibration>): MouthCalibration {
    return {
        mainGain: resolveGain(
            overrides?.mainGain,
            MOUTH_CALIBRATION_DEFAULTS.mainGain,
            MOUTH_MAIN_GAIN_RANGE[0],
            MOUTH_MAIN_GAIN_RANGE[1],
        ),
        flatSpeechGain: resolveGain(
            overrides?.flatSpeechGain,
            MOUTH_CALIBRATION_DEFAULTS.flatSpeechGain,
            MOUTH_AUX_GAIN_RANGE[0],
            MOUTH_AUX_GAIN_RANGE[1],
        ),
        silentGain: resolveGain(
            overrides?.silentGain,
            MOUTH_CALIBRATION_DEFAULTS.silentGain,
            MOUTH_AUX_GAIN_RANGE[0],
            MOUTH_AUX_GAIN_RANGE[1],
        ),
    };
}

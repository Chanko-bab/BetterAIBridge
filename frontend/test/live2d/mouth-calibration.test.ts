import { describe, expect, it } from "vitest";
import {
    MOUTH_AUX_GAIN_RANGE,
    MOUTH_CALIBRATION_DEFAULTS,
    MOUTH_MAIN_GAIN_RANGE,
    resolveMouthCalibration,
} from "../../src/live2d/mouth/mouth-calibration";

describe("嘴型分层校准", () => {
    it("默认值：主增益 0.92、平波微振增益 1、静音基线增益 1", () => {
        expect(MOUTH_CALIBRATION_DEFAULTS).toEqual({ mainGain: 0.92, flatSpeechGain: 1, silentGain: 1 });
        expect(resolveMouthCalibration()).toEqual({ mainGain: 0.92, flatSpeechGain: 1, silentGain: 1 });
        expect(Object.isFrozen(MOUTH_CALIBRATION_DEFAULTS)).toBe(true);
        expect(resolveMouthCalibration()).not.toBe(resolveMouthCalibration());
    });

    it("主增益允许 0.90~0.95，并夹取越界/非有限值", () => {
        expect(MOUTH_MAIN_GAIN_RANGE).toEqual([0.90, 0.95]);
        expect(resolveMouthCalibration({ mainGain: 0.90 }).mainGain).toBe(0.90);
        expect(resolveMouthCalibration({ mainGain: 0.95 }).mainGain).toBe(0.95);
        expect(resolveMouthCalibration({ mainGain: 0.5 }).mainGain).toBe(0.90);
        expect(resolveMouthCalibration({ mainGain: 1.2 }).mainGain).toBe(0.95);
        expect(resolveMouthCalibration({ mainGain: Number.NaN }).mainGain).toBe(0.92);
        expect(resolveMouthCalibration({ mainGain: Number.POSITIVE_INFINITY }).mainGain).toBe(0.92);
    });

    it("平波与静音增益独立夹取到 [0,2]，不会连带改动主增益", () => {
        expect(MOUTH_AUX_GAIN_RANGE).toEqual([0, 2]);
        expect(resolveMouthCalibration({ flatSpeechGain: -1 })).toEqual({ mainGain: 0.92, flatSpeechGain: 0, silentGain: 1 });
        expect(resolveMouthCalibration({ flatSpeechGain: 5 })).toEqual({ mainGain: 0.92, flatSpeechGain: 2, silentGain: 1 });
        expect(resolveMouthCalibration({ silentGain: 0.5 })).toEqual({ mainGain: 0.92, flatSpeechGain: 1, silentGain: 0.5 });
        expect(resolveMouthCalibration({ silentGain: Number.NaN }).silentGain).toBe(1);
        expect(resolveMouthCalibration({ mainGain: 0.90, flatSpeechGain: 0.5, silentGain: 0.25 }))
            .toEqual({ mainGain: 0.90, flatSpeechGain: 0.5, silentGain: 0.25 });
    });
});

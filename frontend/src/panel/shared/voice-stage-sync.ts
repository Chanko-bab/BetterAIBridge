// #控制面板 · #共享
import type { Live2DStageHandle } from "../../live2d/stage/types";
import { getVoicePlaybackClock, type VoicePlaybackState } from "./voice";

export type VoiceStageTarget = Pick<Live2DStageHandle, "setVoiceAnalyser" | "body">;

/**
 * 把播放态同步到舞台：嘴型层拿 cue；说话行为层同时拿 cue + 真实播放时钟，
 * 据文本/语音位置生成三态说话行为；动作打断重入时仍用真实语音位置。
 */
export function syncVoicePlaybackToStage(stage: VoiceStageTarget, state: VoicePlaybackState): void {
    const analyser = state.playing ? state.analyser : null;
    const cue = state.playing ? state.cue : null;
    stage.setVoiceAnalyser(analyser, state.playing, cue);
    stage.body().setSpeechAudio(
        analyser,
        state.playing,
        cue,
        state.playing ? () => getVoicePlaybackClock().currentTimeMs : undefined,
    );
}

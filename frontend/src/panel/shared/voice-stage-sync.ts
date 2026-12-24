// #控制面板 · #共享
import type { Live2DStageHandle } from "../../live2d/stage/types";
import type { VoicePlaybackState } from "./voice";

export type VoiceStageTarget = Pick<Live2DStageHandle, "setVoiceAnalyser" | "body">;

/** 把播放态同步到舞台：cue 只交给嘴型层；说话形只接收 analyser/playing，不接文本与嘴型增益。 */
export function syncVoicePlaybackToStage(stage: VoiceStageTarget, state: VoicePlaybackState): void {
    const analyser = state.playing ? state.analyser : null;
    const cue = state.playing ? state.cue : null;
    stage.setVoiceAnalyser(analyser, state.playing, cue);
    stage.body().setSpeechAudio(analyser, state.playing);
}

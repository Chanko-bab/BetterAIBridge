import { describe, expect, it, vi } from "vitest";
import { syncVoicePlaybackToStage } from "../../src/panel/shared/voice-stage-sync";
import type { VoicePlaybackState } from "../../src/panel/shared/voice";
import type { MouthCue } from "../../src/live2d/mouth/mouth-timeline";
import type { VoiceStageTarget } from "../../src/panel/shared/voice-stage-sync";

function fakeStage() {
    const voiceCalls: Array<{ analyser: AnalyserNode | null; playing: boolean; cue: MouthCue | null | undefined }> = [];
    const speechCalls: Array<{ analyser: AnalyserNode | null; playing: boolean }> = [];
    const stage = {
        setVoiceAnalyser: vi.fn((analyser: AnalyserNode | null, playing: boolean, cue?: MouthCue | null) => {
            voiceCalls.push({ analyser, playing, cue });
        }),
        body: () => ({ setSpeechAudio: vi.fn((analyser: AnalyserNode | null, playing: boolean) => { speechCalls.push({ analyser, playing }); }) }),
    } as unknown as VoiceStageTarget;
    return { stage, voiceCalls, speechCalls };
}

describe("播放态到舞台的嘴型/说话形桥接", () => {
    const cue: MouthCue = { id: "voice-1", text: "你好。", durationMs: 1000, segmentIndex: 0, segmentCount: 1 };
    const analyser = {} as AnalyserNode;

    it("播放中：cue 只交给嘴型；说话形只收 analyser/playing（不接文本与嘴型增益）", () => {
        const { stage, voiceCalls, speechCalls } = fakeStage();
        syncVoicePlaybackToStage(stage, { playing: true, analyser, cue });
        expect(voiceCalls).toEqual([{ analyser, playing: true, cue }]);
        expect(speechCalls).toEqual([{ analyser, playing: true }]);
    });

    it("播放中但无文本线索：cue=null 仍透传，嘴型层自行回退纯波形", () => {
        const { stage, voiceCalls, speechCalls } = fakeStage();
        syncVoicePlaybackToStage(stage, { playing: true, analyser, cue: null });
        expect(voiceCalls).toEqual([{ analyser, playing: true, cue: null }]);
        expect(speechCalls).toEqual([{ analyser, playing: true }]);
    });

    it("停止态：即使 state 里残留 analyser/cue，也一律传 null/false", () => {
        const { stage, voiceCalls, speechCalls } = fakeStage();
        syncVoicePlaybackToStage(stage, { playing: false, analyser, cue });
        expect(voiceCalls).toEqual([{ analyser: null, playing: false, cue: null }]);
        expect(speechCalls).toEqual([{ analyser: null, playing: false }]);
    });
});

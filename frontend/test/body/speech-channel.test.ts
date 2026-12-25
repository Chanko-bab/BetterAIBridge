import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";
import { previewMouthLevel, SPEECH_PREVIEW } from "../../src/emotion-visual/body/runtime/speech-layer";
import { compileLibraryForm } from "../../src/emotion-visual/body/forms/form-library";

function fakeRuntime(): CoordRuntime {
    const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
    return new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
}

function fakeAnalyser(amplitude: number): AnalyserNode {
    return {
        fftSize: 256,
        getFloatTimeDomainData(arr: Float32Array) {
            arr.fill(amplitude);
        },
    } as unknown as AnalyserNode;
}

function geometry(rt: CoordRuntime, line: string, dof: string): number {
    const state = rt.targetState()[line as keyof ReturnType<CoordRuntime["targetState"]>] as Record<string, number> | undefined;
    return state?.[dof] ?? 0;
}

function speakingBody() {
    const rt = fakeRuntime();
    // 固定下位抽签随机源：同一用例里的 a/b 对照必须落到同一组下位神（否则 HeadLine.y 静息基线不同）。
    const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms: true, rng: () => 0.5 });
    const values = createDebugEmotionValues();
    values.joy = 8000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
    return { body, rt };
}

describe("说话双槽", () => {
    it("纯函数预览嘴型在 0.11..0.56 间按 320ms 周期变化", () => {
        const at = (elapsedMs: number) => previewMouthLevel({ elapsedMs } as never);
        expect(SPEECH_PREVIEW).toEqual({ periodMs: 320, minOpen: 0.11, maxOpen: 0.56 });
        expect(at(0)).toBeCloseTo(0.11, 6);
        expect(at(160)).toBeCloseTo(0.56, 6);
        expect(at(80)).toBeCloseTo(0.335, 6);
        expect(at(320)).toBeCloseTo(0.11, 6);
        expect(at(400)).toBeCloseTo(at(80), 8);
        for (const t of [0, 17, 63, 159, 160, 250, 319, 320, 777]) {
            const v = at(t);
            expect(v).toBeGreaterThanOrEqual(0.11 - 1e-9);
            expect(v).toBeLessThanOrEqual(0.56 + 1e-9);
        }
    });

    it("真实 TTS 与调试预览分槽，互不覆盖；source 按 TTS 优先", () => {
        const { body } = speakingBody();
        expect(body.setSpeechActive(true)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "preview" });
        expect(body.previewMouthLevel()).not.toBeNull();

        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "tts" });

        // 停 TTS 不清预览；停预览不清 TTS
        expect(body.setSpeechAudio(null, false)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "preview" });
        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(body.setSpeechActive(false)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "tts", speechOverlay: { templateId: "speech" } });

        expect(body.setSpeechAudio(null, false)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: false, speechSource: "none" });
        expect(body.snapshot().speechOverlay).toBeUndefined();
        expect(body.previewMouthLevel()).toBeNull();
    });
});

/** 真实帧管线：body 与 tether 同帧推进；默认给足 224ms > 220ms，让说话身体增益从 0 线性淡入到 1。 */
function advance(body: BodyRuntime, rt: CoordRuntime, ms: number, frameMs = 16): void {
    let left = ms;
    while (left > 0) {
        const dt = Math.min(frameMs, left);
        body.tick(dt);
        rt.tick(dt / 1000);
        left -= dt;
    }
}

function stepPair(a: BodyRuntime, rtA: CoordRuntime, b: BodyRuntime, rtB: CoordRuntime, ms: number): void {
    a.tick(ms);
    rtA.tick(ms / 1000);
    b.tick(ms);
    rtB.tick(ms / 1000);
}

function gainOf(body: BodyRuntime): number {
    return body.debugState().speechBodyGain as number;
}

function lowValues() {
    const low = createDebugEmotionValues();
    for (const key of Object.keys(low) as Array<keyof typeof low>) low[key] = 4900;
    return low;
}

/** 中性神：cases 均为零目标，跨“有无动态形”对照时 targetState 可逐键直接比较。 */
function neutralBody(dynamicForms: boolean, initialSpirit?: string) {
    const rt = fakeRuntime();
    const body = new BodyRuntime(rt, {
        profile: "anime",
        formlessMs: 50,
        dynamicForms,
        rng: () => 0.5,
        ...(initialSpirit ? { initialSpirit } : {}),
    });
    body.setAutoSpirit(false);
    return { body, rt };
}

/** 动态形会写到的提线（均非 case 受控，便于逐键比较）。 */
const DYNAMIC_LAYER_KEYS: readonly string[] = [
    "BodyLine.x", "BodyLine.y",
    "HeadLine.x", "HeadLine.y",
    "CaptureLine.x", "CaptureLine.y", "CaptureLine.depth", "CaptureLine.tilt",
];

/** 当前语义目标（几何值）的扁平快照：line.dof → 目标值。 */
function targetValues(rt: CoordRuntime): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [line, dofs] of Object.entries(rt.targetState())) {
        for (const [dof, value] of Object.entries(dofs)) out[`${line}.${dof}`] = value;
    }
    return out;
}

function expectTargetsMatch(a: Record<string, number>, b: Record<string, number>, keys: readonly string[]): void {
    for (const key of keys) expect(a[key] ?? 0, key).toBeCloseTo(b[key] ?? 0, 6);
}

function maxTargetDelta(a: Record<string, number>, b: Record<string, number>, keys: readonly string[]): number {
    let max = 0;
    for (const key of keys) max = Math.max(max, Math.abs((a[key] ?? 0) - (b[key] ?? 0)));
    return max;
}

/** 四路同步推进：dynSpeech / flatSpeech / dynSilent / flatSilent。 */
function advanceAll(
    pairs: Array<{ body: BodyRuntime; rt: CoordRuntime }>,
    ms: number,
    frameMs = 16,
): void {
    let left = ms;
    while (left > 0) {
        const dt = Math.min(frameMs, left);
        for (const { body, rt } of pairs) {
            body.tick(dt);
            rt.tick(dt / 1000);
        }
        left -= dt;
    }
}

describe("说话 × 前景动作（speechBodyGain）", () => {
    it("无前景形时完整叠加；动作开始 120ms 内淡出到 0，期间头线不被说话带偏", () => {
        const { body: a, rt: rtA } = speakingBody();
        const { body: b, rt: rtB } = speakingBody();
        expect(a.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        advance(a, rtA, 224);
        advance(b, rtB, 224);
        expect(gainOf(a)).toBe(1);
        const baseY = geometry(rtA, "HeadLine", "y");
        expect(Math.abs(baseY - geometry(rtB, "HeadLine", "y"))).toBeGreaterThan(0.001);

        expect(a.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(b.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        stepPair(a, rtA, b, rtB, 16);
        const fadeMid = gainOf(a);
        expect(fadeMid).toBeGreaterThan(0.5);
        expect(fadeMid).toBeLessThan(1);
        stepPair(a, rtA, b, rtB, 110);
        expect(gainOf(a)).toBe(0);
        // 淡出完成后说话叠加零增量。动作 enter 起点用 displayedNorms() 捕获（state - overlay*gain），
        // 而动态层弹簧对说话叠加有滞后，capture 会带一点与 overlay 无关的残差；enter 阶段锚定起点，
        // 等 enter 结束、两者都回到同一条动作路径后，有 TTS 的 a 与无说话的 b 头线必须完全一致。
        let guard = 0;
        while ((a.snapshot().formPhase === "enter" || b.snapshot().formPhase === "enter") && guard < 60) {
            stepPair(a, rtA, b, rtB, 16);
            guard += 1;
        }
        expect(a.snapshot().formPhase).not.toBe("enter");
        expect(geometry(rtA, "HeadLine", "y")).toBeCloseTo(geometry(rtB, "HeadLine", "y"), 6);
        expect(Math.abs(geometry(rtA, "HeadLine", "y") - baseY)).toBeGreaterThan(0.001);
        expect(a.snapshot()).toMatchObject({ speechActive: true, speechSource: "tts" });
    });

    it("动作自然 exit 后 220ms 内淡入恢复；动作期间说话叠加为零", () => {
        const { body: a, rt: rtA } = speakingBody();
        const { body: b, rt: rtB } = speakingBody();
        expect(a.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(a.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(b.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        stepPair(a, rtA, b, rtB, 200);
        expect(gainOf(a)).toBe(0);
        let guard = 0;
        while (a.snapshot().libraryForm !== null && guard < 400) {
            stepPair(a, rtA, b, rtB, 16);
            guard += 1;
        }
        expect(a.snapshot().libraryForm).toBeNull();
        expect(b.snapshot().libraryForm).toBeNull();
        stepPair(a, rtA, b, rtB, 110);
        const recovering = gainOf(a);
        expect(recovering).toBeGreaterThan(0.3);
        expect(recovering).toBeLessThan(0.8);
        expect(Math.abs(geometry(rtA, "HeadLine", "y") - geometry(rtB, "HeadLine", "y"))).toBeGreaterThan(0.001);
        stepPair(a, rtA, b, rtB, 120);
        expect(gainOf(a)).toBe(1);
    });

    it("旧回复动作（外部 motion 前景）同样以动作为主：说话身体暂停、只留嘴线，动作结束自动回说话", () => {
        const {body, rt} = speakingBody();
        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);

        body.beginExternalForeground();
        advance(body, rt, 140);
        expect(gainOf(body)).toBe(0);
        expect(body.mouthOwner()).toBe("tts");
        expect(body.snapshot()).toMatchObject({speechActive: true, speechSource: "tts"});

        body.endExternalForeground();
        advance(body, rt, 240);
        expect(gainOf(body)).toBe(1);
        expect(body.mouthOwner()).toBe("tts");
    });

    it("动作先起、TTS 在动作中开始：动作仍为主，说话只留嘴线；动作结束自动进入说话", () => {
        const {body, rt} = speakingBody();
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        advance(body, rt, 100);
        expect(body.snapshot().libraryForm).not.toBeNull();

        // 动作已经在前景；这时音频才起播。说话不能抢成身体主表演，只能走嘴线。
        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        advance(body, rt, 160);
        expect(gainOf(body)).toBe(0);
        expect(body.mouthOwner()).toBe("tts");
        expect(body.snapshot()).toMatchObject({speechActive: true, speechSource: "tts"});
        expect(body.snapshot().libraryForm).not.toBeNull();

        let guard = 0;
        while (body.snapshot().libraryForm !== null && guard < 400) {
            advance(body, rt, 16);
            guard += 1;
        }
        expect(body.snapshot().libraryForm).toBeNull();
        advance(body, rt, 240);
        expect(gainOf(body)).toBe(1);
        expect(body.mouthOwner()).toBe("tts");
        expect(body.snapshot().speechActive).toBe(true);
    });

    it("说话中取消动作：取消/退出结束后说话身体自动淡入回来", () => {
        const {body, rt} = speakingBody();
        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        advance(body, rt, 160);
        expect(gainOf(body)).toBe(0);
        expect(body.cancelLibraryForeground()).toBe(true);
        let guard = 0;
        while (body.snapshot().libraryForm !== null && guard < 400) {
            advance(body, rt, 16);
            guard += 1;
        }
        expect(body.snapshot().libraryForm).toBeNull();
        advance(body, rt, 240);
        expect(gainOf(body)).toBe(1);
        expect(body.mouthOwner()).toBe("tts");
    });

    it("静态核对（独显下位神）暂停说话身体叠加；取消后重新淡入", () => {
        const { body, rt } = speakingBody();
        body.setSpeechAudio(fakeAnalyser(0.4), true);
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
        const lower = body.catalog.lowerSpirits!.find((l) =>
            l.emotionId === "disgust" && l.technicalDimension === "expression")!;
        expect(body.setLowerSpirit(lower.id, { priority: 0, staticPose: true })).toBe(true);
        expect(body.snapshot().inspectHold).toBe(true);
        expect(gainOf(body)).toBe(0);
        body.tick(16);
        expect(gainOf(body)).toBe(0);
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.snapshot().inspectHold).toBeFalsy();
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
    });

    it("低态暂停说话身体叠加", () => {
        const { body, rt } = speakingBody();
        body.setSpeechAudio(fakeAnalyser(0.4), true);
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
        body.setEmotions(lowValues());
        body.setAutoSpirit(true);
        expect(body.snapshot().lowState).toBe(true);
        expect(gainOf(body)).toBe(0);
        body.tick(16);
        expect(gainOf(body)).toBe(0);
    });

    it("独显层暂停说话身体叠加；退出独显后 220ms 内淡入恢复", () => {
        const { body, rt } = speakingBody();
        body.setSpeechAudio(fakeAnalyser(0.4), true);
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
        expect(body.setSoloLayer("posture")).toBe(true);
        expect(body.snapshot().soloLayer).toBe("posture");
        expect(gainOf(body)).toBe(0);
        body.tick(16);
        expect(gainOf(body)).toBe(0);
        expect(body.setSoloLayer(null)).toBe(true);
        body.tick(220);
        expect(gainOf(body)).toBe(1);
    });

    it("独显中显式取消清理独显与队列：cancelForm/cancelLibraryForeground 后 soloLayer 清空且可重新进入独显", () => {
        const { body } = speakingBody();
        expect(body.setSoloLayer("posture")).toBe(true);
        expect(body.snapshot().soloLayer).toBe("posture");
        // 独显中换神/动作被拒绝并记 solo，不进入队列。
        expect(body.requestEmotionSpirit("love", { priority: 0 })).toBe(false);
        expect(body.snapshot().pendingQueue).toEqual([]);
        expect(body.cancelForm()).toBe(false);
        expect(body.snapshot().soloLayer).toBeUndefined();
        expect(body.setSoloLayer("posture")).toBe(true);
        expect(body.snapshot().soloLayer).toBe("posture");
        expect(body.requestEmotionSpirit("love", { priority: 0 })).toBe(false);
        expect(body.cancelLibraryForeground()).toBe(false);
        expect(body.snapshot().soloLayer).toBeUndefined();
        // 取消后不再残留 solo 状态：可重新进入独显，也能再正常退出回到普通通道。
        expect(body.setSoloLayer("posture")).toBe(true);
        expect(body.setSoloLayer(null)).toBe(true);
        expect(body.snapshot().soloLayer).toBeUndefined();
        expect(body.requestEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(body.snapshot().pendingQueue).toEqual([]);
    });

    it("独显中 setLowerSpirit/setStackSpirit 保留独显；setEmotionSpirit 是强入口：退出独显、落座并恢复说话", () => {
        const { body, rt } = speakingBody();
        body.setSpeechAudio(fakeAnalyser(0.4), true);
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
        expect(body.setSoloLayer("posture")).toBe(true);
        expect(gainOf(body)).toBe(0);

        expect(body.setStackSpirit("joy_stack_pose_W_N_expr_pleasing", { priority: 0 })).toBe(true);
        expect(body.snapshot().soloLayer).toBe("posture");
        expect(gainOf(body)).toBe(0);
        const lower = body.catalog.lowerSpirits!.find((l) =>
            l.emotionId === "disgust" && l.technicalDimension === "expression")!;
        expect(body.setLowerSpirit(lower.id, { priority: 0 })).toBe(true);
        expect(body.snapshot().soloLayer).toBe("posture");
        expect(gainOf(body)).toBe(0);

        // setEmotionSpirit：直接强入口，退出独显并落座到新神，随后说话增益按淡入规则恢复。
        expect(body.setEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(body.snapshot().soloLayer).toBeUndefined();
        expect(body.snapshot().emotionSpirit).toBe("love");
        expect(body.snapshot().pendingQueue).toEqual([]);
        advance(body, rt, 16);
        expect(body.snapshot().form).not.toBeNull();
        expect(["enter", "stay"]).toContain(body.snapshot().formPhase);
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
    });

    it("前景动作中不可进独显；取消动作后再进独显：说话被压为 suppressed、退出后恢复叠加与预算", () => {
        const { body, rt } = speakingBody();
        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        advance(body, rt, 100);
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        advance(body, rt, 200);
        expect(body.snapshot().libraryForm).not.toBeNull();
        // 前景动作不可进独显（保持现有门禁）。
        expect(body.setSoloLayer("posture")).toBe(false);
        expect(body.snapshot().soloLayer).toBeUndefined();
        expect(body.cancelLibraryForeground()).toBe(true);
        let guard = 0;
        while (body.snapshot().libraryForm !== null && guard < 400) {
            advance(body, rt, 16);
            guard += 1;
        }
        expect(body.snapshot().libraryForm).toBeNull();

        expect(body.setSoloLayer("posture")).toBe(true);
        expect(body.snapshot().soloLayer).toBe("posture");
        expect(body.mouthOwner()).toBe("suppressed");
        expect(gainOf(body)).toBe(0);
        body.tick(16);
        expect(gainOf(body)).toBe(0);

        expect(body.setSoloLayer(null)).toBe(true);
        expect(body.snapshot().soloLayer).toBeUndefined();
        expect(gainOf(body)).toBe(0);
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
        expect(body.debugState().headBudget).not.toBeNull();
        expect(body.mouthOwner()).toBe("tts");
    });

    it("独显中显式取消清掉 soloSavedForm：取消后不再恢复旧形", () => {
        const { body, rt } = speakingBody();
        advance(body, rt, 16);
        const formBefore = body.snapshot().form;
        expect(formBefore).not.toBeNull();
        expect(body.setSoloLayer("posture")).toBe(true);
        expect(body.snapshot().form).toBeNull();
        // 独显中 activeForm 保存在 soloSavedForm：取消清空独显/保存形，无 activeForm 返回 false。
        expect(body.cancelForm()).toBe(false);
        expect(body.snapshot().soloLayer).toBeUndefined();
        expect(body.setSoloLayer(null)).toBe(true);
        advance(body, rt, 16);
        // 旧形没有被恢复（soloSavedForm 已清）。
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().soloLayer).toBeUndefined();
    });

    it("换神过渡期间暂停说话身体叠加", () => {
        const { body, rt } = speakingBody();
        body.setSpeechAudio(fakeAnalyser(0.4), true);
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
        expect(body.requestEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(body.debugState().transition).not.toBeNull();
        expect(gainOf(body)).toBe(0);
        body.tick(16);
        expect(gainOf(body)).toBe(0);
    });
});

describe("说话重编译（profile / 视觉神切换）", () => {
    it("说话中切档：speechCompileKey 变、elapsedMs 不归零、预览嘴型连续推进", () => {
        const { body } = speakingBody();
        expect(body.setSpeechActive(true)).toBe(true);
        body.tick(16);
        body.tick(16);
        body.tick(16);
        const before = body.previewMouthLevel();
        expect(before).not.toBeNull();
        expect(body.debugState().speechCompileKey).toBe("speech|anime|joy");
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "preview", speechOverlay: { templateId: "speech" } });

        expect(body.setProfile("realistic")).toBe(true);
        expect(body.debugState().speechCompileKey).toBe("speech|realistic|joy");
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "preview", speechOverlay: { templateId: "speech" } });
        // 重编译保留旧 overlay 的 elapsedMs：切换瞬间预览嘴型不跳回 0.11。
        expect(body.previewMouthLevel()).toBeCloseTo(before!, 8);
        body.tick(16);
        expect(body.previewMouthLevel()).not.toBeCloseTo(before!, 6);
        expect(body.previewMouthLevel()).toBeGreaterThanOrEqual(SPEECH_PREVIEW.minOpen - 1e-9);
        expect(body.previewMouthLevel()).toBeLessThanOrEqual(SPEECH_PREVIEW.maxOpen + 1e-9);
    });

    it("说话中切情绪神：key 随 librarySpiritId 变，TTS 能量保留、预览嘴型连续", () => {
        const { body } = speakingBody();
        expect(body.setSpeechActive(true)).toBe(true);
        body.tick(16);
        const previewBefore = body.previewMouthLevel();
        expect(previewBefore).not.toBeNull();
        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        for (let i = 0; i < 12; i += 1) body.tick(16);
        const energyBefore = body.snapshot().speechOverlay?.energy;
        expect(energyBefore).toBeGreaterThan(0.45);
        expect(body.debugState().speechCompileKey).toBe("speech|anime|joy");

        expect(body.setEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(body.debugState().speechCompileKey).toBe("speech|anime|love");
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "tts", speechOverlay: { templateId: "speech" } });
        expect(body.snapshot().speechOverlay?.energy).toBeCloseTo(energyBefore!, 8);
        expect(body.mouthOwner()).toBe("tts");
        body.tick(16);
        expect(body.mouthOwner()).toBe("tts");
        // 停 TTS 后预览槽接管：其 elapsedMs 在重编译与 TTS 抢占显示期间均未重置/推进，嘴型与切换前一致。
        expect(body.setSpeechAudio(null, false)).toBe(true);
        expect(body.mouthOwner()).toBe("preview");
        expect(body.previewMouthLevel()).toBeCloseTo(previewBefore!, 8);
        body.tick(16);
        expect(body.previewMouthLevel()).not.toBeCloseTo(previewBefore!, 6);
    });

    it("说话中切档后叠加采用新档位模板：与一开始就在新档说话等价", () => {
        const { body: a, rt: rtA } = speakingBody();
        const { body: b, rt: rtB } = speakingBody();
        // a：先在 anime 开说话，再切到 realistic（触发重编译）；b：先切 realistic 再开说话（直接按新档编译）。
        expect(a.setSpeechActive(true)).toBe(true);
        expect(a.setProfile("realistic")).toBe(true);
        expect(b.setProfile("realistic")).toBe(true);
        expect(b.setSpeechActive(true)).toBe(true);
        expect(a.debugState().speechCompileKey).toBe("speech|realistic|joy");
        expect(b.debugState().speechCompileKey).toBe("speech|realistic|joy");
        for (let i = 0; i < 14; i += 1) {
            a.tick(16);
            rtA.tick(0.016);
            b.tick(16);
            rtB.tick(0.016);
        }
        expect(a.snapshot().speechSource).toBe("preview");
        // 两档说话形现在是各自独立的 profileCurves（realistic=完整手势循环，anime=源 stay 循环）：
        // 若切档后不重编译，a 会继续用 anime 形状，与 b 的 realistic 形状必有可见差异。
        expect(geometry(rtA, "HeadLine", "y")).toBeCloseTo(geometry(rtB, "HeadLine", "y"), 8);
        expect(geometry(rtA, "HeadLine", "x")).toBeCloseTo(geometry(rtB, "HeadLine", "x"), 8);
        expect(geometry(rtA, "BodyLine", "x")).toBeCloseTo(geometry(rtB, "BodyLine", "x"), 8);
    });

    it("运行时按档取不同说话形：同一神同一时刻 anime / realistic / streamer 目标不同", () => {
        const make = (profile: "anime" | "realistic" | "streamer") => {
            const rt = fakeRuntime();
            const body = new BodyRuntime(rt, { profile, formlessMs: 50, dynamicForms: false, rng: () => 0.5 });
            const values = createDebugEmotionValues();
            values.joy = 8000;
            body.setEmotions(values);
            body.setAutoSpirit(false);
            expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
            return { body, rt };
        };
        const a = make("anime");
        const r = make("realistic");
        const s = make("streamer");
        const aOff = make("anime");
        const rOff = make("realistic");
        const sOff = make("streamer");
        for (const { body } of [a, r, s]) expect(body.setSpeechActive(true)).toBe(true);
        for (const pair of [a, r, s, aOff, rOff, sOff]) advance(pair.body, pair.rt, 200);
        expect(a.body.debugState().speechCompileKey).toBe("speech|anime|joy");
        expect(r.body.debugState().speechCompileKey).toBe("speech|realistic|joy");
        expect(s.body.debugState().speechCompileKey).toBe("speech|streamer|joy");
        const keys = [["HeadLine", "y"], ["HeadLine", "x"], ["LeftEyeLine", "y"], ["BodyLine", "x"]] as const;
        const delta = (x: { rt: CoordRuntime }, y: { rt: CoordRuntime }) => {
            let max = 0;
            for (const [line, dof] of keys) max = Math.max(max, Math.abs(geometry(x.rt, line, dof) - geometry(y.rt, line, dof)));
            return max;
        };
        // 三档的说话叠加都确实在推线（与各自关掉说话的对照不同）。
        expect(delta(a, aOff)).toBeGreaterThan(0.003);
        expect(delta(r, rOff)).toBeGreaterThan(0.003);
        expect(delta(s, sOff)).toBeGreaterThan(0.003);
        // 同一时刻三档目标互不相同：不是旧全局 anime 形状 × 档位增益。
        expect(delta(a, r)).toBeGreaterThan(0.003);
        expect(delta(a, s)).toBeGreaterThan(0.003);
        expect(delta(r, s)).toBeGreaterThan(0.003);
    });

    it("重编译失败：保留旧 overlay 不崩溃、记录一次 speech_compile、不每帧重试；重新开启才重试", () => {
        const rt = fakeRuntime();
        const calls: Array<{ profile: string; spirit: string | null }> = [];
        const failing = (...args: Parameters<typeof compileLibraryForm>) => {
            calls.push({ profile: args[2], spirit: args[3] });
            return args[2] === "realistic" ? null : compileLibraryForm(...args);
        };
        const body = new BodyRuntime(rt, {
            profile: "anime",
            formlessMs: 50,
            dynamicForms: true,
            rng: () => 0.5,
            compileSpeech: failing,
        });
        const values = createDebugEmotionValues();
        values.joy = 8000;
        body.setEmotions(values);
        body.setAutoSpirit(false);
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);

        expect(body.setSpeechActive(true)).toBe(true);
        body.tick(16);
        const before = body.previewMouthLevel();
        expect(body.debugState().speechCompileKey).toBe("speech|anime|joy");
        expect(body.debugState().lastReject).toBeNull();

        // 切到会编译失败的档位：旧 overlay 保留、elapsedMs 与 energy 保留、speechActive 仍为 true。
        expect(body.setProfile("realistic")).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "preview", speechOverlay: { templateId: "speech" } });
        expect(body.previewMouthLevel()).toBeCloseTo(before!, 8);
        expect(body.debugState().speechCompileKey).toBe("speech|realistic|joy");
        expect(body.debugState().lastReject).toMatchObject({ code: "speech_compile" });
        expect(calls).toEqual([{ profile: "anime", spirit: "joy" }, { profile: "realistic", spirit: "joy" }]);

        // 不每帧重复重试：失败 key 已记录，后续帧不再调用编译、不产生新的 reject（lastReject 不变）。
        const rejectAfterFail = body.debugState().lastReject;
        body.tick(16);
        body.tick(16);
        expect(calls).toHaveLength(2);
        expect(body.debugState().lastReject).toEqual(rejectAfterFail);
        expect(body.snapshot().speechActive).toBe(true);
        expect(body.previewMouthLevel()).not.toBeCloseTo(before!, 6);

        // 关闭后重新开启（仍在新档位）：再次尝试编译，仍失败则不开启、再记一次 reject。
        expect(body.setSpeechActive(false)).toBe(true);
        body.tick(16);
        expect(body.setSpeechActive(true)).toBe(false);
        expect(body.snapshot().speechActive).toBe(false);
        expect(body.debugState().lastReject).toMatchObject({ code: "speech_compile" });
        expect(calls).toHaveLength(3);
        expect(calls[2]).toEqual({ profile: "realistic", spirit: "joy" });
        body.tick(16);
        body.tick(16);
        expect(calls).toHaveLength(3); // 未开启成功，不每帧重试

        // 切回可编译档位后重新开启成功。
        expect(body.setProfile("anime")).toBe(true);
        expect(body.setSpeechActive(true)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "preview", speechOverlay: { templateId: "speech" } });
        expect(body.debugState().speechCompileKey).toBe("speech|anime|joy");
        expect(calls).toHaveLength(4);
    });

    it("说话中进入/结束带 visualSpirit 覆盖的动作：key 随视觉神变化并归位，预览嘴型连续", () => {
        const { body } = speakingBody();
        expect(body.setProfile("realistic")).toBe(true);
        expect(body.setEmotionSpirit("calm", { priority: 0 })).toBe(true);
        body.tick(3000);
        expect(body.debugState().transition).toBeNull();
        expect(body.snapshot().emotionSpirit).toBe("calm");
        expect(body.snapshot().visualEmotionSpirit).toBe("calm");

        expect(body.setSpeechActive(true)).toBe(true);
        body.tick(16);
        const before = body.previewMouthLevel();
        expect(before).not.toBeNull();
        expect(body.debugState().speechCompileKey).toBe("speech|realistic|calm");

        // realistic 的 laugh_big 模板带 visualSpirit: "joy"：覆盖期说话按视觉神 joy 重新编译。
        const duration = body.libraryActionList({ ignorePolicy: true }).find((a) => a.id === "laugh_big")!.durationMs;
        expect(body.enterLibraryAction("laugh_big", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.snapshot().emotionSpirit).toBe("calm");
        expect(body.snapshot().visualEmotionSpirit).toBe("joy");
        expect(body.debugState().speechCompileKey).toBe("speech|realistic|joy");
        // 重编译保留 elapsedMs：覆盖开始瞬间预览嘴型不跳变。
        expect(body.previewMouthLevel()).toBeCloseTo(before!, 8);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "preview", speechOverlay: { templateId: "speech" } });
        body.tick(16);
        expect(body.previewMouthLevel()).not.toBeCloseTo(before!, 6);

        // 动作结束、覆盖清除：说话重编译归位到逻辑神 calm。
        body.tick(duration + 1);
        body.tick(10_000);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().visualEmotionSpirit).toBe("calm");
        expect(body.debugState().speechCompileKey).toBe("speech|realistic|calm");
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "preview", speechOverlay: { templateId: "speech" } });
        expect(body.previewMouthLevel()).not.toBeNull();
    });
});

describe("形态层级：动作形 > 说话形 > 动态形", () => {
    it("说话形激活时动态形按 speechBodyGain 让位；gain 稳定后与无动态形同 speech 的语义输出逐键一致", () => {
        const dynSpeech = neutralBody(true);
        const flatSpeech = neutralBody(false);
        const dynSilent = neutralBody(true);
        const flatSilent = neutralBody(false);
        const all = [dynSpeech, flatSpeech, dynSilent, flatSilent];

        // 先走到动态形确实在贡献的时刻（沉默时两者输出不同），否则等价比较没有意义。
        advanceAll(all, 400);
        let guard = 0;
        while (maxTargetDelta(targetValues(dynSilent.rt), targetValues(flatSilent.rt), DYNAMIC_LAYER_KEYS) <= 0.001
            && guard < 80) {
            advanceAll(all, 16);
            guard += 1;
        }
        expect(maxTargetDelta(targetValues(dynSilent.rt), targetValues(flatSilent.rt), DYNAMIC_LAYER_KEYS)).toBeGreaterThan(0.001);

        expect(dynSpeech.body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(flatSpeech.body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);

        // 借旧回复动作（外部前景）把 speechBodyGain 先压到 0，再在说话中让前景结束：
        // 这样 gain 才会经过 0..1 的中途值，用来验证“动态贡献按 (1 - gain) 残留、speech 按 gain 叠加”。
        for (const { body } of all) body.beginExternalForeground();
        advanceAll(all, 140);
        expect(gainOf(dynSpeech.body)).toBe(0);
        for (const { body } of all) body.endExternalForeground();
        advanceAll(all, 112);
        const midGain = gainOf(dynSpeech.body);
        expect(midGain).toBeGreaterThan(0.2);
        expect(midGain).toBeLessThan(0.8);
        const midDynSpeech = targetValues(dynSpeech.rt);
        const midFlatSpeech = targetValues(flatSpeech.rt);
        const midDynSilent = targetValues(dynSilent.rt);
        const midFlatSilent = targetValues(flatSilent.rt);
        for (const key of DYNAMIC_LAYER_KEYS) {
            const expected = (midFlatSpeech[key] ?? 0)
                + (1 - midGain) * ((midDynSilent[key] ?? 0) - (midFlatSilent[key] ?? 0));
            expect(midDynSpeech[key] ?? 0, key).toBeCloseTo(expected, 5);
        }

        // gain 稳定到 1：动态贡献清零，说话时输出 == 姿态基线 + speech 自带形（无动态形同 speech）。
        advanceAll(all, 240);
        expect(gainOf(dynSpeech.body)).toBe(1);
        expect(gainOf(flatSpeech.body)).toBe(1);
        const dynSpeaking = targetValues(dynSpeech.rt);
        const flatSpeaking = targetValues(flatSpeech.rt);
        const keys = [...new Set([...Object.keys(dynSpeaking), ...Object.keys(flatSpeaking)])];
        expectTargetsMatch(dynSpeaking, flatSpeaking, keys);
        // 说话确实体现在输出里；沉默对照此时仍是动态形主导。
        expect(maxTargetDelta(dynSpeaking, targetValues(flatSilent.rt), keys)).toBeGreaterThan(0.001);
        expect(maxTargetDelta(dynSpeaking, targetValues(dynSilent.rt), DYNAMIC_LAYER_KEYS)).toBeGreaterThan(0.001);
        // 动态形只是让位，没有停止或丢状态。
        const before = dynSpeech.body.snapshot();
        expect(before).toMatchObject({ formKind: "dynamic", speechActive: true, speechSource: "tts" });
        advanceAll([dynSpeech], 32);
        expect(dynSpeech.body.snapshot().formElapsedMs ?? 0).toBeGreaterThan(before.formElapsedMs ?? 0);
    });

    it("说话结束（overlay 为空）动态形立即回归，不产生退出曲线", () => {
        const speaking = neutralBody(true);
        const silent = neutralBody(true);
        const flat = neutralBody(false);
        const all = [speaking, silent, flat];
        expect(speaking.body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(flat.body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        advanceAll(all, 480);
        expect(gainOf(speaking.body)).toBe(1);

        const speakingNow = targetValues(speaking.rt);
        const silentNow = targetValues(silent.rt);
        const keys = [...new Set([...Object.keys(speakingNow), ...Object.keys(silentNow)])];
        // 说话时动态形让位：已不是沉默时那条“动态形为主”的输出；与无动态形 + speech 一致。
        expect(maxTargetDelta(speakingNow, silentNow, keys)).toBeGreaterThan(0.001);
        expectTargetsMatch(speakingNow, targetValues(flat.rt), keys);

        // 停音频（overlay 为空）当帧目标就回到 base + 动态形，不经过任何退出曲线。
        expect(speaking.body.setSpeechAudio(null, false)).toBe(true);
        expect(speaking.body.snapshot().speechActive).toBe(false);
        const stopped = targetValues(speaking.rt);
        expectTargetsMatch(stopped, targetValues(silent.rt), keys);
        expect(maxTargetDelta(stopped, speakingNow, DYNAMIC_LAYER_KEYS)).toBeGreaterThan(0.001);
        // 动态形本体仍停在原相位，状态未被丢弃。
        expect(speaking.body.snapshot()).toMatchObject({
            form: silent.body.snapshot().form,
            formKind: "dynamic",
            formPhase: silent.body.snapshot().formPhase,
        });
        expect(speaking.body.snapshot().formElapsedMs).toBeCloseTo(silent.body.snapshot().formElapsedMs ?? 0, 6);

        advanceAll(all, 16);
        expectTargetsMatch(targetValues(speaking.rt), targetValues(silent.rt), keys);
        // 对照：仍开着的无动态形 + speech 与回归后的动态线不同，说明回归的确实是动态形。
        expect(maxTargetDelta(targetValues(speaking.rt), targetValues(flat.rt), keys)).toBeGreaterThan(0.001);
    });

    it("动作播放时说话自带形让位、动作形完整接管并持续推线；动作结束后说话自带形自动回归", () => {
        const a = neutralBody(true);
        const b = neutralBody(true);
        const c = neutralBody(false);
        const all = [a, b, c];
        expect(a.body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(c.body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        advanceAll(all, 480);
        expect(gainOf(a.body)).toBe(1);
        const speakKeys = [...new Set([...Object.keys(targetValues(a.rt)), ...Object.keys(targetValues(c.rt))])];
        expectTargetsMatch(targetValues(a.rt), targetValues(c.rt), speakKeys);
        const beforeAction = targetValues(a.rt);

        for (const { body } of all) {
            expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        }
        advanceAll(all, 160);
        expect(gainOf(a.body)).toBe(0);
        expect(a.body.mouthOwner()).toBe("tts");
        expect(a.body.snapshot().speechActive).toBe(true);
        expect(a.body.snapshot().libraryForm).toMatchObject({ kind: "action", templateId: "small_nod" });
        expect(a.body.snapshot().formElapsedMs ?? 0).toBeGreaterThan(0);

        // 等 enter 结束：动作 enter 的起点锚定释放后，说话中的 a 与沉默的 b 应逐键落在同一条动作路径上。
        let guard = 0;
        while (a.body.snapshot().formPhase === "enter" && guard < 80) {
            advanceAll(all, 16);
            guard += 1;
        }
        expect(a.body.snapshot().formPhase).not.toBe("enter");
        expect(b.body.snapshot().formPhase).not.toBe("enter");
        expect(gainOf(a.body)).toBe(0);
        const actionKeys = [...new Set([...Object.keys(targetValues(a.rt)), ...Object.keys(targetValues(b.rt))])];
        expectTargetsMatch(targetValues(a.rt), targetValues(b.rt), actionKeys);
        // 动作仍在推线：既偏离动作前的说话输出，也在后续帧继续变化。
        const mid = targetValues(a.rt);
        expect(maxTargetDelta(mid, beforeAction, actionKeys)).toBeGreaterThan(0.002);
        advanceAll(all, 48);
        const later = targetValues(a.rt);
        expect(maxTargetDelta(later, mid, actionKeys)).toBeGreaterThan(0.002);

        // 动作自然结束：说话增益淡入回 1，说话自带形回归、动态形再次让位（与无动态形同 speech 等价）。
        guard = 0;
        while ((a.body.snapshot().libraryForm !== null || b.body.snapshot().libraryForm !== null) && guard < 400) {
            advanceAll(all, 16);
            guard += 1;
        }
        expect(a.body.snapshot().libraryForm).toBeNull();
        expect(a.body.snapshot().formKind).toBe("dynamic");
        advanceAll(all, 320);
        expect(gainOf(a.body)).toBe(1);
        expect(a.body.mouthOwner()).toBe("tts");
        expect(a.body.snapshot()).toMatchObject({ speechActive: true, formKind: "dynamic" });
        const after = targetValues(a.rt);
        const afterFlat = targetValues(c.rt);
        const afterKeys = [...new Set([...Object.keys(after), ...Object.keys(afterFlat)])];
        expectTargetsMatch(after, afterFlat, afterKeys);
        // 动态形仍在，只是让位：沉默对照 b 在同一时刻仍由动态形主导。
        expect(maxTargetDelta(after, targetValues(b.rt), DYNAMIC_LAYER_KEYS)).toBeGreaterThan(0.001);
    });

    it("神切无形/换神过渡/独显期间说话身体硬暂停不退化；结束后说话自带形回归", () => {
        // a/b 从 calm（动态形）出发；两个 flat 是无动态形 + speech 的终态对照（neutral / calm 各一）。
        const a = neutralBody(true, "calm");
        const b = neutralBody(true, "calm");
        const flatNeutral = neutralBody(false);
        const flatCalm = neutralBody(false, "calm");
        const all = [a, b, flatNeutral, flatCalm];
        expect(a.body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(flatNeutral.body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(flatCalm.body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        advanceAll(all, 480);
        expect(gainOf(a.body)).toBe(1);

        // 风格神请求走“动态形 exit → 无形 → 目标动态形”的神切路径（calm → neutral）。
        expect(a.body.requestSpirit("neutral", { priority: 0 })).toBe(true);
        expect(b.body.requestSpirit("neutral", { priority: 0 })).toBe(true);

        let guard = 0;
        while (!a.body.snapshot().formless && guard < 600) {
            advanceAll(all, 16);
            guard += 1;
        }
        expect(a.body.snapshot().formless).toBe(true);
        expect(b.body.snapshot().formless).toBe(true);
        expect(gainOf(a.body)).toBe(0);
        expect(a.body.snapshot().speechActive).toBe(true);
        expect(a.body.mouthOwner()).toBe("tts");
        // 无形期间输出回到静止基线：说话中的 a 与沉默的 b 逐键一致（speech 身体被硬暂停）。
        const targetKeys = [...new Set([
            ...Object.keys(targetValues(a.rt)),
            ...Object.keys(targetValues(b.rt)),
            ...Object.keys(targetValues(flatNeutral.rt)),
            ...Object.keys(targetValues(flatCalm.rt)),
        ])];
        expectTargetsMatch(targetValues(a.rt), targetValues(b.rt), targetKeys);

        guard = 0;
        while ((a.body.snapshot().formless || a.body.snapshot().spirit !== "neutral") && guard < 800) {
            advanceAll(all, 16);
            guard += 1;
        }
        expect(a.body.snapshot().formless).toBe(false);
        expect(a.body.snapshot().spirit).toBe("neutral");
        expect(a.body.snapshot().formKind).toBe("dynamic");
        advanceAll(all, 320);
        expect(gainOf(a.body)).toBe(1);
        expect(a.body.mouthOwner()).toBe("tts");
        expect(a.body.snapshot()).toMatchObject({ speechActive: true, formKind: "dynamic" });
        // 神切结束后仍说话：说话自带形回归并盖住新动态形（等价于无动态形 + 同 speech 的 neutral 终态）。
        expectTargetsMatch(targetValues(a.rt), targetValues(flatNeutral.rt), targetKeys);
        expect(maxTargetDelta(targetValues(a.rt), targetValues(b.rt), DYNAMIC_LAYER_KEYS)).toBeGreaterThan(0.001);

        // 独显期间继续硬暂停说话身体与嘴型；退出独显后层级恢复。
        expect(a.body.setSoloLayer("posture")).toBe(true);
        advanceAll(all, 16);
        expect(gainOf(a.body)).toBe(0);
        expect(a.body.mouthOwner()).toBe("suppressed");
        expect(a.body.snapshot()).toMatchObject({ soloLayer: "posture", speechActive: true });
        expect(a.body.setSoloLayer(null)).toBe(true);
        advanceAll(all, 320);
        expect(gainOf(a.body)).toBe(1);
        expect(a.body.mouthOwner()).toBe("tts");
        expectTargetsMatch(targetValues(a.rt), targetValues(flatNeutral.rt), targetKeys);

        // 换神过渡（neutral → calm）期间硬暂停；结束后说话自带形自动回归，等价于无动态形的 calm + speech 终态。
        expect(a.body.requestEmotionSpirit("calm", { priority: 0 })).toBe(true);
        expect(b.body.requestEmotionSpirit("calm", { priority: 0 })).toBe(true);
        guard = 0;
        while (a.body.debugState().transition === null && guard < 200) {
            advanceAll(all, 16);
            guard += 1;
        }
        expect(a.body.debugState().transition).not.toBeNull();
        expect(gainOf(a.body)).toBe(0);
        expect(a.body.mouthOwner()).toBe("tts");
        guard = 0;
        while (a.body.debugState().transition !== null && guard < 800) {
            advanceAll(all, 16);
            guard += 1;
        }
        expect(a.body.debugState().transition).toBeNull();
        advanceAll(all, 320);
        expect(gainOf(a.body)).toBe(1);
        expect(a.body.snapshot()).toMatchObject({ speechActive: true, emotionSpirit: "calm", formKind: "dynamic" });
        const calmKeys = [...new Set([
            ...Object.keys(targetValues(a.rt)),
            ...Object.keys(targetValues(flatCalm.rt)),
        ])];
        expectTargetsMatch(targetValues(a.rt), targetValues(flatCalm.rt), calmKeys);
        expect(maxTargetDelta(targetValues(a.rt), targetValues(b.rt), DYNAMIC_LAYER_KEYS)).toBeGreaterThan(0.001);
    });
});

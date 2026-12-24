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
        // anime 的 speech 增益为默认 1，realistic/joy 的 HeadLine.y 增益 0.8566：未重编译时两者必有可见差异。
        expect(geometry(rtA, "HeadLine", "y")).toBeCloseTo(geometry(rtB, "HeadLine", "y"), 8);
        expect(geometry(rtA, "HeadLine", "x")).toBeCloseTo(geometry(rtB, "HeadLine", "x"), 8);
        expect(geometry(rtA, "BodyLine", "x")).toBeCloseTo(geometry(rtB, "BodyLine", "x"), 8);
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

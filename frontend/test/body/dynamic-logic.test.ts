import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ProfileName } from "../../src/emotion-visual/tether/dynamics";
import {
    DYNAMIC_AMPLITUDE_LIMIT,
    DYNAMIC_ANTI_PERIODS,
    DYNAMIC_DEFAULT_SEED,
    DYNAMIC_DOFS,
    DYNAMIC_GESTURE_PEAK_LIMIT,
    DYNAMIC_LAYER_AMPLITUDE_LIMIT,
    DYNAMIC_PROFILE_ORDER,
    DYNAMIC_PROFILE_STYLES,
    DYNAMIC_SPIRIT_IDS,
    DYNAMIC_SPIRIT_LOGIC,
    DynamicScheduler,
    compileDynamicMode,
    dynamicFormId,
    getDynamicModeDef,
    getDynamicSpiritLogic,
    leaveDynamicModes,
    listDynamicModes,
    nextDynamicMode,
    resetDynamicModes,
} from "../../src/emotion-visual/body/runtime/dynamic-logic";
import type {
    CompiledDynamicMode,
    DynamicModeDef,
    DynamicModeSelection,
    DynamicSpiritId,
} from "../../src/emotion-visual/body/runtime/dynamic-logic";
import {
    enterDurationMs,
    exitDurationMs,
    formBasis,
    formKind,
    formLayer,
    isThreePhaseForm,
    stayDurationMs,
} from "../../src/emotion-visual/body/forms/form-plan";

// ---------------------------------------------------------------------------
// 测试夹具
// ---------------------------------------------------------------------------

const STYLE_ID = "neutral";
const ALL_PROFILES: readonly ProfileName[] = DYNAMIC_PROFILE_ORDER;
const ALL_MODES: Array<{ spiritId: DynamicSpiritId; mode: DynamicModeDef }> = DYNAMIC_SPIRIT_IDS.flatMap(
    (spiritId) => DYNAMIC_SPIRIT_LOGIC[spiritId].modes.map((mode) => ({ spiritId, mode })),
);
/** 8 条白名单之外一个都不许出现（眼神/表情/嘴/眉/呼吸/手臂等）。 */
const FORBIDDEN_CHANNEL_HINTS = [
    "BreathLine",
    "EyeLine",
    "LeftEyeLine",
    "RightEyeLine",
    "MouthLine",
    "MouthCornerLine",
    "BrowLine",
    "FaceRedLine",
    "SmileEyeLine",
    "ShoulderLine",
    "ArmLine",
    "HandLine",
];

function compileAll(profile: ProfileName): CompiledDynamicMode[] {
    const out: CompiledDynamicMode[] = [];
    for (const { spiritId, mode } of ALL_MODES) {
        const compiled = compileDynamicMode(spiritId, mode.id, profile, STYLE_ID);
        expect(compiled, `${spiritId}.${mode.id}@${profile}`).not.toBeNull();
        if (compiled) out.push(compiled);
    }
    return out;
}

const COMPILED: Record<ProfileName, CompiledDynamicMode[]> = {
    realistic: compileAll("realistic"),
    anime: compileAll("anime"),
    streamer: compileAll("streamer"),
};

function compiledOf(spiritId: string, modeId: string, profile: ProfileName): CompiledDynamicMode {
    const compiled = compileDynamicMode(spiritId, modeId, profile, STYLE_ID);
    if (!compiled) throw new Error(`compile failed: ${spiritId}.${modeId}@${profile}`);
    return compiled;
}

function allFrames(compiled: CompiledDynamicMode): Array<{ phase: "enter" | "stay" | "exit"; key: string; atMs: number; value: number }> {
    const out: Array<{ phase: "enter" | "stay" | "exit"; key: string; atMs: number; value: number }> = [];
    for (const phase of ["enter", "stay", "exit"] as const) {
        const path = phase === "enter" ? compiled.form.enter.path : phase === "stay" ? compiled.form.stay?.path : compiled.form.exit.path;
        for (const [key, curve] of Object.entries(path ?? {})) {
            for (const frame of curve) out.push({ phase, key, atMs: frame.atMs, value: frame.value });
        }
    }
    return out;
}

/** 模拟 runtime：每段播完（enter+stay+exit）再取下一段，累计到 60s。 */
function runSchedule(spiritId: string, profile: ProfileName, seed: number, limitMs = 60_000): DynamicModeSelection[] {
    const scheduler = new DynamicScheduler({ seed });
    const rows: DynamicModeSelection[] = [];
    let t = 0;
    while (t < limitMs) {
        const sel = scheduler.next(spiritId, profile, STYLE_ID, t);
        expect(sel, `${spiritId}/${profile}/seed=${seed}@${t}`).not.toBeNull();
        if (!sel) break;
        rows.push(sel);
        t += sel.totalMs;
        if (rows.length > 200) throw new Error(`scheduler runaway: ${spiritId}/${profile}/${seed}`);
    }
    return rows;
}

function nextN(scheduler: DynamicScheduler, spiritId: string, profile: ProfileName, count: number): DynamicModeSelection[] {
    const rows: DynamicModeSelection[] = [];
    let t = 0;
    for (let i = 0; i < count; i += 1) {
        const sel = scheduler.next(spiritId, profile, STYLE_ID, t);
        expect(sel, `${spiritId}/${profile}#${i}`).not.toBeNull();
        if (!sel) break;
        rows.push(sel);
        t += sel.totalMs;
    }
    return rows;
}

function pathKeys(compiled: CompiledDynamicMode): string[] {
    return Object.keys(compiled.form.stay?.path ?? {}).sort();
}

function meanAndCv(values: number[]): { mean: number; cv: number } {
    const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
    const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
    return { mean, cv: mean === 0 ? 0 : Math.sqrt(variance) / mean };
}

// ---------------------------------------------------------------------------
// 1. 13 神逻辑表
// ---------------------------------------------------------------------------

describe("13 神动态逻辑表", () => {
    it("13 神齐全：各有六个运动参数、4 个模式、唯一 entry、非空 label/reason", () => {
        expect([...DYNAMIC_SPIRIT_IDS]).toEqual([
            "joy", "love", "pride", "anger", "anxiety", "fear",
            "sadness", "shame", "disgust", "envy", "surprise", "confusion", "calm",
        ]);
        expect(Object.keys(DYNAMIC_SPIRIT_LOGIC).sort()).toEqual([...DYNAMIC_SPIRIT_IDS].sort());

        const signatures = new Set<string>();
        const entryIds: string[] = [];
        const summaries = new Set<string>();
        for (const id of DYNAMIC_SPIRIT_IDS) {
            const logic = DYNAMIC_SPIRIT_LOGIC[id];
            expect(logic.id, id).toBe(id);
            expect(logic.label.length, id).toBeGreaterThan(0);
            expect(logic.summary.length, id).toBeGreaterThan(8);
            summaries.add(logic.summary);
            for (const key of ["energy", "tempo", "tension", "stillness", "recovery"] as const) {
                expect(logic[key], `${id}.${key}`).toBeGreaterThanOrEqual(0);
                expect(logic[key], `${id}.${key}`).toBeLessThanOrEqual(1);
            }
            expect(Math.abs(logic.lift), `${id}.lift`).toBeLessThanOrEqual(1);
            signatures.add([logic.energy, logic.tempo, logic.lift, logic.tension, logic.stillness, logic.recovery].join(","));

            expect(logic.modes.length, id).toBeGreaterThanOrEqual(2);
            expect(logic.modes.length, id).toBeLessThanOrEqual(4);
            const modeIds = logic.modes.map((mode) => mode.id);
            expect(new Set(modeIds).size, `${id} mode ids`).toBe(modeIds.length);
            const entries = logic.modes.filter((mode) => mode.entry === true);
            expect(entries, `${id} entry`).toHaveLength(1);
            expect(entries[0]!.id, `${id} entry first`).toBe(modeIds[0]);
            entryIds.push(entries[0]!.id);
            for (const mode of logic.modes) {
                expect(mode.label.trim().length, `${id}.${mode.id}.label`).toBeGreaterThan(0);
                expect(mode.reason.trim().length, `${id}.${mode.id}.reason`).toBeGreaterThan(10);
                expect(new Set(logic.modes.map((item) => item.label)).size, `${id} labels`).toBe(logic.modes.length);
            }
        }
        // 每个神的能量/节奏/上提/张力/静止/恢复组合都不同；进入模式语义也各不相同。
        expect(signatures.size, "13 神参数签名必须互不相同").toBe(13);
        expect(summaries.size, "13 神逻辑摘要必须互不相同").toBe(13);
        expect(new Set(entryIds).size, "13 神进入模式应各有语义").toBe(13);
    });

    it("各神模式≥2：转移图只指向本神、不含自环、每条权重>0、后继≥2、全部可达", () => {
        for (const id of DYNAMIC_SPIRIT_IDS) {
            const logic = DYNAMIC_SPIRIT_LOGIC[id];
            const ids = logic.modes.map((mode) => mode.id);
            const byId = new Map(logic.modes.map((mode) => [mode.id, mode]));
            for (const mode of logic.modes) {
                expect(mode.weight, `${id}.${mode.id}.weight`).toBeGreaterThan(0);
                expect(mode.quiet, `${id}.${mode.id}.quiet`).toBeGreaterThanOrEqual(0);
                expect(mode.quiet, `${id}.${mode.id}.quiet`).toBeLessThanOrEqual(1);
                expect(mode.energy, `${id}.${mode.id}.energy`).toBeGreaterThanOrEqual(0);
                expect(mode.energy, `${id}.${mode.id}.energy`).toBeLessThanOrEqual(1);
                expect(Math.abs(mode.lift), `${id}.${mode.id}.lift`).toBeLessThanOrEqual(1);
                expect(mode.cooldownMs, `${id}.${mode.id}.cooldownMs`).toBeGreaterThan(0);
                for (const key of ["enterMs", "stayMs", "exitMs"] as const) {
                    expect(mode.base[key], `${id}.${mode.id}.base.${key}`).toBeGreaterThan(0);
                    expect(Number.isFinite(mode.base[key]), `${id}.${mode.id}.base.${key}`).toBe(true);
                }
                const nextIds = Object.keys(mode.next);
                expect(nextIds.length, `${id}.${mode.id} should have >= 2 successors`).toBeGreaterThanOrEqual(2);
                expect(nextIds, `${id}.${mode.id} self loop`).not.toContain(mode.id);
                for (const [nextId, weight] of Object.entries(mode.next)) {
                    expect(ids, `${id}.${mode.id}.next -> ${nextId}`).toContain(nextId);
                    expect(weight, `${id}.${mode.id}.next.${nextId}`).toBeGreaterThan(0);
                    expect(Number.isFinite(weight)).toBe(true);
                }
                expect(byId.get(mode.id)).toBe(mode);
            }
            // 从 entry 出发沿转移图 BFS：所有模式必须可达（不会卡死在某个局部环）。
            const entry = logic.modes.find((mode) => mode.entry === true)!;
            const reached = new Set<string>([entry.id]);
            const queue = [entry.id];
            while (queue.length > 0) {
                const current = byId.get(queue.shift()!)!;
                for (const nextId of Object.keys(current.next)) {
                    if (!reached.has(nextId)) {
                        reached.add(nextId);
                        queue.push(nextId);
                    }
                }
            }
            expect([...reached].sort(), `${id} 转移图强连通`).toEqual([...ids].sort());
        }
    });

    it("模式通道只用 8 条姿态/头/捕线 DOF；每神每模式都有通道，手势峰值≤0.10，8 条全部有覆盖", () => {
        const usedBySpirit = new Map<string, Set<string>>();
        for (const { spiritId, mode } of ALL_MODES) {
            const keys = Object.keys(mode.channels);
            expect(keys.length, `${spiritId}.${mode.id} channels`).toBeGreaterThanOrEqual(3);
            for (const key of keys) {
                expect(DYNAMIC_DOFS as readonly string[], `${spiritId}.${mode.id}:${key}`).toContain(key);
                const gesture = mode.channels[key as (typeof DYNAMIC_DOFS)[number]];
                const spec = typeof gesture === "number" ? { peak: gesture } : gesture!;
                expect(Number.isFinite(spec.peak), `${spiritId}.${mode.id}.${key}.peak`).toBe(true);
                expect(Math.abs(spec.peak), `${spiritId}.${mode.id}.${key}.peak`).toBeGreaterThan(0);
                expect(Math.abs(spec.peak), `${spiritId}.${mode.id}.${key}.peak`).toBeLessThanOrEqual(DYNAMIC_GESTURE_PEAK_LIMIT);
                if (spec.settle !== undefined) {
                    expect(Math.abs(spec.settle), `${spiritId}.${mode.id}.${key}.settle`).toBeLessThanOrEqual(DYNAMIC_GESTURE_PEAK_LIMIT);
                }
                if (spec.beat) {
                    expect(spec.beat.u, `${spiritId}.${mode.id}.${key}.beat.u`).toBeGreaterThan(0);
                    expect(spec.beat.u, `${spiritId}.${mode.id}.${key}.beat.u`).toBeLessThan(1);
                    expect(Math.abs(spec.beat.value), `${spiritId}.${mode.id}.${key}.beat.value`).toBeLessThanOrEqual(DYNAMIC_GESTURE_PEAK_LIMIT);
                }
                if (!usedBySpirit.has(spiritId)) usedBySpirit.set(spiritId, new Set());
                usedBySpirit.get(spiritId)!.add(key);
            }
        }
        for (const id of DYNAMIC_SPIRIT_IDS) {
            expect([...(usedBySpirit.get(id) ?? [])].sort(), `${id} 应使用全部 8 条通道`).toEqual([...DYNAMIC_DOFS].sort());
        }
    });

    it("calm 不特殊化：与其它神同一张表、同一管线；低幅慢节拍，无大姿态", () => {
        const calm = DYNAMIC_SPIRIT_LOGIC.calm;
        expect(Object.keys(calm).sort()).toEqual(Object.keys(DYNAMIC_SPIRIT_LOGIC.joy).sort());
        expect(Object.keys(calm.modes[0]!).sort()).toEqual(Object.keys(DYNAMIC_SPIRIT_LOGIC.joy.modes[0]!).sort());
        expect(calm.modes).toHaveLength(4);
        expect(calm.modes.filter((mode) => mode.entry === true)).toHaveLength(1);
        expect(calm.id).toBe("calm");

        const calmCompiled = ALL_PROFILES.flatMap((profile) =>
            calm.modes.map((mode) => compiledOf("calm", mode.id, profile)),
        );
        let calmMax = 0;
        for (const compiled of calmCompiled) {
            calmMax = Math.max(calmMax, compiled.peakAmplitude);
            expect(compiled.peakAmplitude, `calm@${compiled.profile}.${compiled.modeId}`).toBeLessThanOrEqual(0.05);
            for (const frame of allFrames(compiled)) {
                // 无大姿态：calm 任意一帧都远低于层预算，更不碰 0.35 硬上限。
                expect(Math.abs(frame.value), `calm@${compiled.profile}.${compiled.modeId}.${frame.key}`).toBeLessThanOrEqual(0.04);
            }
        }
        expect(calmMax).toBeGreaterThan(0.01); // 不是全零，仍是活着的轻层
        // 每个非 calm 神在主播档的最响模式都比 calm 最响的一帧大：calm 是层，不是姿态。
        for (const id of DYNAMIC_SPIRIT_IDS) {
            if (id === "calm") continue;
            const godMax = Math.max(
                ...DYNAMIC_SPIRIT_LOGIC[id].modes.map((mode) => compiledOf(id, mode.id, "streamer").peakAmplitude),
            );
            expect(godMax, `${id} 应比 calm 更有存在感`).toBeGreaterThan(calmMax);
        }

        // 进入路径与其它神完全同构：entry=ground，layerPhase=enter。
        const sel = new DynamicScheduler({ seed: 5 }).next("calm", "streamer", STYLE_ID, 0)!;
        expect(sel.entry).toBe(true);
        expect(sel.modeId).toBe("ground");
        expect(sel.layerPhase).toBe("enter");
        expect(sel.reason).toContain("进入");
        expect(sel.form.label).toBe("平静·稳住重心");
        expect(sel.form.stay?.loop).toBe(false);
    });

    it("listDynamicModes 列出 13×4=52 个模式且不暴露内部表", () => {
        const all = listDynamicModes();
        expect(all).toHaveLength(52);
        expect(new Set(all.map((mode) => `${mode.spiritId}:${mode.modeId}`)).size).toBe(52);
        expect(listDynamicModes("joy").map((mode) => mode.modeId)).toEqual(DYNAMIC_SPIRIT_LOGIC.joy.modes.map((mode) => mode.id));
        expect(listDynamicModes("nope")).toEqual([]);
        all[0]!.next.sway = 999;
        expect(DYNAMIC_SPIRIT_LOGIC.joy.modes[0]!.next.sway).not.toBe(999);
        expect(getDynamicSpiritLogic("nope")).toBeNull();
        expect(getDynamicSpiritLogic(null)).toBeNull();
        expect(getDynamicModeDef("joy", "nope")).toBeNull();
        expect(dynamicFormId("joy", "lift")).toBe("dynamic_joy_lift");
    });
});

// ---------------------------------------------------------------------------
// 2. 编译：三段有限 FormSpec
// ---------------------------------------------------------------------------

describe("compileDynamicMode：有限三段动态形", () => {
    it("形状符合现役动态形：kind/layer/mode/basis/default 与端点；stay.loop=false 且无旧字段", () => {
        for (const profile of ALL_PROFILES) {
            for (const compiled of COMPILED[profile]) {
                const form = compiled.form;
                const where = `${compiled.spiritId}.${compiled.modeId}@${profile}`;
                expect(form.id, where).toBe(dynamicFormId(compiled.spiritId, compiled.modeId));
                expect(form.id, where).toBe(compiled.formId);
                expect(form.kind, where).toBe("dynamic");
                expect(form.layer, where).toBe("base");
                expect(form.mode, where).toBe("offset");
                expect(form.basis, where).toBe("transition");
                expect(form.default, where).toBe(true);
                expect(form.label, where).toBe(`${compiled.spiritLabel}·${compiled.modeLabel}`);
                expect(form.label.length, where).toBeGreaterThan(2);
                expect(isThreePhaseForm(form), where).toBe(true);
                expect(formKind(form), where).toBe("dynamic");
                expect(formLayer(form), where).toBe("base");
                expect(formBasis(form), where).toBe("transition");

                // 端点：回到同一个神（styleId 是当前姿态神/风格，不是逻辑神）。
                expect(form.enter.from, where).toEqual({ kind: "spirit", id: STYLE_ID });
                expect(form.exit.to, where).toEqual({ kind: "spirit", id: STYLE_ID });

                // 不允许的旧字段/资产/锁/循环标记。
                expect(form.asset, where).toBeUndefined();
                expect(form.curves, where).toBeUndefined();
                expect(form.cycleTargets, where).toBeUndefined();
                expect(form.residualLock, where).toBeUndefined();
                expect(form.loop, where).toBeUndefined();
                expect(form.durationMs, where).toBeUndefined();
                const raw = JSON.stringify(form);
                for (const hint of FORBIDDEN_CHANNEL_HINTS) expect(raw, `${where} 含有 ${hint}`).not.toContain(hint);
                expect(raw).not.toContain("profileCurves");
                expect(raw).not.toContain("cycleTargets");
                expect(raw).not.toContain("asset");

                // 三段时长由 how.durationMs / stay.durationMs 决定，能被现有 isThreePhaseDone 消费。
                expect(form.enter.how.type, where).toBe("curve");
                expect(form.exit.how.type, where).toBe("curve");
                expect(form.enter.how.durationMs, where).toBe(compiled.enterMs);
                expect(form.stay?.durationMs, where).toBe(compiled.stayMs);
                expect(form.exit.how.durationMs, where).toBe(compiled.exitMs);
                expect(form.stay?.loop, where).toBe(false);
                expect(enterDurationMs(form), where).toBe(compiled.enterMs);
                expect(stayDurationMs(form), where).toBe(compiled.stayMs);
                expect(exitDurationMs(form), where).toBe(compiled.exitMs);
                expect(enterDurationMs(form) + stayDurationMs(form) + exitDurationMs(form), where).toBe(compiled.totalMs);
                expect(compiled.totalMs, where).toBe(compiled.enterMs + compiled.stayMs + compiled.exitMs);
                expect(Number.isFinite(compiled.totalMs) && compiled.totalMs > 0, where).toBe(true);
                // 起势/收束边够短：强制退出（换神）时不会被动态层拖住；stay 才承载长停。
                expect(compiled.enterMs, `${where} enter 不应拖沓`).toBeLessThanOrEqual(950);
                expect(compiled.exitMs, `${where} exit 不应拖沓`).toBeLessThanOrEqual(1200);
                expect(compiled.stayMs, `${where} stay 应为主段`).toBeGreaterThan(compiled.enterMs);
                expect(compiled.stayMs, `${where} stay 应为主段`).toBeGreaterThan(compiled.exitMs);
                // stay.loop=false ⇒ elapsed >= enter+stay+exit 时 isThreePhaseDone 为 true（完整播完，不循环）。
                expect(form.stay?.loop !== true && compiled.totalMs >= enterDurationMs(form) + stayDurationMs(form) + exitDurationMs(form), where).toBe(true);
            }
        }
    });

    it("三段路径非空、有限、边界连续、起落完整（0→peak→settle→0），且每段都有起落", () => {
        for (const profile of ALL_PROFILES) {
            for (const compiled of COMPILED[profile]) {
                const form = compiled.form;
                const where = `${compiled.spiritId}.${compiled.modeId}@${profile}`;
                const enterPath = form.enter.path ?? {};
                const stayPath = form.stay?.path ?? {};
                const exitPath = form.exit.path ?? {};
                for (const [name, path] of [["enter", enterPath], ["stay", stayPath], ["exit", exitPath]] as const) {
                    expect(Object.keys(path).length, `${where}.${name} 非空`).toBeGreaterThan(0);
                }
                expect(Object.keys(enterPath).sort(), `${where} 三段通道集合一致`).toEqual(Object.keys(stayPath).sort());
                expect(Object.keys(stayPath).sort(), `${where} 三段通道集合一致`).toEqual(Object.keys(exitPath).sort());

                const durations = { enter: compiled.enterMs, stay: compiled.stayMs, exit: compiled.exitMs };
                for (const phase of ["enter", "stay", "exit"] as const) {
                    const path = phase === "enter" ? enterPath : phase === "stay" ? stayPath : exitPath;
                    for (const key of Object.keys(path)) {
                        expect(DYNAMIC_DOFS as readonly string[], `${where}.${phase}.${key}`).toContain(key);
                    }
                    for (const [key, curve] of Object.entries(path)) {
                        expect(curve.length, `${where}.${phase}.${key} 至少 2 帧`).toBeGreaterThanOrEqual(2);
                        expect(curve[0]!.atMs, `${where}.${phase}.${key} 首帧 0`).toBe(0);
                        expect(curve[curve.length - 1]!.atMs, `${where}.${phase}.${key} 末帧=段时长`).toBe(durations[phase]);
                        for (let i = 0; i < curve.length; i += 1) {
                            const frame = curve[i]!;
                            expect(Number.isFinite(frame.atMs), `${where}.${phase}.${key}[${i}].atMs`).toBe(true);
                            expect(Number.isFinite(frame.value), `${where}.${phase}.${key}[${i}].value`).toBe(true);
                            expect(Math.abs(frame.value), `${where}.${phase}.${key}[${i}] 层预算`).toBeLessThanOrEqual(DYNAMIC_LAYER_AMPLITUDE_LIMIT);
                            expect(Math.abs(frame.value), `${where}.${phase}.${key}[${i}] 硬上限`).toBeLessThanOrEqual(DYNAMIC_AMPLITUDE_LIMIT);
                            if (i > 0) expect(frame.atMs, `${where}.${phase}.${key} 时间递增`).toBeGreaterThan(curve[i - 1]!.atMs);
                        }
                    }
                }

                // 0 → peak（enter）→ settle/beat（stay）→ 0（exit）；相位交界值严格相等。
                for (const key of Object.keys(enterPath)) {
                    const enterCurve = enterPath[key]!;
                    const stayCurve = stayPath[key]!;
                    const exitCurve = exitPath[key]!;
                    expect(enterCurve[0]!.value, `${where}.enter.${key} 从 0 起`).toBe(0);
                    expect(enterCurve[enterCurve.length - 1]!.value, `${where}.enter→stay.${key}`).toBe(stayCurve[0]!.value);
                    expect(stayCurve[stayCurve.length - 1]!.value, `${where}.stay→exit.${key}`).toBe(exitCurve[0]!.value);
                    expect(exitCurve[exitCurve.length - 1]!.value, `${where}.exit.${key} 回到 0`).toBe(0);
                }

                // “有起落”：enter 末帧有幅值、exit 首帧有幅值、stay 至少有一条通道在动；并且停留段不是平的。
                expect(Object.values(enterPath).some((curve) => Math.abs(curve[curve.length - 1]!.value) > 1e-6), `${where} enter 有起`).toBe(true);
                expect(Object.values(stayPath).some((curve) => new Set(curve.map((frame) => frame.value)).size >= 2), `${where} stay 有起落`).toBe(true);
                expect(Object.values(exitPath).some((curve) => Math.abs(curve[0]!.value) > 1e-6), `${where} exit 有落`).toBe(true);

                // 峰值元数据与曲线一致。
                const actualPeak = Math.max(...allFrames(compiled).map((frame) => Math.abs(frame.value)));
                expect(compiled.peakAmplitude, `${where} peakAmplitude`).toBeCloseTo(actualPeak, 5);
                expect(actualPeak, `${where} 非零`).toBeGreaterThan(0);
                expect(actualPeak, `${where} 层内`).toBeLessThanOrEqual(DYNAMIC_LAYER_AMPLITUDE_LIMIT);
            }
        }
    });

    it("确定性：同参数重复编译 deepEqual；未知神/模式返回 null；styleId 空时退回逻辑神 id", () => {
        const a = compileDynamicMode("joy", "lift", "anime", STYLE_ID);
        const b = compileDynamicMode("joy", "lift", "anime", STYLE_ID);
        expect(a).not.toBeNull();
        expect(b).toEqual(a);
        expect(compileDynamicMode("nope", "lift", "anime", STYLE_ID)).toBeNull();
        expect(compileDynamicMode("joy", "nope", "anime", STYLE_ID)).toBeNull();
        for (const styleId of [null, "", "   "]) {
            const compiled = compileDynamicMode("love", "lean", "anime", styleId);
            expect(compiled, `styleId=${JSON.stringify(styleId)}`).not.toBeNull();
            expect(compiled!.styleId).toBe("love");
            expect(compiled!.form.enter.from).toEqual({ kind: "spirit", id: "love" });
            expect(compiled!.form.exit.to).toEqual({ kind: "spirit", id: "love" });
        }
        // 抖动参数被夹在 0.9..1.1，不会把层放大越界。
        const hot = compileDynamicMode("surprise", "pop", "streamer", STYLE_ID, { amplitudeJitter: 99, durationJitter: 99 });
        expect(hot!.amplitudeJitter).toBe(1.1);
        expect(hot!.durationJitter).toBe(1.1);
        expect(hot!.peakAmplitude).toBeLessThanOrEqual(DYNAMIC_LAYER_AMPLITUDE_LIMIT);
        expect(hot!.peakAmplitude).toBeGreaterThan(compiledOf("surprise", "pop", "streamer").peakAmplitude);
    });

    it("13 神 × 4 模式 × 3 档：每个形都唯一（id/标签/曲线），同神 4 个模式形状互不相同", () => {
        const ids = new Set<string>();
        const labels = new Set<string>();
        for (const profile of ALL_PROFILES) {
            for (const compiled of COMPILED[profile]) {
                ids.add(`${profile}:${compiled.formId}`);
                labels.add(compiled.form.label);
            }
        }
        expect(ids.size).toBe(13 * 4 * 3);
        expect(labels.size).toBe(13 * 4); // 标签是神+模式语义，不随档位改名
        for (const id of DYNAMIC_SPIRIT_IDS) {
            const forms = DYNAMIC_SPIRIT_LOGIC[id].modes.map((mode) => compiledOf(id, mode.id, "anime").form);
            const signatures = new Set(forms.map((form) => JSON.stringify({ e: form.enter.path, s: form.stay?.path, x: form.exit.path })));
            expect(signatures.size, `${id} 四模式形状`).toBe(4);
        }
    });
});

// ---------------------------------------------------------------------------
// 3. 通道白名单与层幅度预算
// ---------------------------------------------------------------------------

describe("通道白名单与幅度预算", () => {
    it("全部生成形只含 8 条姿态/头/捕线通道，不含任何表情/眼神/嘴/眉/呼吸/手臂通道", () => {
        const used = new Set<string>();
        for (const profile of ALL_PROFILES) {
            for (const compiled of COMPILED[profile]) {
                for (const frame of allFrames(compiled)) used.add(frame.key);
                const raw = JSON.stringify(compiled.form);
                for (const hint of FORBIDDEN_CHANNEL_HINTS) {
                    expect(raw, `${compiled.spiritId}.${compiled.modeId}@${profile} 含有禁用通道 ${hint}`).not.toContain(hint);
                }
            }
        }
        expect([...used].sort()).toEqual([...DYNAMIC_DOFS].sort());
    });

    it("所有 raw 峰值 ≤ 0.12（层预算）且远低于 0.35 硬上限；主播档最高值仍在层内", () => {
        let globalMax = 0;
        let streamerMax = 0;
        for (const profile of ALL_PROFILES) {
            for (const compiled of COMPILED[profile]) {
                const actualPeak = Math.max(...allFrames(compiled).map((frame) => Math.abs(frame.value)));
                globalMax = Math.max(globalMax, actualPeak);
                if (profile === "streamer") streamerMax = Math.max(streamerMax, actualPeak);
                expect(actualPeak, `${compiled.spiritId}.${compiled.modeId}@${profile}`).toBeLessThanOrEqual(DYNAMIC_LAYER_AMPLITUDE_LIMIT);
                expect(actualPeak, `${compiled.spiritId}.${compiled.modeId}@${profile}`).toBeLessThanOrEqual(DYNAMIC_AMPLITUDE_LIMIT);
                expect(actualPeak, `${compiled.spiritId}.${compiled.modeId}@${profile}`).toBeGreaterThan(0);
            }
        }
        expect(globalMax).toBeLessThanOrEqual(DYNAMIC_LAYER_AMPLITUDE_LIMIT);
        expect(streamerMax).toBeGreaterThan(0.09); // 层仍有可见度，但不是 0.2+ 的大姿态
        expect(streamerMax).toBeLessThanOrEqual(DYNAMIC_LAYER_AMPLITUDE_LIMIT);
        expect(streamerMax).toBeGreaterThan(0.06);
        // 主播档最响一帧来自 surprise.pop（短促一弹），仍被夹在 0.12 内。
        expect(streamerMax).toBeLessThan(0.12);
    });

    it("调度后的幅度微差也不越界（含 seed 抖动）", () => {
        for (const spiritId of DYNAMIC_SPIRIT_IDS) {
            for (const profile of ALL_PROFILES) {
                const rows = runSchedule(spiritId, profile, 20261225);
                for (const row of rows) {
                    expect(row.peakAmplitude, `${spiritId}/${profile}/${row.modeId}`).toBeLessThanOrEqual(DYNAMIC_LAYER_AMPLITUDE_LIMIT);
                    for (const frame of allFrames(row)) {
                        expect(Math.abs(frame.value), `${spiritId}/${profile}/${row.modeId}.${frame.key}`).toBeLessThanOrEqual(DYNAMIC_LAYER_AMPLITUDE_LIMIT);
                    }
                }
            }
        }
    });
});

// ---------------------------------------------------------------------------
// 4. 档位只调幅度/节奏质感
// ---------------------------------------------------------------------------

describe("档位质感：只调幅度与节奏，不改模式语义", () => {
    it("档位定义排序：幅度 realistic < anime < streamer；时长 realistic > streamer > anime；stay 再另调保持", () => {
        const { realistic, anime, streamer } = DYNAMIC_PROFILE_STYLES;
        expect(realistic.amplitude).toBeLessThan(anime.amplitude);
        expect(anime.amplitude).toBeLessThan(streamer.amplitude);
        expect(realistic.duration).toBeGreaterThan(streamer.duration);
        expect(streamer.duration).toBeGreaterThan(anime.duration);
        expect(realistic.hold).toBeGreaterThan(streamer.hold);
        expect(streamer.hold).toBeGreaterThan(anime.hold);
        expect(DYNAMIC_PROFILE_ORDER).toEqual(["realistic", "anime", "streamer"]);
    });

    it("每个 (神, 模式)：realistic < anime < streamer 峰值；realistic > streamer > anime 总时长/三段时长", () => {
        for (const { spiritId, mode } of ALL_MODES) {
            const r = compiledOf(spiritId, mode.id, "realistic");
            const a = compiledOf(spiritId, mode.id, "anime");
            const s = compiledOf(spiritId, mode.id, "streamer");
            const where = `${spiritId}.${mode.id}`;
            expect(r.peakAmplitude, `${where} 峰值 R<A`).toBeLessThan(a.peakAmplitude);
            expect(a.peakAmplitude, `${where} 峰值 A<S`).toBeLessThan(s.peakAmplitude);
            // 档位倍率约 0.55 / 0.78 / 1.0（能量增益/舍入相同，比例稳定）。
            expect(a.peakAmplitude / r.peakAmplitude, `${where} 幅度比 A/R`).toBeCloseTo(0.78 / 0.55, 1);
            expect(s.peakAmplitude / a.peakAmplitude, `${where} 幅度比 S/A`).toBeCloseTo(1 / 0.78, 1);
            expect(r.totalMs, `${where} 总时长 R>S`).toBeGreaterThan(s.totalMs);
            expect(s.totalMs, `${where} 总时长 S>A`).toBeGreaterThan(a.totalMs);
            expect(r.enterMs, `${where} enter R>A`).toBeGreaterThan(a.enterMs);
            expect(r.exitMs, `${where} exit R>A`).toBeGreaterThan(a.exitMs);
            expect(r.stayMs, `${where} stay R>S`).toBeGreaterThan(s.stayMs);
            expect(s.stayMs, `${where} stay S>A`).toBeGreaterThan(a.stayMs);
        }
    });

    it("同 seed 同神三档：模式序列/标签/通道集合完全一致，只有幅度与时间不同", () => {
        for (const spiritId of DYNAMIC_SPIRIT_IDS) {
            const runs = ALL_PROFILES.map((profile) => nextN(new DynamicScheduler({ seed: 12345 }), spiritId, profile, 8));
            for (let i = 0; i < 8; i += 1) {
                const [r, a, s] = [runs[0]![i]!, runs[1]![i]!, runs[2]![i]!];
                const where = `${spiritId}#${i}(${r.modeId})`;
                expect(r.modeId, where).toBe(a.modeId);
                expect(a.modeId, where).toBe(s.modeId);
                expect(r.formId, where).toBe(a.formId);
                expect(a.formId, where).toBe(s.formId);
                expect(r.modeLabel, where).toBe(a.modeLabel);
                expect(a.modeLabel, where).toBe(s.modeLabel);
                expect(r.form.label, where).toBe(s.form.label);
                expect(r.entry, where).toBe(s.entry);
                expect(r.layerPhase, where).toBe(s.layerPhase);
                expect(pathKeys(r), where).toEqual(pathKeys(a));
                expect(pathKeys(a), where).toEqual(pathKeys(s));
                expect(r.reason, where).toBe(s.reason);
                // 幅度/时间排序在调度（带抖动，同 seed 抖动因子相同）后仍成立。
                expect(r.peakAmplitude, `${where} R<A`).toBeLessThan(a.peakAmplitude);
                expect(a.peakAmplitude, `${where} A<S`).toBeLessThan(s.peakAmplitude);
                expect(r.totalMs, `${where} R>S`).toBeGreaterThan(s.totalMs);
                expect(s.totalMs, `${where} S>A`).toBeGreaterThan(a.totalMs);
            }
            // 同一模式在不同档位的曲线数值不同（不是同一曲线）。
            expect(JSON.stringify(runs[0]![0]!.form)).not.toBe(JSON.stringify(runs[2]![0]!.form));
        }
    });

    it("同一 seed 下三档在 60s 内模式序列相同（档位不改变模式选择/转移）", () => {
        for (const spiritId of DYNAMIC_SPIRIT_IDS) {
            const [realistic, anime, streamer] = ALL_PROFILES.map((profile) =>
                runSchedule(spiritId, profile, 7).map((row) => row.modeId),
            );
            // 档位不改变模式序列；只是时长不同 → 60s 内的段数不同，短的是长的前缀。
            expect(realistic!.length, `${spiritId} 拟真段数`).toBeLessThanOrEqual(streamer!.length);
            expect(streamer!.length, `${spiritId} 主播段数`).toBeLessThanOrEqual(anime!.length);
            expect(anime!.slice(0, realistic!.length), `${spiritId} 拟真=动漫前缀`).toEqual(realistic);
            expect(anime!.slice(0, streamer!.length), `${spiritId} 主播=动漫前缀`).toEqual(streamer);
            expect(anime!.length, `${spiritId} 动漫段数`).toBeGreaterThan(realistic!.length);
        }
    });
});

// ---------------------------------------------------------------------------
// 5. 调度器：进入/转移/历史/冷却/seed
// ---------------------------------------------------------------------------

describe("DynamicScheduler：进入、按逻辑转移、历史/冷却与 seed", () => {
    it("首次 next 进入该神 entry 模式（layerPhase=enter）；后续按转移图继承、禁止立即重复", () => {
        const scheduler = new DynamicScheduler({ seed: 7 });
        const first = scheduler.next("joy", "anime", STYLE_ID, 0)!;
        expect(first).not.toBeNull();
        expect(first.entry).toBe(true);
        expect(first.layerPhase).toBe("enter");
        expect(first.index).toBe(1);
        expect(first.fromModeId).toBeNull();
        expect(first.modeId).toBe("lift");
        expect(first.formId).toBe("dynamic_joy_lift");
        expect(first.startedAtMs).toBe(0);
        expect(first.endsAtMs).toBe(first.totalMs);
        expect(scheduler.clockMs).toBe(first.totalMs);
        expect(first.reason).toContain("进入");
        expect(first.reason).toContain("喜悦");
        expect(first.reason).toContain(first.modeLabel);
        expect(first.reason).toContain(first.modeReason);
        expect(scheduler.currentModeId("joy")).toBe("lift");
        expect(scheduler.history("joy")).toHaveLength(1);

        const second = scheduler.next("joy", "anime", STYLE_ID); // 缺省 atMs：用内部虚拟时钟（= 上一段结束）
        expect(second).not.toBeNull();
        expect(second!.entry).toBe(false);
        expect(second!.layerPhase).toBe("stay");
        expect(second!.index).toBe(2);
        expect(second!.fromModeId).toBe("lift");
        expect(second!.modeId).not.toBe("lift");
        expect(second!.startedAtMs).toBe(first.endsAtMs);
        expect(second!.endsAtMs).toBe(second!.startedAtMs + second!.totalMs);
        expect(["sway", "spark"]).toContain(second!.modeId); // joy.lift 的转移图
        expect(getDynamicModeDef("joy", "lift")!.next[second!.modeId]).toBeGreaterThan(0);
        expect(second!.reason).toContain("转入");
        expect(second!.reason).toContain("轻提");
        expect(second!.reason).toContain(second!.modeLabel);
        expect(second!.form.id).not.toBe(first.form.id);
        expect(scheduler.history("joy").map((entry) => entry.modeId)).toEqual(["lift", second!.modeId]);

        // 13 神首次进入都落在自己的 entry 模式，且各自 entry 语义不同。
        const entries = DYNAMIC_SPIRIT_IDS.map((id) => new DynamicScheduler({ seed: 7 }).next(id, "anime", STYLE_ID, 0)!);
        for (const sel of entries) {
            expect(sel.entry).toBe(true);
            expect(sel.layerPhase).toBe("enter");
            expect(sel.modeId).toBe(DYNAMIC_SPIRIT_LOGIC[sel.spiritId].modes.find((mode) => mode.entry === true)!.id);
            expect(sel.fromModeId).toBeNull();
        }
        expect(new Set(entries.map((sel) => sel.modeId)).size).toBe(13);
        // 第二次选择一定落在 entry 模式允许的后继里。
        for (const id of DYNAMIC_SPIRIT_IDS) {
            const s = new DynamicScheduler({ seed: 11 });
            const a = s.next(id, "anime", STYLE_ID, 0)!;
            const b = s.next(id, "anime", STYLE_ID, a.endsAtMs)!;
            expect(Object.keys(getDynamicModeDef(id, a.modeId)!.next), `${id} ${a.modeId}→`).toContain(b.modeId);
            expect(b.modeId).not.toBe(a.modeId);
        }
    });

    it("未知神返回 null 且不影响已有状态；styleId 缺省退回逻辑神 id；显式 atMs 生效", () => {
        const scheduler = new DynamicScheduler({ seed: 3 });
        expect(scheduler.next("not-a-spirit", "anime", STYLE_ID, 0)).toBeNull();
        const sel = scheduler.next("calm", "realistic", null, 5000)!;
        expect(sel).not.toBeNull();
        expect(sel.startedAtMs).toBe(5000);
        expect(sel.endsAtMs).toBe(5000 + sel.totalMs);
        expect(scheduler.clockMs).toBe(sel.endsAtMs);
        expect(sel.styleId).toBe("calm");
        expect(sel.form.enter.from).toEqual({ kind: "spirit", id: "calm" });
        expect(sel.form.exit.to).toEqual({ kind: "spirit", id: "calm" });
        // 时钟不倒退：atMs 小于上一段结束时仍以传入的 atMs 作为开始时间（调用方负责给出单调时钟），但内部 clock 不回退。
        const before = scheduler.clockMs;
        const early = scheduler.next("calm", "realistic", null, 100)!;
        expect(early).not.toBeNull();
        expect(early!.startedAtMs).toBe(100);
        expect(scheduler.clockMs).toBeGreaterThanOrEqual(before);
    });

    it("history / snapshot 是副本；leave/resetSpirit 结束本轮（下次重新进入 entry）；reset(seed) 全量重来", () => {
        const scheduler = new DynamicScheduler({ seed: 7 });
        const first = scheduler.next("joy", "anime", STYLE_ID, 0)!;
        scheduler.next("joy", "anime", STYLE_ID);
        const hist = scheduler.history("joy");
        expect(hist).toHaveLength(2);
        hist[0]!.modeId = "tampered";
        expect(scheduler.history("joy")[0]!.modeId).toBe(first.modeId);
        const snap = scheduler.snapshot("joy");
        expect(snap.spiritId).toBe("joy");
        expect(snap.seed).toBe(7);
        expect(snap.sequence).toBe(2);
        expect(snap.modeId).toBe(scheduler.currentModeId("joy"));
        expect(snap.history).toHaveLength(2);
        snap.history.pop();
        expect(scheduler.history("joy")).toHaveLength(2);
        expect(scheduler.snapshot("nope")).toMatchObject({ spiritId: "nope", modeId: null, sequence: 0, history: [] });

        scheduler.leave("joy");
        expect(scheduler.currentModeId("joy")).toBeNull();
        expect(scheduler.history("joy")).toEqual([]);
        const reentry = scheduler.next("joy", "anime", STYLE_ID, 99999)!;
        expect(reentry.entry).toBe(true);
        expect(reentry.layerPhase).toBe("enter");
        expect(reentry.index).toBe(1);
        expect(reentry.modeId).toBe("lift");
        expect(reentry.fromModeId).toBeNull();
        expect(reentry.startedAtMs).toBe(99999);
        scheduler.resetSpirit("joy");
        expect(scheduler.currentModeId("joy")).toBeNull();

        scheduler.reset(7);
        expect(scheduler.clockMs).toBe(0);
        expect(scheduler.history("joy")).toEqual([]);
        const again = scheduler.next("joy", "anime", STYLE_ID, 0)!;
        expect(again).toEqual(first);
        scheduler.reset();
        expect(scheduler.seed).toBe(7);
        expect(scheduler.next("joy", "anime", STYLE_ID, 0)!).toEqual(first);
    });

    it("同 seed 完全可复现（模式序列+抖动+时间）；不同 seed 轨迹不同；字符串 seed 也稳定", () => {
        const a = runSchedule("joy", "anime", 42);
        const b = runSchedule("joy", "anime", 42);
        expect(b).toEqual(a);
        expect(JSON.stringify(b)).toBe(JSON.stringify(a));

        const other = runSchedule("joy", "anime", 1);
        expect(other.map((row) => row.modeId)).not.toEqual(a.map((row) => row.modeId));
        expect(JSON.stringify(other)).not.toBe(JSON.stringify(a));

        const strA = new DynamicScheduler({ seed: "dynamic-seed" });
        const strB = new DynamicScheduler({ seed: "dynamic-seed" });
        expect(strB.next("calm", "anime", STYLE_ID, 0)).toEqual(strA.next("calm", "anime", STYLE_ID, 0));
        for (let i = 0; i < 5; i += 1) {
            const sa = strA.next("calm", "anime", STYLE_ID);
            const sb = strB.next("calm", "anime", STYLE_ID);
            expect(sb).toEqual(sa);
        }
        expect(new DynamicScheduler({ seed: "dynamic-seed" }).seed).toBe(strA.seed);
        expect(new DynamicScheduler().seed).toBe(DYNAMIC_DEFAULT_SEED);
    });

    it("随机只做微差：entry 模式的峰值/总时长相对纯编译仅在 ±4% / ±5% 内", () => {
        for (const spiritId of DYNAMIC_SPIRIT_IDS) {
            const entry = DYNAMIC_SPIRIT_LOGIC[spiritId].modes.find((mode) => mode.entry === true)!;
            const base = compiledOf(spiritId, entry.id, "anime");
            for (const seed of [1, 7, 42, 777, 20261225, DYNAMIC_DEFAULT_SEED]) {
                const sel = new DynamicScheduler({ seed }).next(spiritId, "anime", STYLE_ID, 0)!;
                const where = `${spiritId}/${seed}`;
                expect(sel.modeId, where).toBe(entry.id);
                expect(sel.amplitudeJitter, where).toBeGreaterThanOrEqual(1 - 0.04 - 1e-9);
                expect(sel.amplitudeJitter, where).toBeLessThanOrEqual(1 + 0.04 + 1e-9);
                expect(sel.durationJitter, where).toBeGreaterThanOrEqual(1 - 0.05 - 1e-9);
                expect(sel.durationJitter, where).toBeLessThanOrEqual(1 + 0.05 + 1e-9);
                expect(sel.peakAmplitude, `${where} 幅度微差`).toBeCloseTo(base.peakAmplitude * sel.amplitudeJitter, 4);
                expect(Math.abs(sel.totalMs / base.totalMs - sel.durationJitter), `${where} 时长微差`).toBeLessThan(0.01);
                expect(sel.enterMs, `${where} 进入时长微差`).toBeGreaterThan(0);
                expect(sel.form.id, where).toBe(base.form.id);
                expect(sel.form.stay?.loop, where).toBe(false);
            }
        }
    });

    it("nextDynamicMode 便捷单例：默认 seed 可复现，reset/leave 后从 entry 重入", () => {
        resetDynamicModes(7);
        const a = nextDynamicMode("joy", "anime", STYLE_ID, 0)!;
        resetDynamicModes(7);
        const b = nextDynamicMode("joy", "anime", STYLE_ID, 0)!;
        expect(b).toEqual(a);
        const c = nextDynamicMode("joy", "anime", STYLE_ID)!;
        const ref = new DynamicScheduler({ seed: 7 });
        const refA = ref.next("joy", "anime", STYLE_ID, 0)!;
        const refC = ref.next("joy", "anime", STYLE_ID, refA.endsAtMs)!;
        expect(a).toEqual(refA);
        expect(c).toEqual(refC);
        leaveDynamicModes("joy");
        const reentry = nextDynamicMode("joy", "anime", STYLE_ID)!;
        expect(reentry!.entry).toBe(true);
        expect(reentry!.modeId).toBe("lift");
        resetDynamicModes(); // 回到默认 seed，避免污染其它用例
        expect(nextDynamicMode("joy", "anime", STYLE_ID, 0)!.modeId).toBe("lift");
        leaveDynamicModes("joy");
    });

    it("同一实例换到另一神：自动结束上一神这一轮；回切从 entry 重新进入", () => {
        const scheduler = new DynamicScheduler({ seed: 7 });
        const joy1 = scheduler.next("joy", "anime", STYLE_ID, 0)!;
        expect(scheduler.activeSpiritId).toBe("joy");
        const calm1 = scheduler.next("calm", "anime", STYLE_ID, joy1.endsAtMs)!;
        expect(calm1.entry).toBe(true);
        expect(calm1.modeId).toBe("ground");
        expect(calm1.fromModeId).toBeNull();
        expect(calm1.index).toBe(1);
        expect(scheduler.activeSpiritId).toBe("calm");
        // 上一神（joy）的运行状态已结束，不会残留旧模式/旧历史。
        expect(scheduler.currentModeId("joy")).toBeNull();
        expect(scheduler.history("joy")).toEqual([]);
        expect(scheduler.history("calm")).toHaveLength(1);
        // 回切 joy：重新从 entry 进入（不是接着旧模式继续）。
        const joy2 = scheduler.next("joy", "anime", STYLE_ID, calm1.endsAtMs)!;
        expect(joy2.entry).toBe(true);
        expect(joy2.layerPhase).toBe("enter");
        expect(joy2.modeId).toBe("lift");
        expect(joy2.fromModeId).toBeNull();
        expect(joy2.index).toBe(1);
        expect(joy2.startedAtMs).toBe(calm1.endsAtMs);
        expect(scheduler.activeSpiritId).toBe("joy");
        expect(scheduler.history("calm")).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// 6. 60s 连续调度：不复播、不固定周期、不变成同一动作
// ---------------------------------------------------------------------------

describe("60s 连续调度（13 神 × 3 档 × 多个 seed）", () => {
    const SEEDS = [1, 42, 20261225, DYNAMIC_DEFAULT_SEED, 0xbeef];

    it("不立即重复、只走转移图、遵守冷却、无 1..4 周期、4 个模式都会出现且不偏食、时长不固定", () => {
        const seen = new Set<string>();
        const seedsByProfile: Record<string, number> = {};

        for (const seed of SEEDS) {
            for (const profile of ALL_PROFILES) {
                for (const spiritId of DYNAMIC_SPIRIT_IDS) {
                    const rows = runSchedule(spiritId, profile, seed);
                    const label = `${spiritId}/${profile}/seed=${seed}`;
                    const logic = DYNAMIC_SPIRIT_LOGIC[spiritId];
                    const ids = rows.map((row) => row.modeId);
                    for (const id of ids) seen.add(`${spiritId}:${id}`);

                    // 60s 内至少有 8 段（拟真最慢的神也是 8 段；动漫/主播更多）。
                    expect(rows.length, `${label} 段数`).toBeGreaterThanOrEqual(8);
                    if (profile === "anime") expect(rows.length, `${label} 动漫段数`).toBeGreaterThanOrEqual(12);

                    // 时间线与 entry/index/layerPhase 元数据。
                    expect(rows[0]!.startedAtMs, label).toBe(0);
                    for (let i = 0; i < rows.length; i += 1) {
                        const row = rows[i]!;
                        expect(row.index, `${label}#${i}.index`).toBe(i + 1);
                        expect(row.entry, `${label}#${i}.entry`).toBe(i === 0);
                        expect(row.layerPhase, `${label}#${i}.layerPhase`).toBe(i === 0 ? "enter" : "stay");
                        expect(row.form.stay?.loop, `${label}#${i}.loop`).toBe(false);
                        expect(row.totalMs, `${label}#${i}.totalMs`).toBe(row.enterMs + row.stayMs + row.exitMs);
                        expect(row.endsAtMs, `${label}#${i}.endsAtMs`).toBe(row.startedAtMs + row.totalMs);
                        if (i > 0) {
                            expect(row.startedAtMs, `${label}#${i}.startedAtMs`).toBe(rows[i - 1]!.endsAtMs);
                            expect(row.fromModeId, `${label}#${i}.fromModeId`).toBe(ids[i - 1]);
                        } else {
                            expect(row.fromModeId, label).toBeNull();
                        }
                        expect(row.form.id, `${label}#${i}`).toBe(dynamicFormId(spiritId, row.modeId));
                        expect(row.form.kind, `${label}#${i}`).toBe("dynamic");
                        expect(row.form.layer, `${label}#${i}`).toBe("base");
                        expect(row.form.mode, `${label}#${i}`).toBe("offset");
                        expect(row.form.basis, `${label}#${i}`).toBe("transition");
                        expect(row.form.stay?.loop, `${label}#${i}`).toBe(false);
                        expect(row.peakAmplitude, `${label}#${i}`).toBeLessThanOrEqual(DYNAMIC_LAYER_AMPLITUDE_LIMIT);
                    }
                    expect(rows[rows.length - 1]!.endsAtMs, `${label} 覆盖 60s`).toBeGreaterThanOrEqual(60_000);

                    // 不复播同一个动作：相邻段模式/形/标签都不同。
                    for (let i = 1; i < rows.length; i += 1) {
                        expect(ids[i], `${label}#${i} 立即重复: ${ids.join(">")}`).not.toBe(ids[i - 1]);
                        expect(rows[i]!.form.id, `${label}#${i} 同形`).not.toBe(rows[i - 1]!.form.id);
                        expect(rows[i]!.form.label, `${label}#${i} 同标签`).not.toBe(rows[i - 1]!.form.label);
                        expect(rows[i]!.form.stay?.path, `${label}#${i} 同曲线`).not.toEqual(rows[i - 1]!.form.stay?.path);
                    }

                    // 按逻辑转移：每一次 上一步→下一步 都在上一模式的 next 里，且没有自环。
                    for (let i = 0; i < ids.length; i += 1) {
                        const def = logic.modes.find((mode) => mode.id === ids[i])!;
                        expect(def, `${label}#${i} ${ids[i]}`).toBeDefined();
                        expect(Object.prototype.hasOwnProperty.call(def.next, def.id), `${label} 自环`).toBe(false);
                        if (i > 0) {
                            const prevDef = logic.modes.find((mode) => mode.id === ids[i - 1])!;
                            expect(prevDef.next[ids[i]], `${label} 非法转移 ${ids[i - 1]}→${ids[i]}`).toBeGreaterThan(0);
                        }
                    }

                    // 冷却：同一模式两次开始之间 ≥ cooldownMs。
                    for (let i = 0; i < ids.length; i += 1) {
                        const def = logic.modes.find((mode) => mode.id === ids[i])!;
                        for (let j = 0; j < i; j += 1) {
                            if (ids[j] !== ids[i]) continue;
                            expect(
                                rows[i]!.startedAtMs - rows[j]!.startedAtMs,
                                `${label} 冷却 ${ids[i]} @${j}->${i}`,
                            ).toBeGreaterThanOrEqual(def.cooldownMs);
                        }
                    }

                    // 无固定周期：1..4 长度的相邻重复块一个都不允许（1=立即重复，2..4=周期）。
                    for (const period of DYNAMIC_ANTI_PERIODS) {
                        for (let i = 0; i + period * 2 <= ids.length; i += 1) {
                            expect(
                                ids.slice(i, i + period).join(">"),
                                `${label} 周期 ${period} @${i}: ${ids.join(">")}`,
                            ).not.toBe(ids.slice(i + period, i + period * 2).join(">"));
                        }
                    }

                    // 不变成同一动作：60s 内至少出现 3 个不同模式（实测 4 个都出现），单个模式不超过一半。
                    const counts = new Map<string, number>();
                    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
                    expect(counts.size, `${label} 不同模式数: ${ids.join(">")}`).toBeGreaterThanOrEqual(3);
                    expect(counts.size, `${label} 应覆盖全部 4 个模式: ${ids.join(">")}`).toBe(4);
                    const maxShare = Math.max(...counts.values()) / ids.length;
                    expect(maxShare, `${label} 偏食: ${ids.join(">")}`).toBeLessThanOrEqual(0.5);

                    // 无固定周期（时长维度）：总时长有 ≥3 种取值、变异系数 > 2%；不是固定节拍器。
                    const totals = rows.map((row) => row.totalMs);
                    expect(new Set(totals).size, `${label} 时长种类`).toBeGreaterThanOrEqual(3);
                    const { cv } = meanAndCv(totals);
                    expect(cv, `${label} 时长变异`).toBeGreaterThan(0.02);
                    // 连续两段之间不总是同一间隔差。
                    const gaps = rows.slice(1).map((row, i) => row.totalMs - rows[i]!.totalMs);
                    expect(new Set(gaps).size, `${label} 间隔差`).toBeGreaterThanOrEqual(3);
                    seedsByProfile[profile] = Math.max(seedsByProfile[profile] ?? 0, rows.length);
                }
            }
        }
        // 跨 seed/档位：52 个模式全都真实被调度到（不是只有 entry 在跑）。
        expect(seen.size).toBe(52);
        // 预期段数：拟真 8–21，动漫 12–31，主播 9–25。
        expect(seedsByProfile.realistic).toBeGreaterThanOrEqual(20);
        expect(seedsByProfile.anime).toBeGreaterThanOrEqual(30);
    });

    it("不同 seed 产生不同但同样合法的 60s 轨迹；同 seed 逐字复现", () => {
        const a = runSchedule("sadness", "anime", 42);
        const b = runSchedule("sadness", "anime", 42);
        expect(b).toEqual(a);
        expect(JSON.stringify(b)).toBe(JSON.stringify(a));
        const c = runSchedule("sadness", "anime", 43);
        expect(JSON.stringify(c)).not.toBe(JSON.stringify(a));
        expect(c.map((row) => row.modeId)).not.toEqual(a.map((row) => row.modeId));
        // 不同 seed 的时长/幅度也带微差（不是同一套固定数字）。
        const aPeaks = a.map((row) => row.peakAmplitude).join(",");
        const cPeaks = c.map((row) => row.peakAmplitude).join(",");
        expect(cPeaks).not.toBe(aPeaks);
    });

    it("13 神的 60s 模式序列互不相同（各自逻辑不是同一套模板换皮）", () => {
        const sequences = DYNAMIC_SPIRIT_IDS.map((id) => runSchedule(id, "anime", 42).map((row) => row.modeId).join(">"));
        expect(new Set(sequences).size).toBe(13);
        // 每个神的模式集合/标签也各不相同。
        const labelSets = DYNAMIC_SPIRIT_IDS.map((id) => DYNAMIC_SPIRIT_LOGIC[id].modes.map((mode) => mode.label).sort().join("|"));
        expect(new Set(labelSets).size).toBe(13);
    });
});

// ---------------------------------------------------------------------------
// 7. 纯模块约束（不依赖旧数据/外部随机/其它运行时文件）
// ---------------------------------------------------------------------------

describe("纯模块边界", () => {
    it("源码不读外部随机/时钟，不引用旧 39 profileCurves 或 form-library；只依赖类型/shared 工具", () => {
        const source = readFileSync(
            new URL("../../src/emotion-visual/body/runtime/dynamic-logic.ts", import.meta.url),
            "utf8",
        );
        expect(source).not.toMatch(/Math\.random\s*\(/);
        expect(source).not.toMatch(/Date\.now\s*\(/);
        expect(source).not.toMatch(/performance\.now\s*\(/);
        expect(source).not.toMatch(/from\s+["'][^"']*form-library/);
        expect(source).not.toMatch(/from\s+["'][^"']*form-library\.json/);
        expect(source).not.toMatch(/from\s+["'][^"']*runtime\/runtime/);
        expect(source).not.toMatch(/profileCurves\s*[\[.]/);
        const imports = [...source.matchAll(/^import\s+.*?from\s+["']([^"']+)["'];/gm)].map((match) => match[1]);
        expect(imports.sort()).toEqual([
            "../../tether/dynamics",
            "../shared/curve",
            "../shared/types",
        ]);
    });
});

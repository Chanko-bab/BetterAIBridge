import { describe, expect, it } from "vitest";
import {
    buildSpeechPlan,
    previewSpeechPlan,
    speechHistoryFromPlan,
    speechPhaseAt,
    speechPlanAt,
    speechPlanOffsets,
    speechUnitAt,
    speechUnitOffsets,
    SPEECH_BEHAVIORS,
    SPEECH_CHANNELS,
    SPEECH_EXPRESSION_CHANNELS,
    SPEECH_KINDS,
    SPEECH_PLAN_FALLBACK_MS,
    SPEECH_PROFILES,
    SPEECH_SPIRIT_TINTS,
    SPEECH_TEXT_RULES,
    type SpeechBehaviorKind,
    type SpeechHistory,
    type SpeechHistoryInput,
    type SpeechPlan,
    type SpeechPlanUnit,
} from "../../src/emotion-visual/body/runtime/speech-plan";

// ── 测试助手 ───────────────────────────────────────────────────────────────

const PROFILES = ["realistic", "anime", "streamer"] as const;
type TestProfile = (typeof PROFILES)[number];
const JOY = "joy";
const EXPECTED_SPIRITS = [
    "joy",
    "love",
    "pride",
    "anger",
    "anxiety",
    "fear",
    "sadness",
    "shame",
    "disgust",
    "envy",
    "surprise",
    "confusion",
    "calm",
];

interface MakeOptions {
    profile?: TestProfile;
    spiritId?: string | null;
    seed?: number;
    history?: SpeechHistoryInput;
    preview?: boolean;
    segmentIndex?: number;
    segmentCount?: number;
}

/** 走真实 buildSpeechPlan 入口（默认 anime / joy / 1 号测试 cue）。 */
function make(text: string, durationMs: number, options: MakeOptions = {}): SpeechPlan {
    return buildSpeechPlan(
        {
            id: "test-cue",
            text,
            durationMs,
            ...(options.segmentIndex !== undefined ? { segmentIndex: options.segmentIndex } : {}),
            ...(options.segmentCount !== undefined ? { segmentCount: options.segmentCount } : {}),
        },
        {
            profile: options.profile ?? "anime",
            spiritId: options.spiritId === undefined ? JOY : options.spiritId,
            ...(options.seed !== undefined ? { seed: options.seed } : {}),
            ...(options.history !== undefined ? { history: options.history } : {}),
            ...(options.preview !== undefined ? { preview: options.preview } : {}),
        },
    );
}

function kindsOf(plan: SpeechPlan): SpeechBehaviorKind[] {
    return plan.units.map((unit) => unit.kind);
}

function unitOfKind(plan: SpeechPlan, kind: SpeechBehaviorKind): SpeechPlanUnit {
    const unit = plan.units.find((item) => item.kind === kind);
    expect(unit, `expected a ${kind} unit in [${plan.kinds.join(", ")}]`).toBeTruthy();
    return unit as SpeechPlanUnit;
}

/** 某单元某通道的路径峰值（绝对值）。 */
function peakOf(unit: SpeechPlanUnit, channel: string): number {
    return Math.max(0, ...(unit.path[channel] ?? []).map((key) => Math.abs(key.value)));
}

function planPeak(plan: SpeechPlan, channel: string): number {
    return Math.max(0, ...plan.units.map((unit) => peakOf(unit, channel)));
}

function maxAbs(offsets: Record<string, number>): number {
    return Math.max(0, ...Object.values(offsets).map((value) => Math.abs(value)));
}

/** 时间覆盖：0 → duration 连续、不重叠、不越界；单元三态正且与 phases 对齐。 */
function expectCovered(plan: SpeechPlan): void {
    expect(plan.units.length).toBeGreaterThan(0);
    expect(plan.coverage.startMs).toBe(0);
    expect(plan.coverage.endMs).toBeCloseTo(plan.durationMs, 6);
    expect(plan.coverage.gapMs).toBeCloseTo(0, 6);
    expect(plan.coverage.overlapMs).toBeCloseTo(0, 6);
    expect(plan.coverage.coveredMs).toBeCloseTo(plan.durationMs, 4);
    let cursor = 0;
    for (let i = 0; i < plan.units.length; i += 1) {
        const unit = plan.units[i];
        expect(unit.index).toBe(i);
        expect(unit.startMs).toBeCloseTo(cursor, 6);
        expect(unit.endMs).toBeGreaterThan(unit.startMs);
        expect(unit.durationMs).toBeCloseTo(unit.endMs - unit.startMs, 6);
        expect(unit.enterMs).toBeGreaterThan(0);
        expect(unit.stayMs).toBeGreaterThan(0);
        expect(unit.exitMs).toBeGreaterThan(0);
        expect(unit.enterMs + unit.stayMs + unit.exitMs).toBeCloseTo(unit.durationMs, 4);
        expect(unit.phases.enterStartMs).toBeCloseTo(unit.startMs, 6);
        expect(unit.phases.enterEndMs).toBeCloseTo(unit.startMs + unit.enterMs, 6);
        expect(unit.phases.stayEndMs).toBeCloseTo(unit.startMs + unit.enterMs + unit.stayMs, 6);
        expect(unit.phases.exitEndMs).toBeCloseTo(unit.endMs, 6);
        expect(unit.phases.exitEndMs).toBeCloseTo(
            unit.startMs + unit.enterMs + unit.stayMs + unit.exitMs,
            6,
        );
        cursor = unit.endMs;
    }
    expect(cursor).toBeCloseTo(plan.durationMs, 6);
}

const ALLOWED_CHANNELS = new Set<string>(SPEECH_CHANNELS);
const EXPRESSION_CHANNELS = new Set<string>(SPEECH_EXPRESSION_CHANNELS);

/**
 * 路径契约：
 *  - 只出现白名单 DOF（无 MouthLine / 无未实装通道）；
 *  - 每个通道首 0、末 0、时间严格递增、|value| ≤ 0.65、不是空曲线；
 *  - enter/stay/exit 三段都有真实偏移（起落不是假的），峰值不过小。
 */
function expectPaths(plan: SpeechPlan): void {
    for (const unit of plan.units) {
        const keys = Object.keys(unit.path);
        expect(keys).toEqual([...unit.channels]);
        expect(keys.length).toBeGreaterThanOrEqual(8);
        for (const channel of keys) {
            expect(ALLOWED_CHANNELS.has(channel), `通道 ${channel} 应在白名单内`).toBe(true);
            expect(channel.startsWith("MouthLine")).toBe(false);
            expect(channel.startsWith("ShoulderLine")).toBe(false);
            expect(channel.startsWith("ArmLine")).toBe(false);
            expect(channel.startsWith("SmileEyeLine")).toBe(false);
            expect(channel.startsWith("FaceRedLine")).toBe(false);
            const curve = unit.path[channel];
            expect(curve.length).toBeGreaterThanOrEqual(2);
            expect(curve[0]).toEqual({ atMs: 0, value: 0 });
            expect(curve[curve.length - 1]).toEqual({ atMs: unit.durationMs, value: 0 });
            for (let k = 1; k < curve.length; k += 1) {
                expect(curve[k].atMs).toBeGreaterThan(curve[k - 1].atMs);
            }
            expect(curve.some((key) => Math.abs(key.value) > 1e-6)).toBe(true);
            for (const key of curve) {
                expect(Math.abs(key.value)).toBeLessThanOrEqual(0.65 + 1e-9);
            }
        }

        // 起点/终点全 0（不把偏移留在脸上/身上）；进入末、stay 中段、exit 段都有起落。
        const atStart = speechUnitOffsets(unit, 0);
        const atEnd = speechUnitOffsets(unit, unit.durationMs);
        for (const value of Object.values(atStart)) expect(value).toBe(0);
        for (const value of Object.values(atEnd)) expect(value).toBe(0);
        expect(maxAbs(speechUnitOffsets(unit, unit.enterMs))).toBeGreaterThan(0.008);
        expect(maxAbs(speechUnitOffsets(unit, unit.enterMs + unit.stayMs * 0.5))).toBeGreaterThan(0.008);
        expect(maxAbs(speechUnitOffsets(unit, unit.enterMs + unit.stayMs + unit.exitMs * 0.35))).toBeGreaterThan(
            0.003,
        );
        expect(Math.max(...keys.map((channel) => peakOf(unit, channel)))).toBeGreaterThan(0.02);
    }
}

/** 只输出 offset：不拥有/不清空表情层，不写嘴型，accent 只是元数据。 */
function expectOffsetOnly(plan: SpeechPlan): void {
    expect(plan.layer).toBe("offset");
    expect(plan.ownsExpression).toBe(false);
    expect(plan.writesMouthLine).toBe(false);
    expect(plan.accents.length).toBe(plan.units.filter((unit) => unit.accent !== null).length);
    for (const unit of plan.units) {
        expect(Object.keys(unit)).not.toContain("expression");
        expect(Object.keys(unit)).not.toContain("expressionAsset");
        if (!unit.accent) continue;
        expect(unit.accent.offsetOnly).toBe(true);
        expect(unit.accent.strength).toBeGreaterThan(0);
        expect(unit.accent.strength).toBeLessThanOrEqual(1);
        expect(unit.accent.channels.length).toBeGreaterThan(0);
        for (const channel of unit.accent.channels) {
            expect(EXPRESSION_CHANNELS.has(channel), `accent 通道 ${channel} 必须是表情 offset 通道`).toBe(true);
            expect(unit.channels).toContain(channel);
        }
    }
    const text = JSON.stringify(plan);
    expect(text).not.toMatch(/"MouthLine(?:\.|")/);
    expect(text).not.toContain("clearExpression");
    expect(text).not.toContain("showExpression");
    expect(text).not.toContain("expressionAsset");
}

const CORPUS: Array<{ text: string; durationMs: number }> = [
    { text: "你今天开心吗？", durationMs: 2400 },
    { text: "太好了！", durationMs: 1800 },
    { text: "让我想想……算了。", durationMs: 3000 },
    { text: "哈哈哈，太好笑了！", durationMs: 2600 },
    { text: "今天天气很好，我们出去玩吧！", durationMs: 3200 },
    { text: "这个真的真的很重要。", durationMs: 2400 },
    { text: "我！不！去！", durationMs: 2600 },
    { text: "真的吗？你确定？", durationMs: 2800 },
    { text: "我——不知道。", durationMs: 2000 },
    { text: "第一，第二，第三，第四。", durationMs: 4000 },
    { text: "不不不，我不去。", durationMs: 2400 },
    { text: "（笑）你好。", durationMs: 1800 },
    { text: "no no, stop.", durationMs: 2000 },
];

// ── 文本规则 → 行为映射 ────────────────────────────────────────────────────

describe("文本驱动说话行为计划：规则映射", () => {
    it("问号 → question（探/停/看），段首 attention、段尾 settle", () => {
        const plan = make("你今天开心吗？", 2400, { seed: 11 });
        expect(kindsOf(plan)).toEqual(["attention", "question", "settle"]);
        expect(plan.units[0].label.startsWith("起势·")).toBe(true);
        expect(plan.units[0].accent?.mood).toBe("attend");
        expect(plan.units[2].label.startsWith("收束·")).toBe(true);

        const q = unitOfKind(plan, "question");
        expect(q.label.startsWith("问句·")).toBe(true);
        expect(["probe", "tilt", "lean"]).toContain(q.variant);
        expect(["探看", "偏头确认", "凑近询问"].some((label) => q.label.includes(label))).toBe(true);
        expect(q.text).toContain("你");
        expect(q.accent?.mood).toBe("curious");
        // 探/停/看：问句 hold 明显长于起落，且头偏、抬眼、不对称眉、视线通道都在。
        expect(q.stayMs).toBeGreaterThan(q.enterMs);
        expect(q.stayMs).toBeGreaterThan(q.exitMs);
        for (const channel of [
            "HeadLine.x",
            "HeadLine.y",
            "CaptureLine.y",
            "EyeLine.x",
            "EyeLine.y",
            "BrowLine.L",
            "BrowLine.R",
            "MouthCornerLine.corner",
            "BreathLine.y",
        ]) {
            expect(peakOf(q, channel)).toBeGreaterThan(0.01);
        }
        // 不对称眉：偏头侧的眉抬得更高（探/疑惑）。
        expect(Math.abs(peakOf(q, "BrowLine.L") - peakOf(q, "BrowLine.R"))).toBeGreaterThan(0.005);
        expectCovered(plan);
        expectPaths(plan);
        expectOffsetOnly(plan);
    });

    it("感叹号 → exclaim；？！/！？ 混用按感叹（惊问）", () => {
        const ex = make("太好了！", 1800);
        expect(kindsOf(ex)).toEqual(["attention", "exclaim", "settle"]);
        const e = unitOfKind(ex, "exclaim");
        expect(e.label.startsWith("感叹·")).toBe(true);
        expect(e.accent?.mood).toBe("emphasis");
        expect(peakOf(e, "HeadLine.y")).toBeGreaterThan(0.05);
        expect(peakOf(e, "CaptureLine.y")).toBeGreaterThan(0.08);
        // 感叹上扬（HeadLine.y 正向）且眉开眼亮（眼睑为正向 = 睁大）。
        expect(e.path["HeadLine.y"].some((key) => key.value > 0.05)).toBe(true);
        expect(e.path["LeftEyeLine.y"].some((key) => key.value > 0.02)).toBe(true);

        const mixed = make("真的吗？！", 2400);
        expect(mixed.kinds).toContain("exclaim");
        expect(mixed.kinds).not.toContain("question");
        expectCovered(ex);
        expectPaths(ex);
    });

    it("省略号/长停顿 → pause（想/停/看）；问号在后仍按问句", () => {
        const plan = make("让我想想……算了。", 3000);
        expect(kindsOf(plan)).toEqual(["attention", "pause", "talk", "settle"]);
        const p = unitOfKind(plan, "pause");
        expect(p.label.startsWith("停顿·")).toBe(true);
        expect(p.accent?.mood).toBe("think");
        expect(["look-up", "hold", "think-down"]).toContain(p.variant);
        expect(["抬眼思索", "停住等待", "垂眸沉吟"].some((label) => p.label.includes(label))).toBe(true);
        // 长停顿 hold 明显：stay 比 enter + exit 还长。
        expect(p.stayMs).toBeGreaterThan(p.enterMs + p.exitMs);
        expect(p.text).toContain("……");
        expect(peakOf(p, "EyeLine.x")).toBeGreaterThan(0.02);
        expect(peakOf(p, "BrowLine.L") + peakOf(p, "BrowLine.R")).toBeGreaterThan(0.02);

        // 普通省略号后接问号：问句优先（探看后收），不再是 pause。
        const q = make("真的吗……？", 2400);
        expect(q.kinds).toContain("question");
        expect(q.kinds).not.toContain("pause");

        // 破折号也是长停顿 → pause（不是 breath）。
        const dash = make("我——不知道。", 2000);
        expect(dash.kinds).toContain("pause");
        expect(dash.kinds).not.toContain("breath");

        expectCovered(plan);
        expectPaths(plan);
    });

    it("笑标记 → laugh（闭眼笑/嘴角/头身小回应），不误伤“微笑/笑话”", () => {
        const plan = make("哈哈哈，太好笑了！", 2600);
        expect(kindsOf(plan)).toEqual(["attention", "laugh", "exclaim", "settle"]);
        const laugh = unitOfKind(plan, "laugh");
        expect(laugh.label.startsWith("笑·")).toBe(true);
        expect(laugh.accent?.mood).toBe("laugh");
        expect(["bounce", "shake", "soft"]).toContain(laugh.variant);
        expect(["笑出声", "笑摇", "抿嘴笑"].some((label) => laugh.label.includes(label))).toBe(true);
        // 闭眼笑：眼睑负向（闭合）+ 嘴角大幅上扬 + 头身小回应 + 笑气。
        expect(laugh.path["LeftEyeLine.y"].some((key) => key.value < -0.1)).toBe(true);
        expect(laugh.path["RightEyeLine.y"].some((key) => key.value < -0.1)).toBe(true);
        expect(peakOf(laugh, "MouthCornerLine.corner")).toBeGreaterThan(0.12);
        expect(peakOf(laugh, "HeadLine.y")).toBeGreaterThan(0.03);
        expect(peakOf(laugh, "BodyLine.y")).toBeGreaterThan(0.015);
        expect(peakOf(laugh, "CaptureLine.y")).toBeGreaterThan(0.05);
        expect(peakOf(laugh, "BreathLine.y")).toBeGreaterThan(0.04);
        expect(laugh.accent?.channels).toContain("MouthCornerLine.corner");
        expect(laugh.accent?.channels).toContain("LeftEyeLine.y");

        // 括号舞台提示“（笑）”也识别为笑；整句笑不改变“只做 offset”的约束。
        expect(make("（笑）你好。", 1800).kinds).toContain("laugh");
        // 常见笑标记变体：笑起来 / 笑了；否定劝阻“别笑了”不误触发。
        expect(make("你笑起来真好看！", 2000).kinds).toContain("laugh");
        expect(make("他笑了。", 1400).kinds).toContain("laugh");
        expect(make("别笑了。", 1400).kinds).not.toContain("laugh");

        // 不误伤：笑话 / 微笑 只是普通陈述。
        const noLaugh = make("这是一个笑话，别微笑了。", 2400);
        expect(noLaugh.kinds).not.toContain("laugh");
        expect(noLaugh.kinds).toEqual(["attention", "breath", "talk", "settle"]);
        expectCovered(plan);
        expectPaths(plan);
        expectOffsetOnly(plan);
    });

    it("逗号分句 → breath/reset；带问句语气时让位 question", () => {
        const plan = make("今天天气很好，我们出去玩吧！", 3200);
        expect(kindsOf(plan)).toEqual(["attention", "breath", "exclaim", "settle"]);
        const breath = unitOfKind(plan, "breath");
        expect(breath.label.startsWith("换气·")).toBe(true);
        expect(breath.accent).toBeNull();
        expect(breath.text).toContain("今天天气很好");
        expect(peakOf(breath, "BreathLine.y")).toBeGreaterThan(0.05);
        expect(breath.stayMs).toBeGreaterThan(0);

        // 逗号分句带“吗”语气 → 问句（不落 breath）；后一分句问句再降级成重音，避免连续问。
        const q = make("你去吗，还是不去？", 2800);
        expect(q.kinds).toEqual(["attention", "question", "emphasis", "settle"]);
        expect(unitOfKind(q, "emphasis").resolvedFrom).toBe("question");
        expectCovered(plan);
        expectPaths(plan);
    });

    it("重复词/强调词 → emphasis；纯叠词（妈妈/常常/看看/谢谢）不误判", () => {
        const plan = make("这个真的真的很重要。", 2400);
        expect(kindsOf(plan)).toEqual(["attention", "emphasis", "settle"]);
        const e = unitOfKind(plan, "emphasis");
        expect(e.label.startsWith("重音·")).toBe(true);
        expect(e.accent?.mood).toBe("emphasis");
        // 重音一拍：头略下/捕线上托，且是“一颗完整三态”。
        expect(e.path["HeadLine.y"].some((key) => key.value < -0.02)).toBe(true);
        expect(e.path["CaptureLine.y"].some((key) => key.value > 0.03)).toBe(true);
        expect(e.stayMs).toBeGreaterThan(0);

        // 强调词（非常非常/确定）→ emphasis；单字三连（不不不）→ emphasis。
        expect(make("我非常非常确定。", 2200).kinds).toContain("emphasis");
        expect(make("太棒了", 1400).kinds).toContain("emphasis");
        const triple = make("不不不，我不去。", 2400);
        expect(triple.kinds).toEqual(["attention", "emphasis", "talk", "settle"]);

        // 纯叠词不是强调：没有 repeat/强调词触发 → talk。
        const redup = make("妈妈常常看看谢谢。", 2000);
        expect(redup.kinds).toEqual(["attention", "talk", "settle"]);
        expect(redup.kinds).not.toContain("emphasis");

        expectCovered(plan);
        expectPaths(plan);
    });

    it("语气词问句（无问号）与疑问词开头 → question；段首/段尾结构稳定", () => {
        const particle = make("你吃饭了吗", 2000);
        expect(kindsOf(particle)).toEqual(["attention", "question", "settle"]);
        expect(particle.units[0].label.startsWith("起势·")).toBe(true);
        expect(particle.units[2].label.startsWith("收束·")).toBe(true);

        const why = make("为什么天空是蓝的。", 2000);
        expect(kindsOf(why)).toEqual(["attention", "question", "settle"]);

        // 普通陈述：只有段首起势 + 语流 + 段尾收束（不硬造行为）。
        const plain = make("你好。", 1200);
        expect(kindsOf(plain)).toEqual(["attention", "talk", "settle"]);
        expect(plain.accents.map((accent) => accent.mood)).toEqual(["attend", "soft"]);

        // 句尾 “呢” 语气词也是问句。
        expect(make("那我呢", 1200).kinds).toContain("question");
        for (const plan of [particle, why, plain]) {
            expectCovered(plan);
            expectPaths(plan);
        }
    });

    it("同行为不连续重复：问→重音、叹→重音→叹、逗号换气交替；被替换单元留 resolvedFrom", () => {
        const ex = make("我！不！去！", 2600);
        expect(ex.kinds).toEqual(["attention", "exclaim", "emphasis", "exclaim", "settle"]);
        expect(ex.units[2].resolvedFrom).toBe("exclaim");
        for (let i = 1; i < ex.units.length; i += 1) {
            expect(ex.units[i].kind).not.toBe(ex.units[i - 1].kind);
        }

        const q = make("真的吗？你确定？", 2800);
        expect(q.kinds).toEqual(["attention", "question", "emphasis", "settle"]);
        expect(q.units[2].resolvedFrom).toBe("question");

        const commas = make("第一，第二，第三，第四。", 4000);
        expect(commas.kinds).toEqual(["attention", "breath", "talk", "breath", "talk", "settle"]);
        expect(commas.units[2].resolvedFrom).toBe("breath");
        for (let i = 1; i < commas.units.length; i += 1) {
            expect(commas.units[i].kind).not.toBe(commas.units[i - 1].kind);
        }

        // 全量语料 × 三档：任何相邻单元都不同行为；首 attention、尾 settle；覆盖/起落/偏移契约一致。
        for (const { text, durationMs } of CORPUS) {
            for (const profile of PROFILES) {
                const plan = make(text, durationMs, { profile });
                expect(plan.fallback, `${profile}: ${text}`).toBeNull();
                expect(plan.units[0].kind, `${profile}: ${text}`).toBe("attention");
                expect(plan.units[plan.units.length - 1].kind, `${profile}: ${text}`).toBe("settle");
                for (let i = 1; i < plan.units.length; i += 1) {
                    expect(
                        plan.units[i].kind,
                        `${profile}: ${text} 第 ${i} 个单元与前一单元同为 ${plan.units[i].kind}`,
                    ).not.toBe(plan.units[i - 1].kind);
                }
                expectCovered(plan);
                expectPaths(plan);
                expectOffsetOnly(plan);
            }
        }
    });

    it("长句多单元：长句按档位拆成多个内容单元；短句/极短句预算收敛", () => {
        // 39 字无标点长句：三档内容单元数递增（realistic 少而长、streamer 碎而多）。
        const longText = "今天我们一起去了公园看到了很多花然后坐在树下面聊天一直聊到太阳落山才慢慢走回家";
        const realistic = make(longText, 6000, { profile: "realistic" });
        const anime = make(longText, 6000, { profile: "anime" });
        const streamer = make(longText, 6000, { profile: "streamer" });
        expect(realistic.units.length).toBe(5);
        expect(anime.units.length).toBe(6);
        expect(streamer.units.length).toBe(7);
        expect(realistic.units.length).toBeLessThan(anime.units.length);
        expect(anime.units.length).toBeLessThan(streamer.units.length);
        for (const plan of [realistic, anime, streamer]) {
            expect(plan.kinds).toContain("talk");
            expect(plan.kinds).toContain("breath");
            for (let i = 1; i < plan.units.length; i += 1) {
                expect(plan.units[i].kind).not.toBe(plan.units[i - 1].kind);
            }
            expectCovered(plan);
            expectPaths(plan);
            expectOffsetOnly(plan);
        }

        // 有标点的长句同样串多个单元（不是整段只有一个 speaking 行为）。
        const commaLong = make("第一，第二，第三，第四。", 4000);
        expect(commaLong.units.length).toBeGreaterThanOrEqual(5);
        expect(commaLong.kinds).toContain("breath");

        // 短句：预算只够起势 + 收束时不再硬塞内容单元（anime 300ms）。
        const tiny = make("嗯。", 300);
        expect(tiny.fallback).toBeNull();
        expect(tiny.kinds).toEqual(["attention", "settle"]);
        expectCovered(tiny);
        expectPaths(tiny);

        // 极短但非零：realistic 500ms 放不下语流 → 仍保留起势 + 收束。
        const shortReal = make("你好。", 500, { profile: "realistic" });
        expect(shortReal.fallback).toBeNull();
        expect(shortReal.kinds).toEqual(["attention", "settle"]);
        expectCovered(shortReal);
        expectPaths(shortReal);

        // anime 500ms 能塞下语流 → 三段完整。
        const shortAnime = make("你好。", 500, { profile: "anime" });
        expect(shortAnime.kinds).toEqual(["attention", "talk", "settle"]);
    });
});

// ── history / 随机 / 三档 / 神 ─────────────────────────────────────────────

describe("文本主选、随机微差、history 与三档", () => {
    it("同输入完全确定；seed 只调幅度微差，不改行为/变体/时间结构", () => {
        const a = make("你今天开心吗？", 2400, { seed: 1 });
        const b = make("你今天开心吗？", 2400, { seed: 1 });
        expect(b).toEqual(a);

        const s1 = make("你今天开心吗？", 2400, { seed: 1 });
        const s2 = make("你今天开心吗？", 2400, { seed: 2 });
        expect(s2.kinds).toEqual(s1.kinds);
        expect(s2.units.map((unit) => `${unit.kind}|${unit.variant}|${unit.label}`)).toEqual(
            s1.units.map((unit) => `${unit.kind}|${unit.variant}|${unit.label}`),
        );
        // 时间结构完全一致（随机不抖动节拍）。
        expect(
            s2.units.map((unit) => [unit.startMs, unit.endMs, unit.enterMs, unit.stayMs, unit.exitMs]),
        ).toEqual(s1.units.map((unit) => [unit.startMs, unit.endMs, unit.enterMs, unit.stayMs, unit.exitMs]));
        // 幅度有微差，但每一路都在很小的比例内（不是随机换行为/换幅度档位）。
        const channels = ["HeadLine.y", "CaptureLine.y", "BrowLine.L", "MouthCornerLine.corner"];
        let changed = false;
        for (const channel of channels) {
            const p1 = planPeak(s1, channel);
            const p2 = planPeak(s2, channel);
            if (Math.abs(p1 - p2) > 1e-4) changed = true;
            expect(Math.abs(p1 - p2) / Math.max(p1, p2, 1e-9)).toBeLessThan(0.08);
        }
        expect(changed).toBe(true);

        // 文本主选：不同 seed 仍同一句问话→question；不同神只染色，不换行为/变体。
        const joy = make("你今天开心吗？", 2400, { spiritId: "joy" });
        const anger = make("你今天开心吗？", 2400, { spiritId: "anger" });
        expect(anger.kinds).toEqual(joy.kinds);
        expect(anger.units.map((unit) => `${unit.kind}|${unit.variant}|${unit.label}`)).toEqual(
            joy.units.map((unit) => `${unit.kind}|${unit.variant}|${unit.label}`),
        );
        expect(planPeak(anger, "HeadLine.y")).toBeGreaterThan(planPeak(joy, "HeadLine.y"));
    });

    it("history / 变体轮换：跨段不连续、同行为换变体；数组 history 也接受", () => {
        const p1 = make("哈哈哈！", 1800);
        expect(kindsOf(p1)).toEqual(["attention", "laugh", "settle"]);
        expect(p1.nextHistory.lastKind).toBe("settle");
        expect(p1.nextHistory.variantCounts?.laugh).toBe(1);
        expect(speechHistoryFromPlan(p1)).toEqual(p1.nextHistory);

        const p2 = make("哈哈哈！", 1800, { history: p1.nextHistory });
        // 跨段：新段首 attention ≠ 上段尾 settle。
        expect(p2.units[0].kind).toBe("attention");
        expect(p2.units[0].kind).not.toBe(p1.units[p1.units.length - 1].kind);
        // 同行为换变体（laugh 不再用上段同一款）。
        expect(unitOfKind(p2, "laugh").variant).not.toBe(unitOfKind(p1, "laugh").variant);
        expect(p2.nextHistory.variantCounts?.laugh).toBe(2);
        expect(p2.nextHistory.recentKinds?.slice(-p2.units.length)).toEqual(p2.kinds);
        // 直接传上一份 plan 也等价（内部取 nextHistory）。
        const viaPlan = make("哈哈哈！", 1800, { history: p1 });
        expect(viaPlan).toEqual(p2);

        // history 数组：末行为 attention → 新段首改用“换气接续”，避免同行为连续。
        const arr = make("你好。", 1200, { history: ["question", "attention"] });
        expect(arr.units[0].kind).toBe("breath");
        expect(arr.units[0].label.startsWith("换气接续·")).toBe(true);
        expect(arr.units[1].kind).not.toBe("breath");
        expect(arr.kinds).toEqual(["breath", "talk", "settle"]);
        const arrNext = arr.nextHistory;
        expect(arrNext.lastKind).toBe("settle");
        expect(arrNext.variantCounts?.question).toBe(1);
        expect(arrNext.variantCounts?.attention).toBe(1);
        expect(arrNext.variantCounts?.breath).toBe(1);
        expectCovered(arr);
        expectPaths(arr);

        // history 末 attention + 文本首行为 breath：换气接续后内容 breath 降级为 talk。
        const conflict = make("今天天气很好，我们出去玩吧！", 3200, { history: { lastKind: "attention" } });
        expect(conflict.units[0].kind).toBe("breath");
        expect(conflict.units[0].label.startsWith("换气接续·")).toBe(true);
        expect(conflict.kinds).toEqual(["breath", "talk", "exclaim", "settle"]);
        for (let i = 1; i < conflict.units.length; i += 1) {
            expect(conflict.units[i].kind).not.toBe(conflict.units[i - 1].kind);
        }

        // 空 history / null 行为等价。
        expect(make("你好。", 1200, { history: null }).kinds).toEqual(make("你好。", 1200).kinds);
        expect(make("你好。", 1200, { history: { lastKind: "settle" } }).kinds).toEqual(
            make("你好。", 1200).kinds,
        );
    });

    it("三档质量：realistic 收敛 / anime 清晰节拍 / streamer 更表演（幅大、hold 长、单元碎）", () => {
        expect(Object.keys(SPEECH_PROFILES).sort()).toEqual([...PROFILES].sort());
        expect(SPEECH_PROFILES.realistic.label).toBe("拟真");
        expect(SPEECH_PROFILES.anime.label).toBe("动漫");
        expect(SPEECH_PROFILES.streamer.label).toBe("主播");

        const plans = {
            realistic: make("你今天开心吗？", 2400, { profile: "realistic", seed: 7 }),
            anime: make("你今天开心吗？", 2400, { profile: "anime", seed: 7 }),
            streamer: make("你今天开心吗？", 2400, { profile: "streamer", seed: 7 }),
        };
        for (const profile of PROFILES) {
            expect(plans[profile].profile).toBe(profile);
            expect(plans[profile].profileLabel).toBe(SPEECH_PROFILES[profile].label);
            expect(plans[profile].kinds).toEqual(["attention", "question", "settle"]);
            expectCovered(plans[profile]);
            expectPaths(plans[profile]);
        }
        // 行为/变体由文本决定，三档一致；质感由幅度/节拍体现。
        expect(plans.streamer.units.map((unit) => `${unit.kind}|${unit.variant}`)).toEqual(
            plans.anime.units.map((unit) => `${unit.kind}|${unit.variant}`),
        );

        // 幅度：同一通道峰值 realistic < anime < streamer（头/捕线/眉/嘴角分别来自不同组增益）。
        for (const channel of ["HeadLine.y", "CaptureLine.y", "BrowLine.L", "MouthCornerLine.corner"]) {
            const r = planPeak(plans.realistic, channel);
            const a = planPeak(plans.anime, channel);
            const s = planPeak(plans.streamer, channel);
            expect(r, `${channel} realistic < anime`).toBeLessThan(a);
            expect(a, `${channel} anime < streamer`).toBeLessThan(s);
        }

        // 节拍：问句单元 enter 占比 realistic > anime > streamer；stay（hold）占比 realistic < anime < streamer。
        const q = {
            realistic: plans.realistic.units[1],
            anime: plans.anime.units[1],
            streamer: plans.streamer.units[1],
        };
        for (const profile of PROFILES) expect(q[profile].kind).toBe("question");
        const enterShare = (unit: SpeechPlanUnit): number => unit.enterMs / unit.durationMs;
        const stayShare = (unit: SpeechPlanUnit): number => unit.stayMs / unit.durationMs;
        expect(enterShare(q.realistic)).toBeGreaterThan(enterShare(q.anime));
        expect(enterShare(q.anime)).toBeGreaterThan(enterShare(q.streamer));
        expect(stayShare(q.realistic)).toBeLessThan(stayShare(q.anime));
        expect(stayShare(q.anime)).toBeLessThan(stayShare(q.streamer));

        // 笑：streamer 表情点缀更明显，realistic 收敛。
        const laughs = {
            realistic: unitOfKind(make("哈哈哈，太好笑了！", 2600, { profile: "realistic", seed: 7 }), "laugh"),
            anime: unitOfKind(make("哈哈哈，太好笑了！", 2600, { profile: "anime", seed: 7 }), "laugh"),
            streamer: unitOfKind(make("哈哈哈，太好笑了！", 2600, { profile: "streamer", seed: 7 }), "laugh"),
        };
        expect(peakOf(laughs.realistic, "MouthCornerLine.corner")).toBeLessThan(
            peakOf(laughs.anime, "MouthCornerLine.corner"),
        );
        expect(peakOf(laughs.anime, "MouthCornerLine.corner")).toBeLessThan(
            peakOf(laughs.streamer, "MouthCornerLine.corner"),
        );
        expect(laughs.realistic.accent).not.toBeNull();
        expect(laughs.streamer.accent?.strength ?? 0).toBeGreaterThan(laughs.realistic.accent?.strength ?? 0);
    });

    it("spiritId 只染色、不选神/不新增神；13 神齐备，未知神原样保留", () => {
        expect(Object.keys(SPEECH_SPIRIT_TINTS).sort()).toEqual([...EXPECTED_SPIRITS].sort());
        expect(Object.keys(SPEECH_SPIRIT_TINTS)).toHaveLength(13);
        for (const spiritId of EXPECTED_SPIRITS) {
            const plan = make("你今天开心吗？", 2400, { spiritId });
            expect(plan.fallback).toBeNull();
            expect(plan.spiritId).toBe(spiritId);
            expect(kindsOf(plan)).toEqual(["attention", "question", "settle"]);
            expectCovered(plan);
            expectPaths(plan);
        }
        // 神染色只调幅度：anger > joy > calm；不改变行为/变体。
        const anger = make("你今天开心吗？", 2400, { spiritId: "anger" });
        const joy = make("你今天开心吗？", 2400, { spiritId: "joy" });
        const calm = make("你今天开心吗？", 2400, { spiritId: "calm" });
        expect(planPeak(anger, "HeadLine.y")).toBeGreaterThan(planPeak(joy, "HeadLine.y"));
        expect(planPeak(joy, "HeadLine.y")).toBeGreaterThan(planPeak(calm, "HeadLine.y"));
        expect(anger.units.map((unit) => unit.variant)).toEqual(joy.units.map((unit) => unit.variant));

        // 未知神 → 中性染色、照样输出，不自动改选别的神。
        const unknown = make("你好。", 1200, { spiritId: "my-new-spirit" });
        expect(unknown.spiritId).toBe("my-new-spirit");
        expect(unknown.fallback).toBeNull();
        expect(kindsOf(unknown)).toEqual(["attention", "talk", "settle"]);
        expect(unknown.accents.length).toBeGreaterThan(0);
        // null/缺省 → neutral，不抛错。
        const neutral = make("你好。", 1200, { spiritId: null });
        expect(neutral.spiritId).toBe("neutral");
        expect(neutral.kinds).toEqual(["attention", "talk", "settle"]);
    });

    it("segmentIndex/segmentCount：首段起势、中段接续、末段收束、非末段交接更轻", () => {
        const segs = [0, 1, 2].map((segmentIndex) =>
            make("今天天气很好，我们出去玩吧！", 3200, {
                profile: "anime",
                segmentIndex,
                segmentCount: 3,
            }),
        );
        for (const plan of segs) {
            expect(plan.kinds).toEqual(["attention", "breath", "exclaim", "settle"]);
            expect(plan.cue.segmentCount).toBe(3);
            expectCovered(plan);
            expectPaths(plan);
        }
        expect(segs[0].units[0].label.startsWith("起势·")).toBe(true);
        expect(segs[1].units[0].label.startsWith("接续起势·")).toBe(true);
        expect(segs[2].units[0].label.startsWith("接续起势·")).toBe(true);
        expect(segs[0].units[3].label.startsWith("交接收束·")).toBe(true);
        expect(segs[1].units[3].label.startsWith("交接收束·")).toBe(true);
        expect(segs[2].units[3].label.startsWith("收束·")).toBe(true);

        // 接续起势更轻；末段收束比交接更实。
        expect(segs[0].units[0].intensity).toBeGreaterThan(segs[1].units[0].intensity);
        expect(segs[2].units[3].intensity).toBeGreaterThan(segs[1].units[3].intensity);

        // 单段（或未提供 segmentIndex/segmentCount）→ 完整起势 + 完整收束。
        const single = make("你好。", 1200);
        expect(single.units[0].label.startsWith("起势·")).toBe(true);
        expect(single.units[single.units.length - 1].label.startsWith("收束·")).toBe(true);
    });
});

// ── 时间覆盖 / 采样 / 兜底 / 表情 ─────────────────────────────────────────

describe("时间覆盖、采样与中断查询", () => {
    it("speechUnitAt 按当前语音位置取单元；边界归后一单元，尾帧不丢", () => {
        const plan = make("今天天气很好，我们出去玩吧！", 3200, { seed: 5 });
        expect(plan.units.length).toBe(4);

        expect(speechUnitAt(plan, 0)).toBe(plan.units[0]);
        expect(speechUnitAt(plan, -50)).toBe(plan.units[0]);
        expect(speechUnitAt(plan, Number.NaN)).toBeNull();
        expect(speechUnitAt(plan, Number.POSITIVE_INFINITY)).toBeNull();
        expect(speechUnitAt(plan, plan.durationMs)).toBe(plan.units[plan.units.length - 1]);
        expect(speechUnitAt(plan, plan.durationMs + 500)).toBe(plan.units[plan.units.length - 1]);

        for (let i = 1; i < plan.units.length; i += 1) {
            const unit = plan.units[i];
            // 边界时刻归后一个单元；边界前一瞬归前一个。
            expect(speechUnitAt(plan, unit.startMs)).toBe(unit);
            expect(speechUnitAt(plan, unit.startMs - 0.001)).toBe(plan.units[i - 1]);
        }

        // 任意时刻都能取到一个覆盖它的单元（动画打断后可按当前语音位置恢复）。
        for (let t = 0; t <= plan.durationMs; t += 37) {
            const unit = speechUnitAt(plan, t);
            expect(unit).not.toBeNull();
            const found = unit as SpeechPlanUnit;
            if (t < plan.durationMs) {
                expect(found.startMs).toBeLessThanOrEqual(t);
                expect(found.endMs).toBeGreaterThan(t);
            }
        }
    });

    it("speechPlanAt / speechUnitOffsets：三态阶段、局部时间、offset 与越界夹紧", () => {
        const plan = make("你今天开心吗？", 2400, { seed: 42 });
        const q = unitOfKind(plan, "question");

        expect(speechPhaseAt(q, 0)).toEqual({ phase: "enter", progress: 0 });
        expect(speechPhaseAt(q, q.enterMs)).toEqual({ phase: "stay", progress: 0 });
        expect(speechPhaseAt(q, q.enterMs + q.stayMs)).toEqual({ phase: "exit", progress: 0 });
        expect(speechPhaseAt(q, q.durationMs)).toEqual({ phase: "exit", progress: 1 });
        expect(speechPhaseAt(q, -100)).toEqual({ phase: "enter", progress: 0 });
        expect(speechPhaseAt(q, Number.NaN)).toBeNull();

        const mid = q.enterMs + q.stayMs * 0.5;
        for (const t of [
            q.startMs,
            q.startMs + mid,
            q.startMs + q.enterMs,
            q.startMs + q.enterMs + q.stayMs,
            q.endMs - 0.01,
        ]) {
            const sample = speechPlanAt(plan, t);
            expect(sample).not.toBeNull();
            const s = sample as NonNullable<ReturnType<typeof speechPlanAt>>;
            expect(s.unit.kind).toBe("question");
            expect(s.atMs).toBeCloseTo(t, 6);
            expect(s.localMs).toBeCloseTo(t - q.startMs, 6);
            expect(s.offsets).toEqual(speechUnitOffsets(q, s.localMs));
            expect(speechPlanOffsets(plan, t)).toEqual(s.offsets);
        }
        // 整段尾帧归收束单元，且偏移已回 0。
        const tailSample = speechPlanAt(plan, plan.durationMs);
        expect(tailSample?.unit.kind).toBe("settle");
        expect(tailSample?.localMs).toBeCloseTo(plan.units[plan.units.length - 1].durationMs, 6);
        for (const value of Object.values(tailSample?.offsets ?? {})) expect(value).toBe(0);
        // 起点：全 0；进入末有值；stay 中段有值；退出末回 0。
        const atStart = speechUnitOffsets(q, 0);
        for (const value of Object.values(atStart)) expect(value).toBe(0);
        expect(maxAbs(speechUnitOffsets(q, q.enterMs))).toBeGreaterThan(0.02);
        expect(maxAbs(speechUnitOffsets(q, mid))).toBeGreaterThan(0.02);
        const atEnd = speechUnitOffsets(q, q.durationMs);
        for (const value of Object.values(atEnd)) expect(value).toBe(0);
        // 越界夹紧：负 → 起点；超长 → 终点（全 0）。
        expect(speechUnitOffsets(q, -10)).toEqual(atStart);
        expect(speechUnitOffsets(q, q.durationMs + 10)).toEqual(atEnd);

        // speechPlanAt 越界：负 → 首单元；超尾 → 末单元且偏移为 0。
        expect(speechPlanAt(plan, -10)?.unit).toBe(plan.units[0]);
        expect(speechPlanAt(plan, plan.durationMs + 10)?.unit).toBe(plan.units[plan.units.length - 1]);
        expect(maxAbs(speechPlanAt(plan, plan.durationMs + 10)?.offsets ?? {})).toBe(0);
        expect(speechPlanAt(plan, Number.NaN)).toBeNull();
    });

    it("音频能量只调幅度：amplitude 线性缩放 offset，不改行为/时间；clamp ±1", () => {
        const plan = make("你今天开心吗？", 2400, { seed: 42 });
        const q = unitOfKind(plan, "question");
        const at = q.startMs + q.enterMs + q.stayMs * 0.5;

        const base = speechPlanAt(plan, at, 1);
        expect(base).not.toBeNull();
        const b = base as NonNullable<ReturnType<typeof speechPlanAt>>;
        expect(maxAbs(b.offsets)).toBeGreaterThan(0.02);

        const half = speechPlanAt(plan, at, 0.5) as NonNullable<ReturnType<typeof speechPlanAt>>;
        expect(half.unit).toBe(b.unit);
        expect(half.localMs).toBe(b.localMs);
        expect(half.phase).toBe(b.phase);
        for (const [channel, value] of Object.entries(b.offsets)) {
            expect(half.offsets[channel]).toBeCloseTo(value * 0.5, 8);
        }

        const zero = speechPlanAt(plan, at, 0) as NonNullable<ReturnType<typeof speechPlanAt>>;
        for (const value of Object.values(zero.offsets)) expect(value).toBe(0);
        const negative = speechPlanAt(plan, at, -1) as NonNullable<ReturnType<typeof speechPlanAt>>;
        for (const value of Object.values(negative.offsets)) expect(value).toBe(0);
        const nan = speechPlanAt(plan, at, Number.NaN) as NonNullable<ReturnType<typeof speechPlanAt>>;
        for (const value of Object.values(nan.offsets)) expect(value).toBe(0);

        // 放大到 2 倍：只影响幅度，且仍夹在 ±1。
        const loud = speechPlanAt(plan, at, 2) as NonNullable<ReturnType<typeof speechPlanAt>>;
        expect(loud.unit).toBe(b.unit);
        for (const [channel, value] of Object.entries(b.offsets)) {
            expect(loud.offsets[channel]).toBeCloseTo(Math.max(-1, Math.min(1, value * 2)), 8);
            expect(Math.abs(loud.offsets[channel])).toBeLessThanOrEqual(1);
        }
        // 单元结构本身不受 amplitude 影响（同一 plan 对象，无能量字段/无重排）。
        expect(half.unit).toBe(b.unit);
        expect(Object.keys(plan)).not.toContain("energy");
        expect(Object.keys(b.unit)).not.toContain("energy");
    });
});

describe("兜底：空文本 / 纯标点 / 预览 / 过短 / 非法时长", () => {
    function expectFallback(
        plan: SpeechPlan,
        reason: "preview" | "empty" | "punctuation" | "duration",
        durationMs: number,
    ): SpeechPlanUnit {
        expect(plan.fallback).toEqual({ reason, conservative: true });
        expect(plan.kinds).toEqual(["talk"]);
        expect(plan.units).toHaveLength(1);
        expect(plan.durationMs).toBe(durationMs);
        expect(plan.units[0].kind).toBe("talk");
        expect(plan.units[0].fallback).toBe(true);
        expect(plan.units[0].accent).toBeNull();
        expect(plan.units[0].variant).toBe("fallback");
        expect(plan.units[0].text).toBe("");
        expect(plan.units[0].startMs).toBe(0);
        expect(plan.units[0].endMs).toBeCloseTo(durationMs, 6);
        expect(plan.accents).toEqual([]);
        // 保守：无表情通道、无嘴型；只有姿态/视线/呼吸轻摆。
        for (const channel of plan.units[0].channels) {
            expect(EXPRESSION_CHANNELS.has(channel)).toBe(false);
            expect(channel.startsWith("MouthLine")).toBe(false);
        }
        expect(plan.units[0].channels).toEqual(
            expect.arrayContaining(["HeadLine.x", "HeadLine.y", "CaptureLine.y", "BreathLine.y"]),
        );
        expectCovered(plan);
        expectPaths(plan);
        expectOffsetOnly(plan);
        return plan.units[0];
    }

    it("空文本 / 空白 / 仅动作标记 → empty 保守兜底", () => {
        const empty = make("", 1200);
        const unit = expectFallback(empty, "empty", 1200);
        expect(unit.label).toBe("保守兜底·微幅");
        expect(empty.fallback?.reason).toBe("empty");
        expect(planPeak(empty, "HeadLine.y")).toBeLessThan(0.06);
        expect(maxAbs(speechUnitOffsets(unit, unit.enterMs + unit.stayMs * 0.5))).toBeGreaterThan(0.005);

        expectFallback(make("   \n  ", 1200), "empty", 1200);
        expectFallback(make("<<act:wave>>", 1200), "empty", 1200);

        // 有动作标记但仍有正文：正常判定（动作标记不参与文本行为）。
        const withAction = make("<<act:wave>>你好。", 1200);
        expect(withAction.fallback).toBeNull();
        expect(withAction.kinds).toEqual(["attention", "talk", "settle"]);

        // 空文本 history 也推进（下一段可接着用）。
        expect(empty.nextHistory.lastKind).toBe("talk");
    });

    it("纯标点 / 表情符号 → punctuation 兜底；不再硬造问/叹行为", () => {
        expectFallback(make("……！！！", 1200), "punctuation", 1200);
        expectFallback(make("……", 1200), "punctuation", 1200);
        expectFallback(make("!!!???", 1200), "punctuation", 1200);
        expectFallback(make("😀😀", 1200), "punctuation", 1200);
    });

    it("预览忽略文本 → preview 兜底；文本不触发 laugh/question", () => {
        const plan = make("哈哈哈，真的吗？！", 1200, { preview: true });
        const unit = expectFallback(plan, "preview", 1200);
        expect(unit.label).toBe("预览兜底·微幅");
        expect(plan.accents).toEqual([]);
        expect(plan.kinds).not.toContain("laugh");
        expect(plan.kinds).not.toContain("question");
        expect(plan.kinds).not.toContain("exclaim");

        const preview = previewSpeechPlan(1500, { profile: "anime", spiritId: "joy" });
        expect(preview.fallback).toEqual({ reason: "preview", conservative: true });
        expect(preview.units).toHaveLength(1);
        expect(preview.durationMs).toBe(1500);
        expectCovered(preview);
        // previewSpeechPlan 对非法时长也回退到保守时长。
        const bad = previewSpeechPlan(Number.NaN, { profile: "anime", spiritId: "joy" });
        expect(bad.durationMs).toBe(SPEECH_PLAN_FALLBACK_MS);
        expect(bad.fallback?.reason).toBe("preview");
    });

    it("过短/非法时长 → duration 兜底（仍覆盖整段；非法时长给 480ms）", () => {
        // 正时长过短：保留真实时长，单单元覆盖。
        const short = make("你好。", 120);
        expectFallback(short, "duration", 120);
        expect(short.requestedDurationMs).toBe(120);
        expect(short.units[0].enterMs + short.units[0].stayMs + short.units[0].exitMs).toBeCloseTo(120, 4);

        // 0 / NaN / 负数 → 480ms 保守时长，requestedDurationMs 保留原始值（非法为 0）。
        for (const bad of [0, Number.NaN, Number.POSITIVE_INFINITY, -100]) {
            const plan = make("你好。", bad);
            expectFallback(plan, "duration", SPEECH_PLAN_FALLBACK_MS);
            expect(plan.requestedDurationMs).toBe(Number.isFinite(bad) ? bad : 0);
            expect(plan.cue.durationMs).toBe(Number.isFinite(bad) ? bad : 0);
        }
        // 与时长无关的随机只微差：不同 seed 的兜底结构/时间完全一致。
        const a = make("", 1200, { seed: 1 });
        const b = make("", 1200, { seed: 2 });
        expect(b.units.map((unit) => [unit.startMs, unit.endMs, unit.enterMs, unit.stayMs, unit.exitMs])).toEqual(
            a.units.map((unit) => [unit.startMs, unit.endMs, unit.enterMs, unit.stayMs, unit.exitMs]),
        );
        // 兜底幅度只调 amplitude。
        const unit = a.units[0];
        const mid = unit.enterMs + unit.stayMs * 0.5;
        const base = speechUnitOffsets(unit, mid, 1);
        const half = speechUnitOffsets(unit, mid, 0.5);
        for (const [channel, value] of Object.entries(base)) {
            expect(half[channel]).toBeCloseTo(value * 0.5, 8);
        }
    });
});

// ── 表情 / offset 契约 / 规则表 ─────────────────────────────────────────────

describe("表情点缀只做 offset，不独占/不清空表情层", () => {
    it("笑/疑惑/感叹/收束都同时驱动姿态与表情 offset；无任何表情层所有权写入", () => {
        const plans = [
            make("你今天开心吗？", 2400), // curious
            make("哈哈哈，太好笑了！", 2600), // laugh + emphasis
            make("太好了！", 1800), // emphasis
            make("让我想想……算了。", 3000), // think
            make("你好。", 1200), // attend + soft
        ];
        for (const plan of plans) {
            expectOffsetOnly(plan);
            for (const unit of plan.units) {
                // 每个单元都同时有姿态/头/捕线 offset 与（非兜底单元的）表情细小 offset：
                // 表情只是点缀，不是单独的表情层动作。
                expect(unit.channels).toContain("HeadLine.y");
                expect(unit.channels).toContain("CaptureLine.y");
                expect(unit.channels).toContain("BreathLine.y");
                const expressionInPath = unit.channels.filter((channel) => EXPRESSION_CHANNELS.has(channel));
                if (!unit.fallback) {
                    expect(expressionInPath.length).toBeGreaterThan(0);
                    for (const channel of expressionInPath) {
                        // 每条表情 offset 都必须首尾归 0（叠加到表情层后回到基线，不会“清空/锁死”表情）。
                        expect(unit.path[channel][0].value).toBe(0);
                        expect(unit.path[channel][unit.path[channel].length - 1].value).toBe(0);
                    }
                }
            }
            // 没有 clear/set/asset 之类所有权接口或字段。
            const keys = Object.keys(plan);
            expect(keys).not.toContain("expression");
            expect(keys).not.toContain("expressionAsset");
            expect(keys).not.toContain("showExpression");
            expect(keys).not.toContain("clearExpression");
            expect(JSON.stringify(plan)).not.toMatch(
                /clearExpression|showExpression|expressionAsset|"MouthLine(?:\.|")/,
            );
        }

        // 笑袋：闭眼笑 + 嘴角在 offset 中；但头身/捕线/呼吸同时有回应（不是独占）。
        const laugh = unitOfKind(make("哈哈哈！", 1800), "laugh");
        expect(laugh.accent?.mood).toBe("laugh");
        expect(laugh.accent?.channels).toEqual(
            expect.arrayContaining(["LeftEyeLine.y", "RightEyeLine.y", "MouthCornerLine.corner"]),
        );
        expect(laugh.channels).toEqual(
            expect.arrayContaining([
                "HeadLine.x",
                "HeadLine.y",
                "BodyLine.x",
                "CaptureLine.y",
                "BreathLine.y",
                "LeftEyeLine.y",
                "RightEyeLine.y",
                "MouthCornerLine.corner",
            ]),
        );
        // 取样时表情与姿态一起返回，调用方直接加到各自层即可。
        const sample = speechUnitOffsets(laugh, laugh.enterMs + laugh.stayMs * 0.3);
        expect(sample["MouthCornerLine.corner"]).toBeGreaterThan(0.1);
        expect(sample["LeftEyeLine.y"]).toBeLessThan(-0.1);
        expect(sample["HeadLine.y"]).toBeGreaterThan(0.01);
        expect(sample["BreathLine.y"]).toBeGreaterThan(0);

        // 问句的“疑惑眉”只是 offset；头/捕线/视线同时在场，不单独占表情层。
        const q = unitOfKind(make("你今天开心吗？", 2400), "question");
        expect(q.accent?.mood).toBe("curious");
        expect(q.accent?.channels).toEqual(
            expect.arrayContaining(["BrowLine.L", "BrowLine.R", "LeftEyeLine.y", "RightEyeLine.y"]),
        );
        expect(peakOf(q, "EyeLine.x")).toBeGreaterThan(0.02);
        expect(peakOf(q, "HeadLine.y")).toBeGreaterThan(0.02);
        expect(peakOf(q, "CaptureLine.y")).toBeGreaterThan(0.03);
    });

    it("兜底无表情点缀；accent 强度随档位收敛/增强；所有值在归一化范围内", () => {
        const fb = make("", 1200);
        expect(fb.units[0].accent).toBeNull();
        expect(fb.accents).toEqual([]);

        const strengths = PROFILES.map((profile) => {
            const plan = make("哈哈哈，太好笑了！", 2600, { profile, seed: 3 });
            expectOffsetOnly(plan);
            const laugh = unitOfKind(plan, "laugh");
            expect(laugh.accent?.mood).toBe("laugh");
            return laugh.accent?.strength ?? 0;
        });
        expect(strengths[0]).toBeLessThanOrEqual(strengths[1]);
        expect(strengths[1]).toBeLessThanOrEqual(strengths[2]);

        for (const profile of PROFILES) {
            const plan = make("哈哈哈，太好了！", 2600, { profile, seed: 3 });
            for (const unit of plan.units) {
                for (const channel of unit.channels) {
                    for (const key of unit.path[channel]) {
                        expect(Math.abs(key.value)).toBeLessThanOrEqual(0.65 + 1e-9);
                    }
                }
                const offsets = speechUnitOffsets(unit, unit.enterMs + unit.stayMs * 0.5, 1);
                for (const value of Object.values(offsets)) {
                    expect(Math.abs(value)).toBeLessThanOrEqual(1);
                    expect(Number.isFinite(value)).toBe(true);
                }
            }
        }
    });
});

describe("规则表与导出 API", () => {
    it("SPEECH_KINDS / SPEECH_BEHAVIORS / SPEECH_TEXT_RULES 完整且与行为映射一致", () => {
        expect([...SPEECH_KINDS].sort()).toEqual(
            ["attention", "talk", "question", "exclaim", "emphasis", "laugh", "pause", "breath", "settle"].sort(),
        );
        expect(Object.keys(SPEECH_BEHAVIORS).sort()).toEqual([...SPEECH_KINDS].sort());
        for (const kind of SPEECH_KINDS) {
            const behavior = SPEECH_BEHAVIORS[kind];
            expect(behavior.label.length).toBeGreaterThan(0);
            expect(behavior.summary.length).toBeGreaterThan(0);
            expect(behavior.variants).toHaveLength(3);
            const ids = behavior.variants.map((variant) => variant.id);
            expect(new Set(ids).size).toBe(3);
            for (const variant of behavior.variants) {
                expect(variant.label.length).toBeGreaterThan(0);
            }
        }
        expect(new Set(SPEECH_CHANNELS).size).toBe(SPEECH_CHANNELS.length);
        expect(SPEECH_CHANNELS.some((channel) => channel.startsWith("MouthLine"))).toBe(false);
        for (const channel of SPEECH_EXPRESSION_CHANNELS) {
            expect(SPEECH_CHANNELS).toContain(channel);
        }

        const rules = new Map(SPEECH_TEXT_RULES.map((rule) => [rule.id, rule]));
        expect(rules.get("laugh.marker")?.behavior).toBe("laugh");
        expect(rules.get("pause.ellipsis")?.behavior).toBe("pause");
        expect(rules.get("exclaim.mark")?.behavior).toBe("exclaim");
        expect(rules.get("question.mark")?.behavior).toBe("question");
        expect(rules.get("question.tone")?.behavior).toBe("question");
        expect(rules.get("emphasis.repeat")?.behavior).toBe("emphasis");
        expect(rules.get("emphasis.words")?.behavior).toBe("emphasis");
        expect(rules.get("breath.comma")?.behavior).toBe("breath");
        expect(rules.get("structure.start")?.behavior).toBe("attention");
        expect(rules.get("structure.end")?.behavior).toBe("settle");
        expect(rules.get("fallback.conservative")?.behavior).toBe("talk");
        // 规则表里每个行为 kind 都有据可查；笑标记是首条（laugh 最先）。
        expect(SPEECH_TEXT_RULES[0].id).toBe("laugh.marker");
        expect(new Set(SPEECH_TEXT_RULES.map((rule) => rule.id)).size).toBe(SPEECH_TEXT_RULES.length);
        for (const rule of SPEECH_TEXT_RULES) {
            expect(rule.effect.length).toBeGreaterThan(0);
            if (rule.behavior !== null) expect(SPEECH_KINDS).toContain(rule.behavior);
        }
    });

    it("导出 API 可用：build/preview/unitAt/phaseAt/unitOffsets/planAt/planOffsets/history", () => {
        expect(typeof buildSpeechPlan).toBe("function");
        expect(typeof previewSpeechPlan).toBe("function");
        expect(typeof speechUnitAt).toBe("function");
        expect(typeof speechPhaseAt).toBe("function");
        expect(typeof speechUnitOffsets).toBe("function");
        expect(typeof speechPlanAt).toBe("function");
        expect(typeof speechPlanOffsets).toBe("function");
        expect(typeof speechHistoryFromPlan).toBe("function");

        const plan = make("你今天开心吗？", 2400);
        expect(plan.version).toBe(1);
        expect(plan.cue).toMatchObject({ id: "test-cue", text: "你今天开心吗？", durationMs: 2400 });
        expect(plan.requestedDurationMs).toBe(2400);
        expect(plan.durationMs).toBe(2400);
        expect(plan.seed).toBeGreaterThanOrEqual(0);
        expect(plan.units[0].id).toBe("u0-attention");
        expect(plan.units[1].id).toBe("u1-question");
        const history: SpeechHistory = speechHistoryFromPlan(plan);
        expect(history.lastKind).toBe("settle");
        expect(history.recentKinds).toEqual(plan.kinds);
        expect(history.variantCounts?.question).toBe(1);
    });
});

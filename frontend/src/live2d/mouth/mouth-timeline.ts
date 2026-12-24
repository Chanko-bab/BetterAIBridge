// #舞台 · #口型
/**
 * 文本近似口型时间轴（纯函数，不碰 DOM / 时间源 / analyser）。
 *
 * 本轮 TTS 返回只有音频与 mime，没有原生 viseme / 音素 / 字级时间戳；这里用「段文本 +
 * 真实音频时长」确定性地生成逐字/逐音节的开口包络与标点/段末停顿：
 *  - 波形只提供响度（target），文本只提供开合时序（gate）与形状系数（shape）；
 *  - 不伪造音量，按权重把整段真实时长铺满，不取整、不量化到帧；
 *  - 未来后端若给出原生 viseme/对齐，可在本模块内新增 builder 并优先分派，调用方无需重设计。
 */

export interface MouthCue {
    /** 每次 playVoiceBase64 唯一：`voice-${playbackId}` */
    id: string;
    /** 该段朗读文本（已由 conversation 提供） */
    text: string;
    /** 来自 audio.duration*1000；非法时为 0，触发回退 */
    durationMs: number;
    segmentIndex?: number;
    segmentCount?: number;
}

export type MouthTokenKind = "open" | "pause" | "tail";
export type PauseKind = "space" | "soft" | "clause" | "hard" | "ellipsis";

export interface MouthToken {
    kind: MouthTokenKind;
    startMs: number;
    endMs: number;
    /** 归一化前权重 */
    weight: number;
    /** open 的最大开合形状系数 0..1；pause/tail 为 0 */
    shape: number;
    /** 仅 pause（tail 不填） */
    pause?: PauseKind;
    /** 该 open token 对应的字符区间（Array.from(cleanedText) 下标，左闭右开）；pause/tail 不填。 */
    charStart?: number;
    charEnd?: number;
}

export interface MouthTimeline {
    durationMs: number;
    tokens: readonly MouthToken[];
}

export type MouthPhase = "open" | "pause" | "tail" | "closed";
export interface MouthSample {
    phase: MouthPhase;
    gate: number;
}

export const MOUTH_TIMELINE_RULES = {
    minDurationMs: 80,
    attackRatio: 0.22,
    releaseRatio: 0.68,
    tailWeight: 0.45,
    spaceWeight: 0.28,
    softPauseWeight: 0.45,
    clausePauseWeight: 0.55,
    hardPauseWeight: 0.85,
    ellipsisPauseWeight: 0.95,
    cjkWeight: 1.0,
    cjkShape: 1.0,
    digitWeight: 1.0,
    digitShape: 0.8,
    otherLetterWeight: 1.0,
    otherLetterShape: 0.9,
    consonantOnlyWeight: 0.9,
    consonantOnlyShape: 0.6,
    syllableExtraWeight: 0.15,
    maxExtraVowels: 2,
} as const;

const R = MOUTH_TIMELINE_RULES;

/** 拉丁元音表（NFD 去重音后的基础字母）：权重与 shape 分别取元音组内最大值。 */
const VOWEL_TABLE: Record<string, { weight: number; shape: number }> = {
    a: { weight: 1.0, shape: 1.0 },
    o: { weight: 0.9, shape: 0.95 },
    e: { weight: 0.78, shape: 0.86 },
    u: { weight: 0.68, shape: 0.78 },
    i: { weight: 0.58, shape: 0.7 },
    y: { weight: 0.6, shape: 0.72 },
};

// 与 Go reply_actions.go 的 replyActionToken 完全同形：删成空串，不额外插空格。
const ACTION_TOKEN_RE = /<<act:[a-z][a-z0-9_]{1,23}>>/g;

const RE_COMBINING = /^\p{M}$/u;
const RE_CJK = /^(?:\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul})$/u;
const RE_LATIN = /^\p{Script=Latin}$/u;
const RE_LETTER = /^\p{L}$/u;
const RE_SPACE = /^\s$/u;
const RE_VOWEL = /[aeiouy]/;
const RE_MARKS_GLOBAL = /\p{M}+/gu;

type RawToken = Pick<MouthToken, "kind" | "weight" | "shape" | "pause" | "charStart" | "charEnd">;
type PendingPause = { pause: PauseKind; weight: number };

const isAsciiDigit = (ch: string): boolean => ch.length === 1 && ch >= "0" && ch <= "9";

function smoothstep(x: number): number {
    const t = x < 0 ? 0 : x > 1 ? 1 : x;
    return t * t * (3 - 2 * t);
}

/**
 * 把段文本 + 真实音频时长确定性映射为口型时间轴。
 * 无有效可发声 token、文本仅动作标记/纯标点/空白、或时长非有限且 < 80ms 时返回 null（调用方回退纯波形）。
 */
export function buildMouthTimeline(text: string, durationMs: number): MouthTimeline | null {
    if (typeof text !== "string") return null;
    if (!Number.isFinite(durationMs) || durationMs < R.minDurationMs) return null;

    const cleaned = text.replace(ACTION_TOKEN_RE, "");
    const chars = Array.from(cleaned);
    const raw: RawToken[] = [];
    let pending: PendingPause | null = null;
    let hasOpen = false;

    const addPause = (pause: PauseKind, weight: number): void => {
        // 连续停顿合并取最大权重，不累加；相等时保留先到者（同类权重相等）。
        if (!pending || weight > pending.weight) pending = { pause, weight };
    };

    const emitPendingPause = (): void => {
        if (!pending) return;
        raw.push({ kind: "pause", weight: pending.weight, shape: 0, pause: pending.pause });
        pending = null;
    };

    const addOpen = (weight: number, shape: number, charStart?: number, charEnd?: number): void => {
        if (hasOpen) emitPendingPause();
        else pending = null; // 前导标点/空白不占时间，丢弃
        raw.push({
            kind: "open", weight, shape,
            ...(charStart !== undefined ? {charStart} : {}),
            ...(charEnd !== undefined ? {charEnd} : {}),
        });
        hasOpen = true;
    };

    const emitLatinWord = (word: string, charStart: number, charEnd: number): void => {
        const normalized = word.normalize("NFD").toLowerCase().replace(RE_MARKS_GLOBAL, "");
        let found = false;
        let at = 0;
        while (at < normalized.length) {
            if (!RE_VOWEL.test(normalized[at])) {
                at += 1;
                continue;
            }
            let end = at;
            let maxWeight = 0;
            let maxShape = 0;
            while (end < normalized.length && RE_VOWEL.test(normalized[end])) {
                const vowel = VOWEL_TABLE[normalized[end]];
                if (vowel) {
                    if (vowel.weight > maxWeight) maxWeight = vowel.weight;
                    if (vowel.shape > maxShape) maxShape = vowel.shape;
                }
                end += 1;
            }
            const count = end - at;
            const weight = maxWeight + R.syllableExtraWeight * Math.min(R.maxExtraVowels, count - 1);
            addOpen(weight, maxShape, charStart, charEnd);
            found = true;
            at = end;
        }
        if (!found) addOpen(R.consonantOnlyWeight, R.consonantOnlyShape, charStart, charEnd);
    };

    let i = 0;
    while (i < chars.length) {
        const ch = chars[i];

        // 组合用记号：跳过（拉丁词内部在词扫描里一并吞掉，便于 NFD 归并）。
        if (RE_COMBINING.test(ch)) {
            i += 1;
            continue;
        }

        // 数字：ASCII 每位一个 open。
        if (isAsciiDigit(ch)) {
            addOpen(R.digitWeight, R.digitShape, i, i + 1);
            i += 1;
            continue;
        }

        // 拉丁词：连续 Latin 字母，允许词内撇号（不产生 token），按元音组近似音节。
        if (RE_LATIN.test(ch)) {
            const wordStart = i;
            let word = "";
            while (i < chars.length) {
                const c = chars[i];
                if (RE_LATIN.test(c) || RE_COMBINING.test(c)) {
                    word += c;
                    i += 1;
                    continue;
                }
                if ((c === "'" || c === "’") && i + 1 < chars.length && RE_LATIN.test(chars[i + 1])) {
                    word += c;
                    i += 1;
                    continue;
                }
                break;
            }
            emitLatinWord(word, wordStart, i);
            continue;
        }

        // 中文 / 日文假名 / 韩文：每字一个 open。
        if (RE_CJK.test(ch)) {
            addOpen(R.cjkWeight, R.cjkShape, i, i + 1);
            i += 1;
            continue;
        }

        // 换行与空白：换行按句末停顿时长；其余空白合并为短停顿。
        if (ch === "\n" || ch === "\r") {
            addPause("hard", R.hardPauseWeight);
            i += 1;
            continue;
        }
        if (RE_SPACE.test(ch)) {
            addPause("space", R.spaceWeight);
            i += 1;
            continue;
        }

        // 省略号：单个 `…`；或连续 ≥3 个 ASCII `.` 整段消费。
        if (ch === "…") {
            addPause("ellipsis", R.ellipsisPauseWeight);
            i += 1;
            continue;
        }
        if (ch === ".") {
            let runEnd = i;
            while (runEnd < chars.length && chars[runEnd] === ".") runEnd += 1;
            const run = runEnd - i;
            if (run >= 3) {
                addPause("ellipsis", R.ellipsisPauseWeight);
                i = runEnd;
                continue;
            }
            if (run === 1) {
                const prev = i > 0 ? chars[i - 1] : "";
                const next = i + 1 < chars.length ? chars[i + 1] : "";
                // 数字内小数点：忽略，不产生停顿。
                if (isAsciiDigit(prev) && isAsciiDigit(next)) {
                    i += 1;
                    continue;
                }
            }
            addPause("hard", R.hardPauseWeight);
            i += 1;
            continue;
        }

        // ASCII 逗号：千分位（前为数字，后恰 3 位数字且第 4 位非数字）忽略；否则软停顿。
        if (ch === ",") {
            const prev = i > 0 ? chars[i - 1] : "";
            const next3 = chars.slice(i + 1, i + 4);
            const fourth = i + 4 < chars.length ? chars[i + 4] : "";
            const thousands = isAsciiDigit(prev) && next3.length === 3 && next3.every(isAsciiDigit) && !isAsciiDigit(fourth);
            if (thousands) {
                i += 1;
                continue;
            }
            addPause("soft", R.softPauseWeight);
            i += 1;
            continue;
        }

        // 软停顿。
        if (ch === "，" || ch === "、") {
            addPause("soft", R.softPauseWeight);
            i += 1;
            continue;
        }

        // 从句停顿。
        if (ch === "；" || ch === ";" || ch === "：" || ch === ":" || ch === "—" || ch === "–") {
            addPause("clause", R.clausePauseWeight);
            i += 1;
            continue;
        }

        // 句末停顿。
        if (ch === "。" || ch === "！" || ch === "!" || ch === "？" || ch === "?") {
            addPause("hard", R.hardPauseWeight);
            i += 1;
            continue;
        }

        // 未被以上归类的字母（西里尔、希腊、阿拉伯等）：每码点一个 open。
        if (RE_LETTER.test(ch)) {
            addOpen(R.otherLetterWeight, R.otherLetterShape, i, i + 1);
            i += 1;
            continue;
        }

        // 其他符号（引号、括号、书名号、emoji、% $ # + / 等）：忽略，不动 pending。
        i += 1;
    }

    if (!hasOpen) return null;

    // 段末闭合 tail：句末标点权重进入 pending，至少保留最小 tailWeight；tail 不填 pause。
    // 经函数读取 pending：pending 在扫描闭包中可变，避免 TS 把循环后的值误收窄为 null。
    const pendingWeight = (): number => (pending ? pending.weight : 0);
    raw.push({
        kind: "tail",
        weight: Math.max(R.tailWeight, pendingWeight()),
        shape: 0,
    });

    let totalWeight = 0;
    for (const token of raw) totalWeight += token.weight;
    if (!(totalWeight > 0)) return null;

    const tokens: MouthToken[] = [];
    let acc = 0;
    for (let idx = 0; idx < raw.length; idx += 1) {
        const token = raw[idx];
        const startMs = (acc / totalWeight) * durationMs;
        acc += token.weight;
        // 最后一个 token 的 endMs 直接对齐真实时长，消除浮点尾差。
        const endMs = idx === raw.length - 1 ? durationMs : (acc / totalWeight) * durationMs;
        tokens.push({ ...token, startMs, endMs });
    }

    return { durationMs, tokens };
}

/**
 * 字位 → 音频时间：锚点第 idx 个字符（Array.from(清洗后正文) 下标）在文本口型时间轴上的 startMs。
 * 若锚点落在标点/空白（不产生 open token），取其后第一个可读字符；越界返回 null。
 */
export function mouthStartMsForChar(text: string, durationMs: number, charIndex: number): number | null {
    if (!Number.isFinite(charIndex) || charIndex < 0) return null;
    const timeline = buildMouthTimeline(text, durationMs);
    if (!timeline) return null;
    const idx = Math.floor(charIndex);
    let nextStart: number | null = null;
    for (const token of timeline.tokens) {
        if (token.kind !== "open" || token.charStart === undefined) continue;
        const end = token.charEnd ?? token.charStart + 1;
        if (idx >= token.charStart && idx < end) return token.startMs;
        if (token.charStart >= idx && nextStart === null) nextStart = token.startMs;
    }
    return nextStart;
}

/** 采样 atMs 时刻的 gate/phase；越界与非有限值一律 closed。边界时刻归后一个 token。 */
export function sampleMouthTimeline(timeline: MouthTimeline, atMs: number): MouthSample {
    if (!Number.isFinite(atMs) || !Number.isFinite(timeline.durationMs)) return { phase: "closed", gate: 0 };
    if (atMs < 0 || atMs >= timeline.durationMs) return { phase: "closed", gate: 0 };

    const { tokens } = timeline;
    for (let idx = 0; idx < tokens.length; idx += 1) {
        const token = tokens[idx];
        if (atMs < token.startMs || atMs >= token.endMs) continue;
        if (token.kind === "pause") return { phase: "pause", gate: 0 };
        if (token.kind === "tail") return { phase: "tail", gate: 0 };

        const span = token.endMs - token.startMs;
        let p = span > 0 ? (atMs - token.startMs) / span : 1;
        if (p < 0) p = 0;
        if (p > 1) p = 1;
        let env: number;
        if (p < R.attackRatio) env = smoothstep(p / R.attackRatio);
        else if (p > R.releaseRatio) env = smoothstep((1 - p) / (1 - R.releaseRatio));
        else env = 1;
        const gate = Math.min(1, Math.max(0, token.shape * env));
        return { phase: "open", gate };
    }
    // 理论上 token 铺满 [0, durationMs)；浮点极端情况下找不到归属则保持闭合。
    return { phase: "closed", gate: 0 };
}

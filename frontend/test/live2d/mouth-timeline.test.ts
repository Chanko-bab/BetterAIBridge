import { describe, expect, it } from "vitest";
import {
    buildMouthTimeline,
    sampleMouthTimeline,
    type MouthTimeline,
} from "../../src/live2d/mouth/mouth-timeline";

const kinds = (t: MouthTimeline) => t.tokens.map((x) => x.kind);
const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 3);

describe("文本口型时间轴", () => {
    it("无字、纯标点、纯动作标记、非法时长返回 null", () => {
        for (const text of ["", "   ", "，。！？……", "<<act:wave>>", "  <<act:nod>>  "]) {
            expect(buildMouthTimeline(text, 1000)).toBeNull();
        }
        for (const ms of [0, -1, 79, NaN, Infinity]) {
            expect(buildMouthTimeline("你好。", ms)).toBeNull();
        }
        expect(buildMouthTimeline("你好。", 80)).not.toBeNull();
    });

    it("删除 Go 同款动作标记，不制造额外停顿", () => {
        const t = buildMouthTimeline("你好<<act:wave>>世界。", 1000)!;
        expect(kinds(t)).toEqual(["open", "open", "open", "open", "tail"]);
    });

    it("中文标点与句末：按权重铺满真实时长，段末必有闭合 tail", () => {
        const t = buildMouthTimeline("你好，世界。", 1000)!;
        expect(kinds(t)).toEqual(["open", "open", "pause", "open", "open", "tail"]);
        const [o1, o2, p1, o3, o4, tail] = t.tokens;
        near(o1.startMs, 0); near(o1.endMs, 188.6792); near(o2.endMs, 377.3585);
        near(p1.startMs, 377.3585); near(p1.endMs, 462.2642); near(p1.weight, 0.45);
        near(o3.startMs, 462.2642); near(o4.endMs, 839.6226);
        near(tail.startMs, 839.6226); near(tail.endMs, 1000); near(tail.weight, 0.85);
        expect(t.tokens[t.tokens.length - 1].kind).toBe("tail");
    });

    it("连续停顿合并取最大、前导停顿丢弃、无句末标点也有 tail", () => {
        const merged = buildMouthTimeline("……你好，。世界！？", 1000)!;
        expect(kinds(merged)).toEqual(["open", "open", "pause", "open", "open", "tail"]);
        expect(merged.tokens[2].weight).toBe(0.85);
        expect(merged.tokens[2].pause).toBe("hard");
        expect(merged.tokens[5].weight).toBe(0.85);

        const lead = buildMouthTimeline("“你好”", 1000)!;
        expect(kinds(lead)).toEqual(["open", "open", "tail"]);

        const noPunct = buildMouthTimeline("你好", 1200)!;
        expect(noPunct.tokens[2]).toMatchObject({ kind: "tail", weight: 0.45 });
        near(noPunct.tokens[2].startMs, 979.5918);
        near(noPunct.tokens[0].endMs, 489.7959);
    });

    it("单字包络：0→平台 1→0；pause/tail/closed 的 gate 恒为 0", () => {
        const t = buildMouthTimeline("啊。", 1000)!; // open [0, 540.5405), tail [540.5405, 1000)
        const openEnd = 1000 / 1.85;
        expect(sampleMouthTimeline(t, 0)).toEqual({ phase: "open", gate: 0 });
        const early = sampleMouthTimeline(t, openEnd * 0.1).gate;
        const later = sampleMouthTimeline(t, openEnd * 0.15).gate;
        expect(early).toBeGreaterThan(0);
        expect(early).toBeLessThan(later);
        expect(sampleMouthTimeline(t, openEnd * 0.45).gate).toBeCloseTo(1, 6);
        expect(sampleMouthTimeline(t, openEnd * 0.55).gate).toBe(1);
        const late = sampleMouthTimeline(t, openEnd * 0.95).gate;
        expect(late).toBeGreaterThan(0);
        expect(late).toBeLessThan(1);
        expect(sampleMouthTimeline(t, t.tokens[1].startMs)).toEqual({ phase: "tail", gate: 0 });
        expect(sampleMouthTimeline(t, 1000)).toEqual({ phase: "closed", gate: 0 });
        expect(sampleMouthTimeline(t, -1)).toEqual({ phase: "closed", gate: 0 });
        expect(sampleMouthTimeline(t, NaN)).toEqual({ phase: "closed", gate: 0 });
    });

    it("同一文本的时长归一：duration 放大 2.5 倍，每个边界严格等比放大", () => {
        const a = buildMouthTimeline("你好，世界。", 1000)!;
        const b = buildMouthTimeline("你好，世界。", 2500)!;
        expect(kinds(a)).toEqual(kinds(b));
        a.tokens.forEach((tok, i) => {
            near(b.tokens[i].startMs, tok.startMs * 2.5);
            near(b.tokens[i].endMs, tok.endMs * 2.5);
        });
        near(sampleMouthTimeline(a, 25).gate, sampleMouthTimeline(b, 62.5).gate);
    });

    it("长段：逐字 open 按权重均匀铺满，无空隙", () => {
        const t = buildMouthTimeline("一".repeat(40), 8000)!;
        expect(kinds(t)).toEqual([...Array(40).fill("open"), "tail"]);
        for (const tok of t.tokens.slice(0, 40)) near(tok.endMs - tok.startMs, 8000 / 40.45);
        near(t.tokens[40].startMs, 40 * 8000 / 40.45);
        near(t.tokens[40].endMs, 8000);
        near(t.tokens[0].startMs, 0);
        for (let i = 1; i < t.tokens.length; i += 1) near(t.tokens[i].startMs, t.tokens[i - 1].endMs);
    });

    it("拉丁按元音组、无元音词兜底、数字逐位、空格/逗号标点", () => {
        const banana = buildMouthTimeline("banana", 1000)!;
        expect(kinds(banana)).toEqual(["open", "open", "open", "tail"]);
        banana.tokens.slice(0, 3).forEach((tok) => { expect(tok.weight).toBeCloseTo(1, 6); expect(tok.shape).toBeCloseTo(1, 6); });

        const hello = buildMouthTimeline("hello", 1000)!;
        expect(kinds(hello)).toEqual(["open", "open", "tail"]);
        near(hello.tokens[0].weight, 0.78); near(hello.tokens[0].shape, 0.86);
        near(hello.tokens[1].weight, 0.9); near(hello.tokens[1].shape, 0.95);

        const hmm = buildMouthTimeline("hmm", 1000)!;
        expect(kinds(hmm)).toEqual(["open", "tail"]);
        expect(hmm.tokens[0]).toMatchObject({ weight: 0.9, shape: 0.6 });

        const digits = buildMouthTimeline("3.14 元", 1000)!;
        expect(kinds(digits)).toEqual(["open", "open", "open", "pause", "open", "tail"]);
        expect(digits.tokens[3]).toMatchObject({ kind: "pause", pause: "space", weight: 0.28 });

        const thousands = buildMouthTimeline("1,000", 1000)!;
        expect(kinds(thousands)).toEqual(["open", "open", "open", "open", "tail"]);

        const list = buildMouthTimeline("3,4", 1000)!;
        expect(list.tokens.some((tok) => tok.kind === "pause" && tok.pause === "soft")).toBe(true);

        const wordSpace = buildMouthTimeline("hello world", 1000)!;
        expect(kinds(wordSpace)).toEqual(["open", "open", "pause", "open", "tail"]);
        expect(wordSpace.tokens[2].pause).toBe("space");
    });
});

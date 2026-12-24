import {describe, expect, it} from "vitest";
import {freshAlerts, historyTable} from "../../src/panel/module/audit";
import type {MetricAlert, MetricsDay} from "../../src/panel/shell/types";

const day = (date: string, extra: Partial<MetricsDay> = {}): MetricsDay => ({
    date,
    events: 5,
    rejected: 1,
    eligible: 4,
    refs: 4,
    replies: 4,
    hitRate: 1,
    rejectRate: 0.2,
    memWrites: 2,
    memSkips: 0,
    emotionBumps: 0,
    emotionSkips: 0,
    actionCalls: 0,
    actionFails: 0,
    ...extra,
});

describe("审计：近 7 天表", () => {
    it("3 天 → 3 行，日期顺序按传入（后端已倒序）", () => {
        const html = historyTable([day("2026-12-12"), day("2026-12-11"), day("2026-12-10")]);
        const rows = html.split("<tr>").length - 1 - 1; // 去掉表头
        expect(rows).toBe(3);
        expect(html).toContain("2026-12-12");
        expect(html).toContain("2026-12-10");
        expect(html).toContain("20%");
    });

    it("空列表 → 空串（不渲染空表）", () => {
        expect(historyTable([])).toBe("");
    });
});

describe("审计：阈值提示", () => {
    const alert = (id: string, kind: string): MetricAlert => ({
        moduleId: id,
        moduleName: "演示群",
        kind,
        message: "拒绝率过高",
        at: "2026-12-13T03:00:00+08:00",
    });

    it("同模组同类只提示一次", () => {
        const seen = new Set<string>();
        const first = freshAlerts([alert("demo", "reject_rate")], seen);
        const second = freshAlerts([alert("demo", "reject_rate")], seen);
        expect(first.length).toBe(1);
        expect(second.length).toBe(0);
    });

    it("不同模组或不同 kind 各自提示", () => {
        const seen = new Set<string>();
        const out = freshAlerts([alert("a", "reject_rate"), alert("a", "rpc_fail_rate"), alert("b", "reject_rate")], seen);
        expect(out.length).toBe(3);
    });
});

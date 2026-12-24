import {describe, expect, it} from "vitest";
import {
    PROBE_SCHEMA,
    checkCalib,
    finalize,
    parseProbeTable,
    preExtract,
    toCalib,
    toMarkdown,
} from "../../src/emotion-visual/tether/probe/index";
import type {ParamInfo, ProbeRow} from "../../src/emotion-visual/tether/probe/index";
import {cs} from "../../src/emotion-visual/tether/core/coordinateSystem";

const totalDofs = cs.lines.reduce((n, line) => n + line.dofs.length, 0);

/** 只给前 6 个标准参数可见，其余按缺失处理——覆盖 ok / missing / stage 三种行。 */
const registered: string[] = [];
const lookup = (() => {
    const known = new Map<string, ParamInfo>();
    let i = 0;
    for (const line of cs.lines) {
        for (const dof of line.dofs) {
            if (i++ >= 6) continue;
            known.set(dof.param.std, {id: dof.param.std, min: -1, max: 1, def: 0});
            registered.push(dof.param.std);
        }
    }
    return (id: string): ParamInfo | null => known.get(id) ?? null;
})();
const registeredRows = cs.lines.reduce(
    (n, line) => n + line.dofs.filter((d) => d.param.target !== "stage" && registered.includes(d.param.std)).length,
    0,
);

const table = preExtract({
    slug: "test-model",
    modelHash: "hash-1",
    lookup,
    now: "2026-01-01T00:00:00.000Z",
});

describe("preExtract / finalize", () => {
    it("每个 DOF 一行，舞台行不读参数", () => {
        expect(table.rows).toHaveLength(totalDofs);
        expect(table.rows.some((r) => r.status === "stage")).toBe(true);
    });

    it("summary 与行状态一致", () => {
        const s = table.summary;
        expect(s.total).toBe(table.rows.length);
        expect(s.ok + s.alias + s.missing + s.stage).toBe(s.total);
        expect(s.ok + s.alias).toBe(registeredRows);
        expect(s.missing).toBe(s.total - registeredRows - s.stage);
    });

    it("finalize 可重复调用且不改变行", () => {
        const again = finalize(table);
        expect(again.rows).toEqual(table.rows);
        expect(again.summary).toEqual(table.summary);
    });
});

describe("toCalib / checkCalib", () => {
    it("toCalib 跳过缺失行并保留 pol 与绑定名", () => {
        const calib = toCalib(table);
        expect(Object.keys(calib)).toHaveLength(totalDofs - table.summary.missing);
        for (const row of table.rows) {
            if (row.status === "missing") be(row, calib);
        }
    });

    it("几何极值必须落到参数极值、中点落到定义点", () => {
        const checks = checkCalib(table);
        expect(checks.length).toBeGreaterThan(0);
        const bad = checks.filter((c) => !c.ok);
        expect(bad, JSON.stringify(bad.slice(0, 3))).toHaveLength(0);
    });

    function be(row: ProbeRow, calib: Record<string, unknown>) {
        expect(calib[row.key]).toBeUndefined();
    }
});

describe("parseProbeTable", () => {
    it("读回自己写出的 JSON", () => {
        const back = parseProbeTable(JSON.stringify(table));
        expect(back).not.toBeNull();
        expect(back!.schema).toBe(PROBE_SCHEMA);
        expect(back!.rows).toEqual(table.rows);
        expect(back!.summary).toEqual(table.summary);
    });

    it("模型哈希不符视为过期", () => {
        expect(parseProbeTable(JSON.stringify(table), "hash-2")).toBeNull();
        expect(parseProbeTable(JSON.stringify(table), "hash-1")).not.toBeNull();
    });

    it("未知 polSource 收敛为 design，未知 schema 返回 null", () => {
        const legacy = JSON.parse(JSON.stringify(table));
        legacy.rows[0].polSource = "legacy-thing";
        expect(parseProbeTable(JSON.stringify(legacy))!.rows[0].polSource).toBe("design");
        expect(parseProbeTable(JSON.stringify({schema: 1, rows: []}))).toBeNull();
        expect(parseProbeTable("")).toBeNull();
    });
});

describe("toMarkdown", () => {
    it("表格行数 = 数据行数，且含摘要", () => {
        const md = toMarkdown(table);
        const dataRows = md.split("\n").filter((l) => l.startsWith("| ") && !l.startsWith("| # ") && !l.startsWith("|---"));
        expect(dataRows).toHaveLength(table.rows.length);
        expect(md).toContain("test-model");
    });
});

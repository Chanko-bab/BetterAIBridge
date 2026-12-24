import { describe, expect, it } from "vitest";
import { createDetailLayer } from "../../src/live2d/stage/details";
import type { DetailSwitchSpec } from "../../src/live2d/stage/types";

function switches(): DetailSwitchSpec[] {
    return [
        {
            id: "key1",
            label: "黑脸",
            group: "开关",
            kind: "toggle",
            source: "vtube+exp3",
            defaultState: "off",
            options: [
                {id: "off", label: "默认", params: {key1: 0}},
                {id: "on", label: "黑脸", params: {key1: 1}},
            ],
        },
        {
            id: "choice_key3",
            label: "细节开关",
            group: "开关",
            kind: "choice",
            source: "vtube+exp3",
            defaultState: "default",
            options: [
                {id: "default", label: "默认", params: {key3: 0, key4: 0}},
                {id: "opt1", label: "圈圈眼", params: {key3: 1, key4: 0}},
                {id: "opt2", label: "爱心眼", params: {key3: 0, key4: 1}},
            ],
        },
    ];
}

function harness() {
    const indexes = new Map<string, number>([["key1", 10], ["key3", 11], ["key4", 12], ["cloth1", 13]]);
    const values = new Map<string, number>();
    const writes: Array<[string, number]> = [];
    const mask = new Set<number>();
    const layer = createDetailLayer({
        paramIndex: (id) => indexes.get(id) ?? -1,
        paramInfo: (id) => (id === "cloth1"
            ? {min: -1, max: 1, def: 1}
            : id === "key1" || id === "key3" || id === "key4"
            ? {min: -1, max: 1, def: 0}
            : null),
        mask,
        write: (idx, value) => {
            const id = [...indexes.entries()].find(([, i]) => i === idx)?.[0] ?? String(idx);
            writes.push([id, value]);
            values.set(id, value);
            mask.add(idx);
        },
    });
    const frame = () => {
        mask.clear();
        writes.length = 0;
        layer.apply();
    };
    return {layer, mask, values, writes, frame};
}

describe("细节开关层：参数写值与释放", () => {
    it("默认不写；非默认受管期间每帧写；回默认只补写一帧默认值后释放", () => {
        const h = harness();
        h.layer.setSpecs(switches(), {});
        h.frame();
        expect(h.writes).toEqual([]);
        expect(h.mask.size).toBe(0);

        h.layer.setState({key1: "on", choice_key3: "default"});
        h.frame();
        expect(h.writes).toEqual([["key1", 1]]);
        expect(h.values.get("key1")).toBe(1);
        h.frame();
        expect(h.writes).toEqual([["key1", 1]]);

        h.layer.setState({key1: "off", choice_key3: "default"});
        h.frame();
        expect(h.writes).toEqual([["key1", 0]]);
        h.frame();
        expect(h.writes).toEqual([]);
        expect(h.mask.size).toBe(0);
    });

    it("多选一选项按整组参数绝对写，切换时旧参数被清为 0；非法状态回默认", () => {
        const h = harness();
        h.layer.setSpecs(switches(), {key1: "on", choice_key3: "opt1"});
        h.frame();
        expect(h.writes).toEqual([["key1", 1], ["key3", 1], ["key4", 0]]);
        h.layer.setState({key1: "on", choice_key3: "opt2"});
        h.frame();
        expect(h.writes).toEqual([["key1", 1], ["key3", 0], ["key4", 1]]);
        h.layer.setState({key1: "not-exist", choice_key3: "bad"});
        h.frame();
        // 两路都回默认：补写一次默认后停止。
        expect(h.writes).toEqual([["key1", 0], ["key3", 0], ["key4", 0]]);
        h.frame();
        expect(h.writes).toEqual([]);
    });

    it("已被其它层占用的参数不抢写，并记录冲突；缺失参数同样记录", () => {
        const h = harness();
        h.layer.setSpecs([
            ...switches(),
            {
                id: "missing",
                label: "缺参",
                group: "开关",
                kind: "toggle",
                defaultState: "off",
                options: [
                    {id: "off", label: "默认", params: {nope: 0}},
                    {id: "on", label: "开", params: {nope: 1}},
                ],
            },
        ], {key1: "on", missing: "on"});
        h.mask.add(10); // key1 occupied by another layer
        h.layer.apply();
        expect(h.writes).toEqual([]);
        const dbg = h.layer.debugState();
        expect(dbg.conflicts.key1).toEqual(["key1:occupied"]);
        expect(dbg.conflicts.missing).toEqual(["nope:missing"]);
        expect(dbg.active.map((x) => x.id).sort()).toEqual(["key1", "missing"]);
    });

    it("setSpecs 替换目录时状态归并到新默认；debugState 反映当前有效项", () => {
        const h = harness();
        h.layer.setSpecs(switches(), {key1: "on", choice_key3: "opt2"});
        h.frame();
        expect(h.layer.debugState().active.map((x) => `${x.id}:${x.option}`).sort()).toEqual(["choice_key3:opt2", "key1:on"]);
        h.layer.setSpecs(switches(), {choice_key3: "opt1"});
        expect(h.layer.debugState().state).toEqual({key1: "off", choice_key3: "opt1"});
    });

    it("回默认写引擎真实默认值（如 Clothes1 默认 1），不是写 0", () => {
        const h = harness();
        h.layer.setSpecs([
            {
                id: "cloth1",
                label: "长短裙切换",
                group: "开关",
                kind: "toggle",
                defaultState: "off",
                options: [
                    {id: "off", label: "默认", params: {cloth1: 0}},
                    {id: "on", label: "长短裙切换", params: {cloth1: -1}},
                ],
            },
        ], {cloth1: "on"});
        h.frame();
        expect(h.writes).toEqual([["cloth1", -1]]);
        h.layer.setState({cloth1: "off"});
        h.frame();
        expect(h.writes).toEqual([["cloth1", 1]]);
        h.frame();
        expect(h.writes).toEqual([]);
    });
});

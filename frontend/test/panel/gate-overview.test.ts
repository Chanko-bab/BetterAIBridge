import {describe, expect, it} from "vitest";
import {gateAdoptText, gateDeclaredText, gateKindLabel, gateStateLabel, renderGateOverview} from "../../src/panel/mods/gate_overview";
import type {GateView} from "../../src/panel/shell/types";

const view = (patch: Partial<GateView>): GateView => ({
    name: "tts",
    slot: "system",
    kind: "single",
    version: 0,
    occupied: false,
    owner: "",
    ownerRunning: false,
    adopted: [],
    module: "",
    ...patch,
});

// 门总览只读展示：文案与列数错了会让用户误判「谁在提供、谁在走新机制」。
describe("门总览文案", () => {
    it("形状与占用状态", () => {
        expect(gateKindLabel(view({kind: "multi"}))).toBe("多实现");
        expect(gateKindLabel(view({}))).toBe("单人独占");
        expect(gateStateLabel(view({}))).toBe("未占用");
        expect(gateStateLabel(view({occupied: true, owner: "gate-a", ownerRunning: true})))
            .toBe("gate-a（运行中）");
        expect(gateStateLabel(view({occupied: true, owner: "gate-a", ownerRunning: false})))
            .toBe("gate-a（未运行）");
    });

    it("门使用者为空 = 未选使用者；有人勾选报数", () => {
        expect(gateAdoptText(view({}))).toBe("未选使用者");
        expect(gateAdoptText(view({adopted: ["a", "b"]}))).toBe("已选 2 个");
    });

    it("其他声明者空表显示破折号", () => {
        expect(gateDeclaredText(view({}))).toBe("—");
        expect(gateDeclaredText(view({declared: ["门 B（门模组）"]}))).toBe("门 B（门模组）");
    });

    it("表格列出七列并含占用描述", () => {
        const html = renderGateOverview([
            view({name: "tts", occupied: true, owner: "gate-tts-demo", ownerRunning: true, adopted: ["a"], declared: ["门 B"]}),
            view({name: "tools.web", slot: "placeholder", kind: "multi"}),
        ]);
        expect((html.match(/<th>/g) || []).length).toBe(7);
        expect(html).toContain("gate-tts-demo（运行中）");
        expect(html).toContain("已选 1 个");
        expect(html).toContain("门 B");
        expect(html).toContain("占位门");
    });

    it("没有门时给一句提示而不是空表", () => {
        expect(renderGateOverview([])).toContain("还没有门");
    });
});

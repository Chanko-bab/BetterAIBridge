// #控制面板 · #模组
// 门总览：一扇门可能被多个模组声明，此处只做展示，不改任何状态。
// v1 语义：单人独占——同一时刻只有一个「正在运行」的声明者占着门；占用者进程没了，空转回落系统实现。

import {esc} from "../shell/core";
import type {GateView} from "../shell/types";

/** 门形状的中文标签：单人独占 / 多实现。 */
export const gateKindLabel = (g: GateView): string => (g.kind === "multi" ? "多实现" : "单人独占");

/** 占用状态一句话：谁占着、它还在不在。 */
export const gateStateLabel = (g: GateView): string => {
    if (!g.occupied) return "未占用";
    const who = g.owner || "?";
    return g.ownerRunning ? `${who}（运行中）` : `${who}（未运行）`;
};

/** 采用情况：有人勾选就报数；没人勾选 = 未选使用者（走默认槽位）。 */
export const gateAdoptText = (g: GateView): string => {
    const n = (g.adopted || []).length;
    return n ? `已选 ${n} 个` : "未选使用者";
};

/** 其他声明者：同一扇门的别的模组（带名字）。 */
export const gateDeclaredText = (g: GateView): string => {
    const list = g.declared || [];
    return list.length ? list.join("、") : "—";
};

/** 整张门总览表。 */
export const renderGateOverview = (gates: GateView[]): string => {
    if (!gates.length) return `<p class="pab-hint">还没有门。门模组启动时会向 BAB声明它接哪一扇门（tts / tools.web 等）。</p>`;
    const rows = gates.map((g) => `<tr>
        <td class="gate-name">${esc(g.name)}</td>
        <td>${esc(gateKindLabel(g))}</td>
        <td>${g.slot === "system" ? "系统门" : "占位门"}</td>
        <td>v${esc(String(g.version ?? "?"))}</td>
        <td>${esc(gateStateLabel(g))}</td>
        <td>${esc(gateAdoptText(g))}</td>
        <td class="gate-declared">${esc(gateDeclaredText(g))}</td>
    </tr>`).join("");
    return `<table class="gate-table">
        <thead><tr>
            <th>门</th><th>形状</th><th>槽位</th><th>版本</th>
            <th>占有者</th><th>使用者</th><th>其他声明者</th>
        </tr></thead>
        <tbody>${rows}</tbody>
    </table>
    <p class="pab-hint">所有门都按选中的使用者决定谁走新门；未选中者走默认槽位。多人（多实现）门 v1 仍按单人独占：只占一个实现。</p>`;
};

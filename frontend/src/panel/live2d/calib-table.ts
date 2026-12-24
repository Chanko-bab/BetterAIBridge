// #控制面板 · #立绘
// 标定表的渲染片段：已存标定与深提取结果共用同一张表。
import type {ProbeTable} from "../../emotion-visual/tether/probe/index";
import {esc} from "../shell/core";

/** 一行一条「线·DOF → 绑定参数」。 */
export function rowsHtml(rows: ProbeTable["rows"]): string {
    return rows
        .map((r) => {
            const pol = r.pol > 0 ? "+1" : "−1";
            const src = r.polSource === "measured" ? "实测" : r.polSource === "semantic" ? "约定" : r.polSource === "manual" ? "人工" : r.polSource === "ai" ? "AI" : "设计";
            const vis = r.vis < 0 ? "—" : `${(r.vis * 100).toFixed(1)}%`;
            return `<tr class="${r.status === "missing" ? "is-miss" : ""}">
                <td>${esc(r.cn)}</td><td>${esc(r.actual || "—")}</td>
                <td>${r.e} / ${r.f} / ${r.g}</td><td>${pol} <i>${src}</i></td><td>${vis}</td>
            </tr>`;
        })
        .join("");
}

export function tableHtmlOf(rows: ProbeTable["rows"]): string {
    return `
        <div class="calib-table-wrap">
            <table class="calib-table">
                <thead><tr><th>线·DOF</th><th>绑定参数</th><th>e / f / g</th><th>负号 · 来源</th><th>满幅可见</th></tr></thead>
                <tbody>${rowsHtml(rows)}</tbody>
            </table>
        </div>`;
}

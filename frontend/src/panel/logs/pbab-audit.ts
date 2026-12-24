// #控制面板 · #日志
// 全局日志页的「模组审计」卡：所有 PBAB 的本次运行指标总表。
// 每行只给一眼能比的数字；单个模组的明细与审计行在模组页「审计」卡。

import {AppService} from "../../../bindings/betteraibridge";
import {esc} from "../shell/core";
import type {ModuleMetrics} from "../shell/types";

const pct = (v: number): string => (v > 0 ? `${Math.round(v * 100)}%` : "—");
const ms = (v: number): string => (v > 0 ? `${v} ms` : "—");

const row = (m: ModuleMetrics): string => `
    <tr title="${esc(m.lastError || "")}">
        <td>${esc(m.moduleName || m.moduleId)}</td>
        <td>${m.events}</td>
        <td>${m.rejected}</td>
        <td>${m.replies}</td>
        <td>${esc(pct(m.hitRate))}</td>
        <td>${esc(pct(m.refCompleteRate))}</td>
        <td>${esc(pct(m.rejectRate))}</td>
        <td>${esc(ms(m.avgReplyMs))}</td>
        <td>${m.rpcCalls ? `${esc(ms(m.avgRpcMs))}${m.rpcFails ? ` · 失败 ${m.rpcFails}` : ""}` : "—"}</td>
    </tr>`;

export const mountPbabAudit = async (host: HTMLElement): Promise<void> => {
    host.innerHTML = `<div class="card">
        <div class="mod-head">
            <div>
                <h2 class="card-title">模组审计</h2>
                <p class="muted">本次运行指标（重启清零）；拒绝率含限流拒绝，明细在模组页「审计」。</p>
            </div>
            <button class="btn ghost" id="audit-all-refresh">刷新</button>
        </div>
        <div class="audit-table-wrap" id="audit-table"><p class="muted">读取中…</p></div>
    </div>`;
    const box = host.querySelector<HTMLElement>("#audit-table")!;
    const load = async (): Promise<void> => {
        let rows: ModuleMetrics[] = [];
        try {
            rows = (await AppService.ModuleMetricsAll()) as unknown as ModuleMetrics[];
        } catch (err) {
            box.innerHTML = `<p class="muted">${esc(String(err))}</p>`;
            return;
        }
        if (!rows.length) {
            box.innerHTML = `<p class="muted">还没有已安装的 PBAB。</p>`;
            return;
        }
        box.innerHTML = `
            <table class="audit-table">
                <thead><tr>
                    <th>模组</th><th>事件</th><th>拒绝</th><th>回复</th>
                    <th>命中率</th><th>完整率</th><th>拒绝率</th><th>平均回复</th><th>平均 RPC</th>
                </tr></thead>
                <tbody>${rows.map(row).join("")}</tbody>
            </table>`;
    };
    host.querySelector("#audit-all-refresh")?.addEventListener("click", () => void load());
    await load();
};

// #控制面板 · #模组页
// P6 审计卡：一个 PBAB 的本次运行指标 + 7 天历史 + module_rpc.log 尾部 + 限流状态。
// P6 口径见 docs/plans/2026-12-11-pbab-p6.md；W6 加了导出/历史/阈值提示。
// 这里只做展示，不重算比率（hitRate/rejectRate 都是后端算好的）。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";
import type {MetricAlert, MetricsDay, ModuleAuditView, ModuleMetrics} from "../shell/types";

const pct = (v: number): string => (v > 0 ? `${Math.round(v * 100)}%` : "—");
const ms = (v: number): string => (v > 0 ? `${v} ms` : "—");
const num = (v?: number): string => (v && v > 0 ? String(v) : "0");

const sizeText = (size: number): string => {
    if (size > 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
    if (size > 1024) return `${Math.round(size / 1024)} KB`;
    return `${size} B`;
};

const cell = (k: string, v: string, sub: string): string => `
    <div class="audit-cell"><span class="audit-k">${esc(k)}</span><b class="audit-v">${esc(v)}</b><span class="audit-sub">${esc(sub)}</span></div>`;

// 按原因拆开：只有出现过的原因才展示，避免「全是 0」。
const reasons = (m: Record<string, number> | undefined): string => {
    const rows = Object.entries(m || {}).filter(([, v]) => v > 0);
    return rows.length ? rows.map(([k, v]) => `${k} ${v}`).join(" · ") : "";
};

// 同一次页面会话里，同一模组同一类阈值只弹一次 toast（后端另有 10 分钟冷却）。
const alerted = new Set<string>();

/** 纯函数：把日列表渲染成表；空列表返回空串（便于单测）。 */
export const historyTable = (days: MetricsDay[]): string => {
    if (!days || !days.length) return "";
    const rows = days.map((d) => `
        <tr><td>${esc(d.date)}</td><td>${num(d.events)}</td><td>${num(d.replies)}</td>
        <td>${pct(d.hitRate)}</td><td>${pct(d.rejectRate)}</td><td>${num(d.memWrites)}</td></tr>`).join("");
    return `
        <div class="audit-hist-head"><span class="audit-k">近 7 天</span><span class="fn-hint">按日累计，缺日跳过</span></div>
        <table class="audit-hist-table"><thead><tr><th>日期</th><th>事件</th><th>回复</th><th>命中率</th><th>拒绝率</th><th>记忆</th></tr></thead>
        <tbody>${rows}</tbody></table>`;
};

/** 纯函数：过滤掉已提示过的告警，并把新的记进 seen。 */
export const freshAlerts = (alerts: MetricAlert[], seen: Set<string>): MetricAlert[] => {
    const out: MetricAlert[] = [];
    for (const a of alerts || []) {
        const key = `${a.moduleId}|${a.kind}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(a);
    }
    return out;
};

export const mountModuleAudit = async (root: HTMLElement, id: string): Promise<void> => {
    root.innerHTML = `
        <div class="card mod-section audit-card">
            <div class="fn-head">
                <h3 class="card-title">审计</h3>
                <span class="fn-hint" id="audit-scope">本次进程指标（含历史时会标注）；不构成 SLA 或配额</span>
            </div>
            <div class="audit-grid" id="audit-grid"><p class="mod-note">读取中…</p></div>
            <div class="audit-limit" id="audit-limit"></div>
            <div class="audit-reasons" id="audit-reasons"></div>
            <div class="audit-history" id="audit-history"></div>
            <div class="audit-meta" id="audit-meta"></div>
            <pre class="audit-pre" id="audit-pre">读取中…</pre>
            <div class="ms-foot">
                <span class="ms-note">审计行来自 logs/module_rpc.log，最多显示 200 行；历史表最多 7 天。</span>
                <span class="mlog-actions"><button class="btn ghost" id="audit-refresh">刷新</button></span>
            </div>
        </div>`;
    const grid = root.querySelector<HTMLElement>("#audit-grid")!;
    const limit = root.querySelector<HTMLElement>("#audit-limit")!;
    const why = root.querySelector<HTMLElement>("#audit-reasons")!;
    const hist = root.querySelector<HTMLElement>("#audit-history")!;
    const meta = root.querySelector<HTMLElement>("#audit-meta")!;
    const pre = root.querySelector<HTMLElement>("#audit-pre")!;
    const scope = root.querySelector<HTMLElement>("#audit-scope")!;

    const load = async (): Promise<void> => {
        let metrics: ModuleMetrics | null = null;
        let audit: ModuleAuditView | null = null;
        let days: MetricsDay[] = [];
        let alerts: MetricAlert[] = [];
        try {
            [metrics, audit, days, alerts] = await Promise.all([
                AppService.ModuleMetrics(id) as unknown as Promise<ModuleMetrics>,
                AppService.ModuleAudit(id, 200) as unknown as Promise<ModuleAuditView>,
                AppService.MetricsHistory(id, 7) as unknown as Promise<MetricsDay[]>,
                AppService.MetricsAlerts() as unknown as Promise<MetricAlert[]>,
            ]);
        } catch (err) {
            toast(String(err));
        }
        if (metrics) {
            if (metrics.scope) {
                scope.textContent = `${metrics.scope}指标；只承诺命中率/引用覆盖/拒绝率/本分钟额度，不构成 SLA 或配额`;
            }
            grid.innerHTML = [
                cell("聚合命中率", pct(metrics.hitRate), `引用 ${num(metrics.refs)} / 入窗 ${num(metrics.eligible)}`),
                cell("引用覆盖", pct(metrics.refCompleteRate), `完整 ${num(metrics.refComplete)} / 回复 ${num(metrics.replies)}`),
                cell("拒绝率", pct(metrics.rejectRate), `拒绝 ${num(metrics.rejected)} / 事件 ${num(metrics.events)}`),
                cell("平均回复", ms(metrics.avgReplyMs), `失败 ${num(metrics.replyFails)} / 批次 ${num(metrics.batches)}`),
                cell("平均 RPC", ms(metrics.avgRpcMs), `调用 ${num(metrics.rpcCalls)} / 失败 ${num(metrics.rpcFails)}`),
                cell("回复数", num(metrics.replies), `最近事件 ${metrics.lastEventAt ? metrics.lastEventAt.slice(11, 16) : "—"}`),
                cell("记忆", `${num(metrics.memWrites)} 次写入`, `跳过 ${num(metrics.memSkips)} 次`),
                cell("情绪", `${num(metrics.emotionBumps)} 次变化`, `跳过 ${num(metrics.emotionSkips)} 次`),
                cell("动作", `${num(metrics.actionCalls)} 次调用`, `失败 ${num(metrics.actionFails)} 次`),
            ].join("");
            const evLimit = metrics.eventLimit || 0;
            const rpcLimit = metrics.rpcLimit || 0;
            const actLimit = metrics.actionLimit || 0;
            limit.innerHTML = evLimit || rpcLimit || actLimit
                ? `<span>本分钟：事件 ${num(metrics.eventsThisMinute || 0)}/${evLimit} · 调用 ${num(metrics.rpcThisMinute || 0)}/${rpcLimit}${actLimit ? ` · 动作 ${num(metrics.actionThisMinute || 0)}/${actLimit}` : ""}</span>`
                : "";
            if (metrics.lastError) {
                limit.innerHTML += `<span class="audit-err" title="${esc(metrics.lastError)}">最近错误：${esc(metrics.lastError)}</span>`;
            }
            const parts: string[] = [];
            const rej = reasons(metrics.rejectByReason);
            if (rej) parts.push(`<span>拒绝原因：${esc(rej)}</span>`);
            const mem = reasons(metrics.memSkipByReason);
            if (mem) parts.push(`<span>记忆跳过：${esc(mem)}</span>`);
            const emo = reasons(metrics.emotionSkipByReason);
            if (emo) parts.push(`<span>情绪跳过：${esc(emo)}</span>`);
            const act = reasons(metrics.actionFailReason);
            if (act) parts.push(`<span>动作失败：${esc(act)}</span>`);
            why.innerHTML = parts.join("");
        }
        hist.innerHTML = historyTable(days);
        for (const a of freshAlerts(alerts, alerted)) {
            toast(`${a.moduleName}：${a.message}`);
        }
        if (audit) {
            meta.textContent = `${audit.path} · ${sizeText(audit.size)} · ok ${audit.ok} / 拒绝 ${audit.reject} / 失败 ${audit.fails}${audit.truncated ? " · 只显示最后一段" : ""}`;
            pre.textContent = audit.lines && audit.lines.length
                ? audit.lines.join("\n")
                : "还没有审计行。功能被调用、事件被接收或拒绝时，这里会多一行。";
            pre.scrollTop = pre.scrollHeight;
        }
    };

    await load();
    root.querySelector("#audit-refresh")?.addEventListener("click", () => void load());
};

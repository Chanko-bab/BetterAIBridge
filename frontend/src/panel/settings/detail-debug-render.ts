// #控制面板 · #设置
// 情绪调试视图板的只读 HTML 片段。具体数值来自 AppService.EmotionDebug()，
// 不在前端计算或改写情绪状态。
import {EMOTION_LABELS, esc} from "../shell/core";
import {formatSigned, rawToEmotionDisplay} from "../../emotion-visual/ui/emotion-display";
import {
    EMOTION_DEBUG_COLORS,
    type DebugEmotionKey,
    type EmotionDebugGroup,
    type EmotionDebugSample,
    compactNumber,
    debugClock,
    debugSourceLabel,
    kindLabel,
} from "../../emotion-visual/ui/emotion-debug-view";

export type DebugMeter = {
    key: string; name: string; base: number; value: number; display: number; load: number; activation: number;
};

export type DebugParams = {
    halfLife?: Record<string, number>;
    bands?: number[];
    promptEnter?: number; promptExit?: number; promptHold?: number; promptEveryMinutes?: number;
    reasonHigh?: number; reasonLow?: number; reasonUpSlope?: number; reasonDownSlope?: number;
    ruleCount?: number; stimuliCount?: number;
    loadHalfLifeMinutes?: number; loadMax?: number; activationHalfLifeMinutes?: number;
    activationBase?: number; activationReleaseFraction?: number;
};

export type DebugBrainEval = {
    enabled?: boolean; shadow?: boolean; writing?: boolean; processEnabled?: boolean;
    calls?: number; failures?: number; at?: string;
    last?: {why?: string; changes?: Record<string, number>; reason?: number; line?: string} | null;
};

export type EmotionDebugView = {
    style?: string; updatedAt?: string; seedNote?: string; samples?: EmotionDebugSample[]; leaveLocked?: boolean;
    meters?: DebugMeter[]; brainEval?: DebugBrainEval; params?: DebugParams;
    recentChanges?: EmotionDebugGroup[];
};

const labelOf = (key: string, fallback?: string): string => EMOTION_LABELS[key] || fallback || key;
const deltaClass = (n: number): string => n > 0.0001 ? "is-up" : n < -0.0001 ? "is-down" : "is-flat";

export function renderDebugStats(d: EmotionDebugView): string {
    const p = d.params || {};
    const bands = p.bands || [7000, 7500, 8500];
    const bandNames = ["我有点", "我非常", "我极度"];
    const bandLine = bands.map((b, i) => `${compactNumber(b)} ${bandNames[i] || ""}`).join(" / ");
    const be = d.brainEval;
    let beLine = "小脑建议：未启用";
    if (be) {
        const stateText = be.writing ? (be.processEnabled === false ? "已配置（内核未开启）" : "已接线（会改情绪）")
            : be.enabled ? "阴影（只记不写）" : "未启用";
        const why = be.last?.why ? ` · 上次：${esc(String(be.last.why))}` : "";
        beLine = `小脑建议：${stateText} · 调用 ${Number(be.calls ?? 0)} 次 · 失败 ${Number(be.failures ?? 0)} 次${why}`;
    }
    const halfText = Object.entries(p.halfLife || {})
        .map(([k, v]) => `${labelOf(k)} ${v}m`).join(" · ");
    return `
        <div class="emo-debug-stats">
            <p><b>分段</b> ${esc(bandLine)} <span class="sep">·</span> <b>理智边界</b> ${esc(formatSigned(Number(p.reasonHigh ?? 70), 0))} / ${esc(formatSigned(Number(p.reasonLow ?? -70), 0))} <span class="sep">·</span> 规则 ${Number(p.ruleCount ?? 0)} 条 · 刺激 ${Number(p.stimuliCount ?? 0)} 种 · 采样 ${d.samples?.length || 0} 点</p>
            <p><b>情绪激活</b> 积压/激活半衰期 ${esc(String(p.loadHalfLifeMinutes ?? "—"))}/${esc(String(p.activationHalfLifeMinutes ?? "—"))} 分钟 · 上限 ${esc(String(p.loadMax ?? "—"))} · 基础 ${esc(String(p.activationBase ?? "—"))} · 释放 ${esc(String(p.activationReleaseFraction ?? "—"))}${d.leaveLocked ? " · 离开已锁定" : ""}</p>
            <p>${beLine}</p>
            <p class="detail-sub">半衰期：${esc(halfText || "—")}</p>
        </div>`;
}

export function renderRecentChanges(groups: EmotionDebugGroup[]): string {
    if (!groups || groups.length === 0) {
        return `<div class="emo-changes-panel"><div class="emo-subhead">最近变化</div><p class="emo-empty">还没有触发变化。规则、小脑主情绪或投射写入后，这里会显示每个情绪的前后值与变化量。</p></div>`;
    }
    const shown = groups.slice(0, 24);
    const rows = shown.map((g) => {
        const items = (g.changes || []).map((it) => {
            const key = it.key as DebugEmotionKey;
            const color = EMOTION_DEBUG_COLORS[key] || "#6f879f";
            const dir = deltaClass(it.displayDelta);
            return `<div class="emo-change-row kind-${esc(it.kind)}" style="--emo-color:${color}">
                <span class="emo-kind-tag">${esc(kindLabel(it.kind))}</span>
                <b class="emo-change-name"><i></i>${esc(labelOf(it.key, it.name))}</b>
                <span class="emo-change-values">${esc(formatSigned(it.displayBefore, 1))} → ${esc(formatSigned(it.displayAfter, 1))}</span>
                <span class="emo-change-delta ${dir}">${esc(formatSigned(it.displayDelta, 1))}</span>
                <span class="emo-internal">内部 ${compactNumber(it.before)} → ${compactNumber(it.after)}</span>
            </div>`;
        }).join("");
        const rd = Number(g.reasonAfter) - Number(g.reasonBefore);
        const reason = Math.abs(rd) > 0.0001
            ? `<span class="emo-reason-change">理智 ${esc(formatSigned(g.reasonBefore, 1))} → ${esc(formatSigned(g.reasonAfter, 1))} <b class="${deltaClass(rd)}">${esc(formatSigned(rd, 1))}</b></span>` : "";
        return `<div class="emo-change-group">
            <div class="emo-change-head"><span class="emo-change-time">${esc(debugClock(g.at))}</span><span class="emo-source-tag">${esc(debugSourceLabel(g.source))}</span>${g.why ? `<span class="emo-change-why">${esc(g.why)}</span>` : ""}${reason}</div>
            <div class="emo-change-items">${items}</div>
        </div>`;
    }).join("");
    const more = groups.length > shown.length ? `<p class="emo-more">仅显示最近 ${shown.length} 组，共 ${groups.length} 组。</p>` : "";
    return `<div class="emo-changes-panel"><div class="emo-subhead">最近变化 <span>最新在上 · 数值为显示轴（1 位小数）</span></div><div class="emo-changes">${rows}</div>${more}</div>`;
}

export function renderTrendGrid(meters: DebugMeter[]): string {
    const cards = meters.map((m) => {
        const color = EMOTION_DEBUG_COLORS[m.key as DebugEmotionKey] || "#6f879f";
        const baseDisplay = rawToEmotionDisplay(m.base);
        const rel = m.display - baseDisplay;
        return `<div class="emo-trend-card" style="--emo-color:${color}" data-emotion="${esc(m.key)}">
            <div class="emo-trend-head">
                <span class="emo-trend-name"><i></i>${esc(labelOf(m.key, m.name))}</span>
                <span class="emo-trend-value">${esc(formatSigned(m.display, 1))}</span>
                <span class="emo-trend-rel ${deltaClass(rel)}">较基线 ${esc(formatSigned(rel, 1))}</span>
            </div>
            <canvas class="emo-spark" id="emo-spark-${esc(m.key)}" width="300" height="86"></canvas>
        </div>`;
    }).join("");
    return `<div class="emo-trends-panel"><div class="emo-subhead">12 情绪趋势 <span>各自缩放 · 变化即时落点 · 虚线为基线/接近的阈值</span></div><div class="emo-trends">${cards}</div></div>`;
}

export function renderMeterTable(meters: DebugMeter[], groups: EmotionDebugGroup[]): string {
    const last = new Map<string, {delta: number; source: string}>();
    for (const g of groups || []) {
        for (const it of g.changes || []) {
            if (!last.has(it.key)) last.set(it.key, {delta: it.displayDelta, source: debugSourceLabel(g.source)});
        }
    }
    const rows = meters.map((m) => {
        const rel = m.value - m.base;
        const recent = last.get(m.key);
        const recentHtml = recent
            ? `<span class="${deltaClass(recent.delta)}">${esc(formatSigned(recent.delta, 1))}</span> <span class="emo-recent-source">${esc(recent.source)}</span>`
            : "—";
        const color = EMOTION_DEBUG_COLORS[m.key as DebugEmotionKey] || "#6f879f";
        return `<tr>
            <td><span class="emo-table-name"><i style="background:${color}"></i>${esc(labelOf(m.key, m.name))}</span></td>
            <td>${compactNumber(m.base)}</td><td>${compactNumber(m.value)}</td>
            <td class="${deltaClass(rel)}">${esc(formatSigned(rel, 1))}</td>
            <td>${esc(formatSigned(m.display, 1))}</td><td>${recentHtml}</td>
            <td>${compactNumber(m.load)}</td><td>${Math.round(Number(m.activation) * 100)}%</td>
        </tr>`;
    }).join("");
    return `<div class="emo-table-wrap"><table class="emo-meters">
        <thead><tr><th>情绪</th><th>基线</th><th>当前</th><th>较基线(内部)</th><th>显示</th><th>最近变化(显示)</th><th>积压</th><th>激活</th></tr></thead>
        <tbody>${rows}</tbody>
    </table></div>`;
}

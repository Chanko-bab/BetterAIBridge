// #控制面板 · #设置
// 设置 · 详细页里的「情绪调试（开发）」：只给开发看的分段/半衰期/曲线，读数不写回。
import {AppService} from "../../../bindings/betteraibridge";
import {EMOTION_LABELS, drawEmotionChart, esc, settle} from "../shell/core";
import {formatSigned} from "../../emotion-visual/ui/emotion-display";

type EmotionDebugView = {
    style?: string;
    updatedAt?: string;
    samples?: Array<{ at: number; values: Record<string, number>; reason: number }>;
    leaveLocked?: boolean;
    meters?: Array<{
        key: string;
        name: string;
        base: number;
        value: number;
        display: number;
        load: number;
        activation: number;
    }>;
    brainEval?: {
        enabled?: boolean;
        shadow?: boolean;
        writing?: boolean;
        processEnabled?: boolean;
        calls?: number;
        failures?: number;
        at?: string;
        last?: { why?: string; changes?: Record<string, number>; reason?: number; line?: string } | null;
    };
    params?: {
        halfLife?: Record<string, number>;
        bands?: number[];
        promptEnter?: number;
        promptExit?: number;
        promptHold?: number;
        promptEveryMinutes?: number;
        reasonHigh?: number;
        reasonLow?: number;
        ruleCount?: number;
        stimuliCount?: number;
        loadHalfLifeMinutes?: number;
        loadMax?: number;
        activationHalfLifeMinutes?: number;
        activationBase?: number;
        activationReleaseFraction?: number;
        activationReleasePerVisible?: number;
        activationReleasePerLoad?: number;
    };
};

const loadEmotionDebug = async (): Promise<void> => {
    const host = document.getElementById("debug-body");
    if (!host) return;
    let d: EmotionDebugView | null = null;
    try {
        d = (await settle(AppService.EmotionDebug())) as unknown as EmotionDebugView | null;
    } catch {
        d = null;
    }
    if (!host.isConnected) return;
    if (!d || !d.params) {
        host.innerHTML = `<p class="detail-sub">读不到调试数据（内核可能没起）。</p>`;
        return;
    }
    const p = d.params;
    const samples = d.samples || [];
    const halfText = Object.entries(p.halfLife || {})
        .map(([k, v]) => `${EMOTION_LABELS[k] || k} ${v}m`)
        .join(" · ");
    const meters = d.meters || [];
    const active = meters
        .filter((m) => Number(m.activation ?? 0) > 0.005)
        .sort((a, b) => Number(b.activation) - Number(a.activation))
        .slice(0, 4)
        .map((m) => `${esc(m.name || EMOTION_LABELS[m.key] || m.key)} ${Math.round(Number(m.activation) * 100)}%`)
        .join(" · ");
    const actLine =
        `情绪激活：${active || "当前没有激活中的情绪（等待事件）"}` +
        ` · 积压/激活半衰期 ${esc(String(p.loadHalfLifeMinutes ?? "—"))}/${esc(String(p.activationHalfLifeMinutes ?? "—"))} 分钟` +
        ` · 上限 ${esc(String(p.loadMax ?? "—"))} · 基础 ${esc(String(p.activationBase ?? "—"))}` +
        ` · 释放 ${esc(String(p.activationReleaseFraction ?? "—"))}` +
        (d.leaveLocked ? " · 离开已锁定" : "");
    const meterRows = meters
        .map(
            (m) =>
                `<tr><td>${esc(m.name || EMOTION_LABELS[m.key] || m.key)}</td><td>${Number(m.base).toFixed(0)}</td><td>${Number(m.value).toFixed(0)}</td><td>${formatSigned(Number(m.display ?? 0), 1)}</td><td>${Number(m.load).toFixed(0)}</td><td>${Math.round(Number(m.activation) * 100)}%</td></tr>`,
        )
        .join("");
    const be = d.brainEval;
    let beLine = "小脑建议：未启用";
    if (be) {
        const stateText = be.writing
            ? be.processEnabled === false
                ? "已配置（内核未开启）"
                : "已接线（会改情绪）"
            : be.enabled
              ? "阴影（只记不写）"
              : "未启用";
        const lastWhy = be.last?.why ? ` · 上次：${esc(String(be.last.why))}` : "";
        beLine = `小脑建议：${stateText} · 调用 ${Number(be.calls ?? 0)} 次 · 失败 ${Number(be.failures ?? 0)} 次${lastWhy}`;
    }
    host.innerHTML = `
        <p class="mem-line">
            <span>分段 +20 我有点 / +25 我非常 / +35 我极度</span>
            <span>理智 ${p.reasonHigh ?? "—"} / ${p.reasonLow ?? "—"}</span>
            <span>规则 ${p.ruleCount ?? 0} 条 · 刺激 ${p.stimuliCount ?? 0} 种</span>
            <span>${samples.length} 个点</span>
        </p>
        <p class="mem-line"><span>${actLine}</span></p>
        <p class="detail-sub">${beLine}</p>
        <p class="detail-sub">半衰期：${esc(halfText || "—")}</p>
        <table class="emo-meters">
            <thead><tr><th>情绪</th><th>基线</th><th>当前</th><th>显示</th><th>积压</th><th>激活</th></tr></thead>
            <tbody>${meterRows || `<tr><td colspan="6">暂无</td></tr>`}</tbody>
        </table>
        <canvas id="emo-chart" class="emo-chart" width="900" height="170"></canvas>
        <p class="detail-sub">红=愤怒 · 绿=开心 · 蓝=难过 · 紫=爱意；虚线是 +20 / +25 / +35，横轴每个点一分钟。</p>
    `;
    const cv = document.getElementById("emo-chart") as HTMLCanvasElement | null;
    if (cv) drawEmotionChart(cv, samples);
};

export const debugSection = (): string => `
    <section class="detail-band debug-band">
        <div class="band-head">
            <h3>情绪调试（开发）</h3>
            <button class="mini-btn" id="debug-refresh">刷新</button>
        </div>
        <div id="debug-body"><p class="detail-sub">读取中…</p></div>
    </section>`;

export const bindDebug = (): void => {
    document.getElementById("debug-refresh")?.addEventListener("click", () => {
        void loadEmotionDebug();
    });
    void loadEmotionDebug();
};

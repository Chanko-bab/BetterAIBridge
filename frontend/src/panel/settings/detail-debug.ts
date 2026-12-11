// 设置 · 详细页里的「情绪调试（开发）」：只给开发看的分段/半衰期/曲线，读数不写回。
import {AppService} from "../../../bindings/betteraibridge";
import {EMOTION_LABELS, drawEmotionChart, esc, settle} from "../core";

type EmotionDebugView = {
    style?: string;
    updatedAt?: string;
    samples?: Array<{ at: number; values: Record<string, number>; reason: number }>;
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
    host.innerHTML = `
        <p class="mem-line">
            <span>分段 7000 我有点 / 7500 我非常 / 8500 我极度</span>
            <span>理智 ${p.reasonHigh ?? "—"} / ${p.reasonLow ?? "—"}</span>
            <span>规则 ${p.ruleCount ?? 0} 条 · 刺激 ${p.stimuliCount ?? 0} 种</span>
            <span>${samples.length} 个点</span>
        </p>
        <p class="detail-sub">半衰期：${esc(halfText || "—")}</p>
        <canvas id="emo-chart" class="emo-chart" width="900" height="170"></canvas>
        <p class="detail-sub">红=愤怒 · 绿=开心 · 蓝=难过 · 紫=爱意；虚线是 7000 / 7500 / 8500，横轴每个点一分钟。</p>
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

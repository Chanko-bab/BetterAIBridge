// #控制面板 · #设置
// 设置·详细页「情绪调试（开发）」：只读。展示最近变化明细、12 条独立趋势小图
// 与当前快照表；所有数据来自 AppService.EmotionDebug()，不写回情绪状态。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, settle} from "../shell/core";
import {drawEmotionSparkline} from "../../emotion-visual/ui/emotion-debug-view";
import {
    renderDebugStats,
    renderMeterTable,
    renderRecentChanges,
    renderTrendGrid,
    type EmotionDebugView,
} from "./detail-debug-render";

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
    const samples = d.samples || [];
    const meters = d.meters || [];
    const groups = d.recentChanges || [];
    const bands = d.params.bands || [7000, 7500, 8500];
    host.innerHTML = `
        ${renderDebugStats(d)}
        ${renderRecentChanges(groups)}
        ${renderTrendGrid(meters)}
        <div class="emo-subhead">当前快照 <span>内部值 0–10000；显示轴供人看</span></div>
        ${renderMeterTable(meters, groups)}
        <p class="detail-sub">小图：每个情绪独立缩放，显示该情绪自己的变化；灰色虚线是基线，靠近时才标 7000/7500/8500 阈值。完整历史：${esc(d.seedNote || "变化时即时采点，最多 600 点，重启清零。")}</p>`;
    for (const m of meters) {
        const cv = document.getElementById(`emo-spark-${m.key}`) as HTMLCanvasElement | null;
        if (cv) drawEmotionSparkline(cv, m.key, samples, m.base, bands);
    }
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

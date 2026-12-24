// #控制面板 · #设置
// 设置 · 记忆区：只读统计 + 三个动作（整理一次 / 导出 / 打开目录）。
// 统计口径来自 MemoryStats：内核没起时只有一句“还没启动”。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, fmtBytes, toast} from "../shell/core";

type MemoryStatsView = {
    started: boolean;
    stats: {
        files: number; bytes: number; lines: number; oldestDay: string; newestDay: string;
        entries?: number; days?: number; digests?: number;
        timelineEntries?: number; legacyLines?: number; legacyMine?: number; legacyDaily?: number;
    };
    digest: string;
    layers?: {
        layers?: Record<string, number>;
        entries?: number; days?: number; timelineEntries?: number; legacyLines?: number;
        functions?: { module?: string; function: string; count: number; days?: number }[];
        catalog?: string; catalogDays?: number;
        recallAttempts?: number; recallHits?: number; recallRule?: number; recallModel?: number; recallClarify?: number;
    };
};

/** “XX的记忆”里的 XX；空名沿用旧称“我”，与后端导出回退一致。 */
const exportOwner = (agentName: string): string => agentName.trim() || "我";

export const memorySection = (agentName = ""): string => `
    <div class="card">
        <h2 class="card-title">记忆与归档</h2>
        <div class="mem-stats" id="mem-stats">
            <div><span>天数</span><b>—</b></div>
        </div>
        <pre class="digest-preview" id="mem-digest">还没有摘要。</pre>
        <div class="muted">记忆总目（按功能 / 按日期）</div>
        <pre class="digest-preview" id="mem-catalog">还没有总目。</pre>
        <div class="form-actions">
            <button class="btn" id="mem-digest-now">立即整理一次</button>
            <button class="btn ghost" id="mem-export">导出${esc(exportOwner(agentName))}的记忆</button>
            <button class="btn ghost" id="mem-open">打开记忆目录</button>
            <button class="btn ghost" id="mem-refresh">刷新</button>
            <span class="muted" id="mem-status"></span>
        </div>
    </div>`;

const loadMemory = async (): Promise<void> => {
    const stats = document.getElementById("mem-stats")!;
    const digest = document.getElementById("mem-digest")!;
    const catalog = document.getElementById("mem-catalog")!;
    const status = document.getElementById("mem-status")!;
    try {
        const info = await AppService.MemoryStats() as unknown as MemoryStatsView;
        if (!info.started) {
            stats.innerHTML = `<div><span>状态</span><b>内核还没启动</b></div>`;
            digest.textContent = "还没有摘要。";
            catalog.textContent = "还没有总目。";
            return;
        }
        const s = info.stats || ({} as MemoryStatsView["stats"]);
        const l = info.layers || ({} as NonNullable<MemoryStatsView["layers"]>);
        // 统一口径：记忆条数 = 时间线条目 + 旧日志行（与存档预检/报告同一个数）。
        const entries = s.entries ?? s.lines ?? 0;
        const timelineEntries = s.timelineEntries ?? 0;
        const legacyLines = s.legacyLines ?? 0;
        const breakdown = legacyLines > 0 ? `时间线 ${timelineEntries} + 旧日志 ${legacyLines}` : (timelineEntries > 0 ? `时间线 ${timelineEntries}` : "");
        const rows: [string, string][] = [
            ["记忆条数", `${entries} 条${breakdown ? `（${breakdown}）` : ""}`],
            ["天数", `${s.days ?? 0} 天`],
            ["大小", fmtBytes(Number(s.bytes || 0))],
            ["范围", s.oldestDay ? `${s.oldestDay} → ${s.newestDay}` : "还没有记忆"],
            ["层数", `${s.files ?? 0} 层`],
        ];
        const counts = l.layers || {};
        const older = ["一月前", "几月前", "一年前", "几年前", "很久以前"]
            .reduce((n, name) => n + Number(counts[name] || 0), 0);
        const layerCards: [string, string, string][] = [
            ["今天", `${counts["今天"] ?? 0} 条`, "直接读"],
            ["最近", `${counts["最近"] ?? 0} 条`, "今天之前的 7 天 · 直接读"],
            ["一月内", `${counts["一月内"] ?? 0} 条`, "8–<30 天 · 只有回忆能查"],
            ["一月前及更早", `${older} 条`, "只有回忆能查"],
        ];
        // 按功能/来源的总目：与 [回忆] 里问「总目」看到的是同一份排序。
        const fnLabels = (l.functions || []).map((f) => {
            const label = !f.module || f.module === "BAB" || f.module === "未分" ? f.function : `${f.module}·${f.function}`;
            return `${label} ${f.count} 条`;
        });
        const fnLine = fnLabels.length > 0 ? `<p class="mem-recall">按功能：${esc(fnLabels.join(" · "))}</p>` : "";
        const reconcile = legacyLines > 0
            ? `<p class="mem-recall">层卡片只数时间线（${timelineEntries} 条）；记忆条数另含保留的旧日志 ${legacyLines} 行。</p>`
            : "";
        const catalogHint = `<p class="mem-recall">在 [回忆] 窗口问「总目」看日期/功能总目，或直接问某一天（如 2026年12月10日、上个月）。</p>`;
        stats.innerHTML =
            `<div class="kv-grid">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>` +
            `<div class="mem-cards">${layerCards.map(([k, v, sub]) => `<div class="mem-card"><span>${esc(k)}</span><b>${esc(v)}</b><i>${esc(sub)}</i></div>`).join("")}</div>` +
            reconcile + fnLine + catalogHint +
            `<p class="mem-recall">回忆命中 ${esc(`${l.recallHits ?? 0}/${l.recallAttempts ?? 0}（规则 ${l.recallRule ?? 0} · 模型 ${l.recallModel ?? 0} · 澄清 ${l.recallClarify ?? 0}）`)}</p>`;
        digest.textContent = (info.digest || "").trim() || "还没有摘要。";
        catalog.textContent = (l.catalog || "").trim() || "还没有总目。";
        status.textContent = "";
    } catch (err) {
        status.textContent = String(err);
    }
};

export const bindMemory = (): void => {
    document.getElementById("mem-digest-now")!.addEventListener("click", async () => {
        const btn = document.getElementById("mem-digest-now") as HTMLButtonElement;
        const status = document.getElementById("mem-status")!;
        btn.disabled = true;
        status.textContent = "整理中…（要调用模型，可能要几十秒）";
        try {
            const r = await AppService.DigestMemoryNow() as unknown as { skipped: boolean; reason?: string; digest?: string };
            const msg = r.skipped ? `这次没整理：${r.reason || "还没有新的流水"}` : (r.digest || "已整理");
            await loadMemory();
            document.getElementById("mem-status")!.textContent = msg;
        } catch (err) {
            status.textContent = String(err);
        } finally {
            btn.disabled = false;
        }
    });
    document.getElementById("mem-export")!.addEventListener("click", async () => {
        const status = document.getElementById("mem-status")!;
        try {
            const path = await AppService.ExportMineMarkdown() as unknown as string;
            status.textContent = `已导出：${path}`;
            toast(`已导出到 ${path}`);
        } catch (err) {
            status.textContent = String(err);
        }
    });
    document.getElementById("mem-open")!.addEventListener("click", async () => {
        try { await AppService.OpenMemoryDir(); } catch (err) { toast(String(err)); }
    });
    document.getElementById("mem-refresh")!.addEventListener("click", () => void loadMemory());
    void loadMemory();
};

// 设置 · 记忆区：只读统计 + 三个动作（整理一次 / 导出 / 打开目录）。
// 统计口径来自 MemoryStats：内核没起时只有一句“还没启动”。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, fmtBytes, toast} from "../core";

type MemoryStatsView = {
    started: boolean;
    stats: { files: number; bytes: number; lines: number; oldestDay: string; newestDay: string };
    digest: string;
    layers?: {
        windowLines: number; windowChars: number; dailyFiles: number; mineEntries: number;
        flushes: number; mineFolds: number; failures: number;
        recallAttempts?: number; recallHits?: number; recallRule?: number; recallModel?: number; recallClarify?: number;
        lastRotation?: string; lastAt?: string; enabled?: boolean; useModel?: boolean;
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
    const status = document.getElementById("mem-status")!;
    try {
        const info = await AppService.MemoryStats() as unknown as MemoryStatsView;
        if (!info.started) {
            stats.innerHTML = `<div><span>状态</span><b>内核还没启动</b></div>`;
            digest.textContent = "还没有摘要。";
            return;
        }
        const s = info.stats || ({} as MemoryStatsView["stats"]);
        const l = info.layers || ({} as NonNullable<MemoryStatsView["layers"]>);
        const rows: [string, string][] = [
            ["天数", `${s.files ?? 0} 天`],
            ["行数", `${s.lines ?? 0} 行`],
            ["大小", fmtBytes(Number(s.bytes || 0))],
            ["范围", s.oldestDay ? `${s.oldestDay} → ${s.newestDay}` : "还没有记忆"],
        ];
        const layerCards: [string, string, string][] = [
            ["在读日志", `${l.windowLines ?? 0} 条`, `${l.windowChars ?? 0} 字`],
            ["日志摘要", `${l.dailyFiles ?? 0} 天`, "前天 · 昨天 · 今天"],
            ["我的记忆", `${l.mineEntries ?? 0} 条`, "只增不删"],
            ["上次整理", l.lastRotation || "还没滚动过", l.enabled === false ? "压缩已关" : "每天 00:00"],
        ];
        stats.innerHTML =
            `<div class="kv-grid">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>` +
            `<div class="mem-cards">${layerCards.map(([k, v, sub]) => `<div class="mem-card"><span>${esc(k)}</span><b>${esc(v)}</b><i>${esc(sub)}</i></div>`).join("")}</div>` +
            `<p class="mem-recall">回忆命中 ${esc(`${l.recallHits ?? 0}/${l.recallAttempts ?? 0}（规则 ${l.recallRule ?? 0} · 模型 ${l.recallModel ?? 0} · 澄清 ${l.recallClarify ?? 0}）`)}</p>`;
        digest.textContent = (info.digest || "").trim() || "还没有摘要。";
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

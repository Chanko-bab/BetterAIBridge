// 标定模态：预提取（秒级）→ 深提取（逐条）→ 对接 → 验证 → 可选 AI 补全。
import {Call} from "@wailsio/runtime";
import {checkCalib, finalize, summarize, toCalib, toMarkdown} from "../../tether/probe";
import type {ProbeTable} from "../../tether/probe";
import {runPreExtract, runDeepExtract} from "../../tether/probeRunner";
import {buildPrompt, capturePairs, mergeWiringRows, parseWiringResult} from "../../tether/wiring";
import type {WiringManifest} from "../../tether/wiring";
import type {Live2DModelInfo} from "../../../bindings/betteraibridge/models";
import type {Live2DStageHandle} from "../../live2d-stage";
import {esc, toast} from "../core";
import {calibKey, clearCalib, closeCalibModals, copyText, live2dModelName, loadSavedTable} from "./storage";

export type CalibModalDeps = {
    stage: () => Live2DStageHandle | null;
    openWiring: (info: Live2DModelInfo) => void;
    openCalib: (info: Live2DModelInfo, opts?: {fresh?: boolean; withAI?: boolean}) => void;
};

export function openCalibModal(
    info: Live2DModelInfo,
    opts: {fresh?: boolean; withAI?: boolean},
    deps: CalibModalDeps,
): void {
    closeCalibModals();
    const stage = deps.stage();
    if (!stage || !stage.isReady) {
        toast("先等立绘加载完再标定");
        return;
    }
    const device = stage.probe;
    const meta = { slug: live2dModelName(info), modelHash: info.model3 };
    let table: ProbeTable;
    try {
        table = runPreExtract(device, meta);
    } catch (err) {
        toast(`预提取失败：${String(err)}`);
        return;
    }
    const okRows = table.rows.filter((r) => r.status === "ok" || r.status === "alias");
    const missRows = table.rows.filter((r) => r.status === "missing");
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    backdrop.innerHTML = `
        <div class="modal calib-modal">
            <h3>导入 · 参数对接</h3>
            <p>已从「${esc(meta.slug)}」读出 ${okRows.length}/${table.summary.total} 个自由度。</p>
            <div class="calib-draft">
                <div><b>已识别</b><span>${okRows.map((r) => `${esc(r.cn)}<em>${esc(r.actual)}</em>`).join("")}</span></div>
                ${missRows.length
                    ? `<div class="is-miss"><b>缺失</b><span>${missRows.map((r) => esc(r.cn)).join("、")}（${missRows.length} 个）</span></div>`
                    : ""}
            </div>
            <p class="calib-hint">逐条手动对齐请用立绘面板里的「接线」（可随时打开、改一行、自动保存）。</p>
            <div class="calib-progress" hidden></div>
            <div class="modal-actions">
                <button class="btn" data-calib-cancel>取消</button>
                <button class="btn primary" data-calib-start>开始对接</button>
            </div>
        </div>`;
    document.body.appendChild(backdrop);
    /** 「生成探测包」落盘目录与 manifest（AI 回合要读它）。 */
    let packedDir = "";
    let packedManifest: WiringManifest | null = null;
    const close = () => backdrop.remove();
    const prog = backdrop.querySelector<HTMLElement>(".calib-progress")!;
    const startBtn = backdrop.querySelector<HTMLButtonElement>("[data-calib-start]")!;
    const cancelBtn = backdrop.querySelector<HTMLButtonElement>("[data-calib-cancel]")!;
    cancelBtn.addEventListener("click", close);
    backdrop.addEventListener("click", (ev) => {
        if (ev.target === backdrop) close();
    });

    const rowsHtml = (rows: ProbeTable["rows"]) => rows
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

    const tableHtmlOf = (rows: ProbeTable["rows"]) => `
        <div class="calib-table-wrap">
            <table class="calib-table">
                <thead><tr><th>线·DOF</th><th>绑定参数</th><th>e / f / g</th><th>负号 · 来源</th><th>满幅可见</th></tr></thead>
                <tbody>${rowsHtml(rows)}</tbody>
            </table>
        </div>`;

    // 已有持久化标定：先回显（作为基线），可「重新标定」或「清除标定」。
    const saved = opts.fresh ? null : loadSavedTable(info);
    if (saved) {
        const checks = checkCalib(saved);
        const verified = checks.filter((c) => c.ok).length;
        const when = saved.generatedAt ? new Date(saved.generatedAt).toLocaleString() : "—";
        backdrop.innerHTML = `
            <div class="modal calib-modal is-result">
                <h3>已存标定</h3>
                <p>${esc(summarize(saved))} · 存于 ${esc(when)}</p>
                <div class="calib-facts">
                    <span>几何→参数三档验证 ${verified}/${checks.length}</span>
                    <span>换模型自动失效 · 可手动清除</span>
                </div>
                ${tableHtmlOf(saved.rows)}
                <div class="modal-actions">
                    <button class="btn danger" data-calib-clear>清除标定</button>
                    <button class="btn" data-calib-wiring>改一行</button>
                    <button class="btn" data-calib-redo>重新标定</button>
                    <button class="btn primary" data-calib-done>完成</button>
                </div>
            </div>`;
        backdrop.querySelector("[data-calib-done]")?.addEventListener("click", close);
        backdrop.querySelector("[data-calib-wiring]")?.addEventListener("click", () => {
            backdrop.remove();
            deps.openWiring(info);
        });
        backdrop.querySelector("[data-calib-redo]")?.addEventListener("click", () => {
            backdrop.remove();
            deps.openCalib(info, { fresh: true, withAI: true });
        });
        backdrop.querySelector("[data-calib-clear]")?.addEventListener("click", () => {
            // 不做二次确认：确认条会挂在侧栏、被 Modal 挡住看不见；标定可随时重测。
            clearCalib(info, stage);
            toast("标定已清除");
            backdrop.remove();
        });
        (window as unknown as { __babCalib?: ProbeTable }).__babCalib = saved;
        return;
    }

    const showResult = (deep: ProbeTable, checks: ReturnType<typeof checkCalib>) => {
        const verified = checks.filter((c) => c.ok).length;
        const absent = deep.rows.filter((r) => r.status === "missing").length;
        const weak = deep.rows.filter(
            (r) => r.status !== "missing" && r.status !== "stage" && (r.polSource === "semantic" || r.vis < 0.02),
        );
        const pass = verified === checks.length && absent === 0;
        const verdict = pass ? "已对接并验证通过" : `部分完成：${verified}/${checks.length} 行通过，缺失 ${absent} 行`;
        const tableHtml = rowsHtml(deep.rows);
        const weakHtml = weak.length
            ? `<details class="calib-weak"><summary>待人工确认 ${weak.length} 行</summary><span>${weak.map((r) => esc(r.cn)).join("、")}</span></details>`
            : "";
        const aiHtml = opts.withAI
            ? `<div class="calib-ai">
                    <div class="calib-ai-head">AI 补全（保姆）</div>
                    <p class="calib-ai-note">先生成探测包（左右极值对照图），再让视觉模型逐行看图判定；建议逐行列出，采纳结果会覆盖同源行。</p>
                    <div class="calib-facts"><span data-ai-status>尚未生成探测包</span></div>
                    <div class="calib-ai-actions">
                        <button class="btn" data-ai-pack>生成探测包</button>
                        <button class="btn" data-ai-run>AI 补全（保姆）</button>
                        <button class="btn" data-ai-clear>清理探测缓存</button>
                    </div>
                </div>`
            : "";
        backdrop.innerHTML = `
            <div class="modal calib-modal is-result">
                <h3>${pass ? "对接完成" : "对接结果"}</h3>
                <p>${esc(verdict)}</p>
                <div class="calib-facts">
                    <span>${esc(summarize(deep))}</span>
                    <span>几何→参数三档验证 ${verified}/${checks.length}</span>
                </div>
                ${weakHtml}
                <div class="calib-table-wrap">
                    <table class="calib-table">
                        <thead><tr><th>线·DOF</th><th>绑定参数</th><th>e / f / g</th><th>负号 · 来源</th><th>满幅可见</th></tr></thead>
                        <tbody>${tableHtml}</tbody>
                    </table>
                </div>
                ${aiHtml}
                <div class="modal-actions">
                    <button class="btn" data-calib-copy>复制标定表</button>
                    <button class="btn primary" data-calib-done>完成</button>
                </div>
            </div>`;
        backdrop.querySelector("[data-calib-done]")?.addEventListener("click", close);
        backdrop.querySelector("[data-calib-copy]")?.addEventListener("click", async () => {
            const md = `${toMarkdown(deep)}\n\n验证：${checks
                .map((c) => `${c.key} ${c.ok ? "ok" : `FAIL ${c.detail}`}`)
                .join("\n")}`;
            const ok = await copyText(md);
            toast(ok ? "标定表已复制（Markdown）" : "复制失败，可在控制台 __babCalib 取");
        });
        (window as unknown as { __babCalib?: ProbeTable }).__babCalib = deep;
        if (!opts.withAI) return;

        const aiStatus = (text: string) => {
            const span = backdrop.querySelector("[data-ai-status]");
            if (span) span.textContent = text;
        };
        backdrop.querySelector("[data-ai-pack]")?.addEventListener("click", async (ev) => {
            const btn = ev.currentTarget as HTMLButtonElement;
            if (btn.disabled) return;
            btn.disabled = true;
            try {
                aiStatus("拍图…");
                const packed = await capturePairs(device, deep, {
                    slug: meta.slug,
                    modelFile: info.model3,
                    visionModel: "",
                }, (done, total) => aiStatus(`拍图 ${done}/${total}`));
                const files = [
                    {path: "base.jpg", dataURL: packed.baseDataURL},
                    ...packed.pairs.map((p) => ({path: p.path, dataURL: p.dataURL})),
                ];
                aiStatus("写盘…");
                const savedPack = (await Call.ByName("main.AppService.SaveProbeBatch", {
                    modelHash: packed.manifest.modelHash,
                    modelFile: info.model3,
                    slug: meta.slug,
                    manifest: JSON.stringify(packed.manifest, null, 2),
                    prompt: buildPrompt(),
                    runAt: "",
                    files,
                })) as { dir: string; files: number; bytes: number };
                const stat = (await Call.ByName("main.AppService.ProbeCacheStat")) as { bytes: number; runs: number };
                packedDir = savedPack.dir;
                packedManifest = packed.manifest;
                aiStatus(`已生成 ${savedPack.files} 张 · 缓存 ${stat.runs} 次 / ${(stat.bytes / 1048576).toFixed(1)} MB`);
                toast(`探测包已生成（${savedPack.files} 张）`);
            } catch (err) {
                aiStatus("生成失败");
                toast(`生成探测包失败：${String(err)}`);
            } finally {
                btn.disabled = false;
            }
        });
        backdrop.querySelector("[data-ai-run]")?.addEventListener("click", async (ev) => {
            const btn = ev.currentTarget as HTMLButtonElement;
            if (btn.disabled) return;
            if (!packedDir || !packedManifest) {
                toast("先生成一次探测包，再让保姆看图");
                return;
            }
            btn.disabled = true;
            try {
                aiStatus("保姆看图…");
                const reply = (await Call.ByName("main.AppService.RunNannyWiring", packedDir)) as {
                    text: string; model: string; durationMs: number;
                };
                const parsed = parseWiringResult(reply.text, packedManifest);
                if (parsed.rows.length === 0) {
                    aiStatus("保姆没给出可用的行（raw 见 result.json）");
                    return;
                }
                const merged = mergeWiringRows(deep.rows, parsed.rows);
                const next = finalize({
                    ...deep,
                    mode: "ai",
                    generatedAt: new Date().toISOString(),
                    rows: merged,
                });
                stage.setCalib(toCalib(next));
                try {
                    localStorage.setItem(calibKey(info), JSON.stringify(next));
                } catch {
                    // 存不下只影响下次启动。
                }
                const adopted = merged.filter((r) => r.note.startsWith("AI") && !r.note.includes("未采纳") && !r.note.includes("保留实测")).length;
                const flagged = merged.filter((r) => r.note.includes("未采纳") || r.note.includes("保留实测")).length;
                toast(`AI 建议 ${parsed.rows.length} 行（采纳 ${adopted} 行，只留提示 ${flagged} 行）`);
                showResult(next, checkCalib(next));
                const again = backdrop.querySelector("[data-ai-status]");
                if (again) again.textContent = `AI 建议 ${parsed.rows.length} 行 · 采纳 ${adopted} 行 · 只留提示 ${flagged} 行`;
            } catch (err) {
                aiStatus("AI 失败");
                toast(`AI 补全失败：${String(err)}`);
            } finally {
                btn.disabled = false;
            }
        });
        backdrop.querySelector("[data-ai-clear]")?.addEventListener("click", async (ev) => {
            const btn = ev.currentTarget as HTMLButtonElement;
            if (btn.disabled) return;
            btn.disabled = true;
            try {
                const before = (await Call.ByName("main.AppService.ProbeCacheStat")) as { bytes: number; runs: number };
                await Call.ByName("main.AppService.ClearProbeCache");
                const freed = Math.max(0, before.bytes) / 1048576;
                aiStatus(`已清理 ${before.runs} 次 · 释放 ${freed.toFixed(1)} MB`);
                toast(`已清理探测缓存：释放 ${freed.toFixed(1)} MB`);
            } catch (err) {
                toast(`清理失败：${String(err)}`);
            } finally {
                btn.disabled = false;
            }
        });
    };

    startBtn.addEventListener("click", async () => {
        startBtn.disabled = true;
        cancelBtn.disabled = true;
        prog.hidden = false;
        prog.innerHTML = `<div class="calib-progress-head">深提取中…</div>`;
        try {
            const deep = await runDeepExtract(device, table, (p) => {
                prog.innerHTML = `
                    <div class="calib-progress-head">深提取中 · 第 ${p.index + 1}/${p.total} 条</div>
                    <div class="calib-progress-row">${esc(p.cn)}</div>
                    <div class="calib-progress-sub">写极值 → 取方向信号 → 像素差验证</div>`;
            });
            prog.innerHTML = `<div class="calib-progress-head">对接中…</div>`;
            const calib = toCalib(deep);
            stage.setCalib(calib);
            prog.innerHTML = `<div class="calib-progress-head">验证中…</div>`;
            const checks = checkCalib(deep);
            try {
                localStorage.setItem(calibKey(info), JSON.stringify(deep));
            } catch {
                // 存不下不影响本次对接，只是下次要重测。
            }
            showResult(deep, checks);
        } catch (err) {
            prog.innerHTML = `<div class="calib-err">深提取失败：${esc(String(err))}</div>`;
            startBtn.disabled = false;
            cancelBtn.disabled = false;
        }
    });
}

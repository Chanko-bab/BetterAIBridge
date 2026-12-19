// 标定入口：预提取（秒级）→ 已有存档则回显 → 否则「开始对接」走深提取 → 结果页。
// 三个视图各自在 calib-saved / calib-result / calib-ai 里，这里只做编排与状态传递。
import {checkCalib, toCalib} from "../../emotion-visual/tether/probe";
import type {ProbeTable} from "../../emotion-visual/tether/probe";
import {runDeepExtract, runPreExtract} from "../../emotion-visual/tether/probeRunner";
import type {Live2DModelInfo} from "../../../bindings/betteraibridge/models";
import {esc, toast} from "../core";
import {calibKey, closeCalibModals, live2dModelName, loadSavedTable} from "./storage";
import {renderSavedCalib} from "./calib-saved";
import {renderResultView} from "./calib-result";
import type {CalibCtx, CalibModalDeps} from "./calib-context";

export type {CalibModalDeps} from "./calib-context";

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
    const close = () => backdrop.remove();
    const prog = backdrop.querySelector<HTMLElement>(".calib-progress")!;
    const startBtn = backdrop.querySelector<HTMLButtonElement>("[data-calib-start]")!;
    const cancelBtn = backdrop.querySelector<HTMLButtonElement>("[data-calib-cancel]")!;
    cancelBtn.addEventListener("click", close);
    backdrop.addEventListener("click", (ev) => {
        if (ev.target === backdrop) close();
    });

    const ctx: CalibCtx = {
        backdrop,
        stage,
        device,
        info,
        meta,
        withAI: !!opts.withAI,
        deps,
        close,
        renderResult: () => {},
        ai: {dir: "", manifest: null},
    };
    ctx.renderResult = (deep, checks) => renderResultView(ctx, deep, checks);

    // 已有持久化标定：先回显（作为基线），可「重新标定」或「清除标定」。
    const saved = opts.fresh ? null : loadSavedTable(info);
    if (saved) {
        renderSavedCalib(ctx, saved);
        return;
    }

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
            ctx.renderResult(deep, checks);
        } catch (err) {
            prog.innerHTML = `<div class="calib-err">深提取失败：${esc(String(err))}</div>`;
            startBtn.disabled = false;
            cancelBtn.disabled = false;
        }
    });
}

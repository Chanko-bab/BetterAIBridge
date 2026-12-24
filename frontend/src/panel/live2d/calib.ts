// #控制面板 · #立绘
// 标定入口：预提取（秒级）→ 已有存档则回显 → 否则「开始对接」走深提取 → 结果页。
// 三个视图各自在 calib-saved / calib-result / calib-ai 里，这里只做编排与状态传递。
import {checkCalib, toCalib} from "../../emotion-visual/tether/probe/index";
import type {ProbeTable} from "../../emotion-visual/tether/probe/index";
import {runDeepExtract, runPreExtract} from "../../emotion-visual/tether/probe/runner";
import type {Live2DModelInfo} from "../../../bindings/betteraibridge/models";
import {esc, toast} from "../shell/core";
import {MOTION_MS} from "../shell/motion";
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
        // 若旧接线模态刚被 closeCalibModals 静默收掉，这里补一次结束，避免遮罩停在“接线中”。
        deps.onClose?.();
        return;
    }
    // 进入接线流程就隐藏立绘并显示“接入中...”（查看标定不注入回调，不在此列）。
    deps.onOpen?.();
    const device = stage.probe;
    const meta = { slug: live2dModelName(info), modelHash: info.model3 };
    let table: ProbeTable;
    try {
        table = runPreExtract(device, meta);
    } catch (err) {
        toast(`预提取失败：${String(err)}`);
        // 进入后很快失败：同样走“结束 → 约 1 秒后恢复”，不能把立绘一直藏着。
        deps.onClose?.();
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
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        backdrop.classList.add("is-leaving");
        deps.onClose?.();
        window.setTimeout(() => backdrop.remove(), MOTION_MS);
    };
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
        // 重试/开始深提取都算重新进入接线中（若还在 1 秒保留期，会取消恢复定时）。
        deps.onOpen?.();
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
            // 深提取失败 = 这次接线结束：1 秒后恢复立绘；错误面板仍在，可重试或取消。
            deps.onClose?.();
        }
    });
}

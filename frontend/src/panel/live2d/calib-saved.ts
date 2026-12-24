// #控制面板 · #立绘
// 已存标定的回显：只读事实 + 清除 / 改一行 / 重新标定三个出口。
import {checkCalib, summarize} from "../../emotion-visual/tether/probe/index";
import type {ProbeTable} from "../../emotion-visual/tether/probe/index";
import {toast} from "../shell/core";
import {esc} from "../shell/core";
import {clearCalib} from "./storage";
import {tableHtmlOf} from "./calib-table";
import type {CalibCtx} from "./calib-context";

export function renderSavedCalib(ctx: CalibCtx, saved: ProbeTable): void {
    const {backdrop, info, stage, deps, close} = ctx;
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
        // 先按正常关闭收尾（通知页面结束当前接线），再进入接线；新接线会取消 1 秒恢复定时。
        close();
        deps.openWiring(info);
    });
    backdrop.querySelector("[data-calib-redo]")?.addEventListener("click", () => {
        close();
        deps.openCalib(info, { fresh: true, withAI: true });
    });
    backdrop.querySelector("[data-calib-clear]")?.addEventListener("click", () => {
        // 不做二次确认：确认条会挂在侧栏、被 Modal 挡住看不见；标定可随时重测。
        clearCalib(info, stage);
        toast("标定已清除");
        close();
    });
    (window as unknown as { __babCalib?: ProbeTable }).__babCalib = saved;
}

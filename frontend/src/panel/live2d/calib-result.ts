// #控制面板 · #立绘
// 深提取的结果页：判定（通过/部分完成）+ 标定表 + 待确认行 + 复制 + AI 补全入口。
import {summarize, toMarkdown} from "../../emotion-visual/tether/probe/index";
import type {CalibCheck, ProbeTable} from "../../emotion-visual/tether/probe/index";
import {esc, toast} from "../shell/core";
import {copyText} from "./storage";
import {tableHtmlOf} from "./calib-table";
import {mountAiWiring} from "./calib-ai";
import type {CalibCtx} from "./calib-context";

export function renderResultView(ctx: CalibCtx, deep: ProbeTable, checks: CalibCheck[]): void {
    const {backdrop, withAI} = ctx;
    const verified = checks.filter((c) => c.ok).length;
    const absent = deep.rows.filter((r) => r.status === "missing").length;
    const weak = deep.rows.filter(
        (r) => r.status !== "missing" && r.status !== "stage" && (r.polSource === "semantic" || r.vis < 0.02),
    );
    const pass = verified === checks.length && absent === 0;
    const verdict = pass ? "已对接并验证通过" : `部分完成：${verified}/${checks.length} 行通过，缺失 ${absent} 行`;
    const tableHtml = tableHtmlOf(deep.rows);
    const weakHtml = weak.length
        ? `<details class="calib-weak"><summary>待人工确认 ${weak.length} 行</summary><span>${weak.map((r) => esc(r.cn)).join("、")}</span></details>`
        : "";
    const aiHtml = withAI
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
            ${tableHtml}
            ${aiHtml}
            <div class="modal-actions">
                <button class="btn" data-calib-copy>复制标定表</button>
                <button class="btn primary" data-calib-done>完成</button>
            </div>
        </div>`;
    backdrop.querySelector("[data-calib-done]")?.addEventListener("click", ctx.close);
    backdrop.querySelector("[data-calib-copy]")?.addEventListener("click", async () => {
        const md = `${toMarkdown(deep)}\n\n验证：${checks
            .map((c) => `${c.key} ${c.ok ? "ok" : `FAIL ${c.detail}`}`)
            .join("\n")}`;
        const ok = await copyText(md);
        toast(ok ? "标定表已复制（Markdown）" : "复制失败，可在控制台 __babCalib 取");
    });
    (window as unknown as {__babCalib?: ProbeTable}).__babCalib = deep;
    if (!withAI) return;
    mountAiWiring(ctx, deep);
}

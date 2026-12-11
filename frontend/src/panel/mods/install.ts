// 安装是两步：先扫描（不碰 modules/），把包需要什么摆出来，没有阻塞项才装。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import type {ModuleCheckView, ModuleView} from "../types";
import {openSheet} from "./sheet";

export const showModuleInstall = async (
    path: string,
    check: ModuleCheckView,
    reload: () => Promise<void>,
): Promise<void> => {
    const reqs = check.requirements || [];
    const rows = reqs.map((r) => {
        const icon = r.ok ? "✓" : r.blocking ? "✗" : "!";
        const cls = r.ok ? "ok" : r.blocking ? "bad" : "warn";
        const need = r.need ? `需要 ${esc(r.need)}` : "";
        const have = r.have ? `现在 ${esc(r.have)}` : "";
        const detail = [need, have].filter(Boolean).join(" · ");
        const message = r.message ? `<span class="req-msg">${esc(r.message)}</span>` : "";
        const hint = !r.ok && r.hint ? `<span class="req-hint">${esc(r.hint)}</span>` : "";
        return `<div class="req-row ${cls}"><b class="req-icon">${icon}</b><span class="req-name">${esc(r.kind)} · ${esc(r.name)}</span><span class="req-detail">${detail}</span>${message}${hint}</div>`;
    }).join("");
    const issues = (check.issues || []).map((i) => `<div class="req-row bad"><b class="req-icon">✗</b><span class="req-name">${esc(i.field || "检查")}</span><span class="req-msg">${esc(i.message)}</span></div>`).join("");
    const warns = (check.warnings || []).map((w) => `<div class="req-row warn"><b class="req-icon">!</b><span class="req-msg">${esc(w)}</span></div>`).join("");

    const {close} = openSheet(`
        <div class="detail-sheet">
            <div class="detail-sheet-head">
                <div>
                    <h2>安装 ${esc(check.name || check.id || "模组")}</h2>
                    <p class="detail-sub">${esc(check.version || "无版本号")} · ${esc(check.mode || "exclusive")} · 先检查，后安装；检查过程不会写入 modules/。</p>
                </div>
                <button class="btn ghost" id="mi-close">关闭</button>
            </div>
            <div class="ms-body">
                ${rows}
                ${issues}
                ${warns}
                ${!reqs.length && !issues && !warns ? `<div class="empty-state">没有发现需要检查的依赖。</div>` : ""}
            </div>
            <div class="ms-foot">
                <span class="ms-note">${check.ok ? "检查通过，可以安装。" : "有阻塞项，先解决再安装。"}</span>
                <span class="mlog-actions">
                    <button class="btn ghost" id="mi-cancel">取消</button>
                    <button class="btn" id="mi-install"${check.ok ? "" : " disabled"}>安装</button>
                </span>
            </div>
        </div>`);

    document.getElementById("mi-close")!.addEventListener("click", close);
    document.getElementById("mi-cancel")!.addEventListener("click", close);
    const installBtn = document.getElementById("mi-install") as HTMLButtonElement;
    installBtn.addEventListener("click", async () => {
        installBtn.disabled = true;
        try {
            const m = await AppService.InstallModuleFile(path) as unknown as ModuleView;
            toast(`已安装 ${m.name || m.id}`);
            close();
            await reload();
        } catch (err) {
            installBtn.disabled = false;
            toast(String(err));
        }
    });
};

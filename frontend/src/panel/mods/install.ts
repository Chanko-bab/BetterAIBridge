// #控制面板 · #模组
// 安装是两步：先扫描（不碰 modules/），把包需要什么摆出来，没有阻塞项才装。
// 装 pbab 时不显示绑定和选中：装完一律“已安装未启用、游离”，绑定/选中都回 PBAB 页做。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";
import type {ModuleCheckView, ModuleView} from "../shell/types";
import {openSheet} from "./sheet";

const classLabel = (cls: string): string => {
    switch (cls) {
        case "shared-common":
            return "共享·共用型";
        case "shared-coexist":
            return "共享·共处型";
        case "unbound":
            return "非绑定类";
        default:
            return "绑定类";
    }
};

const fmtBytes = (n?: number): string => {
    if (!n || n <= 0) {
        return "";
    }
    if (n >= 1 << 30) {
        return `${(n / (1 << 30)).toFixed(1)} GiB`;
    }
    if (n >= 1 << 20) {
        return `${(n / (1 << 20)).toFixed(1)} MiB`;
    }
    return `${Math.ceil(n / 1024)} KiB`;
};

export const showModuleInstall = async (
    path: string,
    check: ModuleCheckView,
    reload: () => Promise<void>,
): Promise<void> => {
    const cls = check.class || "bound";
    const upgrade = !!check.installed;
    const reqs = check.requirements || [];
    const deps = check.deps || [];
    const depRows = deps.map((d) => {
        const cached = !!d.cached;
        const detail = [cached ? "已缓存" : "安装时下载", d.size ? fmtBytes(d.size) : "", d.license ? d.license : ""]
            .filter(Boolean)
            .join(" · ");
        return `<div class="req-row ${cached ? "ok" : "warn"}"><b class="req-icon">${cached ? "✓" : "↓"}</b><span class="req-name">${esc(d.source)} · ${esc(d.target || "")}</span><span class="req-detail">${esc(detail)}</span></div>`;
    }).join("");
    const rows = reqs.map((r) => {
        const icon = r.ok ? "✓" : r.blocking ? "✗" : "!";
        const clsName = r.ok ? "ok" : r.blocking ? "bad" : "warn";
        const need = r.need ? `需要 ${esc(r.need)}` : "";
        const have = r.have ? `现在 ${esc(r.have)}` : "";
        const detail = [need, have].filter(Boolean).join(" · ");
        const message = r.message ? `<span class="req-msg">${esc(r.message)}</span>` : "";
        const hint = !r.ok && r.hint ? `<span class="req-hint">${esc(r.hint)}</span>` : "";
        return `<div class="req-row ${clsName}"><b class="req-icon">${icon}</b><span class="req-name">${esc(r.kind)} · ${esc(r.name)}</span><span class="req-detail">${detail}</span>${message}${hint}</div>`;
    }).join("");
    const issues = (check.issues || []).map((i) => `<div class="req-row bad"><b class="req-icon">✗</b><span class="req-name">${esc(i.field || "检查")}</span><span class="req-msg">${esc(i.message)}</span></div>`).join("");
    const warns = (check.warnings || []).map((w) => `<div class="req-row warn"><b class="req-icon">!</b><span class="req-msg">${esc(w)}</span></div>`).join("");
    // 门冲突：安装仍允许（v1 语义），启用时才会被拦；提前说清楚谁占着。
    const gateWarns = (check.gateConflicts || []).map((c) => `<div class="req-row warn"><b class="req-icon">!</b><span class="req-name">门「${esc(c.gate)}」</span><span class="req-msg">已被「${esc(c.holderName || c.holder)}」占用${c.multi ? "（多实现门，v1 仍按单人独占）" : ""}；可以装，但启用时会拦下——先停用那边的门模组。</span></div>`).join("");

    const {close} = openSheet(`
        <div class="detail-sheet">
            <div class="detail-sheet-head">
                <div>
                    <h2>${upgrade ? "升级" : "安装"} ${esc(check.name || check.id || "模组")}</h2>
                    <p class="detail-sub">${esc(check.version || "无版本号")} · ${esc(classLabel(cls))}${upgrade ? ` · 已安装 v${esc(check.installedVersion || "?")}` : ""} · 先检查，后${upgrade ? "升级" : "安装"}；检查过程不会写入 modules/。</p>
                </div>
                <button class="btn ghost" id="mi-close">关闭</button>
            </div>
            <div class="ms-body">
                ${depRows}
                ${rows}
                ${issues}
                ${warns}
                ${gateWarns}
                ${!reqs.length && !issues && !warns && !gateWarns && !deps.length ? `<div class="empty-state">没有发现需要检查的依赖。</div>` : ""}
                <p class="mod-note">${upgrade ? "升级会保留配置、数据、绑定、权限与功能状态；旧版本正在运行时，新版本 health 不通过会自动回滚并恢复旧版本。" : "装完是“已安装、未启用”。绑定类回 PBAB 页点「绑定」，共用/共处类点「选中」勾选使用者，门模组点「换选」；随后到该模组的模组页点「启用」才会拉起进程。"}${deps.length ? "下载依赖时按钮会暂停，失败会给出缓存目录，可手动放文件后重试。" : ""}</p>
            </div>
            <div class="ms-foot">
                <span class="ms-note">${check.ok ? "检查通过，可以安装。" : "有阻塞项，先解决再安装。"}</span>
                <span class="mlog-actions">
                    <button class="btn ghost" id="mi-cancel">取消</button>
                    <button class="btn" id="mi-install"${check.ok ? "" : " disabled"}>${upgrade ? "升级" : "安装"}</button>
                </span>
            </div>
        </div>`);

    document.getElementById("mi-close")!.addEventListener("click", close);
    document.getElementById("mi-cancel")!.addEventListener("click", close);
    const installBtn = document.getElementById("mi-install") as HTMLButtonElement;
    installBtn.addEventListener("click", async () => {
        installBtn.disabled = true;
        const old = installBtn.textContent;
        installBtn.textContent = deps.length ? "下载依赖中…" : "安装中…";
        try {
            const m = await (AppService.InstallModulePackage(path) as unknown as Promise<ModuleView>);
            toast(upgrade ? `已升级 ${m.name || m.id}` : `已安装 ${m.name || m.id}（未启用）`);
            close();
            await reload();
        } catch (err) {
            installBtn.disabled = false;
            installBtn.textContent = old;
            toast(String(err));
        }
    });
};

// PBAB 页：只管装卸与绑定。
// 模组自己的信息、配置、日志、启停在「模组页」（中菜单栏的入口），不在这里出现。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import {showModuleInstall} from "./install";
import type {PanelCtx} from "../shell";
import type {ModuleCheckView, ModuleView} from "../types";

let lastCtx: PanelCtx | null = null;

const modeText = (view: ModuleView): string => {
    const mode = (view.mode || "exclusive").toLowerCase();
    if (mode === "shared") return "全绑定（共享）";
    if (mode === "service") return "服务（无绑定）";
    return mode === "exclusive" ? "独占绑定" : mode;
};

const bindText = (m: ModuleView): string => {
    const mode = (m.mode || "exclusive").toLowerCase();
    if (mode === "shared") return "共享可用";
    if (mode === "service") return "无绑定";
    if (m.boundToMe) return "已绑定";
    if (m.boundTo) return `已绑定「${esc(m.boundName || m.boundTo)}」`;
    return "游离";
};

export const renderModsPage = async (ctx: PanelCtx): Promise<void> => {
    lastCtx = ctx;
    ctx.title.textContent = "PBAB";
    ctx.desc.textContent = "只管装、卸、绑定；点中菜单栏里的模组名进入它自己的页。";

    let modules: ModuleView[] = [];
    let loadError = "";
    try {
        modules = await AppService.ListModules() as unknown as ModuleView[];
    } catch (err) {
        loadError = String(err);
    }

    const rows = modules.map((m) => {
        const mine = !!m.boundToMe;
        const shared = (m.mode || "").toLowerCase() === "shared";
        const locked = !!m.boundTo && !mine && !shared;
        const actions = [
            !shared && !mine && !locked ? `<button class="btn ghost" data-bind="${esc(m.id)}">绑定</button>` : "",
            mine && !shared ? `<button class="btn ghost" data-unbind="${esc(m.id)}">解绑</button>` : "",
            `<button class="btn ghost danger-text" data-remove="${esc(m.id)}">卸载</button>`,
        ].filter(Boolean).join("");
        return `<div class="pab-row">
            <div class="pab-row-main">
                <span class="pab-row-name">${esc(m.name || m.id)}</span>
                <span class="pab-row-meta">${esc(m.id)} · v${esc(m.version || "?")} · ${esc(modeText(m))}</span>
            </div>
            <span class="badge ${mine || shared ? "green" : "muted"}">${bindText(m)}</span>
            <span class="menu-dot${m.running ? " on" : ""}" title="${m.running ? "运行中" : "未运行"}"></span>
            <span class="pab-row-actions">${actions}</span>
        </div>`;
    }).join("");

    ctx.body.innerHTML = `
        <div class="pab-toolbar">
            <button class="btn" id="install-module">安装 .pbab</button>
            <button class="btn ghost" id="refresh-modules">刷新</button>
            <button class="btn ghost" id="open-agent-dir">打开目录</button>
            <span class="pab-hint">${modules.length ? `共 ${modules.length} 个 PBAB` : ""}</span>
        </div>
        ${loadError ? `<div class="card empty-state">读取失败：${esc(loadError)}</div>` : ""}
        ${modules.length ? `<div class="card pab-list">${rows}</div>`
            : `<div class="card empty-state">还没有安装 PBAB。点「安装 .pbab」选一个离线包。</div>`}`;

    const reload = async (): Promise<void> => {
        if (!lastCtx) return;
        await renderModsPage(lastCtx);
        window.dispatchEvent(new CustomEvent("bab:modules-changed"));
    };

    document.getElementById("install-module")?.addEventListener("click", async () => {
        try {
            const path = await AppService.PickModuleFile();
            if (!path) return;
            const check = await AppService.CheckModuleFile(path);
            await showModuleInstall(path, check as unknown as ModuleCheckView, reload);
        } catch (err) {
            toast(String(err));
        }
    });
    document.getElementById("refresh-modules")?.addEventListener("click", () => void reload());
    document.getElementById("open-agent-dir")?.addEventListener("click", async () => {
        try {
            await AppService.OpenModulesDir(ctx.slug);
        } catch (err) {
            toast(String(err));
        }
    });

    const run = (btn: HTMLButtonElement, fn: () => Promise<void>): void => {
        btn.addEventListener("click", async () => {
            btn.disabled = true;
            try {
                await fn();
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
    };
    ctx.body.querySelectorAll<HTMLButtonElement>("[data-bind]").forEach((btn) => {
        const id = btn.dataset.bind || "";
        run(btn, async () => {
            await AppService.BindModule(id);
            toast("已绑定给当前智能体");
        });
    });
    ctx.body.querySelectorAll<HTMLButtonElement>("[data-unbind]").forEach((btn) => {
        const id = btn.dataset.unbind || "";
        run(btn, async () => {
            await AppService.UnbindModule(id);
            toast("已解绑");
        });
    });
    ctx.body.querySelectorAll<HTMLButtonElement>("[data-remove]").forEach((btn) => {
        const id = btn.dataset.remove || "";
        const m = modules.find((x) => x.id === id);
        btn.addEventListener("click", async () => {
            if (!window.confirm(`卸载「${m?.name || id}」？\n模组目录会被删除，config.json 等配置会备份到 data/module_backups/。`)) return;
            btn.disabled = true;
            try {
                const res = await AppService.UninstallModule(id) as unknown as { backup?: string };
                toast(res.backup ? `已卸载，配置备份在 ${res.backup}` : "已卸载");
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
    });

    window.dispatchEvent(new CustomEvent("bab:modules-changed"));
};

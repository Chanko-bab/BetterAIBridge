// #控制面板 · #模组
// PBAB 页：只管装卸与绑定。
// 模组自己的信息、配置、日志、启停在「模组页」（中菜单栏的入口），不在这里出现。
// 绑定类走「绑定/解绑」；共享类走「选中」浮层；门模组走启用/启动/换选，设置与详情在门模组页。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";
import {showModuleInstall} from "./install";
import {openSelectPopover} from "./select";
import {openGateSelect} from "./gate_select";
import {renderGateOverview} from "./gate_overview";
import {bindConfirmText, unbindConfirmText, type CurrentAgent} from "./confirm";
import type {PanelCtx} from "../shell/shell";
import type {GateView, ModuleCheckView, ModuleView} from "../shell/types";

let lastCtx: PanelCtx | null = null;

const classOf = (m: ModuleView): string => (m.class || "").toLowerCase();

const classText = (m: ModuleView): string => {
    switch (classOf(m)) {
        case "bound": return "绑定模组";
        case "shared-common": return "共用模组";
        case "shared-coexist": return "共处模组";
        case "unbound":
            return m.isGate ? "门模组" : "非绑定模组";
        case "gate": return "门模组";
        default: return "未声明";
    }
};

const bindText = (m: ModuleView): string => {
    const cls = classOf(m);
    if (cls === "shared-common" || cls === "shared-coexist") {
        const n = (m.members || []).length;
        return n ? `已选中 ${n} 个` : "未选中";
    }
    if (m.isGate || cls === "gate") {
        const n = new Set((m.gateViews || []).flatMap((g) => g.adopted || [])).size;
        return n ? `已选 ${n} 个` : "未选使用者";
    }
    if (m.boundToMe) return "已绑定";
    if (m.boundTo) return `已绑定「${esc(m.boundName || m.boundTo)}」`;
    return "游离";
};

export const renderModsPage = async (ctx: PanelCtx): Promise<void> => {
    lastCtx = ctx;
    ctx.title.textContent = "PBAB";
    ctx.desc.textContent = "PBAB 全名：Project for BAB，即 BAB 的模组，该页只负责模组装卸与绑定。";

    let modules: ModuleView[] = [];
    let loadError = "";
    try {
        modules = await AppService.ListModules() as unknown as ModuleView[];
    } catch (err) {
        loadError = String(err);
    }

    const rows = modules.map((m) => {
        const cls = classOf(m);
        const isBound = cls === "bound" || cls === "";
        const isShared = cls === "shared-common" || cls === "shared-coexist";
        const isGate = !!m.isGate || cls === "gate";
        const mine = !!m.boundToMe;
        const boundToSomeone = !!m.boundTo;
        const actions = [
            isBound && !boundToSomeone ? `<button class="btn ghost" data-bind="${esc(m.id)}" data-testid="module-bind-${esc(m.id)}">绑定</button>` : "",
            isBound && boundToSomeone ? `<button class="btn ghost" data-unbind="${esc(m.id)}" data-testid="module-unbind-${esc(m.id)}">解绑</button>` : "",
            isShared ? `<button class="btn ghost" data-select="${esc(m.id)}" data-members="${esc((m.members || []).join(","))}" data-testid="module-select-${esc(m.id)}">${(m.members || []).length ? "换选" : "选中"}</button>` : "",
            // 门模组：「换选」= 哪些智能体改用这套新机制。
            isGate ? `<button class="btn ghost" data-gate-select="${esc(m.id)}" data-testid="gate-adopt-open-${esc(m.id)}">换选</button>` : "",
            `<button class="btn ghost danger-text" data-remove="${esc(m.id)}" data-testid="module-uninstall-${esc(m.id)}">卸载</button>`,
        ].filter(Boolean).join("");
        // PBAB 只做装卸与绑选；所有行只保留名字+元信息，行高保持一致。启用/启动在模组页。
        return `<div class="card pab-row${isGate ? " pab-row-unbound" : ""}" data-testid="module-card-${esc(m.id)}" data-module-id="${esc(m.id)}">
            <div class="pab-row-main">
                <span class="pab-row-name">${esc(m.name || m.id)}</span>
                <span class="pab-row-meta">${esc(m.id)} · v${esc(m.version || "?")} · ${esc(classText(m))}</span>
            </div>
            <span class="badge ${mine || (isShared && (m.members || []).length) ? "green" : "muted"}">${bindText(m)}</span>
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
        ${modules.length ? `<div class="pab-list">${rows}</div>`
            : `<div class="card empty-state">还没有安装 PBAB。点「安装 .pbab」选一个离线包。</div>`}
        <section class="card gate-overview">
            <div class="gate-head">
                <span class="gate-title">门</span>
                <span class="pab-hint">BAB 的能力槽：谁在运行谁提供，进程没了自动回落系统实现。</span>
            </div>
            <div id="gate-rows"><p class="pab-hint">加载中…</p></div>
        </section>`;

    const reload = async (): Promise<void> => {
        if (!lastCtx) return;
        await renderModsPage(lastCtx);
        window.dispatchEvent(new CustomEvent("bab:modules-changed"));
    };
    const currentAgent: CurrentAgent = {slug: ctx.slug, name: ctx.agent?.name || ctx.slug};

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
            const m = modules.find((x) => x.id === id);
            if (!window.confirm(bindConfirmText(m?.name || id, currentAgent))) return;
            await AppService.BindModule(id);
            toast("已绑定给当前智能体");
        });
    });
    ctx.body.querySelectorAll<HTMLButtonElement>("[data-unbind]").forEach((btn) => {
        const id = btn.dataset.unbind || "";
        run(btn, async () => {
            if (!window.confirm(unbindConfirmText(currentAgent))) return;
            await AppService.UnbindModule(id);
            toast("已解绑");
        });
    });
    // 门模组：「换选」= 哪些智能体改用新机制。
    ctx.body.querySelectorAll<HTMLButtonElement>("[data-gate-select]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const m = modules.find((x) => x.id === (btn.dataset.gateSelect || ""));
            if (!m) return;
            void openGateSelect(btn, m, () => void reload(), currentAgent);
        });
    });
    // 门总览：只读表格，列出每扇门的形状、占用者、使用者与其他声明者。
    void (async () => {
        const box = document.getElementById("gate-rows");
        if (!box) return;
        try {
            const gates = (await AppService.Gates()) as unknown as GateView[];
            box.innerHTML = renderGateOverview(gates);
        } catch (err) {
            box.innerHTML = `<p class="pab-hint">读取门总览失败：${esc(String(err))}</p>`;
        }
    })();
    // 共享类：选中浮层（勾选BAB 里的智能体）。选中 = 该智能体的中菜单栏出现这个模组页。
    ctx.body.querySelectorAll<HTMLButtonElement>("[data-select]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const m = modules.find((x) => x.id === (btn.dataset.select || ""));
            if (!m) return;
            void openSelectPopover(btn, m, () => void reload(), currentAgent);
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

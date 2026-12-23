// PBAB 页：只管装卸与绑定。
// 模组自己的信息、配置、日志、启停在「模组页」（中菜单栏的入口），不在这里出现。
// 绑定类走「绑定/解绑」；共享类走「选中」浮层；门模组走启用/启动/换选，设置与详情在门模组页。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import {showModuleInstall} from "./install";
import {openSelectPopover} from "./select";
import {openGateSelect} from "./gate_select";
import {renderGateOverview} from "./gate_overview";
import type {PanelCtx} from "../shell";
import type {GateView, ModuleCheckView, ModuleView} from "../types";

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
    if (m.isGate || cls === "gate") return "门模组";
    if (m.boundToMe) return "已绑定";
    if (m.boundTo) return `已绑定「${esc(m.boundName || m.boundTo)}」`;
    return "游离";
};

export const renderModsPage = async (ctx: PanelCtx): Promise<void> => {
    lastCtx = ctx;
    ctx.title.textContent = "PBAB";
    ctx.desc.textContent = "PBAB 全名：Project for BAB，即启动器的模组，该页只负责模组装卸与绑定。";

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
        const canEnable = isGate || (isBound && boundToSomeone) || (isShared && (m.members || []).length > 0);
        const actions = [
            isBound && !boundToSomeone ? `<button class="btn ghost" data-bind="${esc(m.id)}" data-testid="module-bind-${esc(m.id)}">绑定</button>` : "",
            isBound && boundToSomeone ? `<button class="btn ghost" data-unbind="${esc(m.id)}" data-testid="module-unbind-${esc(m.id)}">解绑</button>` : "",
            // 所有类都分开：启用 = 接入体系（菜单/绑定/占门生效），不拉进程；启动 = 真正拉起进程。
            canEnable ? `<button class="btn ghost" data-enable="${esc(m.id)}" data-enabled="${m.enabled ? "1" : "0"}" data-testid="module-toggle-${esc(m.id)}">${m.enabled ? "停用" : "启用"}</button>` : "",
            m.enabled ? (m.running
                ? `<button class="btn ghost" data-stop="${esc(m.id)}" data-testid="module-stop-${esc(m.id)}">停止</button>`
                : `<button class="btn ghost" data-start="${esc(m.id)}" data-testid="module-start-${esc(m.id)}">启动</button>`) : "",
            isShared ? `<button class="btn ghost" data-select="${esc(m.id)}" data-members="${esc((m.members || []).join(","))}" data-testid="module-select-${esc(m.id)}">${(m.members || []).length ? "换选" : "选中"}</button>` : "",
            // 门模组：「换选」= 哪些智能体改用这套新机制。
            isGate ? `<button class="btn ghost" data-gate-select="${esc(m.id)}" data-testid="gate-adopt-open-${esc(m.id)}">换选</button>` : "",
            `<button class="btn ghost danger-text" data-remove="${esc(m.id)}" data-testid="module-uninstall-${esc(m.id)}">卸载</button>`,
        ].filter(Boolean).join("");
        // PBAB 不放门模组设置/详情：设置只在门模组自己的模组页；这里只留状态摘要。
        const gateBody = isGate
            ? `<p class="pab-unbound-note">门模组：启用后按采用者/全员在中菜单出现入口；点进模组页看门详情与设置。PBAB 只管启用、启动、换选与卸载。</p>
               <span class="pab-unbound-gate" data-gate-badge="${esc(m.id)}">门：加载中…</span>`
            : "";
        // 不按行跳页：误触概率高，且只有绑定/共用/共处模组有模组页。
        return `<div class="card pab-row${isGate ? " pab-row-unbound" : ""}" data-testid="module-card-${esc(m.id)}" data-module-id="${esc(m.id)}">
            <div class="pab-row-main">
                <span class="pab-row-name">${esc(m.name || m.id)}</span>
                <span class="pab-row-meta">${esc(m.id)} · v${esc(m.version || "?")} · ${esc(classText(m))} · ${m.enabled ? (m.running ? "已启用 · 运行中" : "已启用 · 未启动") : "未启用"}</span>
                ${gateBody}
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
                <span class="pab-hint">启动器的能力槽：谁在运行谁提供，进程没了自动回落系统实现。</span>
            </div>
            <div id="gate-rows"><p class="pab-hint">加载中…</p></div>
        </section>`;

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
    // 门/非绑定类：行内启用/停用。
    ctx.body.querySelectorAll<HTMLButtonElement>("[data-enable]").forEach((btn) => {
        const id = btn.dataset.enable || "";
        const want = btn.dataset.enabled !== "1";
        run(btn, async () => {
            await AppService.SetModuleEnabled(id, want);
            toast(want ? "已启用（未启动）；需要运行请点“启动”" : "已停用（进程已停）");
        });
    });
    // 门模组：启动只拉进程；停止只停进程，仍保持启用。
    ctx.body.querySelectorAll<HTMLButtonElement>("[data-start]").forEach((btn) => {
        const id = btn.dataset.start || "";
        run(btn, async () => {
            await AppService.StartModule(id);
            toast("已启动");
        });
    });
    ctx.body.querySelectorAll<HTMLButtonElement>("[data-stop]").forEach((btn) => {
        const id = btn.dataset.stop || "";
        run(btn, async () => {
            await AppService.StopModule(id);
            toast("已停止；仍保持启用");
        });
    });
    ctx.body.querySelectorAll<HTMLButtonElement>("[data-unbind]").forEach((btn) => {
        const id = btn.dataset.unbind || "";
        run(btn, async () => {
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
            void openGateSelect(btn, m, () => void reload());
        });
    });
    // 门 badge：异步补「门：tts · 全员默认 / 已选 N 个」。
    const gateBadgeText = (gs: GateView[]): string => {
        if (!gs.length) return "门：未声明";
        const names = gs
            .map((g) => {
                const base = `${g.name}（${g.slot === "system" ? "系统门" : "占位门"}）`;
                return g.occupied && g.ownerRunning ? `${base} 由「${g.owner}」提供` : base;
            })
            .join("、");
        const adopted = gs.reduce((n, g) => n + (g.adopted || []).length, 0);
        return `门：${names} · ${adopted ? `已选 ${adopted} 个` : "全员默认"}`;
    };
    ctx.body.querySelectorAll<HTMLElement>("[data-gate-badge]").forEach((badge) => {
        const id = badge.dataset.gateBadge || "";
        void (async () => {
            try {
                const gs = (await AppService.ModuleGates(id)) as unknown as GateView[];
                badge.textContent = gateBadgeText(gs);
            } catch (err) {
                badge.textContent = "门：读取失败";
            }
        })();
    });
    // 门总览：只读表格，列出每扇门的形状、占用者、采用者与其他声明者。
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
    // 共享类：选中浮层（勾选启动器里的智能体）。选中 = 该智能体的中菜单栏出现这个模组页。
    ctx.body.querySelectorAll<HTMLButtonElement>("[data-select]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const m = modules.find((x) => x.id === (btn.dataset.select || ""));
            if (!m) return;
            void openSelectPopover(btn, m, () => void reload());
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

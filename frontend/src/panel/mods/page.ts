// PBAB 页（原“模组页”）：三栏收敛 —— 页头（工具）、左侧 PBAB 列表、右侧详情。
// 详情里再分“功能二级菜单 + 功能说明 + 配置动作”，让“入口在菜单栏、详情在页面内”这两层
// 不混在一起。代码 key 仍是 mods（页面 key 与展示名是两件事）。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import {showModuleInstall} from "./install";
import {showModuleLog} from "./log";
import {showModuleSettings} from "./settings";
import type {PanelCtx} from "../shell";
import type {ModuleCheckView, ModuleView} from "../types";

let lastCtx: PanelCtx | null = null;
// 选中的 PBAB（跨重绘保留，切页回来仍是同一个）。
let selected = "";

const modeText = (view: ModuleView): string => {
    const mode = (view.mode || "exclusive").toLowerCase();
    if (mode === "shared") return "全绑定（共享）";
    if (mode === "service") return "服务（无绑定）";
    return mode === "exclusive" ? "独占绑定" : mode;
};

const stateChip = (view: ModuleView): string => {
    if (view.running) return `<span class="badge green">运行中</span>`;
    if (!view.appOk) return `<span class="badge muted">版本不匹配</span>`;
    return `<span class="badge muted">未运行</span>`;
};

export const renderModsPage = async (ctx: PanelCtx): Promise<void> => {
    lastCtx = ctx;
    const {body} = ctx;
    ctx.title.textContent = "PBAB";
    ctx.desc.textContent = "装卸与配置；一个 PBAB 一行，详情在右边。";

    let modules: ModuleView[] = [];
    let loadError = "";
    try {
        modules = await AppService.ListModules() as unknown as ModuleView[];
    } catch (err) {
        loadError = String(err);
    }
    if (selected && !modules.some((m) => m.id === selected)) selected = "";
    if (!selected && modules.length) selected = modules[0].id;

    const rail = (): string => modules.map((m) => {
        const mine = !!m.boundToMe;
        const taken = !!m.boundTo && !mine;
        return `<button class="pab-item${m.id === selected ? " is-active" : ""}" data-select="${esc(m.id)}">
            <span class="pab-item-name">${esc(m.name || m.id)}</span>
            <span class="pab-item-meta">${esc(modeText(m))}${mine ? " · 已绑定" : taken ? " · 已被他处绑定" : ""}</span>
        </button>`;
    }).join("");

    body.innerHTML = `
        <div class="pab-toolbar">
            <button class="btn" id="install-module">安装 .pbab</button>
            <button class="btn ghost" id="refresh-modules">刷新</button>
            <button class="btn ghost" id="open-agent-dir">打开目录</button>
            <span class="pab-hint">${modules.length ? `共 ${modules.length} 个 PBAB` : ""}</span>
        </div>
        ${loadError ? `<div class="card empty-state">读取失败：${esc(loadError)}</div>` : ""}
        <div class="pab-body">
            <aside class="pab-rail">
                <div class="pab-rail-title">已安装 PBAB</div>
                ${modules.length ? rail() : `<div class="pab-rail-empty">暂无 PBAB</div>`}
            </aside>
            <section class="pab-detail" id="pab-detail"></section>
        </div>`;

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
    body.querySelectorAll<HTMLButtonElement>("[data-select]").forEach((btn) => {
        btn.addEventListener("click", () => {
            selected = btn.dataset.select || "";
            body.querySelectorAll<HTMLButtonElement>("[data-select]").forEach((b) => {
                b.classList.toggle("is-active", b.dataset.select === selected);
            });
            paintDetail();
        });
    });

    // 详情：功能二级菜单（manifest.functions）+ 说明 + 动作。没有功能表的包给“概览”。
    const detail = document.getElementById("pab-detail")!;
    let activeFn = "";
    const paintDetail = (): void => {
        const m = modules.find((x) => x.id === selected);
        if (!m) {
            detail.innerHTML = `<div class="pab-detail-empty">从左边选一个 PBAB，看它的功能、配置和日志。</div>`;
            return;
        }
        const fns = m.functions || [];
        if (activeFn && !fns.some((f) => f.key === activeFn)) activeFn = "";
        if (!activeFn && fns.length) activeFn = fns[0].key;
        const fn = fns.find((f) => f.key === activeFn) || null;
        const mine = !!m.boundToMe && (m.mode || "").toLowerCase() !== "shared";
        const shared = (m.mode || "").toLowerCase() === "shared";
        const locked = !!m.boundTo && !mine && !shared;

        detail.innerHTML = `
            <div class="pab-head">
                <div>
                    <h2 class="pab-title">${esc(m.name || m.id)}</h2>
                    <div class="pab-sub">${esc(m.id)} · v${esc(m.version || "?")} · ${esc(modeText(m))}
                        ${stateChip(m)}${m.boundName && !mine ? ` · 已绑定「${esc(m.boundName)}」` : ""}</div>
                </div>
                <div class="pab-actions">
                    ${m.running ? `<button class="btn ghost" data-stop="${esc(m.id)}">停止</button>`
                        : `<button class="btn" data-start="${esc(m.id)}">启动</button>`}
                    <button class="btn ghost" data-logs="${esc(m.id)}">日志</button>
                    ${shared ? "" : mine
                        ? `<button class="btn ghost" data-unbind="${esc(m.id)}">解绑</button>`
                        : locked ? "" : `<button class="btn ghost" data-bind="${esc(m.id)}">绑定给当前智能体</button>`}
                    <button class="btn ghost" data-settings="${esc(m.id)}">配置</button>
                    <button class="btn danger" data-remove="${esc(m.id)}">卸载</button>
                </div>
            </div>
            ${m.description ? `<p class="pab-desc">${esc(m.description)}</p>` : ""}
            <div class="pab-fn">
                ${fns.length ? fns.map((f) => `<button class="pab-fn-item${f.key === activeFn ? " is-active" : ""}" data-fn="${esc(f.key)}">${esc(f.name)}</button>`).join("")
                    : `<span class="pab-fn-none">这个 PBAB 没有声明功能表（旧包）：只做装卸与配置。</span>`}
            </div>
            ${fn ? `<div class="card pab-fn-card">
                <h3 class="card-title">${esc(fn.name)}</h3>
                <p class="pab-fn-desc">${esc(fn.description || "模组没有写这一项的说明。")}</p>
                <div class="pab-fn-meta">入口动词：${esc(fn.endpoint || "仅展示")} · key：${esc(fn.key)}</div>
            </div>` : (fns.length ? "" : `<div class="card pab-fn-card"><h3 class="card-title">概览</h3>
                <p class="pab-fn-desc">这个 PBAB 只有装卸与配置，没有可单独展开的功能。</p></div>`)}
            <div class="card pab-meta-card">
                <h3 class="card-title">运行与数据</h3>
                <div class="pab-meta-row"><span>安装目录</span><code>${esc(m.dir || "")}</code></div>
                <div class="pab-meta-row"><span>绑定方式</span><span>${esc(modeText(m))}</span></div>
                ${m.appRequired ? `<div class="pab-meta-row"><span>要求启动器版本</span><span>${esc(m.appRequired)}${m.appOk ? "" : "（不匹配）"}</span></div>` : ""}
            </div>`;

        detail.querySelectorAll<HTMLButtonElement>("[data-fn]").forEach((btn) => {
            btn.addEventListener("click", () => {
                activeFn = btn.dataset.fn || "";
                paintDetail();
            });
        });
        bindActions(detail, m);
    };

    const bindActions = (root: HTMLElement, m: ModuleView): void => {
        root.querySelector<HTMLButtonElement>("[data-start]")?.addEventListener("click", async (ev) => {
            const btn = ev.currentTarget as HTMLButtonElement;
            btn.disabled = true;
            try {
                await AppService.StartModule(m.id);
                toast("PBAB 已启动");
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
        root.querySelector<HTMLButtonElement>("[data-stop]")?.addEventListener("click", async (ev) => {
            const btn = ev.currentTarget as HTMLButtonElement;
            btn.disabled = true;
            try {
                await AppService.StopModule(m.id);
                toast("PBAB 已停止");
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
        root.querySelector<HTMLButtonElement>("[data-logs]")?.addEventListener("click", () => void showModuleLog(m.id, m.name || m.id));
        root.querySelector<HTMLButtonElement>("[data-settings]")?.addEventListener("click", () => void showModuleSettings(m.id, m.name || m.id, reload));
        root.querySelector<HTMLButtonElement>("[data-bind]")?.addEventListener("click", async (ev) => {
            const btn = ev.currentTarget as HTMLButtonElement;
            btn.disabled = true;
            try {
                await AppService.BindModule(m.id);
                toast("已绑定给当前智能体");
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
        root.querySelector<HTMLButtonElement>("[data-unbind]")?.addEventListener("click", async (ev) => {
            const btn = ev.currentTarget as HTMLButtonElement;
            btn.disabled = true;
            try {
                await AppService.UnbindModule(m.id);
                toast("已解绑");
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
        root.querySelector<HTMLButtonElement>("[data-remove]")?.addEventListener("click", async (ev) => {
            const btn = ev.currentTarget as HTMLButtonElement;
            if (!window.confirm(`卸载「${m.name || m.id}」？\n模组目录会被删除，config.json 等配置会备份到 data/module_backups/。`)) return;
            btn.disabled = true;
            try {
                const res = await AppService.UninstallModule(m.id) as unknown as { backup?: string };
                toast(res.backup ? `已卸载，配置备份在 ${res.backup}` : "已卸载");
                selected = "";
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
    };

    const reload = async (): Promise<void> => {
        if (!lastCtx) return;
        await renderModsPage(lastCtx);
    };

    paintDetail();
    // 中菜单栏跟着列表刷新：绑定态变了，菜单里的入口要跟着变。
    window.dispatchEvent(new CustomEvent("bab:modules-changed"));
};

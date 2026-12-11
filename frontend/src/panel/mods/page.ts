// 模组列表页：安装 / 设置 / 日志三条明细路径都在这里入口。
// 明细弹窗各自独立（settings/log/install），刷新整页通过 reload 回调，不共享模块级状态。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import type {PanelCtx} from "../shell";
import type {ModuleCheckView, ModuleView} from "../types";
import {showModuleSettings} from "./settings";
import {showModuleLog} from "./log";
import {showModuleInstall} from "./install";

export const renderModsPage = async (ctx: PanelCtx): Promise<void> => {
    const {body, slug} = ctx;
    const reload = () => renderModsPage(ctx);
    let modules: ModuleView[] = [];
    let loadError = "";
    try {
        modules = await AppService.ListModules() as unknown as ModuleView[];
    } catch (err) {
        loadError = String(err);
    }
    body.innerHTML = `
        <div class="card mod-bar">
            <h2 class="card-title">已安装模组</h2>
            <div class="mod-actions">
                <button class="btn" id="install-module">安装 .pbab</button>
                <button class="btn ghost" id="refresh-modules">刷新</button>
                <button class="btn ghost" id="open-agent-dir">打开目录</button>
            </div>
        </div>
        ${loadError ? `<div class="card empty-state">读取失败：${esc(loadError)}</div>` : ""}
        ${!modules.length && !loadError ? `<div class="card empty-state">还没有安装模组。点「安装 .pbab」选一个离线包，支持导入 / 卸载 / 绑定。</div>` : ""}
        <div class="module-list">
            ${modules.map((m) => {
                const mode = (m.mode || "exclusive").toLowerCase();
                const isExclusive = mode === "exclusive";
                const mine = !!m.boundToMe;
                const takenByOther = isExclusive && !!m.boundTo && !mine;
                const appMismatch = m.appOk === false;
                const locked = takenByOther || appMismatch;
                let stateChip = "";
                let bindBtn = "";
                if (isExclusive) {
                    if (mine) {
                        stateChip = `<span class="badge green">已绑定</span>`;
                        bindBtn = `<button class="btn ghost" data-unbind="${esc(m.id)}">解绑</button>`;
                    } else if (takenByOther) {
                        stateChip = `<span class="badge muted">已绑定「${esc(m.boundName || m.boundTo || "")}」</span>`;
                    } else {
                        stateChip = `<span class="badge muted">未绑定</span>`;
                        bindBtn = `<button class="btn ghost" data-bind="${esc(m.id)}">绑定</button>`;
                    }
                } else if (mode === "shared") {
                    stateChip = `<span class="badge">全绑定（共享）</span>`;
                } else if (mode === "service") {
                    stateChip = `<span class="badge">无绑定（服务）</span>`;
                } else {
                    stateChip = `<span class="badge">${esc(mode)}</span>`;
                }
                return `
                    <div class="card module-card${locked ? " locked" : ""}">
                        <div class="module-main">
                            <div class="module-line">
                                <b>${esc(m.name || m.id)}</b>
                                <span class="badge">${esc(mode)}</span>
                                ${stateChip}
                                ${appMismatch ? `<span class="badge muted">版本不匹配（需 ${esc(m.appRequired || "?")}）</span>` : ""}
                                ${m.running ? `<span class="badge green">运行中 · ${m.pid ?? ""}</span>` : `<span class="badge muted">未运行</span>`}
                            </div>
                            <div class="module-meta">v${esc(m.version || "?")} · ${esc(m.id)}${m.app ? ` · 对应启动器 ${esc(m.app)}` : ""}${m.description ? ` · ${esc(m.description)}` : ""}</div>
                            <div class="module-meta">${m.port ? `端口 ${m.port}` : "未设端口"}${appMismatch ? " · 与当前启动器版本不同步，不能启动" : ""}</div>
                        </div>
                        <div class="module-actions">
                            ${bindBtn}
                            ${m.running
                                ? `<button class="btn ghost" data-stop="${esc(m.id)}">停止</button>`
                                : `<button class="btn" data-start="${esc(m.id)}" ${locked ? "disabled" : ""}>启动</button>`}
                            <button class="btn ghost" data-logs="${esc(m.id)}">日志</button>
                            <button class="btn ghost" data-settings="${esc(m.id)}">设置</button>
                            <button class="btn ghost danger-text" data-remove="${esc(m.id)}" title="停止并卸载，配置会备份">卸载</button>
                        </div>
                    </div>
                `;
            }).join("")}
        </div>
    `;
    document.getElementById("open-agent-dir")!.addEventListener("click", async () => {
        try {
            await AppService.OpenModulesDir(slug);
        } catch (err) {
            toast(String(err));
        }
    });
    document.getElementById("refresh-modules")!.addEventListener("click", () => void reload());
    document.getElementById("install-module")!.addEventListener("click", async () => {
        try {
            const path = await AppService.PickModuleFile();
            if (!path) return;
            const check = await AppService.CheckModuleFile(path);
            await showModuleInstall(path, check as unknown as ModuleCheckView, reload);
        } catch (err) {
            toast(String(err));
        }
    });
    document.querySelectorAll<HTMLButtonElement>("[data-start]").forEach((btn) => {
        btn.addEventListener("click", async () => {
            btn.disabled = true;
            try {
                await AppService.StartModule(btn.dataset.start || "");
                toast("模组已启动");
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
    });
    document.querySelectorAll<HTMLButtonElement>("[data-stop]").forEach((btn) => {
        btn.addEventListener("click", async () => {
            btn.disabled = true;
            try {
                await AppService.StopModule(btn.dataset.stop || "");
                toast("模组已停止");
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
    });
    // 绑定/解绑走事件委托：列表每次重绘都会换掉按钮节点，逐按钮监听容易
    // 出现「点了没反应 / 要连点两次」。委托挂在容器上，重绘后依然有效。
    if (!body.dataset.bindDelegated) {
        body.dataset.bindDelegated = "1";
        body.addEventListener("click", async (ev) => {
            const target = ev.target as HTMLElement | null;
            const bindBtn = target?.closest<HTMLButtonElement>("[data-bind]");
            const unbindBtn = target?.closest<HTMLButtonElement>("[data-unbind]");
            const btn = bindBtn || unbindBtn;
            if (!btn || btn.disabled) return;
            btn.disabled = true;
            try {
                if (bindBtn) {
                    await AppService.BindModule(bindBtn.dataset.bind || "");
                    toast("已绑定给当前智能体");
                } else if (unbindBtn) {
                    await AppService.UnbindModule(unbindBtn.dataset.unbind || "");
                    toast("已解绑");
                }
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
                // 失败多半是状态过期（别处已绑走/引用不一致），刷新让按钮回到真实状态。
                await reload();
            }
        });
    }
    document.querySelectorAll<HTMLButtonElement>("[data-logs]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const id = btn.dataset.logs || "";
            const name = modules.find((m) => m.id === id)?.name || id;
            void showModuleLog(id, name);
        });
    });
    document.querySelectorAll<HTMLButtonElement>("[data-settings]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const id = btn.dataset.settings || "";
            const name = modules.find((m) => m.id === id)?.name || id;
            void showModuleSettings(id, name, reload);
        });
    });
    document.querySelectorAll<HTMLButtonElement>("[data-remove]").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const id = btn.dataset.remove || "";
            const name = modules.find((m) => m.id === id)?.name || id;
            if (!window.confirm(`卸载「${name}」？\n模组目录会被删除，config.json 等配置会备份到 data/module_backups/。`)) return;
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
};

import {AppService} from "../../bindings/betteraibridge";
import {esc, toast} from "./core";
import type {PanelCtx} from "./shell";
import type {ModuleCheckView, ModuleView} from "./types";

// 模组页：安装/设置/日志三条明细路径都在这里。
// 明细弹窗是独立函数（不是 renderModsPage 的闭包），刷新整页要靠 lastCtx。
let lastCtx: PanelCtx | null = null;
export const renderModsPage = async (ctx: PanelCtx): Promise<void> => {
    lastCtx = ctx;
    const {body, slug} = ctx;
    // 页面主体（保留原 renderMods 体，别名在上）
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
        document.getElementById("refresh-modules")!.addEventListener("click", () => void renderModsPage(lastCtx!));
        document.getElementById("install-module")!.addEventListener("click", async () => {
            try {
                const path = await AppService.PickModuleFile();
                if (!path) return;
                const check = await AppService.CheckModuleFile(path);
                await showModuleInstall(path, check as unknown as ModuleCheckView);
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
                    await renderModsPage(lastCtx!);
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
                    await renderModsPage(lastCtx!);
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
                    await renderModsPage(lastCtx!);
                } catch (err) {
                    btn.disabled = false;
                    toast(String(err));
                    // 失败多半是状态过期（别处已绑走/引用不一致），刷新让按钮回到真实状态。
                    await renderModsPage(lastCtx!);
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
                void showModuleSettings(id, name);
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
                    await renderModsPage(lastCtx!);
                } catch (err) {
                    btn.disabled = false;
                    toast(String(err));
                }
            });
        });
    };

    // Module settings are rendered from the module's own schema; the launcher
    // never guesses field names. Secrets render empty and keep the stored value
    // when saved empty.
    const showModuleSettings = async (id: string, name: string) => {
        let view: {
            title?: string;
            fields?: Array<Record<string, any>>;
            values?: Record<string, any>;
            hasSchema?: boolean;
            secretSet?: Record<string, boolean>;
            note?: string;
            error?: string;
        } = {};
        try {
            view = await AppService.ModuleSettings(id) as unknown as typeof view;
        } catch (err) {
            toast(String(err));
            return;
        }
        const overlay = document.createElement("div");
        overlay.className = "detail-overlay";
        document.body.appendChild(overlay);
        const close = () => {
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), 180);
        };
        const fields = view.fields || [];
        const values = view.values || {};
        const secrets = view.secretSet || {};
        const rows = fields.map((f) => {
            const key = String(f.key || "");
            const label = esc(String(f.label || key));
            const type = String(f.type || "string");
            const help = f.help ? `<span class="ms-help">${esc(String(f.help))}</span>` : "";
            const req = f.required ? `<span class="ms-req">*</span>` : "";
            if (type === "boolean") {
                const checked = values[key] ? " checked" : "";
                return `<label class="ms-row ms-check"><input type="checkbox" data-key="${esc(key)}" data-type="boolean"${checked}><span class="ms-label">${label}${req}</span>${help}</label>`;
            }
            if (type === "select") {
                const options = (f.options as Array<Record<string, any>>) || [];
                const current = String(values[key] ?? "");
                const opts = options.map((o) => {
                    const v = esc(String(o.value ?? ""));
                    const selected = String(o.value ?? "") === current ? " selected" : "";
                    return `<option value="${v}"${selected}>${esc(String(o.label || o.value || ""))}</option>`;
                }).join("");
                const blank = !f.required && current === "" ? `<option value="" selected>（未选择）</option>` : "";
                return `<label class="ms-row"><span class="ms-label">${label}${req}</span><select class="ms-input" data-key="${esc(key)}" data-type="select">${blank}${opts}</select>${help}</label>`;
            }
            if (type === "text") {
                const text = esc(String(values[key] ?? ""));
                return `<label class="ms-row"><span class="ms-label">${label}${req}</span><textarea class="ms-input ms-textarea" data-key="${esc(key)}" data-type="text" rows="3">${text}</textarea>${help}</label>`;
            }
            if (type === "password") {
                const set = secrets[key] ? " placeholder=\"已保存，留空则不修改\"" : "";
                return `<label class="ms-row"><span class="ms-label">${label}${req}</span><input class="ms-input" type="password" data-key="${esc(key)}" data-type="password" value=""${set} autocomplete="new-password">${help}</label>`;
            }
            const inputType = type === "number" ? "number" : "text";
            const step = type === "number" ? " step=\"any\"" : "";
            const raw = values[key];
            const text = raw === undefined || raw === null ? "" : esc(String(raw));
            return `<label class="ms-row"><span class="ms-label">${label}${req}</span><input class="ms-input" type="${inputType}" data-key="${esc(key)}" data-type="${inputType}" value="${text}"${step}>${help}</label>`;
        }).join("");

        overlay.innerHTML = `
            <div class="detail-sheet ms-sheet">
                <div class="detail-sheet-head">
                    <div>
                        <h2>设置 · ${esc(name)}</h2>
                        <p class="detail-sub">${view.hasSchema ? "字段来自模组自己的 settings.schema.json，保存进该模组的 config.json。" : esc(view.note || "这个模组没有声明设置。")}</p>
                    </div>
                    <button class="btn ghost" id="ms-close">关闭</button>
                </div>
                ${view.hasSchema ? `<div class="ms-body">${rows}</div>
                <div class="ms-foot">
                    <span class="ms-note">含 * 的为必填；密码类字段留空表示不修改。</span>
                    <button class="btn" id="ms-save">保存</button>
                </div>` : `<p class="detail-sub">${esc(view.note || "")}</p>`}
            </div>`;
        requestAnimationFrame(() => overlay.classList.add("show"));
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) close();
        });
        document.getElementById("ms-close")!.addEventListener("click", close);
        const saveBtn = document.getElementById("ms-save") as HTMLButtonElement | null;
        if (saveBtn) {
            saveBtn.addEventListener("click", async () => {
                const payload: Record<string, any> = {};
                overlay.querySelectorAll<HTMLElement>("[data-key]").forEach((el) => {
                    const key = el.dataset.key || "";
                    const type = el.dataset.type || "string";
                    if (type === "boolean") {
                        payload[key] = (el as unknown as HTMLInputElement).checked;
                        return;
                    }
                    const value = (el as unknown as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value;
                    if (type === "number") {
                        if (value.trim() === "") return;
                        payload[key] = Number(value);
                        return;
                    }
                    if (type === "password" && value === "") return;
                    payload[key] = value;
                });
                saveBtn.disabled = true;
                try {
                    await AppService.SaveModuleSettings(id, payload);
                    toast("设置已保存");
                    close();
                    await renderModsPage(lastCtx!);
                } catch (err) {
                    saveBtn.disabled = false;
                    toast(String(err));
                }
            });
        }
    };

    // The module log is the module's own stdout/stderr. The launcher only
    // displays it: no parsing, no filtering, no rewriting.
    const showModuleLog = async (id: string, name: string) => {
        const overlay = document.createElement("div");
        overlay.className = "detail-overlay";
        document.body.appendChild(overlay);
        const close = () => {
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), 180);
        };
        const view = {
            path: "",
            exists: false,
            size: 0,
            truncated: false,
            lines: [] as string[],
        };
        overlay.innerHTML = `
            <div class="detail-sheet mlog-sheet">
                <div class="detail-sheet-head">
                    <div>
                        <h2>日志 · ${esc(name)}</h2>
                        <p class="detail-sub">模组自己的输出（stdout / stderr），最多保留 2 MB，超出自动轮转。</p>
                    </div>
                    <button class="btn ghost" id="mlog-close">关闭</button>
                </div>
                <div class="mlog-meta" id="mlog-meta"></div>
                <pre class="mlog-pre" id="mlog-pre"></pre>
                <div class="ms-foot">
                    <span class="ms-note">清空只会清屏，不会停止模组。</span>
                    <span class="mlog-actions">
                        <button class="btn ghost" id="mlog-refresh">刷新</button>
                        <button class="btn ghost danger-text" id="mlog-clear">清空</button>
                        <button class="btn ghost" id="mlog-dir">打开目录</button>
                    </span>
                </div>
            </div>`;
        requestAnimationFrame(() => overlay.classList.add("show"));
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) close();
        });
        const meta = document.getElementById("mlog-meta") as HTMLElement;
        const pre = document.getElementById("mlog-pre") as HTMLElement;
        const paint = () => {
            const size = view.size > 1024 * 1024
                ? `${(view.size / 1024 / 1024).toFixed(1)} MB`
                : view.size > 1024 ? `${Math.round(view.size / 1024)} KB` : `${view.size} B`;
            meta.textContent = `${view.path} · ${size}${view.truncated ? " · 只显示最后一段" : ""}`;
            pre.textContent = view.lines.length
                ? view.lines.join("\n")
                : "还没有日志。启动一次模组，输出就会出现在这里。";
            pre.scrollTop = pre.scrollHeight;
        };
        const load = async () => {
            try {
                const data = await AppService.ModuleLog(id) as unknown as typeof view;
                view.path = String(data.path || "");
                view.exists = Boolean(data.exists);
                view.size = Number(data.size || 0);
                view.truncated = Boolean(data.truncated);
                view.lines = (data.lines as string[]) || [];
            } catch (err) {
                view.lines = [`读取失败：${String(err)}`];
            }
            paint();
        };
        await load();
        document.getElementById("mlog-close")!.addEventListener("click", close);
        document.getElementById("mlog-refresh")!.addEventListener("click", () => { void load(); });
        document.getElementById("mlog-dir")!.addEventListener("click", async () => {
            try {
                await AppService.OpenModuleLogDir(id);
            } catch (err) {
                toast(String(err));
            }
        });
        document.getElementById("mlog-clear")!.addEventListener("click", async () => {
            if (!window.confirm("清空这个模组的日志？不会停止模组。")) return;
            try {
                await AppService.ClearModuleLog(id);
                await load();
                toast("日志已清空");
            } catch (err) {
                toast(String(err));
            }
        });
    };

    // Installing is a two step flow: scan first (without touching modules/),
    // show what the pack needs, then install only if nothing blocks.
    const showModuleInstall = async (path: string, check: ModuleCheckView) => {
        const overlay = document.createElement("div");
        overlay.className = "detail-overlay";
        document.body.appendChild(overlay);
        const close = () => {
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), 180);
        };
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
        overlay.innerHTML = `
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
            </div>`;
        requestAnimationFrame(() => overlay.classList.add("show"));
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) close();
        });
        document.getElementById("mi-close")!.addEventListener("click", close);
        document.getElementById("mi-cancel")!.addEventListener("click", close);
        const installBtn = document.getElementById("mi-install") as HTMLButtonElement;
        installBtn.addEventListener("click", async () => {
            installBtn.disabled = true;
            try {
                const m = await AppService.InstallModuleFile(path) as unknown as ModuleView;
                toast(`已安装 ${m.name || m.id}`);
                close();
                await renderModsPage(lastCtx!);
            } catch (err) {
                installBtn.disabled = false;
                toast(String(err));
            }
        });
};

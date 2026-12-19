/** 选择器：智能体卡片网格、右键菜单、卸载与导入入口。 */
import {AppService} from "../../bindings/betteraibridge";
import type {AgentView, ArchiveInfo, ImportReport, ImportResult} from "../panel/types";
import {esc, toast} from "../panel/core";
import {avatarMarkup, bindWindowButtons, titlebarMarkup} from "../panel/chrome";
import {showArchiveBatchSetup, showArchiveExport, showArchiveImport, showArchiveProgress, showArchiveSetup} from "./archive";

const app = document.getElementById("app")!;

export function renderSelector() {
    app.innerHTML = `
        <div class="selector-shell">
            ${titlebarMarkup(
                "",
                "",
                `<button class="winlink" id="about-top">关于</button>`,
            )}

            <main class="selector-main">
                <div class="selector-heading">选择或创建智能体</div>
                <div class="agent-row" id="agent-grid"></div>
            </main>

            <footer class="selector-footer">
                <div class="selector-version">
                    <span data-app-version>—</span>
                    <button class="text-btn" id="check-update">检查更新</button>
                </div>
                <div class="selector-foot-actions">
                    <button class="text-btn" id="import-btn">导入存档</button>
                    <button class="text-btn danger-link" id="about-btn">卸载整个 BAB</button>
                </div>
            </footer>
        </div>
    `;

    bindWindowButtons();
    void AppService.RuntimeInfo()
        .then((info) => {
            const el = document.querySelector<HTMLElement>("[data-app-version]");
            if (el) el.textContent = (info as unknown as {version?: string})?.version || "—";
        })
        .catch(() => undefined);

    const grid = document.getElementById("agent-grid")!;
    document.getElementById("about-top")?.addEventListener("click", () => {
        void AppService.OpenURL("https://github.com/Chanko-bab/BetterAIBridge").catch((err) => toast(String(err)));
    });
    document.getElementById("check-update")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        const label = btn.textContent || "检查更新";
        btn.textContent = "检查中…";
        try {
            const info = await AppService.CheckUpdate() as unknown as { available: boolean; latest: string; current: string };
            if (info.available) {
                toast(`发现新版本 ${info.latest}，正在打开下载页…`);
                await AppService.OpenURL(`https://github.com/Chanko-bab/BetterAIBridge/releases`);
            } else {
                toast(`已是最新版本 ${info.current || info.latest || ""}`.trim());
            }
        } catch (err) {
            toast(`检查更新失败：${String(err)}`);
        } finally {
            btn.disabled = false;
            btn.textContent = label;
        }
    });
    // 滚轮横向滑动：卡片多时不用去拖滚动条。
    grid.addEventListener("wheel", (ev) => {
        if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
        ev.preventDefault();
        grid.scrollLeft += ev.deltaY;
    }, { passive: false });
    const about = document.getElementById("about-btn")!;
    about.addEventListener("click", () => { void uninstallBAB(); });
    const importBtn = document.getElementById("import-btn")!;
    importBtn.addEventListener("click", async () => {
        try {
            const infos = await AppService.PickArchiveBatch() as unknown as ArchiveInfo[];
            if (!infos || infos.length === 0) return;
            if (infos.length === 1) {
                if (!(await showArchiveImport(infos[0]))) return;
            }
            const progress = showArchiveProgress(infos.length > 1 ? `正在导入 ${infos.length} 个存档` : "正在导入");
            let results: ImportResult[] = [];
            try {
                results = await AppService.ImportArchives(infos.map((i) => i.path)) as unknown as ImportResult[];
                progress.done(true);
                const pending = results.filter((r) => r.report.needsSetup);
                if (pending.length > 0) {
                    // 模板包必须补全；普通包可稍后。
                    await showArchiveBatchSetup(pending);
                }
                await refresh();
                if (results.length === 1) {
                    const r = results[0];
                    toast(`已导入「${r.agent.name}」：记忆 ${r.report.memoryLines} 行、聊天 ${r.report.chatLines} 条`);
                } else {
                    toast(`已导入 ${results.length} 个智能体`);
                }
            } catch (err) {
                progress.done(false);
                toast(String(err));
            }
        } catch (err) {
            toast(String(err));
        }
    });

    let refreshing = false;
    const refresh = async () => {
        if (refreshing) return;
        refreshing = true;
        try {
            const agents = await AppService.ListAgents() as unknown as AgentView[];
            grid.innerHTML = "";
            // 用过的排前面（按最近使用），没用过的按创建顺序往后；
            // 空列表不写任何占位文案，「新建智能体」那张卡自己会说明。
            const stamp = (a: AgentView) => (a.lastUsed ? Date.parse(a.lastUsed) || 0 : 0);
            agents.sort((x, y) => stamp(y) - stamp(x) || Number(x.isNew) - Number(y.isNew));
            for (const a of agents) {
                const card = document.createElement("div");
                card.className = "agent-card";
                card.title = `打开 ${a.name}`;
                const badges = [
                    a.needsSetup ? `<span class="badge setup">待补全</span>` : "",
                    a.running ? `<span class="badge running">正在运行</span>` : "",
                    a.isNew ? `<span class="badge new">NEW</span>` : "",
                ].join("");
                card.innerHTML = `
                    ${avatarMarkup(a, "agent-avatar")}
                    <div class="agent-name">${esc(a.name)}</div>
                    <div class="agent-badges">${badges}</div>
                    <button class="agent-open" aria-label="打开 ${esc(a.name)}"></button>
                `;
                const open = card.querySelector<HTMLButtonElement>(".agent-open")!;
                open.addEventListener("click", async (ev) => {
                    ev.stopPropagation();
                    if (a.needsSetup) {
                        const done = await showArchiveSetup(a, {setupFields: a.setupFields, mandatory: a.mandatory} as ImportReport);
                        if (!done && a.mandatory) return;
                        await refresh();
                    }
                    open.disabled = true;
                    try {
                        const result = await AppService.LaunchAgent(a.slug);
                        if (result === "focused") {
                            toast(`「${a.name}」已经在运行，已叫到前面`);
                            await refresh();
                        } else {
                            toast(`正在打开「${a.name}」…`);
                        }
                    } catch (err) {
                        open.disabled = false;
                        toast(String(err));
                    }
                });
                card.addEventListener("contextmenu", (ev) => {
                    ev.preventDefault();
                    showAgentMenu(a, ev.clientX, ev.clientY, refresh);
                });
                grid.appendChild(card);
            }
            const add = document.createElement("div");
            add.className = "agent-card add-card";
            add.innerHTML = `<div class="add-plus">+</div><div class="add-label">新建智能体</div>`;
            add.addEventListener("click", openCreate);
            grid.appendChild(add);
        } catch (err) {
            toast(`读取智能体失败：${String(err)}`);
        } finally {
            refreshing = false;
        }
    };

    const openCreate = async () => {
        try {
            await AppService.OpenCreateWindow();
        } catch (err) {
            toast(String(err));
        }
    };

    void refresh();
    window.setInterval(() => { void refresh(); }, 1400);
}

async function uninstallBAB() {
    if (!window.confirm("确定要卸载 BetterAIBridge 吗？正在运行的智能体会阻止卸载。")) return;
    try {
        await AppService.Uninstall();
        toast("卸载器已启动，程序即将退出。");
    } catch (err) {
        toast(String(err));
    }
}

function showAgentMenu(a: AgentView, x: number, y: number, refresh: () => Promise<void>) {
    document.querySelector(".ctx-menu")?.remove();
    const menu = document.createElement("div");
    menu.className = "ctx-menu";
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.innerHTML = `
        <button data-action="detail">详情</button>
        <button data-action="archive">存档</button>
        <button data-action="delete">删除</button>
    `;
    menu.querySelector<HTMLButtonElement>('[data-action="detail"]')!.addEventListener("click", async () => {
        menu.remove();
        try {
            await AppService.OpenDetailWindow(a.slug);
        } catch (err) {
            toast(String(err));
        }
    });
    menu.querySelector<HTMLButtonElement>('[data-action="archive"]')!.addEventListener("click", async () => {
        menu.remove();
        const choice = await showArchiveExport(a);
        if (choice === null) return;
        const progress = showArchiveProgress("正在打包");
        try {
            const path = await AppService.ExportAgentArchive(a.slug, choice.includeKey, choice.asTemplate, choice.groups);
            progress.done(true);
            toast(choice.asTemplate ? `已导出模板：${path}` : `已存档到 ${path}`);
        } catch (err) {
            progress.done(false);
            toast(String(err));
        }
    });
    menu.querySelector<HTMLButtonElement>('[data-action="delete"]')!.addEventListener("click", async () => {
        menu.remove();
        if (!window.confirm(`删除「${a.name}」？\n文件会移到回收站，数据不再出现在启动器里。`)) return;
        try {
            await AppService.DeleteAgent(a.slug);
            toast(`已删除「${a.name}」`);
            await refresh();
        } catch (err) {
            toast(String(err));
        }
    });
    document.body.appendChild(menu);
    const close = () => menu.remove();
    window.setTimeout(() => {
        document.addEventListener("click", close, {once: true});
        document.addEventListener("contextmenu", close, {once: true});
    }, 0);
}


/** 选择器：智能体卡片网格、右键菜单、卸载与导入入口。 */
import {AppService} from "../../bindings/betteraibridge";
import type {AgentView, ArchiveInfo, ImportReport, ImportResult} from "../panel/types";
import {esc, toast} from "../panel/core";
import {avatarMarkup, bindWindowButtons, titlebarMarkup} from "../panel/chrome";
import {showArchiveBatchSetup, showArchiveExport, showArchiveImport, showArchiveProgress, showArchiveSetup} from "./archive";
import {mountInlineSystemSettings} from "./system-settings";

const app = document.getElementById("app")!;

export function renderSelector() {
    app.innerHTML = `
        <div class="selector-shell" id="selector-shell">
            ${titlebarMarkup(
                "",
                "",
                `<button class="winlink" id="about-top">关于</button><button class="winlink" id="help-top" aria-expanded="false">说明</button>`,
            )}

            <div class="selector-curtain" id="help-curtain" aria-hidden="true">
                <div class="selector-curtain-scroll" id="help-scroll" tabindex="0">
                    <div class="selector-curtain-placeholder" aria-label="说明内容占位"></div>
                </div>
            </div>

            <main class="selector-main" id="selector-home">
                <div class="selector-heading">选择或创建智能体</div>
                <div class="agent-row" id="agent-grid"></div>
            </main>

            <section class="selector-settings-view" id="selector-settings-view" aria-hidden="true">
                <div class="selector-settings-host" id="selector-settings-host"></div>
            </section>

            <footer class="selector-footer">
                <div class="selector-version">
                    <span data-app-version>—</span>
                    <button class="text-btn" id="check-update">检查更新</button>
                </div>
                <div class="selector-foot-actions">
                    <button class="text-btn" id="system-settings-btn" aria-pressed="false" title="BAB 系统设置">设置</button>
                    <button class="text-btn" id="import-btn">导入存档</button>
                    <button class="text-btn danger-link" id="about-btn">卸载整个 BAB</button>
                </div>
            </footer>
        </div>
    `;

    bindWindowButtons();
    const shell = document.getElementById("selector-shell")!;
    const home = document.getElementById("selector-home")!;
    const settingsView = document.getElementById("selector-settings-view")!;
    const settingsHost = document.getElementById("selector-settings-host")!;
    const settingsBtn = document.getElementById("system-settings-btn") as HTMLButtonElement;
    const helpBtn = document.getElementById("help-top") as HTMLButtonElement;
    const curtain = document.getElementById("help-curtain")!;
    const helpScroll = document.getElementById("help-scroll")!;
    let settingsOpen = false;
    let settingsLoaded = false;
    let helpOpen = false;
    const setHelp = (open: boolean): void => {
        helpOpen = open;
        shell.classList.toggle("is-help-open", open);
        helpBtn.setAttribute("aria-expanded", String(open));
        curtain.setAttribute("aria-hidden", String(!open));
        if (open) helpScroll.scrollTop = 0;
    };
    helpBtn.addEventListener("click", () => setHelp(!helpOpen));
    document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape" && helpOpen) setHelp(false);
    });
    settingsBtn.addEventListener("click", async () => {
        if (helpOpen) return;
        settingsOpen = !settingsOpen;
        shell.classList.toggle("is-settings", settingsOpen);
        settingsBtn.setAttribute("aria-pressed", String(settingsOpen));
        home.setAttribute("aria-hidden", String(settingsOpen));
        settingsView.setAttribute("aria-hidden", String(!settingsOpen));
        if (settingsOpen && !settingsLoaded) {
            settingsLoaded = true;
            try {
                await mountInlineSystemSettings(settingsHost);
            } catch (err) {
                settingsLoaded = false;
                toast(`读取 BAB 设置失败：${String(err)}`);
            }
        }
    });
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

    // 卡片按 slug 复用同一个 DOM 节点：每 1.4 秒只拉数据、按字段就地更新。
    // 旧实现对 grid.innerHTML 整体清空重建，鼠标下的卡片会被销毁再新建，
    // :hover / 过渡随之反复中断，看起来就是卡片“自己不停弹起”。
    type CardRef = {
        agent: AgentView;
        el: HTMLDivElement;
        open: HTMLButtonElement;
        name: string | null;
        avatarData: string | undefined;
        avatarName: string | null;
        badges: string | null;
    };
    const cards = new Map<string, CardRef>();
    let addCard: HTMLDivElement | null = null;

    const getAddCard = (): HTMLDivElement => {
        if (addCard) return addCard;
        const add = document.createElement("div");
        add.className = "agent-card add-card";
        add.innerHTML = `<div class="add-plus">+</div><div class="add-label">新建智能体</div>`;
        add.addEventListener("click", openCreate);
        addCard = add;
        return add;
    };

    const createCard = (a: AgentView): CardRef => {
        const el = document.createElement("div");
        el.className = "agent-card";
        el.innerHTML = `
            ${avatarMarkup(a, "agent-avatar")}
            <div class="agent-name"></div>
            <div class="agent-badges"></div>
            <button class="agent-open"></button>
        `;
        const open = el.querySelector<HTMLButtonElement>(".agent-open")!;
        // 监听器只建一次，读 ref.agent 的最新值，所以刷新不会丢点击/右键。
        const ref: CardRef = {
            agent: a, el, open,
            name: null, avatarData: a.avatarData, avatarName: a.name || "", badges: null,
        };
        open.addEventListener("click", async (ev) => {
            ev.stopPropagation();
            if (ref.agent.needsSetup) {
                const current = ref.agent;
                const done = await showArchiveSetup(current, {setupFields: current.setupFields, mandatory: current.mandatory} as ImportReport);
                if (!done && current.mandatory) return;
                await refresh();
            }
            open.disabled = true;
            try {
                const result = await AppService.LaunchAgent(ref.agent.slug);
                if (result === "focused") {
                    toast(`「${ref.agent.name}」已经在运行，已叫到前面`);
                    await refresh();
                } else {
                    toast(`正在打开「${ref.agent.name}」…`);
                }
            } catch (err) {
                toast(String(err));
            } finally {
                open.disabled = false;
            }
        });
        el.addEventListener("contextmenu", (ev) => {
            ev.preventDefault();
            showAgentMenu(ref.agent, ev.clientX, ev.clientY, refresh);
        });
        return ref;
    };

    const paintCard = (ref: CardRef, a: AgentView): void => {
        ref.agent = a;
        const name = a.name || "";
        if (ref.name !== name) {
            ref.name = name;
            ref.el.title = `打开 ${name}`;
            ref.el.querySelector(".agent-name")!.textContent = name;
            ref.open.setAttribute("aria-label", `打开 ${name}`);
        }
        // 头像由 avatarData 或名字首字决定；两者都没变就不动 DOM。
        if (ref.avatarData !== a.avatarData || ref.avatarName !== name) {
            ref.avatarData = a.avatarData;
            ref.avatarName = name;
            const old = ref.el.querySelector(".agent-avatar");
            if (old) old.outerHTML = avatarMarkup(a, "agent-avatar");
        }
        const badges = [
            a.needsSetup ? `<span class="badge setup">待补全</span>` : "",
            a.running ? `<span class="badge running">正在运行</span>` : "",
            a.isNew ? `<span class="badge new">NEW</span>` : "",
        ].join("");
        if (ref.badges !== badges) {
            ref.badges = badges;
            ref.el.querySelector(".agent-badges")!.innerHTML = badges;
        }
    };

    const syncCards = (agents: AgentView[]): void => {
        // 用过的排前面（按最近使用），没用过的按创建顺序往后；
        // 空列表不写任何占位文案，「新建智能体」那张卡自己会说明。
        const stamp = (a: AgentView) => (a.lastUsed ? Date.parse(a.lastUsed) || 0 : 0);
        agents.sort((x, y) => stamp(y) - stamp(x) || Number(x.isNew) - Number(y.isNew));

        const wanted: HTMLElement[] = [];
        const alive = new Set<string>();
        for (const a of agents) {
            alive.add(a.slug);
            let ref = cards.get(a.slug);
            if (!ref) {
                ref = createCard(a);
                cards.set(a.slug, ref);
            }
            paintCard(ref, a);
            wanted.push(ref.el);
        }
        // 已删除（或导入时被替换）的智能体：只摘掉对应卡片。
        for (const [slug, ref] of cards) {
            if (!alive.has(slug)) {
                ref.el.remove();
                cards.delete(slug);
            }
        }
        wanted.push(getAddCard());

        // 只移动位置不对的节点；数据没变时这里一次 DOM 写都不做，悬停节点原样保留。
        for (let i = 0; i < wanted.length; i++) {
            const node = wanted[i];
            const at = grid.children[i] || null;
            if (at !== node) grid.insertBefore(node, at);
        }
    };

    let refreshing = false;
    const refresh = async () => {
        if (refreshing) return;
        refreshing = true;
        try {
            const agents = await AppService.ListAgents() as unknown as AgentView[];
            syncCards(agents);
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
    const online = a.presence === "online";
    const busy = a.presence === "busy";
    menu.innerHTML = `
        <div class="ctx-head">${esc(a.name || "")}<span>${a.running ? "正在运行" : "未运行"}</span></div>
        <button data-action="detail">详情</button>
        <button data-action="open">打开控制面板</button>
        <div class="ctx-sep"></div>
        <div class="ctx-sub ${a.running ? "" : "disabled"}">
            <button data-action="status" ${a.running ? "" : "disabled"}>状态 <span class="ctx-arrow">▸</span></button>
            <div class="ctx-submenu">
                <button data-action="presence-online" ${a.running ? "" : "disabled"}>${online ? "✓ " : ""}在线</button>
                <button data-action="presence-busy" ${a.running ? "" : "disabled"}>${busy ? "✓ " : ""}忙碌</button>
            </div>
        </div>
        <div class="ctx-sep"></div>
        <button data-action="data-dir">打开数据目录</button>
        <button data-action="archive">存档</button>
        <button data-action="delete">删除</button>
        <div class="ctx-sep"></div>
        <button data-action="quit" ${a.running ? "" : "disabled"}>退出「${esc(a.name || "")}」</button>
    `;
    menu.querySelector<HTMLButtonElement>('[data-action="detail"]')!.addEventListener("click", async () => {
        menu.remove();
        try {
            await AppService.OpenDetailWindow(a.slug);
        } catch (err) {
            toast(String(err));
        }
    });
    menu.querySelector<HTMLButtonElement>('[data-action="open"]')!.addEventListener("click", async () => {
        menu.remove();
        try {
            const result = await AppService.LaunchAgent(a.slug);
            toast(result === "focused" ? `「${a.name}」已经在运行，已叫到前面` : `正在打开「${a.name}」…`);
            await refresh();
        } catch (err) {
            toast(String(err));
        }
    });
    const statusBtn = menu.querySelector<HTMLButtonElement>('[data-action="status"]')!;
    statusBtn.addEventListener("click", (ev) => {
        if (statusBtn.disabled) return;
        ev.stopPropagation();
        menu.querySelector(".ctx-sub")?.classList.toggle("sub-open");
    });
    const setPresence = async (state: "online" | "busy"): Promise<void> => {
        menu.remove();
        try {
            await AppService.SetAgentPresence(a.slug, state);
            toast(`「${a.name}」已设为${state === "online" ? "在线" : "忙碌"}`);
            await refresh();
        } catch (err) {
            toast(String(err));
        }
    };
    menu.querySelector<HTMLButtonElement>('[data-action="presence-online"]')!.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void setPresence("online");
    });
    menu.querySelector<HTMLButtonElement>('[data-action="presence-busy"]')!.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void setPresence("busy");
    });
    menu.querySelector<HTMLButtonElement>('[data-action="data-dir"]')!.addEventListener("click", async () => {
        menu.remove();
        try {
            await AppService.OpenDataDir(a.slug);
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
        const prompt = a.running
            ? `「${a.name}」正在运行，要先退出再删除吗？\n退出后文件会移到回收站，数据不再出现在启动器里。`
            : `删除「${a.name}」？\n文件会移到回收站，数据不再出现在启动器里。`;
        if (!window.confirm(prompt)) return;
        try {
            if (a.running) await AppService.QuitAgent(a.slug);
            await AppService.DeleteAgent(a.slug);
            toast(`已删除「${a.name}」`);
            await refresh();
        } catch (err) {
            toast(String(err));
        }
    });
    menu.querySelector<HTMLButtonElement>('[data-action="quit"]')!.addEventListener("click", async () => {
        menu.remove();
        try {
            await AppService.QuitAgent(a.slug);
            toast(`正在退出「${a.name}」…`);
            await refresh();
        } catch (err) {
            toast(String(err));
        }
    });
    document.body.appendChild(menu);
    // 菜单不出窗：靠右下角时往回挪。
    const rect = menu.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - rect.width - 8);
    const maxY = Math.max(8, window.innerHeight - rect.height - 8);
    menu.style.left = `${Math.min(x, maxX)}px`;
    menu.style.top = `${Math.min(y, maxY)}px`;
    const close = () => menu.remove();
    window.setTimeout(() => {
        document.addEventListener("click", close, {once: true});
        document.addEventListener("contextmenu", close, {once: true});
    }, 0);
}

import {AppService} from "../bindings/betteraibridge";

import type {
    AgentView, ArchiveInfo, ImportResult, ArchiveProgress, PackRow, NannyFact, CustomStyleProfile,
    RuntimeInfo,
} from "./panel/types";
import {esc, errText, toast, EMOTION_LABELS} from "./panel/core";
import {avatarMarkup, bindWindowButtons, titlebarMarkup} from "./panel/chrome";
import {buildShell} from "./panel/shell";
import {renderChatPage, stopProactiveLoop} from "./panel/chat";
import {renderModsPage} from "./panel/mods";
import {renderSettingsPage} from "./panel/settings";
import {renderAppearancePage} from "./panel/appearance";
import {renderLogsPage, stopLogsPoll} from "./panel/logs";
import {parkLive2D, renderLive2DPage} from "./panel/live2d";
import {renderServicesPage} from "./panel/services";


const app = document.getElementById("app")!;
const params = new URLSearchParams(location.search);
const rawMode = params.get("mode");
const mode: "selector" | "agent" | "create" | "detail" | "downloads" | "nanny" =
    rawMode === "agent" ? "agent"
        : rawMode === "create" ? "create"
            : rawMode === "detail" ? "detail"
                : rawMode === "downloads" ? "downloads"
                    : rawMode === "nanny" ? "nanny"
                        : "selector";
const initialSlug = params.get("slug") || "";
const initialName = params.get("name") || "";
const initialPage = ["chat", "services", "mods", "settings", "appearance", "logs"].includes(params.get("page") || "")
    ? (params.get("page") as string)
    : "chat";



function archiveSize(n: number): string {
    if (!Number.isFinite(n) || n <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let v = n;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
        v /= 1024;
        i++;
    }
    return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

// 导出前问一句要不要带 Key：默认不带。
function showArchiveExport(agent: AgentView): Promise<boolean | null> {
    return new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.className = "detail-overlay";
        document.body.appendChild(overlay);
        let settled = false;
        const finish = (value: boolean | null) => {
            if (settled) return;
            settled = true;
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), 180);
            resolve(value);
        };
        overlay.innerHTML = `
            <div class="detail-sheet ax-sheet">
                <div class="detail-sheet-head">
                    <div>
                        <h2>导出存档 · ${esc(agent.name)}</h2>
                        <p class="detail-sub">把人格、记忆、情绪、聊天记录和模组打成一个 .babpak。</p>
                    </div>
                    <button class="btn ghost" id="ax-close">关闭</button>
                </div>
                <label class="ax-check">
                    <input type="checkbox" id="ax-key">
                    <span>包含 API Key</span>
                </label>
                <p class="detail-sub ax-warn">默认不带。带上后换电脑不用重填，但拿到存档的人也能用这份额度。</p>
                <div class="ms-foot">
                    <span class="ms-note">聊天记录只带最近 14 天（至少 200 条、最多 2000 条）。</span>
                    <button class="btn" id="ax-ok">导出</button>
                </div>
            </div>`;
        requestAnimationFrame(() => overlay.classList.add("show"));
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) finish(null);
        });
        overlay.querySelector("#ax-close")!.addEventListener("click", () => finish(null));
        overlay.querySelector("#ax-ok")!.addEventListener("click", () => {
            const key = (overlay.querySelector("#ax-key") as HTMLInputElement).checked;
            finish(key);
        });
    });
}

function showArchiveImport(info: ArchiveInfo): Promise<boolean> {
    return new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.className = "detail-overlay";
        document.body.appendChild(overlay);
        let settled = false;
        const finish = (value: boolean) => {
            if (settled) return;
            settled = true;
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), 180);
            resolve(value);
        };
        const chat = info.chat?.lines ? `最近 ${info.chat.lines} 条` : "没有聊天记录";
        const mem = info.memory
            ? `${info.memory.lines} 行 / ${info.memory.days} 个文件${info.memory.digests ? ` / ${info.memory.digests} 份摘要` : ""}`
            : "没有记忆";
        const rows = [
            ["格式", info.legacy ? "旧版存档（bab-archive/1）" : "新版存档（bab-archive/2）"],
            ["名字", info.name || "（未写名字）"],
            ["大小", `${archiveSize(info.bytes)}（解压后约 ${archiveSize(info.unpacked)}）`],
            ["文件", `${info.files} 个`],
            ["记忆", mem],
            ["聊天", chat],
            ["API Key", info.hasKey ? "带 Key（旧档导入会丢弃）" : "不带 Key"],
        ].map(([k, v]) => `<div class="ax-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("");
        overlay.innerHTML = `
            <div class="detail-sheet ax-sheet">
                <div class="detail-sheet-head">
                    <div>
                        <h2>导入存档</h2>
                        <p class="detail-sub">导入会新建一个智能体，不会覆盖现有的。</p>
                    </div>
                    <button class="btn ghost" id="ai-close">取消</button>
                </div>
                ${rows}
                ${info.legacy ? `<p class="detail-sub ax-warn">旧版存档的记忆会按门合并成单份记忆；情绪与人格会沿用旧值。</p>` : ""}
                ${info.legacy && (!info.hasAvatar || !info.memory?.digests)
                    ? `<p class="detail-sub ax-warn">旧存档没有${!info.hasAvatar ? "头像" : ""}${!info.hasAvatar && !info.memory?.digests ? "、" : ""}${!info.memory?.digests ? "摘要" : ""}，导入后可在设置里补。</p>`
                    : ""}
                ${info.warning ? `<p class="detail-sub ax-warn">${esc(info.warning)}</p>` : ""}
                <div class="ms-foot">
                    <span class="ms-note">${esc(info.path)}</span>
                    <button class="btn" id="ai-ok">导入</button>
                </div>
            </div>`;
        requestAnimationFrame(() => overlay.classList.add("show"));
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) finish(false);
        });
        overlay.querySelector("#ai-close")!.addEventListener("click", () => finish(false));
        overlay.querySelector("#ai-ok")!.addEventListener("click", () => finish(true));
    });
}

// 打包/解包可能很久，这里显示一行进度，轮询 Go 侧的状态。
function showArchiveProgress(title: string): {done: (ok: boolean) => void} {
    const overlay = document.createElement("div");
    overlay.className = "detail-overlay show";
    document.body.appendChild(overlay);
    overlay.innerHTML = `
        <div class="detail-sheet ax-sheet">
            <h2>${esc(title)}…</h2>
            <p class="detail-sub" id="ap-text">准备中</p>
            <div class="ax-bar"><i id="ap-fill"></i></div>
        </div>`;
    const text = overlay.querySelector("#ap-text") as HTMLElement;
    const fill = overlay.querySelector("#ap-fill") as HTMLElement;
    const timer = window.setInterval(async () => {
        try {
            const p = await AppService.ArchiveProgress() as unknown as ArchiveProgress;
            if (!p || !p.phase) return;
            if (p.phase === "start") {
                text.textContent = "准备中";
                return;
            }
            if (p.phase === "error") {
                text.textContent = "失败";
                return;
            }
            const pct = p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0;
            text.textContent = `${p.phase === "extract" ? "解包" : "打包"} ${pct}%（${archiveSize(p.done)} / ${archiveSize(p.total)}）`;
            fill.style.width = `${pct}%`;
        } catch {
            // 轮询失败就安静等下一次。
        }
    }, 250);
    return {
        done: (ok: boolean) => {
            window.clearInterval(timer);
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), 180);
            if (ok) toast(`${title}完成`);
        },
    };
}

async function boot() {
    if (mode === "agent") {
        await renderAgent();
    } else if (mode === "create") {
        renderCreate();
    } else if (mode === "detail") {
        await renderDetail();
    } else if (mode === "downloads") {
        await renderDownloads();
    } else if (mode === "nanny") {
        await renderNanny();
    } else {
        renderSelector();
    }
}

// 保姆本体的小窗。这一步只做「开得出来 + 看得到启动器事实」，
// 还没有模型回合；聊天里整行 /wake up bab_nanny 才会打开它。
async function renderNanny() {
    app.innerHTML = `
        <div class="dlg-shell nanny-shell">
            ${titlebarMarkup("保姆")}
            <div class="dlg-body">
                <p class="nanny-note">现在只能看启动器的事实；接上模型后，这里才聊得起来。</p>
                <div class="nanny-facts" id="nanny-facts"><p class="muted">读取中…</p></div>
                <p class="muted dlg-foot">保姆不改任何东西：不改代码、不改文件、不改智能体的资料。</p>
            </div>
        </div>
    `;
    bindWindowButtons();
    const box = document.getElementById("nanny-facts")!;
    const paint = async () => {
        try {
            const facts = await AppService.NannyFacts() as unknown as NannyFact[];
            box.innerHTML = (facts || []).map((f) => `
                <div class="nanny-item level-${esc(f.level)}">
                    <span class="nanny-dot"></span>
                    <div class="nanny-text">
                        <strong>${esc(f.title)}</strong>
                        ${f.note ? `<span>${esc(f.note)}</span>` : ""}
                    </div>
                </div>`).join("");
        } catch (err) {
            box.innerHTML = `<p class="muted">${esc(errText(err))}</p>`;
        }
    };
    void paint();
    window.setInterval(() => void paint(), 5000);
}

// 下载器是一个独立小窗：只显示「要下的东西」和进度；下载本身由需要包的
// 功能触发（例如语音里选「离线包」），这里只负责看和取消。
let downloadsTimer: number | undefined;

async function renderDownloads() {
    app.innerHTML = `
        <div class="dlg-shell">
            ${titlebarMarkup("下载器", "", "")}
            <div class="dlg-body">
                <div class="dlg-list" id="dlg-list"><p class="muted">读取中…</p></div>
                <p class="muted dlg-foot">关掉窗口不会中断下载。</p>
            </div>
        </div>
    `;
    bindWindowButtons();
    const list = document.getElementById("dlg-list")!;

    const paint = async () => {
        window.clearTimeout(downloadsTimer);
        let rows: PackRow[] = [];
        try {
            rows = await AppService.Packs() as unknown as PackRow[];
        } catch (err) {
            list.innerHTML = `<p class="muted">${esc(errText(err))}</p>`;
            return;
        }
        // 下载器只是传输列表：已下好的、正在下的、失败待重试的。
        // 没开始下载的包属于「谁需要它」的那个功能，不在这里提前出现。
        const visible = rows.filter((p) => p.status === "installed" || p.status === "downloading" || p.status === "failed");
        if (!visible.length) {
            list.innerHTML = `<p class="muted">还没有下载任务。</p>`;
            return;
        }
        const busy = visible.some((p) => p.status === "downloading");
        list.innerHTML = visible.map((p) => {
            const size = archiveSize(p.bytes || 0);
            const pr = p.progress;
            const pct = pr && pr.total > 0 ? Math.min(100, Math.round((pr.done / pr.total) * 100)) : 0;
            if (p.status === "downloading" && pr) {
                const speed = pr.speed > 0 ? ` · ${archiveSize(pr.speed)}/s` : "";
                const phase = pr.phase === "verify" ? "校验中"
                    : pr.phase === "extract" ? "解包中"
                        : `${pct}%${speed}`;
                return `<div class="pack-row" data-pack="${esc(p.id)}">
                    <div class="pack-main">
                        <div class="pack-name">${esc(p.name)}<span class="pack-size">${size}</span></div>
                        <div class="pack-bar"><i style="width:${pct}%"></i></div>
                        <div class="pack-note">${esc(phase)}</div>
                    </div>
                    <button class="btn ghost" data-pack-cancel="${esc(p.id)}">取消</button>
                </div>`;
            }
            if (p.status === "installed") {
                const tag = p.unpinned ? `<span class="pack-tag">未校验</span>` : "";
                return `<div class="pack-row" data-pack="${esc(p.id)}">
                    <div class="pack-main">
                        <div class="pack-name">${esc(p.name)}<span class="pack-size">${size}</span>${tag}</div>
                        <div class="pack-note">已下载 · ${esc(p.version || "")}</div>
                    </div>
                    <button class="btn ghost danger-text" data-pack-remove="${esc(p.id)}">删除</button>
                </div>`;
            }
            const why = p.progress?.err ? `失败：${p.progress.err}` : "下载失败";
            return `<div class="pack-row" data-pack="${esc(p.id)}">
                <div class="pack-main">
                    <div class="pack-name">${esc(p.name)}<span class="pack-size">${size}</span></div>
                    <div class="pack-note">${esc(why)}</div>
                </div>
                <button class="btn ghost" data-pack-start="${esc(p.id)}">重试</button>
                <button class="btn ghost danger-text" data-pack-remove="${esc(p.id)}">删除</button>
            </div>`;
        }).join("");

        list.querySelectorAll<HTMLButtonElement>("[data-pack-start]").forEach((b) => {
            b.addEventListener("click", async () => {
                b.disabled = true;
                try {
                    await AppService.StartPack(b.dataset.packStart!);
                } catch (err) {
                    toast(errText(err));
                    b.disabled = false;
                }
                void paint();
            });
        });
        list.querySelectorAll<HTMLButtonElement>("[data-pack-cancel]").forEach((b) => {
            b.addEventListener("click", async () => {
                b.disabled = true;
                try { await AppService.CancelPack(b.dataset.packCancel!); } catch (err) { toast(errText(err)); }
                void paint();
            });
        });
        list.querySelectorAll<HTMLButtonElement>("[data-pack-remove]").forEach((b) => {
            b.addEventListener("click", async () => {
                if (!window.confirm("删掉这个离线包？下次要用得重新下载。")) return;
                b.disabled = true;
                try { await AppService.RemovePack(b.dataset.packRemove!); } catch (err) { toast(errText(err)); }
                void paint();
            });
        });
        if (busy) downloadsTimer = window.setTimeout(() => void paint(), 600);
    };

    await paint();
}

function renderSelector() {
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
                    <span>0.7.0</span>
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
            const info = await AppService.PickArchive() as unknown as ArchiveInfo | null;
            if (!info) return;
            if (!(await showArchiveImport(info))) return;
            const progress = showArchiveProgress("正在导入");
            try {
                const result = await AppService.ImportArchive(info.path) as unknown as ImportResult;
                progress.done(true);
                await refresh();
                const r = result.report;
                toast(`已导入「${result.agent.name}」：记忆 ${r.memoryLines} 行、聊天 ${r.chatLines} 条`);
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
        const includeKey = await showArchiveExport(a);
        if (includeKey === null) return;
        const progress = showArchiveProgress("正在打包");
        try {
            const path = await AppService.ExportAgentArchive(a.slug, includeKey);
            progress.done(true);
            toast(`已存档到 ${path}`);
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

const RACES = ["正常人类", "亚兽人", "兽人", "精灵", "妖族", "机器人", "魔族", "其他"];
function identityLabel(race: string): string {
    if (race === "正常人类") return "职业";
    if (race === "亚兽人") return "族属";
    return "身份";
}
function identityHint(race: string): string {
    if (race === "正常人类") return "例：高中生、医生、咖啡店店员";
    if (race === "亚兽人") return "例：猫人 · 咖啡店店员";
    return "例：狼族战士、家用机器人、见习魔女";
}

function renderCreate() {
    const draft = {
        apiKey: "", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat",
        userNickname: "", name: "", gender: "女", race: "正常人类", identity: "", selfName: "我", relation: "搭档",
        userTitle: "", age: "", height: "", weight: "", likes: "", supplement: "",
        personality: "",
        style: "温柔共情", customStyle: "", voice: "zh-CN-XiaoxiaoNeural",
        customProfile: "",
    };
    let step = 0;
    let persona = "";
    let styleProfile: CustomStyleProfile | null = null;
    let busy = false;
    let error = "";
    let avatarData = "";
    let titleIdeas: string[] = [];
    const styleGroups: [string, string, string[]][] = [
        ["网红二创", "二创、网文圈流行的标签，味道重、好演。",
            ["傲娇", "雌小鬼", "软萌夹子", "腹黑", "毒舌", "小恶魔"]],
        ["常规经典", "通用性格，日常聊天最稳的一档。",
            ["温柔共情", "清冷理智", "热烈乐天", "内敛敏感", "直率火爆", "佛系淡然", "强势自律"]],
        ["特殊慎用", "剧情向，不建议日常长聊。",
            ["病娇", "悲观厌世", "偏执研究者"]],
    ];
    const voices = [
        ["晓晓 · 女 · 温和", "zh-CN-XiaoxiaoNeural"],
        ["晓伊 · 女 · 活泼", "zh-CN-XiaoyiNeural"],
        ["云希 · 男 · 少年", "zh-CN-YunxiNeural"],
        ["云健 · 男 · 沉稳", "zh-CN-YunjianNeural"],
        ["晓北 · 女 · 东北", "zh-CN-liaoning-XiaobeiNeural"],
    ];
    const progress = () => `<div class="wizard-progress">${[0, 1, 2, 3, 4].map((i) =>
        `<span class="${i === step ? "active" : (i < step ? "done" : "")}"></span>`).join("")}</div>`;
    const err = () => {
        if (!error) return "";
        const cut = error.indexOf("\n---\n");
        const head = cut >= 0 ? error.slice(0, cut) : error;
        const detail = cut >= 0 ? error.slice(cut + 5).trim() : "";
        return `<div class="wizard-error"><p>${esc(head)}</p>${detail
            ? `<details><summary>查看详情</summary><pre>${esc(detail)}</pre></details>` : ""}</div>`;
    };
    const head = (title: string, hint = "") => `
        <div class="wizard-head">
            <div class="create-kicker">保姆 · 第 ${step + 1} 步</div>
            <h1 class="create-title">${title}</h1>
            ${hint ? `<p class="create-hint">${hint}</p>` : ""}
        </div>`;
    const avatarPreview = () => avatarData
        ? `<div class="create-avatar has-image"><img src="${avatarData}" alt=""/></div>`
        : `<div class="create-avatar">?</div>`;

    const paint = () => {
        let body = "";
        if (step === 0) {
            body = `
                ${head("我需要您为其接上大脑")}
                <div class="wizard-fields">
                    <label class="field-label">您的昵称<input id="w-nick" class="field-input"
                        value="${esc(draft.userNickname)}" placeholder="昵称、网名、代号，必填。"/></label>
                    <label class="field-label">API Key<input id="w-key" class="field-input" type="password"
                        value="${esc(draft.apiKey)}" placeholder="sk-..."/></label>
                    <label class="field-label">API 地址<input id="w-base" class="field-input"
                        value="${esc(draft.baseUrl)}"/></label>
                    <label class="field-label">模型<input id="w-model" class="field-input"
                        value="${esc(draft.model)}"/></label>
                </div>
                ${err()}
                <div class="wizard-actions">
                    <button class="btn" id="w-cancel">取消</button>
                    <button class="btn ghost" id="w-test" ${busy ? "disabled" : ""}>先验证一下</button>
                    <button class="btn primary" id="w-next" ${busy ? "disabled" : ""}>${busy ? "验证中…" : "下一步"}</button>
                </div>
                <p class="create-note">创建时退出不保存填写内容。</p>`;
        } else if (step === 1) {
            body = `
                ${head("请给您的智能体取个名字")}
                <div class="create-avatar-row">${avatarPreview()}
                    <label class="btn ghost avatar-pick">选择头像<input id="w-avatar" type="file" accept="image/*" hidden/></label>
                </div>
                <div class="wizard-fields two">
                    <label class="field-label">名字<input id="w-name" class="field-input" maxlength="24"
                        value="${esc(draft.name)}" placeholder="例：小满、阿岚、Echo"/></label>
                    <label class="field-label">性别<select id="w-gender" class="field-input">
                        ${[["女", "女（她）"], ["男", "男（他）"], ["无性别", "无性别（它）"], ["不设定", "不设定（祂）"]].map(([value, label]) => `<option value="${value}" ${value === draft.gender ? "selected" : ""}>${label}</option>`).join("")}
                    </select></label>
                </div>
                <div class="wizard-fields">
                    <label class="field-label">种族<select id="w-race" class="field-input">
                        ${RACES.map((r) => `<option ${(RACES.includes(draft.race) ? r === draft.race : r === "其他") ? "selected" : ""}>${r}</option>`).join("")}
                    </select></label>
                    <label class="field-label" id="w-race-custom-label" style="${RACES.includes(draft.race) ? "display:none" : ""}">自定义种族<input id="w-race-custom" class="field-input"
                        value="${esc(RACES.includes(draft.race) ? "" : draft.race)}" placeholder="例：海底族、梦魇"/></label>
                    <label class="field-label" id="w-identity-label"><span id="w-identity-text">${identityLabel(draft.race)}</span><input id="w-identity" class="field-input"
                        value="${esc(draft.identity)}" placeholder="${identityHint(draft.race)}"/></label>
                    <label class="field-label wide">自称（可多个，用 / 分开）<input id="w-self" class="field-input"
                        value="${esc(draft.selfName)}" placeholder="我 / 本人 / 本小姐"/></label>
                </div>
                ${err()}
                <div class="wizard-actions"><button class="btn" id="w-back">上一步</button>
                    <button class="btn primary" id="w-next">下一步</button></div>`;
        } else if (step === 2) {
            body = `
                ${head("再补一点详细资料", "这部分可跳过；生成后不能再改。")}
                <div class="wizard-fields two">
                    <label class="field-label">年龄<input id="w-age" class="field-input" value="${esc(draft.age)}"/></label>
                    <label class="field-label">身高<input id="w-height" class="field-input" value="${esc(draft.height)}" placeholder="cm"/></label>
                    <label class="field-label">体重<input id="w-weight" class="field-input" value="${esc(draft.weight)}" placeholder="kg"/></label>
                    <label class="field-label">喜好<input id="w-likes" class="field-input"
                        value="${esc(draft.likes)}" placeholder="喜欢的东西、常做的事"/></label>
                    <label class="field-label wide">补充资料<textarea id="w-supplement" class="field-input" rows="5"
                        placeholder="经历、说话习惯、禁忌，或者直接粘一段设定">${esc(draft.supplement)}</textarea></label>
                </div>
                ${err()}
                <div class="wizard-actions"><button class="btn" id="w-back">上一步</button>
                    <button class="btn ghost" id="w-skip">跳过</button>
                    <button class="btn primary" id="w-next">下一步</button></div>`;
        } else if (step === 3) {
            const presets = ["搭档", "主人", "朋友", "家人", "恋人", "老师"];
            const current = presets.includes(draft.relation) ? draft.relation : (draft.relation ? "自定义" : "陌生");
            const customRelation = current === "自定义" ? draft.relation : "";
            body = `
                ${head("TA 该怎么称呼您？", "身份只是预设；第一次见面 TA 会重新认识您。")}
                <div class="wizard-fields">
                    <label class="field-label">TA 把您当作<select id="w-relation" class="field-input">
                        ${presets.map((v) => `<option ${v === current ? "selected" : ""}>${v}</option>`).join("")}
                        <option ${current === "自定义" ? "selected" : ""}>自定义</option>
                    </select></label>
                    <label class="field-label" id="w-relation-custom-wrap" style="${current === "自定义" ? "" : "display:none"}">
                        自定义身份<input id="w-relation-custom" class="field-input" value="${esc(customRelation)}"
                            placeholder="例如：同班同学、邻居、网友"/></label>
                    <label class="field-label">TA 叫您（可不填）<input id="w-title" class="field-input"
                        value="${esc(draft.userTitle)}" placeholder="您 / 名字，可写多个"/></label>
                </div>
                <div class="title-row">
                    <button class="btn ghost" id="w-think" ${busy ? "disabled" : ""}>${busy ? "保姆在想…" : "让保姆想"}</button>
                    <div class="title-chips" id="w-chips">${titleIdeas.map((t) => `<button class="chip" data-title="${esc(t)}">${esc(t)}</button>`).join("")}</div>
                </div>
                <p class="create-hint">称呼可以留空；留空时 TA 会先叫「你」。</p>
                ${err()}
                <div class="wizard-actions"><button class="btn" id="w-back">上一步</button>
                    <button class="btn primary" id="w-next">下一步</button></div>`;
        } else {
            body = `
                ${head("您想让 TA 是什么脾气？")}
                <div class="wizard-fields two">
                    <label class="field-label wide">底子<select id="w-style" class="field-input">
                        ${styleGroups.map(([group, , members]) => `<optgroup label="${group}">
                            ${members.map((s) => `<option ${s === draft.style ? "selected" : ""}>${s}</option>`).join("")}
                        </optgroup>`).join("")}
                        <option ${draft.style === "自定义" ? "selected" : ""}>自定义</option>
                    </select></label>
                    <label class="field-label wide" id="w-custom-wrap" style="${draft.style === "自定义" ? "" : "display:none"}">
                        自定义性格（至少 30 字）<textarea id="w-custom" class="field-input" rows="4"
                            placeholder="脾气、说话习惯、被夸/被冷落时怎么反应、忌讳什么…">${esc(draft.customStyle)}</textarea></label>
                    <label class="field-label wide">声音<select id="w-voice" class="field-input">
                        ${voices.map(([name, id]) => `<option value="${id}" ${id === draft.voice ? "selected" : ""}>${name}</option>`).join("")}
                    </select></label>
                </div>
                ${draft.style === "自定义" && styleProfile ? `
                <div class="style-profile">
                    <div class="sp-head"><b>情绪底色</b>
                        <span>保姆按你写的脾气配的，不能在界面里改。</span>
                        <button class="mini-btn" id="w-style-regen" ${busy ? "disabled" : ""}>重新生成</button></div>
                    <p class="sp-summary">${esc(styleProfile.summary || "")}</p>
                    ${styleProfile.logic ? `<p class="sp-line">${esc(styleProfile.logic)}</p>` : ""}
                    <div class="sp-grid">
                        ${Object.keys(EMOTION_LABELS).map((key) => {
                            const v = Number(styleProfile?.seeds?.[key] ?? 0);
                            return `<div class="sp-cell"><span>${EMOTION_LABELS[key]}</span><b>${v > 0 ? "+" + v : v}</b></div>`;
                        }).join("")}
                    </div>
                    <p class="sp-line">理智基线 <b>${styleProfile.reasonHome > 0 ? "+" + styleProfile.reasonHome : styleProfile.reasonHome}</b>
                        ${styleProfile.rationale ? `　${esc(styleProfile.rationale)}` : ""}</p>
                </div>` : ""}
                <div class="wizard-actions"><button class="btn ghost" id="w-generate" ${busy ? "disabled" : ""}>${busy ? "保姆在写…" : (persona ? "让其重新整理" : "让保姆整理")}</button>
                    <span class="grow"></span>
                    <button class="btn" id="w-back" ${busy ? "disabled" : ""}>上一步</button>
                    <button class="btn primary" id="w-create" ${busy ? "disabled" : ""}>完成</button></div>
                ${persona ? `<textarea id="w-persona" class="field-input persona-preview" rows="14">${esc(persona)}</textarea>` : ""}
                ${err()}`;
        }
        app.innerHTML = `
            <div class="create-shell">
                ${titlebarMarkup("")}
                <div class="wizard-shell">
                    <div class="wizard-card">${progress()}${body}</div>
                </div>
            </div>`;
        bindWindowButtons();
        bindStep();
        bindDraftSync();
    };

    const close = async () => {
        try { await AppService.CloseCreateWindow(); } catch { /* selector may be gone */ }
    };

    const collectKey = () => {
        draft.userNickname = (document.getElementById("w-nick") as HTMLInputElement).value.trim();
        draft.apiKey = (document.getElementById("w-key") as HTMLInputElement).value.trim();
        draft.baseUrl = (document.getElementById("w-base") as HTMLInputElement).value.trim();
        draft.model = (document.getElementById("w-model") as HTMLInputElement).value.trim();
    };
    const collectBasic = () => {
        draft.name = (document.getElementById("w-name") as HTMLInputElement).value.trim();
        draft.gender = (document.getElementById("w-gender") as HTMLSelectElement).value;
        const raceSel = (document.getElementById("w-race") as HTMLSelectElement).value;
        const raceCustom = (document.getElementById("w-race-custom") as HTMLInputElement | null)?.value.trim() ?? "";
        // 选“其他”时，落盘的是自填的种族名；没填就保留“其他”。
        draft.race = raceSel === "其他" ? (raceCustom || "其他") : raceSel;
        draft.identity = (document.getElementById("w-identity") as HTMLInputElement).value.trim();
        draft.selfName = (document.getElementById("w-self") as HTMLInputElement).value.trim();
    };
    const collectDetails = () => {
        draft.age = (document.getElementById("w-age") as HTMLInputElement).value.trim();
        draft.height = (document.getElementById("w-height") as HTMLInputElement).value.trim();
        draft.weight = (document.getElementById("w-weight") as HTMLInputElement).value.trim();
        draft.likes = (document.getElementById("w-likes") as HTMLInputElement).value.trim();
        draft.supplement = (document.getElementById("w-supplement") as HTMLTextAreaElement).value.trim();
    };
    const collectTitle = () => {
        const rel = document.getElementById("w-relation") as HTMLSelectElement | null;
        const custom = document.getElementById("w-relation-custom") as HTMLInputElement | null;
        if (rel) {
            const value = rel.value === "自定义" ? (custom?.value.trim() || "") : rel.value;
            draft.relation = value;
        }
        draft.userTitle = (document.getElementById("w-title") as HTMLInputElement).value.trim();
    };
    const collectStyle = () => {
        draft.style = (document.getElementById("w-style") as HTMLSelectElement).value;
        const custom = document.getElementById("w-custom") as HTMLTextAreaElement | null;
        if (custom) draft.customStyle = custom.value.trim();
        draft.voice = (document.getElementById("w-voice") as HTMLSelectElement).value;
    };
    // collectAll reads whatever is currently on screen. The wizard no longer
    // depends on "this step collects these fields": generate/next/back and the
    // inputs themselves all funnel through here, so a repaint cannot drop an
    // edit that was never submitted.
    const collectAll = () => {
        if (document.getElementById("w-nick")) collectKey();
        if (document.getElementById("w-name")) collectBasic();
        if (document.getElementById("w-age")) collectDetails();
        if (document.getElementById("w-relation")) collectTitle();
        if (document.getElementById("w-style")) collectStyle();
    };
    const bindDraftSync = () => {
        const root = document.querySelector(".wizard-card");
        if (!root) return;
        root.querySelectorAll("input,select,textarea").forEach((el) => {
            el.addEventListener("input", collectAll);
            el.addEventListener("change", collectAll);
        });
    };

    const testKey = async (advance: boolean) => {
        collectAll();
        if (!draft.userNickname) { error = "先填您的昵称——程序内部只按昵称认识您。"; paint(); return; }
        if (!draft.apiKey) { error = "先填 API Key"; paint(); return; }
        busy = true; error = ""; paint();
        try {
            await AppService.TestNanny(draft.apiKey, draft.baseUrl, draft.model);
            busy = false;
            toast("Key 验证通过，可以继续。");
            if (advance) step = 1;
            paint();
        } catch (e) {
            busy = false; error = errText(e); paint();
        }
    };

    const next = async () => {
        error = "";
        collectAll();
        if (step === 0) { await testKey(true); return; }
        if (step === 1) {
            collectBasic();
            if (!draft.name) { error = "先给智能体取个名字。"; paint(); return; }
            step = 2; paint(); return;
        }
        if (step === 2) { collectDetails(); step = 3; paint(); return; }
        if (step === 3) {
            collectTitle();
            // Relation and title are both optional: empty means "stranger" and
            // "call me 你". Nothing here blocks the wizard.
            step = 4; paint(); return;
        }
    };

    const back = () => {
        error = "";
        collectAll();
        if (step === 1) collectBasic();
        if (step === 2) collectDetails();
        if (step === 3) collectTitle();
        if (step === 4) {
            collectStyle();
            const el = document.getElementById("w-persona") as HTMLTextAreaElement | null;
            if (el) persona = el.value;
        }
        if (step > 0) { step -= 1; paint(); }
    };

    const think = async () => {
        if (!draft.apiKey) { error = "先回第一步验证 Key。"; paint(); return; }
        collectTitle();
        busy = true; error = ""; paint();
        try {
            titleIdeas = String(await AppService.SuggestTitles(draft)).split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 4);
            busy = false; paint();
        } catch (e) {
            busy = false; error = errText(e); paint();
        }
    };

    const generate = async () => {
        collectAll();
        if (draft.style === "自定义" && draft.customStyle.replace(/\s/g, "").length < 30) {
            error = "自定义性格至少写 30 字：脾气、说话方式、遇事反应。"; paint(); return;
        }
        busy = true; error = ""; paint();
        try {
            persona = String(await AppService.CompilePersona(draft));
            if (draft.style === "自定义") {
                try {
                    styleProfile = await AppService.AnalyzeCustomStyle(draft) as unknown as CustomStyleProfile;
                    draft.customProfile = JSON.stringify(styleProfile);
                } catch (e) {
                    styleProfile = null;
                    draft.customProfile = "";
                    error = `人物写好了，但情绪底子没生成：${errText(e)}`;
                }
            } else {
                styleProfile = null;
                draft.customProfile = "";
            }
            busy = false; paint();
        } catch (e) {
            busy = false; error = errText(e); paint();
        }
    };

    const regenerateStyle = async () => {
        collectAll();
        busy = true; error = ""; paint();
        try {
            styleProfile = await AppService.AnalyzeCustomStyle(draft) as unknown as CustomStyleProfile;
            draft.customProfile = JSON.stringify(styleProfile);
            busy = false; paint();
        } catch (e) {
            busy = false; error = errText(e); paint();
        }
    };

    const create = async () => {
        collectAll();
        if (!draft.style) { error = "先选一个性格底子。"; paint(); return; }
        if (draft.style === "自定义" && draft.customStyle.replace(/\s/g, "").length < 30) {
            error = "自定义性格至少写 30 字：脾气、说话方式、遇事反应。"; paint(); return;
        }
        const el = document.getElementById("w-persona") as HTMLTextAreaElement | null;
        if (el) persona = el.value.trim();
        if (!persona) { toast("人物还没生成，先让保姆整理。"); return; }
        if (draft.style === "自定义" && !styleProfile) {
            error = "自定义性格还没有情绪底色：让保姆重新整理一次（需要模型）。"; paint(); return;
        }
        const ok = window.confirm(
            "创建后，人格与身份就固定了，启动器里不能再改。\n" +
            "不满意只能删掉这个智能体、重新创建。\n\n现在完成吗？",
        );
        if (!ok) return;
        busy = true; error = ""; paint();
        try {
            const created = await AppService.CreateAgentFromDraft(draft, persona) as unknown as AgentView;
            if (avatarData) await AppService.SetAvatar(created.slug, avatarData);
            await close();
        } catch (e) {
            busy = false; error = errText(e); paint();
        }
    };

    function bindStep() {
        document.getElementById("w-cancel")?.addEventListener("click", () => void close());
        document.getElementById("w-back")?.addEventListener("click", back);
        document.getElementById("w-next")?.addEventListener("click", () => void next());
        document.getElementById("w-test")?.addEventListener("click", () => void testKey(false));
        document.getElementById("w-skip")?.addEventListener("click", () => { collectAll(); step = 3; paint(); });
        document.getElementById("w-think")?.addEventListener("click", () => void think());
        document.getElementById("w-generate")?.addEventListener("click", () => void generate());
        document.getElementById("w-style-regen")?.addEventListener("click", () => void regenerateStyle());
        document.getElementById("w-create")?.addEventListener("click", () => void create());
        document.querySelectorAll<HTMLButtonElement>(".chip").forEach((chip) => {
            chip.addEventListener("click", () => {
                const input = document.getElementById("w-title") as HTMLInputElement | null;
                if (input) input.value = chip.dataset.title || chip.textContent || "";
            });
        });
        const style = document.getElementById("w-style") as HTMLSelectElement | null;
        const customWrap = document.getElementById("w-custom-wrap");
        style?.addEventListener("change", () => {
            if (customWrap) customWrap.style.display = style.value === "自定义" ? "" : "none";
        });
        const rel = document.getElementById("w-relation") as HTMLSelectElement | null;
        const relWrap = document.getElementById("w-relation-custom-wrap");
        rel?.addEventListener("change", () => {
            if (relWrap) relWrap.style.display = rel.value === "自定义" ? "" : "none";
        });
        const race = document.getElementById("w-race") as HTMLSelectElement | null;
        const raceCustomLabel = document.getElementById("w-race-custom-label");
        const identityText = document.getElementById("w-identity-text");
        const identityInput = document.getElementById("w-identity") as HTMLInputElement | null;
        race?.addEventListener("change", () => {
            if (raceCustomLabel) raceCustomLabel.style.display = race.value === "其他" ? "" : "none";
            if (identityText) identityText.textContent = identityLabel(race.value);
            if (identityInput) identityInput.placeholder = identityHint(race.value);
        });
        const personaBox = document.getElementById("w-persona") as HTMLTextAreaElement | null;
        personaBox?.addEventListener("input", (e) => { persona = (e.target as HTMLTextAreaElement).value; });
        const avatar = document.getElementById("w-avatar") as HTMLInputElement | null;
        avatar?.addEventListener("change", () => {
            const file = avatar.files?.[0];
            if (!file) return;
            if (file.size > 3 * 1024 * 1024) { toast("头像不能超过 3 MB"); avatar.value = ""; return; }
            const reader = new FileReader();
            reader.onload = () => {
                // Collect the current step before painting: paint() rebuilds the
                // inputs from draft, so uncollected text would be rolled back.
                if (step === 1) collectBasic();
                if (step === 2) collectDetails();
                avatarData = String(reader.result || "");
                paint();
            };
            reader.readAsDataURL(file);
        });
    }

    paint();
}

async function renderDetail() {
    let agent: AgentView | null = null;
    try {
        agent = await AppService.GetAgentBySlug(initialSlug) as unknown as AgentView;
    } catch {
        // Render the empty state below.
    }
    if (!agent) {
        app.innerHTML = `<div class="detail-shell"><div class="detail-card"><h1>找不到这个智能体</h1><p class="muted">${esc(initialSlug)}</p></div></div>`;
        return;
    }
    const created = agent.lastUsed ? agent.lastUsed.slice(0, 10) : "—";
    app.innerHTML = `
        <div class="detail-shell">
            ${titlebarMarkup("智能体详情")}
            <div class="detail-card">
                ${avatarMarkup(agent, "detail-avatar")}
                <div class="detail-kicker">AGENT</div>
                <h1 class="detail-title">${esc(agent.name)}</h1>
                <div class="detail-slug">${esc(agent.slug)}</div>
                <div class="detail-rows">
                    <div class="detail-row"><span>状态</span><b>${agent.running ? "正在运行" : "未运行"}</b></div>
                    ${agent.personality ? `<div class="detail-row"><span>性格</span><b>${esc(agent.personality)}</b></div>` : ""}
                    ${agent.relation ? `<div class="detail-row"><span>关系</span><b>${esc(agent.relation)}</b></div>` : ""}
                    ${agent.race ? `<div class="detail-row"><span>种族</span><b>${esc(agent.race)}</b></div>` : ""}
                    ${agent.identity ? `<div class="detail-row"><span>身份</span><b>${esc(agent.identity)}</b></div>` : ""}
                    ${agent.age ? `<div class="detail-row"><span>年龄</span><b>${esc(agent.age)}</b></div>` : ""}
                    ${agent.height ? `<div class="detail-row"><span>身高</span><b>${esc(agent.height)}</b></div>` : ""}
                    ${agent.weight ? `<div class="detail-row"><span>体重</span><b>${esc(agent.weight)}</b></div>` : ""}
                    <div class="detail-row"><span>创建日期</span><b>${esc(created)}</b></div>
                    <div class="detail-row"><span>数据目录</span><b class="detail-path">${esc(agent.dataRoot || "")}</b></div>
                </div>
                <button class="btn" id="detail-close">关闭</button>
            </div>
        </div>
    `;
    bindWindowButtons();
    document.getElementById("detail-close")!.addEventListener("click", async () => {
        try {
            await AppService.CloseDetailWindow();
        } catch (err) {
            toast(String(err));
        }
    });
}



const PAGES = [
    ["chat", "聊天"],
    ["services", "服务"],
    ["mods", "模组"],
    ["settings", "设置"],
    ["live2d", "立绘"],
    ["appearance", "外观"],
    ["logs", "日志"],
] as const;


async function renderAgent() {
    let agent: AgentView | null = null;
    let runtime: RuntimeInfo | null = null;
    try {
        agent = await AppService.GetAgent() as unknown as AgentView;
    } catch {
        // Keep the window visible; a failed read is better shown in the page.
    }
    try {
        runtime = await AppService.RuntimeInfo() as unknown as RuntimeInfo;
    } catch {
        // L2 works without the runtime block.
    }
    // T2：外壳与共享对象集中到 panel/shell.ts，这里只留过渡别名。
    // 页面代码仍读这些本地名，T3–T7 每搬一块删一块，搬完删光。
    const ctx = buildShell({app, agent, runtime, initialName, initialSlug, pages: PAGES});
    const {title, desc, body, panelHead, pageActions, panelMain} = ctx;

const renderChat = () => renderChatPage(ctx);
    const renderServices = () => renderServicesPage(ctx);
    const renderMods = () => renderModsPage(ctx);
    const renderSettings = () => renderSettingsPage(ctx);

    const renderAppearance = () => renderAppearancePage(ctx);

    const renderLogs = () => renderLogsPage(ctx);


    // ---------- 立绘（Live2D）----------
    // ---------- 立绘（Live2D）：状态与交互整段搬进 panel/live2d.ts ----------

    const renderPage = (key: string) => {
        const label = PAGES.find(([k]) => k === key)?.[1] || "聊天";
        title.textContent = label;
        parkLive2D();
        panelMain.scrollTop = 0;
        panelHead.style.display = key === "chat" ? "none" : "";
        pageActions.innerHTML = "";
        stopProactiveLoop();
        stopLogsPoll();
        panelMain.classList.toggle("chat-mode", key === "chat");
        document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.page === key);
        });
        if (key === "chat") {
            desc.textContent = `和「${name}」的窗口`;
            renderChat();
        } else if (key === "services") {
            desc.textContent = "这个智能体的内核、耳目和语音";
            renderServices();
        } else if (key === "mods") {
            desc.textContent = "";
            void renderMods();
        } else if (key === "settings") {
            desc.textContent = "";
            renderSettings();
        } else if (key === "live2d") {
            desc.textContent = "给这个智能体一个能动的身体";
            void renderLive2DPage(ctx);
        } else if (key === "appearance") {
            desc.textContent = "这个控制面板的外观";
            void renderAppearance();
        } else {
            desc.textContent = "这个智能体的控制面板日志";
            void renderLogs();
        }
        body.classList.remove("page-in");
        void body.offsetWidth;
        body.classList.add("page-in");
    };

    document.getElementById("side-quit")!.addEventListener("click", async () => {
        if (!window.confirm(`退出「${name}」的控制面板？\n数据会保留，下次还能从启动器打开。`)) return;
        try {
            await AppService.QuitControl();
        } catch (err) {
            toast(String(err));
        }
    });
    document.querySelectorAll<HTMLButtonElement>(".nav-item[data-page]").forEach((btn) => {
        btn.addEventListener("click", () => renderPage(btn.dataset.page || "chat"));
    });
    window.addEventListener("keydown", (event) => {
        if (!event.altKey || !/^[1-7]$/.test(event.key)) return;
        const page = PAGES[Number(event.key) - 1];
        if (page) {
            event.preventDefault();
            renderPage(page[0]);
        }
    });

    const reopen = sessionStorage.getItem("bab.reopenLive2d") === "1";
    if (reopen) sessionStorage.removeItem("bab.reopenLive2d");
    renderPage(reopen ? "live2d" : initialPage);
}

void boot();




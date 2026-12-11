import {AppService} from "../bindings/betteraibridge";
import {Call} from "@wailsio/runtime";
import {ActionScheduler, type SchedulerAction} from "./action-scheduler";
import {mountLive2DStage} from "./live2d-stage";
import type {Live2DStageHandle, StageAction, ExpressionSpec} from "./live2d-stage";
import {runPreExtract, runDeepExtract} from "./tether/probeRunner";
import {checkCalib, finalize, parseProbeTable, summarize, toCalib, toMarkdown} from "./tether/probe";
import type {ProbeTable} from "./tether/probe";
import {buildPrompt, capturePairs, mergeWiringRows, parseWiringResult} from "./tether/wiring";
import type {WiringManifest} from "./tether/wiring";
import {cs} from "./tether/coordinateSystem";
import type {DofCalib} from "./tether/coordinateSystem";

import type {ActionSpec, Live2DModelInfo} from "../bindings/betteraibridge/models";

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
    let live2dStage: Live2DStageHandle | null = null;
    let live2dStageKey = "";
    /** 几何拖动 → 参数调试 Drawer 的回调；舞台可能晚于侧栏创建，故存一份在模块级，ready 时补注册 */
    let tetherDofHook: ((lineId: string, dofKey: string, value: number) => void) | null = null;
    let live2dScheduler: ActionScheduler | null = null;
    let live2dActionPoll: number | null = null;
    let live2dPageToken = 0;
    let live2dVoiceAnalyser: AnalyserNode | null = null;
    let live2dVoicePlaying = false;
    // actions.txt 的动作语义/概率配置 + 空闲自动动作计时器。
    let live2dActionCfg: {
        gapMin: number;
        gapMax: number;
        normalProb: number;
        autoPlay: boolean;
        items: { id: string; name: string; desc: string; prob: number }[];
    } | null = null;
    let live2dIdleTimer: number | null = null;
    let live2dIdleSpecs: ActionSpec[] = [];

    const live2dSlug = () => new URLSearchParams(location.search).get("slug") || "";

    const live2dBytes = (n: number) => {
        if (!n) return "—";
        if (n < 1024) return `${n} B`;
        if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
        return `${(n / 1024 / 1024).toFixed(1)} MB`;
    };

    const live2dPreviewSrc = (target: string, preview: string) => {
        const parts = preview.split("/").filter(Boolean).map(encodeURIComponent);
        return `/live2d/${encodeURIComponent(target)}/model/${parts.join("/")}`;
    };

    const live2dWhen = (iso: string) => {
        if (!iso) return "—";
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return iso;
        const pad = (v: number) => String(v).padStart(2, "0");
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };

    const live2dModelName = (info: Live2DModelInfo) => (info.model3 || "").split("/").pop() || "";

    const live2dRows = (info: Live2DModelInfo): [string, string][] => [
        ["模型", live2dModelName(info)],
        ["体积", live2dBytes(info.bytes)],
        ["贴图 / 动作 / 表情", `${info.textures} / ${info.motions} / ${info.expressions}`],
        ["嘴型参数", (info.lipSync || []).join(", ") || "—"],
        ["来源", info.source || "—"],
        ["导入时间", live2dWhen(info.installedAt)],
    ];

    // 页面内确认条：插在右栏操作按钮上方，返回 true/false。
    const askLive2D = (text: string, okLabel: string): Promise<boolean> =>
        new Promise((resolve) => {
            const actions = body.querySelector<HTMLElement>(".l2d-actions");
            const host = actions?.parentElement;
            if (!actions || !host) {
                resolve(false);
                return;
            }
            host.querySelectorAll(":scope > .l2d-confirm").forEach((node) => node.remove());
            const bar = document.createElement("div");
            bar.className = "l2d-confirm";
            bar.innerHTML = `
                <p class="l2d-confirm-text">${esc(text)}</p>
                <div class="l2d-confirm-actions">
                    <button class="btn" data-l2d-no>取消</button>
                    <button class="btn danger" data-l2d-yes>${esc(okLabel)}</button>
                </div>`;
            const done = (value: boolean) => {
                bar.remove();
                resolve(value);
            };
            bar.querySelector<HTMLButtonElement>("[data-l2d-no]")?.addEventListener("click", () => done(false));
            bar.querySelector<HTMLButtonElement>("[data-l2d-yes]")?.addEventListener("click", () => done(true));
            host.insertBefore(bar, actions);
        });

    const stopActionPoll = () => {
        if (live2dActionPoll !== null) {
            window.clearInterval(live2dActionPoll);
            live2dActionPoll = null;
        }
    };

    const discardLive2D = () => {
        stopActionPoll();
        // 只重置调度器，不要置空：动作条挂载时刚创建，置空会让按钮彻底失效。
        live2dScheduler?.reset();
        if (live2dStage) {
            live2dStage.setVoiceAnalyser(null, false);
            live2dStage.dispose();
            live2dStage = null;
            live2dStageKey = "";
        }
    };

    const parkLive2D = () => {
        stopActionPoll();
        live2dScheduler?.reset();
        live2dStage?.detach();
    };

    const toSchedulerAction = (action: ActionSpec, source: "user" | "model"): SchedulerAction => ({
        id: action.id,
        label: action.label,
        class: action.class === "state" ? "state" : "exec",
        kind: (action.kind === "expression" && action.class !== "exec"
            ? "expression"
            : action.kind) as StageAction["kind"],
        group: action.group,
        index: action.index,
        name: action.name,
        preset: action.preset,
        ms: action.ms,
        source,
    });

    const runAction = async (action: ActionSpec) => {
        if (!live2dScheduler) return;
        const mapped = toSchedulerAction(action, "user");
        await live2dScheduler.run(mapped).catch((err) => toast(String(err)));
    };

    const attachLive2D = async (stage: HTMLElement, target: string, info: Live2DModelInfo, token: number) => {
        const caption = stage.querySelector<HTMLElement>(".l2d-stage-cap");
        const key = `${target}|${info.model3}|${info.installedAt}`;
        try {
            if (live2dStage && live2dStageKey === key && live2dStage.isReady) {
                live2dStage.attach(stage);
                live2dStage.setPaused(false);
                live2dStage.setVoiceAnalyser(live2dVoicePlaying ? live2dVoiceAnalyser : null, live2dVoicePlaying);
                stage.classList.add("is-live");
                return;
            }
            discardLive2D();
            stage.classList.add("is-loading");
            if (caption) caption.textContent = "正在准备模型…";
            const expressions = await AppService.Live2DExpressions(target).catch(() => []);
            const view = await AppService.Live2DView(target).catch(() => null);
            if (token !== live2dPageToken) return;
            const handle = await mountLive2DStage({
                host: stage,
                modelURL: `/live2d/${encodeURIComponent(target)}/${info.model3.split("/").map(encodeURIComponent).join("/")}`,
                slug: target,
                expressions: expressions as unknown as ExpressionSpec[],
                onStatus: (status, message) => {
                    if (token !== live2dPageToken) return;
                    if (status === "error") {
                        stage.classList.remove("is-live", "is-loading");
                        if (caption) caption.textContent = message || "模型加载失败，先显示静态预览";
                        return;
                    }
                    if (status === "ready") {
                        stage.classList.remove("is-loading");
                        stage.classList.add("is-live");
                        if (caption) caption.textContent = "站立 · 待机";
                    }
                },
            });
            if (token !== live2dPageToken) {
                handle.dispose();
                return;
            }
            live2dStage = handle;
            (window as unknown as { __babLive2DStage?: Live2DStageHandle }).__babLive2DStage = handle;
            if (tetherDofHook) handle.onTetherDof(tetherDofHook);
            live2dStageKey = key;
            // 已标定过的模型：直接对接（分段仿射），不用每次重测。
            const savedCalib = loadCalib(info);
            if (Object.keys(savedCalib).length) handle.setCalib(savedCalib);
            if (view) {
                handle.applyView({
                    scale: view.scale,
                    offsetX: view.offsetX,
                    offsetY: view.offsetY,
                    exprWeight: view.exprWeight,
                    ampScale: view.ampScale,
                    idleMotion: view.idleMotion !== false,
                });
            }
            handle.setVoiceAnalyser(live2dVoicePlaying ? live2dVoiceAnalyser : null, live2dVoicePlaying);
            stage.classList.remove("is-loading");
            stage.classList.add("is-live");
            if (caption) caption.textContent = "站立 · 待机";
            // 没有已存标定的模型：首帧之后自动接一次线（不弹模态、不调 AI）。
            if (!Object.keys(savedCalib).length) window.setTimeout(() => void autoWire(info), 120);
        } catch (err) {
            stage.classList.remove("is-live", "is-loading");
            if (caption) caption.textContent = "模型没能加载，先显示静态预览";
            (window as unknown as { __babLive2DError?: string }).__babLive2DError = err instanceof Error ? `${err.message}\n${err.stack || ""}` : String(err);
        }
    };


    // ---- 提线标定：预提取 → Modal → 深提取 → 对接 → 验证 ----
    // 标定表按「模型」存（model3 相对路径为键）：换智能体复用同模型，换模型自动失效。
    const calibKey = (info: Live2DModelInfo) => `bab.l2dCalib.${info.model3}`;

    const loadCalib = (info: Live2DModelInfo): Record<string, DofCalib> => {
        try {
            const table = parseProbeTable(localStorage.getItem(calibKey(info)) || "");
            return table ? toCalib(table) : {};
        } catch {
            return {};
        }
    };

    /** 已存标定原始表（用于「标定」面板回显）；没有则 null。 */
    const loadSavedTable = (info: Live2DModelInfo): ProbeTable | null => {
        try {
            return parseProbeTable(localStorage.getItem(calibKey(info)) || "");
        } catch {
            return null;
        }
    };

    /** 手动清掉该模型的持久化标定（模型移除/替换、或用户在面板里点「清除标定」）。 */
    const clearCalib = (info: Live2DModelInfo): void => {
        try {
            localStorage.removeItem(calibKey(info));
        } catch {
            // 清不掉也不影响本次运行，重载后再试。
        }
        live2dStage?.setCalib({});
    };

    const copyText = async (text: string): Promise<boolean> => {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            // 不支持剪贴板 API 时退回 textarea 选择。
            try {
                const box = document.createElement("textarea");
                box.value = text;
                box.style.position = "fixed";
                box.style.opacity = "0";
                document.body.appendChild(box);
                box.select();
                const ok = document.execCommand("copy");
                box.remove();
                return ok;
            } catch {
                return false;
            }
        }
    };

    /** 标定/接线都只允许一个模态：先关掉旧的，避免叠两层（脚本连点、用户手快都会叠）。 */
    const closeCalibModals = (): void => {
        document.querySelectorAll<HTMLElement>(".modal-backdrop").forEach((el) => {
            if (el.querySelector(".calib-modal")) el.remove();
        });
    };
    /** 标定面板：预提取（秒级）→ 深提取（逐条）→ 对接 → 验证。withAI 时结果页带「AI 补全」段。 */
    const openCalib = (info: Live2DModelInfo, opts: { fresh?: boolean; withAI?: boolean } = {}): void => {
        closeCalibModals();
        const stage = live2dStage;
        if (!stage || !stage.isReady) {
            toast("先等立绘加载完再标定");
            return;
        }
        const device = stage.probe;
        const meta = { slug: live2dModelName(info), modelHash: info.model3 };
        let table: ProbeTable;
        try {
            table = runPreExtract(device, meta);
        } catch (err) {
            toast(`预提取失败：${String(err)}`);
            return;
        }
        const okRows = table.rows.filter((r) => r.status === "ok" || r.status === "alias");
        const missRows = table.rows.filter((r) => r.status === "missing");
        const backdrop = document.createElement("div");
        backdrop.className = "modal-backdrop";
        backdrop.innerHTML = `
            <div class="modal calib-modal">
                <h3>导入 · 参数对接</h3>
                <p>已从「${esc(meta.slug)}」读出 ${okRows.length}/${table.summary.total} 个自由度。</p>
                <div class="calib-draft">
                    <div><b>已识别</b><span>${okRows.map((r) => `${esc(r.cn)}<em>${esc(r.actual)}</em>`).join("")}</span></div>
                    ${missRows.length
                        ? `<div class="is-miss"><b>缺失</b><span>${missRows.map((r) => esc(r.cn)).join("、")}（${missRows.length} 个）</span></div>`
                        : ""}
                </div>
                <p class="calib-hint">逐条手动对齐请用立绘面板里的「接线」（可随时打开、改一行、自动保存）。</p>
                <div class="calib-progress" hidden></div>
                <div class="modal-actions">
                    <button class="btn" data-calib-cancel>取消</button>
                    <button class="btn primary" data-calib-start>开始对接</button>
                </div>
            </div>`;
        document.body.appendChild(backdrop);
        /** 「生成探测包」落盘目录与 manifest（AI 回合要读它）。 */
        let packedDir = "";
        let packedManifest: WiringManifest | null = null;
        const close = () => backdrop.remove();
        const prog = backdrop.querySelector<HTMLElement>(".calib-progress")!;
        const startBtn = backdrop.querySelector<HTMLButtonElement>("[data-calib-start]")!;
        const cancelBtn = backdrop.querySelector<HTMLButtonElement>("[data-calib-cancel]")!;
        cancelBtn.addEventListener("click", close);
        backdrop.addEventListener("click", (ev) => {
            if (ev.target === backdrop) close();
        });

        const rowsHtml = (rows: ProbeTable["rows"]) => rows
            .map((r) => {
                const pol = r.pol > 0 ? "+1" : "−1";
                const src = r.polSource === "measured" ? "实测" : r.polSource === "semantic" ? "约定" : r.polSource === "manual" ? "人工" : r.polSource === "ai" ? "AI" : "设计";
                const vis = r.vis < 0 ? "—" : `${(r.vis * 100).toFixed(1)}%`;
                return `<tr class="${r.status === "missing" ? "is-miss" : ""}">
                    <td>${esc(r.cn)}</td><td>${esc(r.actual || "—")}</td>
                    <td>${r.e} / ${r.f} / ${r.g}</td><td>${pol} <i>${src}</i></td><td>${vis}</td>
                </tr>`;
            })
            .join("");

        const tableHtmlOf = (rows: ProbeTable["rows"]) => `
            <div class="calib-table-wrap">
                <table class="calib-table">
                    <thead><tr><th>线·DOF</th><th>绑定参数</th><th>e / f / g</th><th>负号 · 来源</th><th>满幅可见</th></tr></thead>
                    <tbody>${rowsHtml(rows)}</tbody>
                </table>
            </div>`;

        // 已有持久化标定：先回显（作为基线），可「重新标定」或「清除标定」。
        const saved = opts.fresh ? null : loadSavedTable(info);
        if (saved) {
            const checks = checkCalib(saved);
            const verified = checks.filter((c) => c.ok).length;
            const when = saved.generatedAt ? new Date(saved.generatedAt).toLocaleString() : "—";
            backdrop.innerHTML = `
                <div class="modal calib-modal is-result">
                    <h3>已存标定</h3>
                    <p>${esc(summarize(saved))} · 存于 ${esc(when)}</p>
                    <div class="calib-facts">
                        <span>几何→参数三档验证 ${verified}/${checks.length}</span>
                        <span>换模型自动失效 · 可手动清除</span>
                    </div>
                    ${tableHtmlOf(saved.rows)}
                    <div class="modal-actions">
                        <button class="btn danger" data-calib-clear>清除标定</button>
                        <button class="btn" data-calib-wiring>改一行</button>
                        <button class="btn" data-calib-redo>重新标定</button>
                        <button class="btn primary" data-calib-done>完成</button>
                    </div>
                </div>`;
            backdrop.querySelector("[data-calib-done]")?.addEventListener("click", close);
            backdrop.querySelector("[data-calib-wiring]")?.addEventListener("click", () => {
                backdrop.remove();
                openWiring(info);
            });
            backdrop.querySelector("[data-calib-redo]")?.addEventListener("click", () => {
                backdrop.remove();
                openCalib(info, { fresh: true, withAI: true });
            });
            backdrop.querySelector("[data-calib-clear]")?.addEventListener("click", () => {
                // 不做二次确认：确认条会挂在侧栏、被 Modal 挡住看不见；标定可随时重测。
                clearCalib(info);
                toast("标定已清除");
                backdrop.remove();
            });
            (window as unknown as { __babCalib?: ProbeTable }).__babCalib = saved;
            return;
        }

        const showResult = (deep: ProbeTable, checks: ReturnType<typeof checkCalib>) => {
            const verified = checks.filter((c) => c.ok).length;
            const absent = deep.rows.filter((r) => r.status === "missing").length;
            const weak = deep.rows.filter(
                (r) => r.status !== "missing" && r.status !== "stage" && (r.polSource === "semantic" || r.vis < 0.02),
            );
            const pass = verified === checks.length && absent === 0;
            const verdict = pass ? "已对接并验证通过" : `部分完成：${verified}/${checks.length} 行通过，缺失 ${absent} 行`;
            const tableHtml = rowsHtml(deep.rows);
            const weakHtml = weak.length
                ? `<details class="calib-weak"><summary>待人工确认 ${weak.length} 行</summary><span>${weak.map((r) => esc(r.cn)).join("、")}</span></details>`
                : "";
            const aiHtml = opts.withAI
                ? `<div class="calib-ai">
                        <div class="calib-ai-head">AI 补全（保姆）</div>
                        <p class="calib-ai-note">先生成探测包（左右极值对照图），再让视觉模型逐行看图判定；建议逐行列出，采纳结果会覆盖同源行。</p>
                        <div class="calib-facts"><span data-ai-status>尚未生成探测包</span></div>
                        <div class="calib-ai-actions">
                            <button class="btn" data-ai-pack>生成探测包</button>
                            <button class="btn" data-ai-run>AI 补全（保姆）</button>
                            <button class="btn" data-ai-clear>清理探测缓存</button>
                        </div>
                    </div>`
                : "";
            backdrop.innerHTML = `
                <div class="modal calib-modal is-result">
                    <h3>${pass ? "对接完成" : "对接结果"}</h3>
                    <p>${esc(verdict)}</p>
                    <div class="calib-facts">
                        <span>${esc(summarize(deep))}</span>
                        <span>几何→参数三档验证 ${verified}/${checks.length}</span>
                    </div>
                    ${weakHtml}
                    <div class="calib-table-wrap">
                        <table class="calib-table">
                            <thead><tr><th>线·DOF</th><th>绑定参数</th><th>e / f / g</th><th>负号 · 来源</th><th>满幅可见</th></tr></thead>
                            <tbody>${tableHtml}</tbody>
                        </table>
                    </div>
                    ${aiHtml}
                    <div class="modal-actions">
                        <button class="btn" data-calib-copy>复制标定表</button>
                        <button class="btn primary" data-calib-done>完成</button>
                    </div>
                </div>`;
            backdrop.querySelector("[data-calib-done]")?.addEventListener("click", close);
            backdrop.querySelector("[data-calib-copy]")?.addEventListener("click", async () => {
                const md = `${toMarkdown(deep)}\n\n验证：${checks
                    .map((c) => `${c.key} ${c.ok ? "ok" : `FAIL ${c.detail}`}`)
                    .join("\n")}`;
                const ok = await copyText(md);
                toast(ok ? "标定表已复制（Markdown）" : "复制失败，可在控制台 __babCalib 取");
            });
            (window as unknown as { __babCalib?: ProbeTable }).__babCalib = deep;
            if (!opts.withAI) return;

            const aiStatus = (text: string) => {
                const span = backdrop.querySelector("[data-ai-status]");
                if (span) span.textContent = text;
            };
            backdrop.querySelector("[data-ai-pack]")?.addEventListener("click", async (ev) => {
                const btn = ev.currentTarget as HTMLButtonElement;
                if (btn.disabled) return;
                btn.disabled = true;
                try {
                    aiStatus("拍图…");
                    const packed = await capturePairs(device, deep, {
                        slug: meta.slug,
                        modelFile: info.model3,
                        visionModel: "",
                    }, (done, total) => aiStatus(`拍图 ${done}/${total}`));
                    const files = [
                        {path: "base.jpg", dataURL: packed.baseDataURL},
                        ...packed.pairs.map((p) => ({path: p.path, dataURL: p.dataURL})),
                    ];
                    aiStatus("写盘…");
                    const savedPack = (await Call.ByName("main.AppService.SaveProbeBatch", {
                        modelHash: packed.manifest.modelHash,
                        modelFile: info.model3,
                        slug: meta.slug,
                        manifest: JSON.stringify(packed.manifest, null, 2),
                        prompt: buildPrompt(),
                        runAt: "",
                        files,
                    })) as { dir: string; files: number; bytes: number };
                    const stat = (await Call.ByName("main.AppService.ProbeCacheStat")) as { bytes: number; runs: number };
                    packedDir = savedPack.dir;
                    packedManifest = packed.manifest;
                    aiStatus(`已生成 ${savedPack.files} 张 · 缓存 ${stat.runs} 次 / ${(stat.bytes / 1048576).toFixed(1)} MB`);
                    toast(`探测包已生成（${savedPack.files} 张）`);
                } catch (err) {
                    aiStatus("生成失败");
                    toast(`生成探测包失败：${String(err)}`);
                } finally {
                    btn.disabled = false;
                }
            });
            backdrop.querySelector("[data-ai-run]")?.addEventListener("click", async (ev) => {
                const btn = ev.currentTarget as HTMLButtonElement;
                if (btn.disabled) return;
                if (!packedDir || !packedManifest) {
                    toast("先生成一次探测包，再让保姆看图");
                    return;
                }
                btn.disabled = true;
                try {
                    aiStatus("保姆看图…");
                    const reply = (await Call.ByName("main.AppService.RunNannyWiring", packedDir)) as {
                        text: string; model: string; durationMs: number;
                    };
                    const parsed = parseWiringResult(reply.text, packedManifest);
                    if (parsed.rows.length === 0) {
                        aiStatus("保姆没给出可用的行（raw 见 result.json）");
                        return;
                    }
                    const merged = mergeWiringRows(deep.rows, parsed.rows);
                    const next = finalize({
                        ...deep,
                        mode: "ai",
                        generatedAt: new Date().toISOString(),
                        rows: merged,
                    });
                    stage.setCalib(toCalib(next));
                    try {
                        localStorage.setItem(calibKey(info), JSON.stringify(next));
                    } catch {
                        // 存不下只影响下次启动。
                    }
                    const adopted = merged.filter((r) => r.note.startsWith("AI") && !r.note.includes("未采纳") && !r.note.includes("保留实测")).length;
                    const flagged = merged.filter((r) => r.note.includes("未采纳") || r.note.includes("保留实测")).length;
                    toast(`AI 建议 ${parsed.rows.length} 行（采纳 ${adopted} 行，只留提示 ${flagged} 行）`);
                    showResult(next, checkCalib(next));
                    const again = backdrop.querySelector("[data-ai-status]");
                    if (again) again.textContent = `AI 建议 ${parsed.rows.length} 行 · 采纳 ${adopted} 行 · 只留提示 ${flagged} 行`;
                } catch (err) {
                    aiStatus("AI 失败");
                    toast(`AI 补全失败：${String(err)}`);
                } finally {
                    btn.disabled = false;
                }
            });
            backdrop.querySelector("[data-ai-clear]")?.addEventListener("click", async (ev) => {
                const btn = ev.currentTarget as HTMLButtonElement;
                if (btn.disabled) return;
                btn.disabled = true;
                try {
                    const before = (await Call.ByName("main.AppService.ProbeCacheStat")) as { bytes: number; runs: number };
                    await Call.ByName("main.AppService.ClearProbeCache");
                    const freed = Math.max(0, before.bytes) / 1048576;
                    aiStatus(`已清理 ${before.runs} 次 · 释放 ${freed.toFixed(1)} MB`);
                    toast(`已清理探测缓存：释放 ${freed.toFixed(1)} MB`);
                } catch (err) {
                    toast(`清理失败：${String(err)}`);
                } finally {
                    btn.disabled = false;
                }
            });
        };

        startBtn.addEventListener("click", async () => {
            startBtn.disabled = true;
            cancelBtn.disabled = true;
            prog.hidden = false;
            prog.innerHTML = `<div class="calib-progress-head">深提取中…</div>`;
            try {
                const deep = await runDeepExtract(device, table, (p) => {
                    prog.innerHTML = `
                        <div class="calib-progress-head">深提取中 · 第 ${p.index + 1}/${p.total} 条</div>
                        <div class="calib-progress-row">${esc(p.cn)}</div>
                        <div class="calib-progress-sub">写极值 → 取方向信号 → 像素差验证</div>`;
                });
                prog.innerHTML = `<div class="calib-progress-head">对接中…</div>`;
                const calib = toCalib(deep);
                stage.setCalib(calib);
                prog.innerHTML = `<div class="calib-progress-head">验证中…</div>`;
                const checks = checkCalib(deep);
                try {
                    localStorage.setItem(calibKey(info), JSON.stringify(deep));
                } catch {
                    // 存不下不影响本次对接，只是下次要重测。
                }
                showResult(deep, checks);
            } catch (err) {
                prog.innerHTML = `<div class="calib-err">深提取失败：${esc(String(err))}</div>`;
                startBtn.disabled = false;
                cancelBtn.disabled = false;
            }
        });
    };

    /**
     * 导入即自动接线（通用对照，纯几何、不调 AI）：
     * - 已有该模型的标定 → 什么都不做（调用方已经应用过）；
     * - 没有 → 后台跑一次深提取，写盘、setCalib，状态条报进度；失败则保留设计默认值。
     * 立绘在首帧之后才跑，期间只会有短暂参数抖动。
     */
    const autoWiring = new Set<string>();
    const autoWire = async (info: Live2DModelInfo): Promise<void> => {
        const stageNow = live2dStage;
        if (!stageNow || !stageNow.isReady) return;
        const key = calibKey(info);
        if (autoWiring.has(key)) return;
        if (loadSavedTable(info)) return;
        autoWiring.add(key);
        try {
            await new Promise<void>((r) => requestAnimationFrame(() => r()));
            const device = stageNow.probe;
            const meta = { slug: live2dModelName(info), modelHash: info.model3 };
            const probeTable = runPreExtract(device, meta);
            const deep = await runDeepExtract(device, probeTable);
            stageNow.setCalib(toCalib(deep));
            try {
                localStorage.setItem(key, JSON.stringify(deep));
            } catch {
                // 存不下只影响下次，不阻塞当前使用
            }
        } catch (err) {
            console.warn("[autoWire]", err);
        }
    };

    /**
     * 接线（常驻入口）：随时打开，回显上次应用的表，逐行改「参数 / 负号」，应用即存、下次打开还是这份。
     * 与「标定」不同：这里不跑像素深提取，只把人的判断写进去；未接线行按缺失处理。
     */
    const openWiring = (info: Live2DModelInfo): void => {
        closeCalibModals();
        const stage = live2dStage;
        if (!stage || !stage.isReady) {
            toast("先等立绘加载完再接线");
            return;
        }
        const device = stage.probe;
        const meta = { slug: live2dModelName(info), modelHash: info.model3 };
        const savedTable = loadSavedTable(info);
        let seed: ProbeTable;
        if (savedTable) {
            seed = savedTable;
        } else {
            try {
                seed = runPreExtract(device, meta);
            } catch (err) {
                toast(`预提取失败：${String(err)}`);
                return;
            }
        }
        const allIds = device.ids().slice().sort();
        const infoOf = (id: string) => {
            if (!id) return null;
            try {
                return device.info(id);
            } catch {
                return null;
            }
        };
        const options = (sel: string) => {
            const set = new Set<string>(allIds);
            if (sel) set.add(sel);
            return `<option value="">（不接线）</option>` +
                Array.from(set).sort().map((id) =>
                    `<option value="${esc(id)}"${id === sel ? " selected" : ""}>${esc(id)}</option>`).join("");
        };
        const model = seed.rows.map((r) => ({
            ...r,
            pick: r.status === "stage" ? "" : r.actual || "",
            dirty: false,
        }));
        /** 上一次「生成探测包」落盘的目录（AI 回合要读它）+ 当时的 manifest。 */
        const backdrop = document.createElement("div");
        backdrop.className = "modal-backdrop";
        const close = () => backdrop.remove();
        const when = savedTable?.generatedAt ? new Date(savedTable.generatedAt).toLocaleString() : "";
        const seedNote = savedTable ? `上次应用：${esc(when)}` : "尚无标定，下面是预提取建议（未实测）";

        const draw = () => {
            const editable = model.filter((r) => r.status !== "stage");
            const wired = editable.filter((r) => r.pick && infoOf(r.pick)).length;
            const body = model.map((r, i) => {
                if (r.status === "stage") {
                    return `<tr><td>${esc(r.cn)}</td><td><i>舞台位移（不接参数）</i></td><td><i>—</i></td><td>—</td><td>—</td></tr>`;
                }
                const ok = !!r.pick && !!infoOf(r.pick);
                const state = !r.pick
                    ? `<i class="is-warn">未接线</i>`
                    : ok ? `<i>已接线</i>` : `<i class="is-warn">参数不存在</i>`;
                return `<tr class="${r.pick && !ok ? "is-miss" : ""}">
                    <td>${esc(r.cn)}</td>
                    <td><select class="calib-sel" data-pick="${i}">${options(r.pick)}</select></td>
                    <td><select class="calib-sel" data-dir="${i}">
                        <option value="1"${r.pol > 0 ? " selected" : ""}>不加负号</option>
                        <option value="-1"${r.pol < 0 ? " selected" : ""}>加上负号</option>
                    </select></td>
                    <td>${state}</td>
                    <td>${r.vis < 0 ? "—" : `${(r.vis * 100).toFixed(1)}%`}</td>
                </tr>`;
            }).join("");
            backdrop.innerHTML = `
                <div class="modal calib-modal is-result">
                    <h3>接线</h3>
                    <p>每行选「它实际驱动哪个参数」和「要不要加负号」。水平方向已按「屏幕 ↔ 智能体」换算，不必手动反。</p>
                    <div class="calib-facts">
                        <span>${seedNote}</span>
                        <span>模型参数 ${allIds.length} 个 · 已接线 ${wired}/${editable.length}</span>
                    </div>
                    <div class="calib-table-wrap">
                        <table class="calib-table">
                            <thead><tr><th>线·DOF</th><th>实际参数</th><th>负号</th><th>状态</th><th>满幅可见</th></tr></thead>
                            <tbody>${body}</tbody>
                        </table>
                    </div>
                    <div class="modal-actions">
                        <button class="btn" data-wire-cancel>取消</button>
                        <button class="btn primary" data-wire-apply>写入并生效</button>
                    </div>
                </div>`;
            backdrop.querySelectorAll<HTMLSelectElement>("select[data-pick]").forEach((sel) => {
                sel.addEventListener("change", () => {
                    model[Number(sel.dataset.pick)].pick = sel.value;
                    draw();
                });
            });
            backdrop.querySelectorAll<HTMLSelectElement>("select[data-dir]").forEach((sel) => {
                sel.addEventListener("change", () => {
                    const row = model[Number(sel.dataset.dir)];
                    row.pol = sel.value === "-1" ? -1 : 1;
                    row.dirty = row.pol !== seed.rows[Number(sel.dataset.dir)].pol;
                });
            });
            backdrop.querySelector("[data-wire-cancel]")?.addEventListener("click", close);
            backdrop.querySelector("[data-wire-apply]")?.addEventListener("click", () => {
                let wiredCount = 0;
                let bad = 0;
                const rows = model.map((r) => {
                    if (r.status === "stage") return { ...r };
                    const inf = infoOf(r.pick);
                    if (!r.pick) return { ...r, actual: "", status: "missing" as const };
                    if (!inf) {
                        bad += 1;
                        return { ...r, actual: "", status: "missing" as const };
                    }
                    wiredCount += 1;
                    return {
                        ...r,
                        actual: r.pick,
                        e: inf.min,
                        f: inf.def,
                        g: inf.max,
                        status: "ok" as const,
                        polSource: (r.dirty ? "manual" : r.polSource) as ProbeTable["rows"][number]["polSource"],
                    };
                });
                const next = finalize({
                    ...seed,
                    mode: "manual",
                    generatedAt: new Date().toISOString(),
                    rows,
                });
                try {
                    localStorage.setItem(calibKey(info), JSON.stringify(next));
                } catch {
                    // 存不下不影响本次生效，只是下次要重接。
                }
                stage.setCalib(toCalib(next));
                (window as unknown as { __babCalib?: ProbeTable }).__babCalib = next;
                toast(bad ? `已保存：${wiredCount} 行生效，${bad} 行参数不存在已按缺失处理` : `已保存：${wiredCount} 行生效`);
                close();
            });
        };
        document.body.appendChild(backdrop);
        draw();
    };

    const mountActionChips = async (target: string, side: HTMLElement, token: number) => {
        const box = document.createElement("div");
        box.className = "l2d-motion-box";
        box.innerHTML = `<div class="l2d-motion-head">动作</div><div class="l2d-chips"></div>`;
        side.insertBefore(box, side.querySelector(".l2d-actions"));
        const chips = box.querySelector<HTMLElement>(".l2d-chips")!;
        box.dataset.chips = "1";
        (box as unknown as { setChipsBusy?: (busy: boolean) => void }).setChipsBusy = (busy: boolean) => {
            // 忙时只做视觉提示，不禁用按钮：禁用会把单击吞掉，看起来像「要点两次」。
            chips.classList.toggle("is-busy", busy);
        };
        let actions: ActionSpec[] = [];
        try {
            actions = await AppService.Live2DActions(target) as unknown as ActionSpec[];
        } catch {
            actions = [];
        }
        // 姿态（kind=pose）不进动作条：动作条只放一次性动作；
        // 16 个姿态由下方「姿态」网格手动点选（保持型状态，模型也可用 <<act:pose_xx_xx>> 驱动）。
        actions = actions.filter((a) => a.kind !== "pose");
        if (token !== live2dPageToken || !side.contains(box)) return;
        const badge = (a: ActionSpec) => (a.kind === "motion" ? "motion" : a.kind === "expression" ? "expr" : "proc");
        chips.innerHTML = actions.map((a, i) => `
            <button class="l2d-chip${i === 0 ? " is-current" : ""}" data-act="${esc(a.id)}" title="${esc(a.label)}">
                <span class="l2d-chip-label">${esc(a.label)}</span>
                <i class="l2d-chip-badge">${badge(a)}</i>
            </button>`).join("");
        // 事件委托：chips 容器只绑一次，内部按钮重建也不会丢监听（之前每次刷新
        // 都重建按钮，第一次点击常打在旧 DOM 上，于是「要点两次」）。
        chips.addEventListener("click", (ev) => {
            const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-act]");
            if (!btn || !chips.contains(btn)) return;
            const hit = actions.find((a) => a.id === btn.dataset.act);
            if (hit) void runAction(hit);
        });
    };

    const mountExpressionChips = async (target: string, side: HTMLElement, token: number) => {
        // 先占位再取数据：三个块靠插入顺序排版，异步会让「表情」掉到「显示」后面。
        const box = document.createElement("div");
        box.className = "l2d-motion-box l2d-expr-box";
        box.innerHTML = `<div class="l2d-motion-head">表情</div><div class="l2d-chips"></div>`;
        side.insertBefore(box, side.querySelector(".l2d-actions"));
        let list: ExpressionSpec[] = [];
        try {
            list = await AppService.Live2DExpressions(target) as unknown as ExpressionSpec[];
        } catch {
            list = [];
        }
        if (token !== live2dPageToken || !side.isConnected || !box.isConnected) return;
        const usable = list.filter((e) => !e.utility);
        if (!usable.length) {
            box.remove();
            return;
        }
        const chips = box.querySelector<HTMLElement>(".l2d-chips")!;
        const levelBadge = (e: ExpressionSpec) => {
            switch ((e.level || "").toLowerCase()) {
                case "vts": return "vts";
                case "cdi": return "cdi";
                case "model3": return "m3";
                case "standard": return "std";
                case "builtin": return "base";
                default: return "exp";
            }
        };
        chips.innerHTML = usable.map((e) => `
            <button class="l2d-chip is-expr" data-expr="${esc(e.id)}" title="${esc(e.evidence || e.label)}">
                <span class="l2d-chip-label">${esc(e.label)}</span>
                <i class="l2d-chip-badge">${levelBadge(e)}</i>
            </button>`).join("");
        const refresh = () => {
            const active = live2dStage?.activeExpression || "";
            chips.querySelectorAll<HTMLButtonElement>("[data-expr]").forEach((btn) => {
                btn.classList.toggle("is-active", btn.dataset.expr === active);
            });
        };
        chips.querySelectorAll<HTMLButtonElement>("[data-expr]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const id = btn.dataset.expr || "";
                const stage = live2dStage;
                if (!stage) return;
                if (stage.activeExpression === id) {
                    stage.setExpression(id, 0, 220);
                } else {
                    stage.setExpression(id, 1, 260);
                }
                window.setTimeout(refresh, 120);
            });
        });
        window.setTimeout(refresh, 400);
    };

    /**
     * 背景图层（2026-12-10）：按智能体存，渲染在皮套之下。
     * 只改 .l2d-bg 这个 div 的样式，不动渲染引擎，也不跟随模型缩放。
     */
    const bgUrlOf = (target: string, name: string) => `/live2d/${encodeURIComponent(target)}/bg/${encodeURIComponent(name)}`;
    type BgCfg = { bg?: string; bgType?: string; fit?: string; opacity?: number; enabled?: boolean };
    const paintBackground = (host: HTMLElement | null, target: string, cfg: BgCfg) => {
        if (!host) return;
        let layer = host.querySelector<HTMLElement>(".l2d-bg");
        if (!layer) {
            layer = document.createElement("div");
            layer.className = "l2d-bg";
            host.prepend(layer);
        }
        const layerEl = layer;
        const has = !!cfg.bg;
        const visible = has && cfg.enabled !== false;
        layerEl.style.display = visible ? "" : "none";
        layerEl.style.opacity = String(cfg.opacity && cfg.opacity > 0 ? cfg.opacity : 1);
        const old = layerEl.querySelector<HTMLVideoElement>("video.l2d-bg-video");
        if (!has) {
            layerEl.style.backgroundImage = "";
            if (old) {
                old.pause();
                old.remove();
            }
            return;
        }
        const url = bgUrlOf(target, cfg.bg!);
        if (cfg.bgType === "video") {
            let video = old;
            if (!video) {
                video = document.createElement("video");
                video.className = "l2d-bg-video";
                video.muted = true;
                video.loop = true;
                video.autoplay = true;
                video.playsInline = true;
                video.setAttribute("muted", "");
                video.setAttribute("playsinline", "");
                layerEl.appendChild(video);
            }
            if (video.dataset.src !== url) {
                video.dataset.src = url;
                video.src = url;
            }
            video.style.objectFit = cfg.fit === "contain" ? "contain" : "cover";
            layerEl.style.backgroundImage = "";
            if (visible) void video.play().catch(() => undefined);
            else video.pause();
            return;
        }
        if (old) {
            old.pause();
            old.remove();
        }
        layerEl.style.backgroundImage = `url("${url}")`;
        layerEl.style.backgroundSize = cfg.fit === "contain" ? "contain" : "cover";
        layerEl.style.backgroundPosition = "center center";
        layerEl.style.backgroundRepeat = "no-repeat";
    };
    const mountBackgroundBox = async (side: HTMLElement, target: string, stageEl: HTMLElement, token: number) => {
        if (side.querySelector("[data-bg-box]")) return;
        const box = document.createElement("div");
        box.className = "l2d-motion-box l2d-bg-box";
        box.dataset.bgBox = "1";
        box.innerHTML = `
            <div class="l2d-motion-head">背景</div>
            <div class="l2d-bg-row">
                <button class="btn" data-bg-pick>替换背景</button>
                <label class="l2d-bg-toggle"><input type="checkbox" data-bg-on> 显示</label>
            </div>
            <div class="l2d-bg-row">
                <span class="l2d-bg-label">不透明度</span>
                <input type="range" min="0.05" max="1" step="0.01" value="1" data-bg-opacity>
                <select data-bg-fit><option value="cover">铺满</option><option value="contain">完整</option></select>
            </div>`;
        side.insertBefore(box, side.querySelector(".l2d-actions"));
        let cfg: BgCfg = {};
        try {
            const got = (await AppService.Live2DView(target)) as unknown as Record<string, unknown>;
            cfg = {
                bg: (got.bg as string) || "",
                bgType: (got.bgType as string) === "video" ? "video" : "image",
                fit: (got.bgFit as string) || "cover",
                opacity: typeof got.bgOpacity === "number" ? (got.bgOpacity as number) : 1,
                enabled: got.bgEnabled !== false,
            };
        } catch {
            // 读不到就用空背景。
        }
        if (token !== live2dPageToken || !box.isConnected) return;
        const on = box.querySelector<HTMLInputElement>("[data-bg-on]")!;
        const op = box.querySelector<HTMLInputElement>("[data-bg-opacity]")!;
        const fit = box.querySelector<HTMLSelectElement>("[data-bg-fit]")!;
        const sync = () => {
            on.checked = cfg.enabled !== false;
            on.disabled = !cfg.bg;
            op.disabled = !cfg.bg;
            fit.disabled = !cfg.bg;
            op.value = String(cfg.opacity ?? 1);
            fit.value = cfg.fit === "contain" ? "contain" : "cover";
            paintBackground(stageEl, target, cfg);
        };
        sync();
        const save = () => {
            void (async () => {
                try {
                    const cur = (await AppService.Live2DView(target)) as unknown as Record<string, unknown>;
                    Object.assign(cur, {
                        bg: cfg.bg ?? "",
                        bgType: cfg.bgType === "video" ? "video" : "image",
                        bgFit: cfg.fit ?? "cover",
                        bgOpacity: cfg.opacity ?? 1,
                        bgEnabled: cfg.enabled !== false,
                    });
                    await AppService.SaveLive2DView(target, cur as never);
                } catch {
                    // 存不下只影响下次启动，不阻塞当前画面。
                }
            })();
        };
        box.querySelector("[data-bg-pick]")?.addEventListener("click", async () => {
            const name = await AppService.PickLive2DBackground(target).catch((err) => {
                toast(String(err));
                return "";
            });
            if (!name) return;
            cfg = { ...cfg, bg: name, bgType: /\.mp4$/i.test(name) ? "video" : "image", enabled: true };
            sync();
            save();
            toast(/\.mp4$/i.test(name) ? "背景视频已替换（静音循环）" : "背景已替换");
        });
        on.addEventListener("change", () => {
            cfg.enabled = on.checked;
            sync();
            save();
        });
        op.addEventListener("input", () => {
            cfg.opacity = Number(op.value);
            paintBackground(stageEl, target, cfg);
        });
        op.addEventListener("change", save);
        fit.addEventListener("change", () => {
            cfg.fit = fit.value;
            sync();
            save();
        });
    };

    /**
     * 提线托条（2026-12-10）：**全部我们的参数**（21 行冻结 + 3 条提线层）按线下排，
     * 一条线一块、同一线的各自由度逐行；打开时同时点亮画布上的几何框架（活线/辅线/各线框）。
     */
    const DOF_CN: Record<string, string> = {
        x: "x", y: "y", depth: "前倾", tilt: "歪头",
        elbowL: "左肘", wristL: "左腕", handL: "左手",
        elbowR: "右肘", wristR: "右腕", handR: "右手",
        open: "张嘴", L: "左侧", R: "右侧", corner: "嘴角",
    };
    const mountTetherSliders = (side: HTMLElement) => {
        if (side.querySelector("[data-tether-box]")) return;
        const box = document.createElement("div");
        box.className = "l2d-motion-box l2d-tether-box";
        box.dataset.tetherBox = "1";
        box.style.position = "relative";
        const head = document.createElement("div");
        head.className = "l2d-motion-head";
        head.textContent = "提线";
        const dbgBtn = document.createElement("button");
        dbgBtn.className = "btn tether-debug-btn";
        dbgBtn.type = "button";
        dbgBtn.textContent = "参数调试";
        head.appendChild(dbgBtn);
        const resetBtn = document.createElement("button");
        resetBtn.className = "btn tether-debug-btn";
        resetBtn.type = "button";
        resetBtn.textContent = "全部归正";
        resetBtn.title = "把 24 行提线参数写回模型默认值（不动大小/位置/表情强度/动作幅度）";
        head.appendChild(resetBtn);
        box.appendChild(head);
        // 调试改成右侧 Drawer：点「参数调试」滑出，点 × 或再点按钮关闭；点外部不收回。
        const pop = document.createElement("div");
        pop.className = "tether-popover tether-drawer";
        // 几何框架显隐：直接按 DOM 同步（舞台叠层在页面重渲染后可能换实例，按 handle 调不可靠）
        const syncFrames = (on: boolean) => {
            document.querySelectorAll<HTMLElement>(".tether-debug").forEach((el) => {
                el.style.display = on ? "block" : "none";
            });
        };
        syncFrames(false);
        pop.innerHTML = `<div class="tether-pop-head">
                <div class="tether-pop-title">全部参数<button class="tether-drawer-x" data-tether-close title="关闭">×</button></div>
                <span class="tether-pop-hint">拖动即生效 · 打开时画布显示几何框架</span></div>`;
        const list = document.createElement("div");
        list.className = "tether-pop-list";
        pop.appendChild(list);
        // Drawer 挂到 body：侧栏在滚动容器里且有 transform，挂 box 会让 fixed 相对容器定位
        document.querySelectorAll("body > .tether-drawer").forEach((n) => n.remove());
        document.body.appendChild(pop);
        const closePop = () => {
            if (!pop.classList.contains("is-open")) return;
            pop.classList.remove("is-open");
            dbgBtn.classList.remove("is-on");
            live2dStage?.setDebugVisible(false);
            syncFrames(false);
        };
        pop.querySelector("[data-tether-close]")?.addEventListener("click", closePop);
        dbgBtn.addEventListener("click", () => {
            if (pop.classList.contains("is-open")) {
                closePop();
                return;
            }
            pop.classList.add("is-open");
            dbgBtn.classList.add("is-on");
            live2dStage?.setDebugVisible(true);
            syncFrames(true);
        });
        const push = (id: string, raw: number, min: number, max: number) => {
            const n = Math.max(min, Math.min(max, Number.isFinite(raw) ? raw : 0));
            const [lineId, dofKey] = id.split(".");
            live2dStage?.setTetherDof(lineId, dofKey, n);
            list.querySelectorAll<HTMLInputElement>(`[data-tether="${id}"],[data-tether-num="${id}"]`)
                .forEach((el) => { el.value = String(Math.round(n * 1000) / 1000); });
        };
        resetBtn.addEventListener("click", () => {
            for (const line of cs.lines) {
                for (const dof of line.dofs) {
                    const [min, max] = dof.range;
                    push(`${line.id}.${dof.key}`, 0, min, max);
                }
            }
            toast("提线参数已全部归正");
        });
        for (const line of cs.lines) {
            const block = document.createElement("div");
            block.className = "tether-line-block";
            block.innerHTML = `<div class="tether-line-name">${line.cn}</div>`;
            for (const dof of line.dofs) {
                const [min, max] = dof.range;
                const step = max - min <= 4 ? 0.01 : 0.5;
                const cell = document.createElement("label");
                cell.className = "tether-slider";
                cell.innerHTML = `<span class="tether-slider-name">${DOF_CN[dof.key] ?? dof.key}</span>
                    <input type="range" min="${min}" max="${max}" step="${step}" value="0" data-tether="${line.id}.${dof.key}">
                    <input type="number" min="${min}" max="${max}" step="${step}" value="0" data-tether-num="${line.id}.${dof.key}">
                    <span class="tether-slider-range">${min}..${max}</span>`;
                block.appendChild(cell);
            }
            list.appendChild(block);
        }
        list.addEventListener("input", (ev) => {
            const el = ev.target as HTMLInputElement;
            const id = el.dataset.tether;
            if (!id) return;
            push(id, Number(el.value), Number(el.min), Number(el.max));
        });
        list.addEventListener("change", (ev) => {
            const el = ev.target as HTMLInputElement;
            const id = el.dataset.tetherNum;
            if (!id) return;
            push(id, Number(el.value), Number(el.min), Number(el.max));
        });
        // 画布上拖几何框架 → 回写 Drawer 滑条（双向同步：这边拖了，那边也得动）
        tetherDofHook = (lineId, dofKey, value) => {
            const id = `${lineId}.${dofKey}`;
            const v = String(Math.round(Number(value) * 1000) / 1000);
            list.querySelectorAll<HTMLInputElement>(`[data-tether="${id}"],[data-tether-num="${id}"]`).forEach((el) => {
                if (document.activeElement === el) return; // 正在操作滑条时不抢焦点
                el.value = v;
            });
        };
        live2dStage?.onTetherDof(tetherDofHook);
        side.insertBefore(box, side.querySelector(".l2d-actions"));
    };

    const mountViewControls = async (target: string, token: number) => {
        const side = body.querySelector<HTMLElement>(".l2d-side");
        if (!side) return;
        const box = document.createElement("div");
        box.className = "l2d-motion-box l2d-view-box";
        box.innerHTML = `<div class="l2d-motion-head">显示</div>`;
        side.insertBefore(box, side.querySelector(".l2d-actions"));
        let view = { scale: 1, offsetX: 0, offsetY: 0, exprWeight: 1, ampScale: 1, idleMotion: true };
        try {
            const got = await AppService.Live2DView(target);
            if (got) view = { scale: got.scale, offsetX: got.offsetX, offsetY: got.offsetY, exprWeight: got.exprWeight, ampScale: got.ampScale, idleMotion: got.idleMotion !== false };
        } catch {
            // 读不到就用默认值。
        }
        if (token !== live2dPageToken || !box.isConnected) return;
        type NumKey = "scale" | "offsetX" | "offsetY" | "exprWeight" | "ampScale";
        // 大小 1.0 = 铺满视口不裁切（等比缩放基准）；0.2 起可缩得很小，最大放大到 1.6。
        const rows: [string, NumKey, number, number, number][] = [
            ["大小", "scale", 0.2, 1.6, 0.02],
            ["左右", "offsetX", -100, 100, 1],
            ["上下", "offsetY", -100, 100, 1],
            ["表情强度", "exprWeight", 0.3, 1, 0.01],
            ["动作幅度", "ampScale", 0.2, 2, 0.01],
        ];
        const fmt = (n: number) => String(Math.round(n * 100) / 100);
        for (const [label, key, min, max, step] of rows) {
            const row = document.createElement("div");
            row.className = "l2d-view-row";
            row.innerHTML = `
                <span class="l2d-view-name">${label}</span>
                <span class="l2d-view-edge">${fmt(min)}</span>
                <input class="l2d-view-input" type="range" data-view="${key}" min="${min}" max="${max}" step="${step}" value="${fmt(view[key])}">
                <span class="l2d-view-edge">${fmt(max)}</span>
                <input class="l2d-view-num" type="number" data-view-num="${key}" min="${min}" max="${max}" step="${step}" value="${fmt(view[key])}">
                <button class="l2d-view-ok" data-view-ok="${key}" title="按输入框数值设置">确定</button>`;
            box.appendChild(row);
        }
        side.insertBefore(box, side.querySelector(".l2d-actions"));

        let saveTimer = 0;
        const save = () => {
            window.clearTimeout(saveTimer);
            saveTimer = window.setTimeout(() => {
                void AppService.SaveLive2DView(target, view).catch(() => undefined);
            }, 400);
        };
        const rowOf = (key: string) => box.querySelector<HTMLElement>(`.l2d-view-row:has([data-view="${key}"])`);
        const syncRow = (key: NumKey) => {
            const row = rowOf(key);
            const range = row?.querySelector<HTMLInputElement>(".l2d-view-input");
            const num = row?.querySelector<HTMLInputElement>(".l2d-view-num");
            const text = fmt(view[key]);
            if (range) range.value = text;
            if (num) num.value = text;
        };
        const applyRow = (key: NumKey, raw: number, fromInput = false) => {
            const row = rowOf(key);
            const range = row?.querySelector<HTMLInputElement>(".l2d-view-input");
            const min = Number(range?.min ?? -Infinity);
            const max = Number(range?.max ?? Infinity);
            if (!Number.isFinite(raw)) return;
            const n = Math.max(min, Math.min(max, raw));
            view[key] = n;
            syncRow(key);
            if (fromInput) live2dStage?.applyView(view);
            save();
            return n;
        };
        // 旧设计的下线函数保留（便于回滚），不再挂载。
        void mountActionChips;
        void mountExpressionChips;
        void mountProbabilityBox;
        box.querySelectorAll<HTMLInputElement>("[data-view]").forEach((input) => {
            const key = input.dataset.view as NumKey;
            input.addEventListener("input", () => {
                const n = Number(input.value);
                view[key] = n;
                syncRow(key);
                live2dStage?.applyView(view);
                save();
            });
        });
        box.querySelectorAll<HTMLButtonElement>("[data-view-ok]").forEach((btn) => {
            const key = btn.dataset.viewOk as NumKey;
            const commit = () => {
                const num = rowOf(key)?.querySelector<HTMLInputElement>(".l2d-view-num");
                if (!num) return;
                applyRow(key, Number(num.value), true);
            };
            btn.addEventListener("click", commit);
            rowOf(key)?.querySelector<HTMLInputElement>(".l2d-view-num")?.addEventListener("keydown", (ev) => {
                if ((ev as KeyboardEvent).key === "Enter") commit();
            });
        });
    };

    // 概率性：读 actions.txt（间隔 + 普通动作概率 + 每动作概率），改完即存。
    const mountProbabilityBox = (side: HTMLElement, target: string, token: number) => {
        const box = document.createElement("div");
        box.className = "l2d-motion-box l2d-prob-box";
        box.innerHTML = `<div class="l2d-motion-head">概率性</div><div class="l2d-prob-body">正在读 actions.txt…</div>`;
        side.insertBefore(box, side.querySelector(".l2d-actions"));
        const body = box.querySelector<HTMLElement>(".l2d-prob-body")!;
        let cfg: NonNullable<typeof live2dActionCfg> | null = null;
        const save = () => {
            if (!cfg) return;
            void AppService.SaveLive2DActionConfig(target, cfg as never).catch(() => undefined);
        };
        const row = (label: string, min: number, max: number, value: number, unit: string, on: (v: number) => void) => {
            const wrap = document.createElement("div");
            wrap.className = "l2d-view-row";
            wrap.innerHTML = `<span class="l2d-view-name">${esc(label)}</span><span class="l2d-view-edge">${min}${unit}</span><input class="l2d-view-range" type="range" min="${min}" max="${max}" step="1" value="${value}"><span class="l2d-view-edge">${max}${unit}</span><input class="l2d-view-num" type="number" min="${min}" max="${max}" value="${value}"><button class="l2d-view-ok" type="button">确定</button>`;
            const range = wrap.querySelector<HTMLInputElement>("input[type=range]")!;
            const num = wrap.querySelector<HTMLInputElement>(".l2d-view-num")!;
            const commit = (raw: number, fromInput: boolean) => {
                const n = Math.max(min, Math.min(max, Math.round(fromInput ? raw : Number(range.value))));
                range.value = String(n);
                num.value = String(n);
                on(n);
                save();
            };
            range.addEventListener("input", () => commit(Number(range.value), false));
            wrap.querySelector(".l2d-view-ok")!.addEventListener("click", () => commit(Number(num.value), true));
            num.addEventListener("keydown", (ev) => {
                if (ev.key === "Enter") commit(Number(num.value), true);
            });
            return wrap;
        };
        void Promise.all([
            AppService.Live2DActionConfig(target) as unknown as Promise<NonNullable<typeof live2dActionCfg>>,
            AppService.Live2DActions(target) as unknown as Promise<ActionSpec[]>,
        ])
            .then(([raw, specs]) => {
                if (token !== live2dPageToken) return;
                cfg = raw;
                live2dActionCfg = cfg;
                live2dIdleSpecs = specs || [];
                body.innerHTML = "";
                body.append(
                    row("间隔最小", 1, 60, Math.round(cfg.gapMin), "s", (v) => {
                        if (cfg) cfg.gapMin = v;
                        restartIdleRunner(target, token);
                    }),
                    row("间隔最大", 1, 60, Math.round(cfg.gapMax), "s", (v) => {
                        if (cfg) cfg.gapMax = v;
                        restartIdleRunner(target, token);
                    }),
                    row("普通动作", 0, 100, cfg.normalProb, "%", (v) => {
                        if (cfg) cfg.normalProb = v;
                    }),
                );
                const autoToggle = document.createElement("label");
                autoToggle.className = "l2d-view-toggle";
                autoToggle.innerHTML = `<input type="checkbox" data-auto-play ${cfg.autoPlay ? "checked" : ""}><span>自动动作（模型选动作 + 空闲随机动作）</span>`;
                autoToggle.querySelector<HTMLInputElement>("input")!.addEventListener("change", (ev) => {
                    if (!cfg) return;
                    cfg.autoPlay = (ev.target as HTMLInputElement).checked;
                    save();
                    restartIdleRunner(target, token);
                });
                body.append(autoToggle);

                const list = document.createElement("div");
                list.className = "l2d-prob-list";
                for (const item of cfg.items) {
                    if (item.id.startsWith("pose_") || !item.name) continue;
                    const line = document.createElement("div");
                    line.className = "l2d-prob-line";
                    line.title = item.desc || item.id;
                    line.innerHTML = `<span class="l2d-prob-name">${esc(item.name)}</span><input class="l2d-view-range" type="range" min="0" max="100" step="1" value="${item.prob}"><span class="l2d-view-num-text">${item.prob}%</span>`;
                    const r = line.querySelector<HTMLInputElement>("input")!;
                    const text = line.querySelector<HTMLElement>(".l2d-view-num-text")!;
                    r.addEventListener("input", () => {
                        item.prob = Number(r.value);
                        text.textContent = `${item.prob}%`;
                        save();
                    });
                    list.append(line);
                }
                const hint = document.createElement("div");
                hint.className = "l2d-prob-hint";
                hint.textContent = "语义与概率可直接改 actions.txt（数据根/live2d/<slug>/actions.txt）";
                body.append(list, hint);
                restartIdleRunner(target, token);
            })
            .catch(() => {
                if (token !== live2dPageToken) return;
                body.textContent = "读不到 actions.txt。";
            });
    };

    const stopIdleRunner = () => {
        if (live2dIdleTimer !== null) window.clearTimeout(live2dIdleTimer);
        live2dIdleTimer = null;
    };

    // 空闲自动动作：每隔 gapMin~gapMax 秒掷一次，按每动作概率加权挑一个执行。
    const restartIdleRunner = (target: string, token: number) => {
        stopIdleRunner();
        const tick = () => {
            if (token !== live2dPageToken) return;
            if (live2dActionCfg?.autoPlay === false) return;
            const cfg = live2dActionCfg;
            const gap = cfg
                ? Math.max(2, cfg.gapMin + Math.random() * Math.max(0, cfg.gapMax - cfg.gapMin))
                : 12;
            live2dIdleTimer = window.setTimeout(() => {
                runIdleAction(target, token);
                tick();
            }, gap * 1000);
        };
        tick();
    };

    const runIdleAction = (target: string, token: number) => {
        if (token !== live2dPageToken || !live2dStage || !live2dScheduler) return;
        if (document.visibilityState !== "visible") return;
        const cfg = live2dActionCfg;
        if (!cfg || cfg.autoPlay === false) return;
        const items = live2dIdleSpecs
            .filter((a) => a.class === "exec" && a.kind !== "pose")
            .map((a) => ({ action: a, prob: cfg.items.find((i) => i.id === a.id)?.prob ?? 0 }))
            .filter((x) => x.prob > 0);
        if (!items.length) return;
        const total = items.reduce((sum, x) => sum + x.prob, 0);
        let roll = Math.random() * total;
        for (const item of items) {
            roll -= item.prob;
            if (roll > 0) continue;
            void live2dScheduler.run(toSchedulerAction(item.action, "model")).catch(() => undefined);
            return;
        }
    };

    const startActionPoll = (target: string, token: number) => {
        stopActionPoll();
        live2dActionPoll = window.setInterval(() => {
            if (token !== live2dPageToken || !live2dScheduler) return;
            if (live2dActionCfg?.autoPlay === false) return;
            void AppService.TakePendingActions(target)
                .then((list) => {
                    const normalProb = live2dActionCfg ? live2dActionCfg.normalProb : 100;
                    for (const spec of (list || []) as unknown as ActionSpec[]) {
                        // 普通动作概率：模型挑的动作也按这个概率决定播不播。
                        if (normalProb < 100 && Math.random() * 100 >= normalProb) continue;
                        void live2dScheduler?.run(toSchedulerAction(spec, "model")).catch(() => undefined);
                    }
                })
                .catch(() => undefined);
        }, 1500);
    };

    const paintLive2D = (info: Live2DModelInfo, target: string, token: number) => {
        const page = body.querySelector<HTMLElement>(".live2d-page");
        const stage = page?.querySelector<HTMLElement>(".l2d-stage");
        const side = page?.querySelector<HTMLElement>(".l2d-side");
        if (!page || !stage || !side) return;
        if (!info.installed) {
            discardLive2D();
            stage.classList.remove("is-live", "is-loading");
            return;
        }
        if (!live2dScheduler) {
            live2dScheduler = new ActionScheduler({
                play: async (action) => {
                    if (!live2dStage) return false;
                    return live2dStage.playAction(action as unknown as StageAction);
                },
                setBusy: (busy) => AppService.SetActionBusy(target, busy).catch(() => undefined),
                record: async (action, ms, completed) => {
                    await AppService.RecordAction(target, action.id, action.class, action.source || "user", ms, completed)
                        .catch(() => undefined);
                },
                onChange: (state) => {
                    const box = page.querySelector<HTMLElement>(".l2d-motion-box:not(.l2d-expr-box):not(.l2d-view-box)");
                    (box as unknown as { setChipsBusy?: (b: boolean) => void } | null)?.setChipsBusy?.(state.busy);
                },
            });
        } else {
            live2dScheduler.reset();
        }
        // 操作台重排（2026-12-10）：动作、表情、概率性、微动、全部重置属旧设计，已下线，不再挂载。
        void mountViewControls(target, token);
        mountTetherSliders(side);
        void mountBackgroundBox(side, target, stage, token);
        void attachLive2D(stage, target, info, token);
        startActionPoll(target, token);
    };

    const renderLive2DPage = async () => {
        const target = live2dSlug();
        const token = ++live2dPageToken;
        body.innerHTML = `
            <section class="live2d-page">
                <div class="l2d-stage"><p class="l2d-empty">正在读立绘…</p></div>
                <aside class="l2d-side"><div class="l2d-side-head">立绘</div></aside>
            </section>`;
        let info: Live2DModelInfo | null = null;
        try {
            info = await AppService.Live2DStatus(target) as unknown as Live2DModelInfo;
        } catch (err) {
            info = null;
            if (token === live2dPageToken) {
                body.querySelector(".l2d-stage")!.innerHTML = `<p class="l2d-err">读不到立绘状态：${esc(String(err))}</p>`;
            }
            return;
        }
        if (token !== live2dPageToken) return;
        const page = body.querySelector<HTMLElement>(".live2d-page")!;
        const stage = page.querySelector<HTMLElement>(".l2d-stage")!;
        const side = page.querySelector<HTMLElement>(".l2d-side")!;
        if (!info || !info.installed) {
            stage.innerHTML = `
                <div class="l2d-empty">
                    <div class="l2d-empty-mark">+</div>
                    <h3 class="l2d-empty-title">还没有安装立绘</h3>
                    <p class="l2d-empty-sub">模型包需要你自己准备，导入后这里会显示预览。</p>
                    <button class="btn primary" data-l2d-import>导入模型包</button>
                    <p class="l2d-tip">支持 .zip；需含 .model3.json；压缩包 ≤200 MB，解压后 ≤400 MB。</p>
                </div>`;
            stage.querySelector("[data-l2d-import]")?.addEventListener("click", async () => {
                const picked = await AppService.PickLive2DZip(target).catch((err) => {
                    toast(String(err));
                    return "";
                });
                if (!picked) return;
                toast("正在解压…");
                try {
                    await AppService.ImportLive2DFile(target, picked);
                    toast("立绘已就绪");
                    sessionStorage.setItem("bab.reopenLive2d", "1");
                    window.setTimeout(() => location.reload(), 700);
                } catch (err) {
                    toast(String(err));
                }
            });
            side.innerHTML = `
                <div class="l2d-side-head">立绘</div>
                <div class="l2d-info"><p class="l2d-info-empty">导入后这里会显示模型信息、体积与嘴型参数。</p></div>
                <p class="l2d-tip">模型版权归作者所有。启动器不内置任何立绘，也不重新分发模型文件。</p>
                <div class="l2d-actions"><button class="btn" data-l2d-import2>导入模型包</button></div>`;
            side.querySelector("[data-l2d-import2]")?.addEventListener("click", () => stage.querySelector<HTMLElement>("[data-l2d-import]")?.click());
            discardLive2D();
            return;
        }

        const rows = live2dRows(info).map(([k, v]) => `<div class="l2d-row"><span>${esc(k)}</span><b title="${esc(v)}">${esc(v)}</b></div>`).join("");
        const preview = info.preview
            ? `<img class="l2d-preview" src="${live2dPreviewSrc(target, info.preview)}" alt="立绘预览" />`
            : `<p class="l2d-stage-note">这个模型没有可预览的贴图。</p>`;
        stage.innerHTML = `${preview}<p class="l2d-stage-cap">站立 · 待机</p>`;
        side.innerHTML = `
            <div class="l2d-side-head">立绘</div>
            <div class="l2d-info">${rows}</div>
            ${info.warning ? `<p class="l2d-warn">${esc(info.warning)}</p>` : ""}
            <div class="l2d-actions">
                <div class="l2d-actions-row">
                    <button class="btn" data-l2d-wiring>手动接线</button>
                    <button class="btn" data-l2d-calib>自动探测</button>
                </div>
                <div class="l2d-actions-row">
                    <button class="btn" data-l2d-import>替换</button>
                    <button class="btn danger" data-l2d-remove>移除</button>
                    <button class="btn" data-l2d-open>打开文件夹</button>
                </div>
            </div>`;
        side.querySelector("[data-l2d-wiring]")?.addEventListener("click", () => openWiring(info));
        side.querySelector("[data-l2d-calib]")?.addEventListener("click", () => openCalib(info, { fresh: true, withAI: true }));
        side.querySelector("[data-l2d-open]")?.addEventListener("click", () => { void AppService.OpenLive2DFolder(target).catch((err) => toast(String(err))); });
        side.querySelector("[data-l2d-import]")?.addEventListener("click", async () => {
            const ok = await askLive2D(`替换「${live2dModelName(info)}」？旧模型文件会被删掉。`, "替换");
            if (!ok) return;
            // 换模型 = 换表：旧模型的标定持久化一起清掉，避免新模型顶着旧表跑。
            clearCalib(info);
            const picked = await AppService.PickLive2DZip(target).catch((err) => { toast(String(err)); return ""; });
            if (!picked) return;
            toast("正在解压…");
            try {
                await AppService.ImportLive2DFile(target, picked);
                toast("立绘已就绪");
                sessionStorage.setItem("bab.reopenLive2d", "1");
                window.setTimeout(() => location.reload(), 700);
            } catch (err) {
                toast(String(err));
            }
        });
        side.querySelector("[data-l2d-remove]")?.addEventListener("click", async () => {
            const ok = await askLive2D(`删掉「${live2dModelName(info)}」？模型文件会从磁盘删除，智能体与记忆不受影响。`, "移除");
            if (!ok) return;
            try {
                await AppService.RemoveLive2D(target);
                // 模型没了，它的标定持久化也不该留着（同名模型再导入会被旧表顶掉）。
                clearCalib(info);
                toast("已移除立绘");
                if (live2dPageToken === token) void renderLive2DPage();
            } catch (err) {
                toast(String(err));
            }
        });
        paintLive2D(info, target, token);
    };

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
            void renderLive2DPage();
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




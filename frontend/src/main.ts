import {AppService} from "../bindings/betteraibridge";
import {Call, Events, Window as WailsWindow} from "@wailsio/runtime";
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

type AgentView = {
    slug: string;
    name: string;
    avatar?: string;
    avatarData?: string;
    personality?: string;
    style?: string;
    relation?: string;
    gender?: string;
    race?: string;
    identity?: string;
    age?: string;
    height?: string;
    weight?: string;
    isNew: boolean;
    lastUsed?: string;
    running: boolean;
    dataRoot?: string;
};

type ArchiveChatStat = {lines: number; first_at?: string; last_at?: string};
type ArchiveMemoryStat = {lines: number; days: number; digests: number};
type ArchiveInfo = {
    path: string;
    format: string;
    name: string;
    appVersion?: string;
    created?: string;
    files: number;
    bytes: number;
    unpacked: number;
    hasKey: boolean;
    hasAvatar?: boolean;
    legacy: boolean;
    chat?: ArchiveChatStat;
    memory?: ArchiveMemoryStat;
    warning?: string;
};
type ImportReport = {
    at: string;
    format: string;
    name: string;
    slug: string;
    legacy: boolean;
    persona: boolean;
    chatLines: number;
    chatSession?: string;
    memoryLines: number;
    memoryDays: number;
    digests: number;
    missing?: string[];
    doors?: Record<string, number>;
    skipped?: Record<string, number>;
    warnings?: string[];
};
type ImportResult = {agent: AgentView; report: ImportReport};
type ArchiveProgress = {phase: string; done: number; total: number; files: number; note?: string};
type PackProgressView = {id: string; phase: string; done: number; total: number; speed: number; err: string};
type PackRow = {
    id: string; kind: string; name: string; version: string; page: string; note: string;
    bytes: number; unpackedBytes?: number; homepage?: string; license?: string;
    installed: boolean; status: string; label: string; unpinned?: boolean; progress?: PackProgressView;
};

// 保姆栏的一行事实：由 Go 侧根据启动器状态生成，前端只负责摆出来。
type NannyFact = {id: string; level: "ok" | "warn" | "bad"; title: string; note?: string};

type CustomStyleProfile = {
    version: number;
    source?: string;
    generatedAt?: string;
    model?: string;
    summary?: string;
    logic?: string;
    rationale?: string;
    seeds: Record<string, number>;
    reasonHome: number;
    delta: Record<string, number>;
    half_life: Record<string, number>;
};

const EMOTION_LABELS: Record<string, string> = {
    joy: "开心", love: "喜欢", pride: "自豪", anger: "生气",
    anxiety: "焦虑", fear: "害怕", sadness: "难过", shame: "羞耻",
    disgust: "厌恶", envy: "嫉妒", surprise: "惊讶", confusion: "困惑",
};

type RuntimeInfo = {
    pid: number;
    mode: string;
    dataRoot: string;
    agentRoot?: string;
    version: string;
    goVersion: string;
    kernelPort?: number;
    kernelState?: string;
    kernelModel?: string;
    kernelHasKey?: boolean;
};


type ModuleView = {
    id: string;
    name: string;
    version: string;
    description?: string;
    kind?: string;
    entry?: string;
    port?: number;
    bindingMode?: string;
    mode: string;
    dir: string;
    boundTo?: string;
    boundName?: string;
    boundToMe?: boolean;
    app?: string;
    appRequired?: string;
    appOk?: boolean;
    running: boolean;
    pid?: number;
};

type ModuleCheckView = {
    id?: string;
    name?: string;
    version?: string;
    mode?: string;
    ok: boolean;
    issues?: Array<{ module?: string; field?: string; message: string }>;
    warnings?: string[];
    requirements?: Array<{
        kind: string;
        name: string;
        need?: string;
        have?: string;
        ok: boolean;
        blocking: boolean;
        message?: string;
        hint?: string;
    }>;
};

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

function esc(value: string): string {
    return value.replace(/[&<>"']/g, (ch) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[ch] as string));
}

function chatPlaceholder(agent: AgentView | null): string {
    // The program never decides what an agent is; the wizard's gender field is
    // the only hint. Unknown falls back to TA instead of guessing 她.
    const subject = agent?.gender === "女" ? "她"
        : agent?.gender === "男" ? "他"
            : agent?.gender === "无性别" ? "它"
                : agent?.gender === "不设定" ? "祂"
                    : "TA";
    return `跟${subject}说点什么…（Enter 发送，Shift+Enter 换行）`;
}

function toast(message: string) {
    let el = document.querySelector<HTMLDivElement>(".toast");
    if (!el) {
        el = document.createElement("div");
        el.className = "toast";
        document.body.appendChild(el);
    }
    el.textContent = errText(message);
    el.classList.add("show");
    window.setTimeout(() => el?.classList.remove("show"), 2600);
}

// Wails 把后端错误包成 RuntimeError: …；界面上只留人话。
function errText(value: unknown): string {
    return String(value)
        .replace(/^RuntimeError:\s*/i, "")
        .replace(/^Error:\s*/i, "");
}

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

function avatarLetter(name: string): string {
    const trimmed = name.trim();
    return trimmed ? Array.from(trimmed)[0].toUpperCase() : "?";
}

function avatarMarkup(a: Pick<AgentView, "name" | "avatarData">, className: string): string {
    if (a.avatarData) {
        return `<div class="${className} has-image"><img src="${a.avatarData}" alt=""/></div>`;
    }
    return `<div class="${className}">${esc(avatarLetter(a.name))}</div>`;
}

function titlebarMarkup(title: string, subtitle = "", leftHtml = ""): string {
    return `
        <div class="winbar" style="--wails-draggable: drag">
            <div class="winbar-left">${leftHtml}</div>
            <div class="winbar-center">
                <span class="winbar-title">${esc(title)}</span>
                ${subtitle ? `<span class="winbar-sub">${esc(subtitle)}</span>` : ""}
            </div>
            <div class="winbar-actions" style="--wails-draggable: no-drag">
                <button class="winbtn" data-win="min" title="最小化">–</button>
                <button class="winbtn close" data-win="close" title="关闭">×</button>
            </div>
        </div>
    `;
}

function bindWindowButtons(): void {
    document.querySelectorAll<HTMLElement>("[data-win]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const action = btn.dataset.win;
            try {
                if (action === "min") void WailsWindow.Minimise();
                if (action === "close") void WailsWindow.Close();
            } catch {
                // Browser preview without the Wails bridge: keep the layout usable.
            }
        });
    });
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

type ChatMessage = { who: "agent" | "user"; text: string; pending?: boolean; fresh?: boolean };
type HistoryTurn = { role: string; content: string; at: string };
type ChatReply = { text: string; mode: string; messageId?: string; segments?: string[] };
type LLMConfig = { baseUrl: string; model: string; hasKey: boolean; keyHint: string };

async function renderAgent() {
    let agent: AgentView | null = null;
    let runtime: RuntimeInfo | null = null;
let proactiveTimer: number | undefined;
let hubPollTimer: number | undefined;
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
    let backdropGhost: HTMLDivElement | null = null;
    const ghostBackdrop = () => {
        if (backdropGhost) return backdropGhost;
        backdropGhost = document.createElement("div");
        backdropGhost.className = "bg-ghost";
        document.body.appendChild(backdropGhost);
        return backdropGhost;
    };
    const applyTheme = (theme: string) => {
        const dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
        document.body.dataset.theme = dark ? "dark" : "light";
        localStorage.setItem("bab.theme", theme);
    };
    const applyFont = (font: string, size: number) => {
        const root = document.documentElement;
        if (font) {
            root.style.setProperty("--font-ui", `"${font}", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif`);
        } else {
            root.style.removeProperty("--font-ui");
        }
        // 尺寸由 CSS 的 calc(100vw / zoom) 跟着变，这里只改缩放值，
        // 不在 resize 里逐帧写 px（那会让每帧多一次全量布局）。
        root.style.setProperty("--ui-zoom", String((size || 100) / 100));
    };
    const applyBackdrop = async () => {
        const root = document.documentElement;
        let opacity = 1;
        let url = "";
        let font = "";
        let fontSize = 100;
        try {
            const app = await AppService.Appearance() as unknown as { opacity: number; hasImage: boolean; version: string; font: string; fontSize: number };
            opacity = Number(app.opacity) || 1;
            font = app.font || "";
            fontSize = Number(app.fontSize) || 100;
            if (app.hasImage && runtime?.kernelPort) {
                const version = encodeURIComponent(app.version || String(Date.now()));
                url = `http://127.0.0.1:${runtime.kernelPort}/background?v=${version}`;
            }
        } catch {
            url = "";
        }
        applyFont(font, fontSize);
        // Preload first: swapping an image URL that is not cached flashes white.
        if (url) {
            await new Promise<void>((resolve) => {
                const img = new Image();
                img.onload = () => resolve();
                img.onerror = () => resolve();
                img.src = url;
            });
        }
        const next = url ? `url("${url}")` : `url("./bab-bg.jpg")`;
        const current = root.style.getPropertyValue("--bg-image").trim();
        const currentOpacity = Number(root.style.getPropertyValue("--bg-opacity") || 1) || 1;
        if (current && current !== next) {
            const ghost = ghostBackdrop();
            ghost.style.transition = "none";
            ghost.style.backgroundImage = current;
            ghost.style.opacity = String(currentOpacity);
            void ghost.offsetWidth;
            ghost.style.transition = "";
            ghost.style.opacity = "0";
        }
        root.style.setProperty("--bg-image", next);
        root.style.setProperty("--bg-opacity", "0");
        void document.body.offsetWidth;
        requestAnimationFrame(() => {
            root.style.setProperty("--bg-opacity", String(opacity));
        });
    };
    void applyBackdrop();
    let name = agent?.name || initialName || initialSlug || "智能体";
    const slug = agent?.slug || initialSlug;
    const messages: ChatMessage[] = [];
    // 她自己开口的句子先排队，等上一段说完再开口，避免抢话。
    const proactiveQueue: { content: string; segments?: string[] }[] = [];

    app.innerHTML = `
        <div class="panel-shell">
            ${titlebarMarkup("", "", '<span class="winbar-brand">BetterAIBridge</span>')}
            <div class="panel-body">
                <aside class="panel-side">
                    <div class="panel-agent">
                        ${avatarMarkup({name, avatarData: agent?.avatarData}, "panel-avatar")}
                        <div class="panel-name" id="side-name">${esc(name)}</div>
                    </div>
                    <nav class="panel-nav" id="panel-nav">
                        ${PAGES.slice(0, 5).map(([key, label], i) => `<button class="nav-item${i === 0 ? " active" : ""}" data-page="${key}">${label}</button>`).join("")}
                    </nav>
                    <div class="panel-nav-bottom">
                        ${PAGES.slice(5).map(([key, label]) => `<button class="nav-item" data-page="${key}">${label}</button>`).join("")}
                        <button class="nav-item side-quit" id="side-quit">退出控制面板</button>
                    </div>
                </aside>
                <main class="panel-main">
                    <div class="panel-head" id="panel-head">
                        <div>
                            <h1 class="panel-title" id="page-title">聊天</h1>
                            <p class="panel-desc" id="page-desc">和「${esc(name)}」的窗口</p>
                        </div>
                        <div class="panel-head-actions" id="page-actions"></div>
                    </div>
                    <div id="page-body"></div>
                </main>
            </div>
        </div>
    `;
    bindWindowButtons();

    const title = document.getElementById("page-title")!;
    const desc = document.getElementById("page-desc")!;
    const body = document.getElementById("page-body")!;
    const panelHead = document.getElementById("panel-head")!;
    const pageActions = document.getElementById("page-actions")!;
    const panelMain = document.querySelector<HTMLElement>(".panel-main")!;

    function keyCombo(e: KeyboardEvent): string {
    const parts: string[] = [];
    if (e.ctrlKey) parts.push("Ctrl");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");
    if (e.metaKey) parts.push("Meta");
    const k = e.key;
    if (k && !["Control", "Alt", "Shift", "Meta"].includes(k)) {
        parts.push(k.length === 1 ? k.toUpperCase() : k);
    }
    return parts.join("+") || k;
}

function comboMatches(e: KeyboardEvent, combo: string): boolean {
    if (!combo) return false;
    const parts = combo.split("+").filter(Boolean);
    const key = parts[parts.length - 1] || "";
    const needCtrl = parts.includes("Ctrl");
    const needAlt = parts.includes("Alt");
    const needShift = parts.includes("Shift");
    const needMeta = parts.includes("Meta");
    if (needCtrl !== e.ctrlKey || needAlt !== e.altKey || needShift !== e.shiftKey || needMeta !== e.metaKey) return false;
    const pressed = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    return pressed === key.toUpperCase();
}

// ---- 语音播放与波形（模块级，聊天页与设置页共用）----
let voiceAudio: HTMLAudioElement | null = null;
let voiceFinish: (() => void) | null = null;
let voiceCtx: AudioContext | null = null;
let voiceRaf = 0;
const VOICE_BARS = 12;
const voiceWaveEl = () => document.getElementById("voice-wave");
const paintVoiceWave = (levels: number[]) => {
    const el = voiceWaveEl();
    if (!el) return;
    el.querySelectorAll("i").forEach((b, i) => {
        const v = levels[i] ?? levels[levels.length - 1] ?? 0;
        (b as HTMLElement).style.height = `${Math.max(2, Math.min(16, Math.round(v * 16)))}px`;
    });
};
const showVoiceWave = (on: boolean) => {
    const el = voiceWaveEl();
    if (!el) return;
    if (!el.querySelector("i")) el.innerHTML = Array.from({length: VOICE_BARS}, () => "<i></i>").join("");
    el.hidden = !on;
};
const stopVoicePlayback = () => {
    if (voiceRaf) { cancelAnimationFrame(voiceRaf); voiceRaf = 0; }
    if (voiceAudio) {
        try { voiceAudio.pause(); } catch { /* 已经停了 */ }
        voiceAudio = null;
    }
    // 暂停不会触发 ended：手动收尾，否则等音频的调用会一直挂着。
    const finish = voiceFinish;
    voiceFinish = null;
    if (finish) finish();
    showVoiceWave(false);
};
const playVoiceBase64 = (b64: string, mime: string, onStart?: (seconds: number) => void) => new Promise<void>((resolve) => {
    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], {type: mime || "audio/mpeg"}));
    const audio = new Audio(url);
    voiceAudio = audio;
    showVoiceWave(true);
    const finish = () => {
        if (voiceFinish === finish) voiceFinish = null;
        URL.revokeObjectURL(url);
        if (voiceAudio === audio) voiceAudio = null;
        showVoiceWave(false);
        resolve();
    };
    voiceFinish = finish;
    audio.onended = finish;
    audio.onerror = finish;
    let reported = false;
    const reportStart = () => {
        if (reported) return;
        reported = true;
        if (!onStart) return;
        const d = audio.duration;
        onStart(Number.isFinite(d) && d > 0 ? d : 0);
    };
    audio.onloadedmetadata = reportStart;
    try {
        voiceCtx = voiceCtx || new AudioContext();
        const src = voiceCtx.createMediaElementSource(audio);
        const analyser = voiceCtx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        analyser.connect(voiceCtx.destination);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
            analyser.getByteFrequencyData(data);
            const bars: number[] = [];
            const span = Math.max(1, Math.floor(data.length / VOICE_BARS / 2));
            for (let i = 0; i < VOICE_BARS; i += 1) {
                const from = Math.floor((i * data.length) / VOICE_BARS / 2);
                let sum = 0;
                for (let k = from; k < from + span; k += 1) sum += data[k] || 0;
                bars.push(sum / 255 / span);
            }
            paintVoiceWave(bars);
            if (voiceAudio === audio) voiceRaf = requestAnimationFrame(tick);
        };
        tick();
    } catch {
        /* 波形不可用不影响播放 */
    }
    void audio.play().then(reportStart).catch(finish);
});

const renderChat = () => {
        body.innerHTML = `
            <div class="chat-stage" id="chat-stage">
                <section class="chat-column">
                    <div class="chat-column-head">
                        <h1 class="panel-title">聊天</h1>
                        <div class="chat-head-actions">
                            <div class="presence-switch" aria-label="状态">
                                <button class="presence-btn" data-presence="online">在线</button>
                                <button class="presence-btn" data-presence="busy">忙碌</button>
                                <label class="read-toggle" title="打开后她会把回复读出来"><input type="checkbox" id="read-toggle"/> 朗读</label>
                                <span class="voice-wave" id="voice-wave" hidden></span>
                            </div>
                        </div>
                    </div>
                    <div class="chat-card">
                        <div class="chat-log" id="chat-log"></div>
                        <div class="chat-composer">
                            <div class="chat-actions">
                                <button class="btn ghost" data-l4="图片">图片</button>
                                <button class="btn ghost" id="chat-mic" title="按住说话（默认 Alt）">按住说话</button>
                            </div>
                            <textarea id="chat-input" rows="1" placeholder="${esc(chatPlaceholder(agent))}"></textarea>
                            <button class="btn" id="chat-send">发送</button>
                        </div>
                    </div>
                </section>
                <aside class="nanny-card" id="nanny-card">
                    <div class="nanny-head">
                        <span class="nanny-title">保姆栏</span>
                        <span class="nanny-head-actions">
                            <button class="mini-btn" id="nanny-clear">清空</button>
                            <button class="btn ghost nanny-open active" id="nanny-open" title="收起保姆栏">收起</button>
                        </span>
                    </div>
                    <div class="nanny-log" id="nanny-log">
                        <div class="nanny-empty">读取中…</div>
                    </div>
                </aside>
            </div>
        `;
        const stage = document.getElementById("chat-stage")!;
        const nannyOpen = document.getElementById("nanny-open") as HTMLButtonElement;
        const toggleNanny = () => {
            const collapsed = stage.classList.toggle("nanny-collapsed");
            nannyOpen.textContent = collapsed ? "保" : "收起";
            nannyOpen.title = collapsed ? "展开保姆栏" : "收起保姆栏";
            nannyOpen.classList.toggle("active", !collapsed);
        };
        nannyOpen.addEventListener("click", toggleNanny);
        const nannyLog = document.getElementById("nanny-log")!;
        let nannyFacts: NannyFact[] = [];
        // 空栏就是正常：保姆栏只放「要你动手」和「出问题」的事。
        const paintNanny = () => {
            if (nannyFacts.length === 0) {
                nannyLog.innerHTML = "";
                return;
            }
            nannyLog.innerHTML = nannyFacts.map((f) => `
                <div class="nanny-item level-${esc(f.level)}">
                    <span class="nanny-dot"></span>
                    <div class="nanny-text">
                        <strong>${esc(f.title)}</strong>
                        ${f.note ? `<span>${esc(f.note)}</span>` : ""}
                    </div>
                </div>`).join("");
        };
        const loadNanny = async () => {
            try {
                const facts = await AppService.NannyFacts() as unknown as NannyFact[];
                nannyFacts = Array.isArray(facts) ? facts : [];
                paintNanny();
            } catch { /* 内核还没起来时静默，等推送 */ }
        };
        void loadNanny();
        // 状态变了由后端推一次，不再每 5 秒问一遍。
        Events.On("nanny:facts", (ev: { data?: unknown }) => {
            const facts = ev?.data as NannyFact[];
            nannyFacts = Array.isArray(facts) ? facts : [];
            paintNanny();
        });
        document.getElementById("nanny-clear")!.addEventListener("click", async () => {
            try {
                await AppService.DismissNannyFacts();
            } catch { /* 清不掉也别弹错，下一轮状态变了还会再来 */ }
            nannyFacts = [];
            paintNanny();
            toast("保姆栏已清空");
        });
        const log = document.getElementById("chat-log")!;
        // 在线 / 忙碌 / 离开 are written to entity/state/presence.json by the
        // panel; the agent only reads it into its prompt.
        const presenceButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".presence-btn"));
        const paintPresence = (state: string) => {
            presenceButtons.forEach((b) => b.classList.toggle("active", b.dataset.presence === state));
        };
        void (async () => {
            try {
                const p = await AppService.Presence() as unknown as { ok: boolean; state?: string };
                if (p && p.ok && p.state) paintPresence(p.state);
            } catch { /* 内核还没起来时保持默认 */ }
        })();
        presenceButtons.forEach((b) => b.addEventListener("click", async () => {
            const state = b.dataset.presence || "online";
            try {
                await AppService.SetPresence(state);
                paintPresence(state);
                toast(state === "online" ? "已切换为在线" : "已切换为忙碌");
            } catch (err) { toast(String(err)); }
        }));
        const loadVoiceCfg = async (): Promise<VoiceCfg | null> => {
            try {
                voiceCfg = await AppService.VoiceConfig() as unknown as VoiceCfg;
                return voiceCfg;
            } catch {
                return null;
            }
        };
        const readToggle = document.getElementById("read-toggle") as HTMLInputElement;
        void loadVoiceCfg().then((v) => {
            if (v) readToggle.checked = !!v.readAloud;
        });
        readToggle.addEventListener("change", async () => {
            try {
                const v = await AppService.SaveVoiceConfig({readAloud: readToggle.checked}) as unknown as VoiceCfg;
                voiceCfg = {...(voiceCfg || ({} as VoiceCfg)), ...v};
                toast(readToggle.checked
                    ? (v.ttsReady ? "朗读已打开" : `朗读已打开，但还不能出声：${v.ttsNote || "引擎未就绪"}`)
                    : "朗读已关闭");
            } catch (err) {
                toast(String(err));
            }
        });
        const sendBtn = document.getElementById("chat-send") as HTMLButtonElement;
        let awaiting = false;
        let turnSeq = 0;
        let activeReply: { id: string; segments: string[]; sent: number; cancelled: boolean } | null = null;
        // 输出节奏：每段整段弹出（160ms 淡入）；两段之间停 1.5 秒。
        const SEG_GAP_MS = 1500;
        const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

        // ---- 语音：合成 / 播放 / 录音 / 波形 ----
        type VoiceCfg = {
            enabled: boolean; readAloud: boolean; pttKey?: string;
            level: {enabled: boolean};
            tts: {engine: string; voice?: string; rate?: string};
            asr: {engine: string; engineNote?: string; language?: string};
            ttsReady: boolean; asrReady: boolean; ttsNote?: string; asrNote?: string;
        };
        let voiceCfg: VoiceCfg | null = null;
        const paintWave = paintVoiceWave;
        const showWave = (on: boolean) => showVoiceWave(on && (voiceCfg?.level?.enabled ?? true));
        const stopPlayback = stopVoicePlayback;

        // 录音：16 kHz 单声道 PCM WAV，0.5–90 秒。
        type Recorder = {
            ctx: AudioContext; stream: MediaStream; proc: ScriptProcessorNode;
            analyser: AnalyserNode; chunks: Float32Array[]; raf: number; limit: number;
        };
        let recorder: Recorder | null = null;
        const encodeWav = (chunks: Float32Array[], inRate: number): string => {
            let frames = 0;
            for (const c of chunks) frames += c.length;
            if (!frames) return "";
            const merged = new Float32Array(frames);
            let at = 0;
            for (const c of chunks) { merged.set(c, at); at += c.length; }
            const outRate = 16000;
            const outLen = Math.max(1, Math.round(frames * outRate / inRate));
            const out = new Int16Array(outLen);
            for (let i = 0; i < outLen; i += 1) {
                const pos = i * inRate / outRate;
                const i0 = Math.floor(pos);
                const i1 = Math.min(frames - 1, i0 + 1);
                const frac = pos - i0;
                const sample = merged[i0] * (1 - frac) + merged[i1] * frac;
                const v = Math.max(-1, Math.min(1, sample));
                out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
            }
            const header = new ArrayBuffer(44);
            const view = new DataView(header);
            const writeStr = (off: number, s: string) => { for (let i = 0; i < s.length; i += 1) view.setUint8(off + i, s.charCodeAt(i)); };
            writeStr(0, "RIFF");
            view.setUint32(4, 36 + out.length * 2, true);
            writeStr(8, "WAVE");
            writeStr(12, "fmt ");
            view.setUint32(16, 16, true);
            view.setUint16(20, 1, true);
            view.setUint16(22, 1, true);
            view.setUint32(24, outRate, true);
            view.setUint32(28, outRate * 2, true);
            view.setUint16(32, 2, true);
            view.setUint16(34, 16, true);
            writeStr(36, "data");
            view.setUint32(40, out.length * 2, true);
            const bytes = new Uint8Array(44 + out.length * 2);
            bytes.set(new Uint8Array(header), 0);
            bytes.set(new Uint8Array(out.buffer), 44);
            let binary = "";
            const step = 0x8000;
            for (let i = 0; i < bytes.length; i += step) {
                const end = Math.min(i + step, bytes.length);
                for (let j = i; j < end; j += 1) binary += String.fromCharCode(bytes[j]);
            }
            return btoa(binary);
        };
        const stopRecorder = async (transcribe: boolean) => {
            const rec = recorder;
            if (!rec) return;
            recorder = null;
            if (rec.raf) cancelAnimationFrame(rec.raf);
            window.clearTimeout(rec.limit);
            try { rec.proc.disconnect(); } catch { /* 已断开 */ }
            try { rec.stream.getTracks().forEach((t) => t.stop()); } catch { /* 已停 */ }
            const wav = encodeWav(rec.chunks, rec.ctx.sampleRate);
            try { await rec.ctx.close(); } catch { /* 已关闭 */ }
            showWave(false);
            if (!transcribe || !wav) return;
            const seconds = rec.chunks.reduce((n, c) => n + c.length, 0) / rec.ctx.sampleRate;
            if (seconds < 0.5) { toast("说话太短，按住再说一次。"); return; }
            if (!voiceCfg?.asrReady) { toast(voiceCfg?.asrNote || "语音识别还没接好"); return; }
            toast("正在识别…");
            try {
                const r = await AppService.Transcribe(wav, voiceCfg?.asr?.language || "") as {text?: string};
                const text = (r?.text || "").trim();
                if (!text) { toast("没听清，再说一次？"); return; }
                const input = document.getElementById("chat-input") as HTMLTextAreaElement | null;
                if (input) {
                    input.value = input.value ? `${input.value} ${text}` : text;
                    input.focus();
                }
            } catch (err) {
                toast(String(err));
            }
        };
        const startRecorder = async () => {
            if (recorder) return;
            if (!voiceCfg?.enabled) { toast("先在设置 → 语音里打开语音"); return; }
            if (!voiceCfg?.asrReady) { toast(voiceCfg?.asrNote || "语音识别还没接好"); return; }
            try {
                stopPlayback();
                const stream = await navigator.mediaDevices.getUserMedia({audio: {channelCount: 1, echoCancellation: true, noiseSuppression: true}});
                const ctx = new AudioContext();
                const src = ctx.createMediaStreamSource(stream);
                const analyser = ctx.createAnalyser();
                analyser.fftSize = 256;
                const proc = ctx.createScriptProcessor(4096, 1, 1);
                const chunks: Float32Array[] = [];
                proc.onaudioprocess = (ev) => { chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0))); };
                src.connect(analyser);
                src.connect(proc);
                proc.connect(ctx.destination);
                const rec: Recorder = {ctx, stream, proc, analyser, chunks, raf: 0, limit: 0};
                rec.limit = window.setTimeout(() => { void stopRecorder(true); }, 90000);
                const data = new Uint8Array(analyser.frequencyBinCount);
                const tick = () => {
                    if (recorder !== rec) return;
                    analyser.getByteFrequencyData(data);
                    const bars: number[] = [];
                    for (let i = 0; i < VOICE_BARS; i += 1) {
                        bars.push((data[Math.floor((i * data.length) / VOICE_BARS)] || 0) / 255);
                    }
                    paintWave(bars);
                    rec.raf = requestAnimationFrame(tick);
                };
                recorder = rec;
                showWave(true);
                tick();
            } catch (err) {
                toast(`打不开麦克风：${String(err)}`);
            }
        };

        // 一段话：先合成，拿到音频再一次性把这段文字放出来并开播；
        // 拿不到（超时/失败）就整轮改文字输出。不再让两个时钟抢同一个气泡。
        const SPEECH_TIMEOUT_MS = 5000;
        type SegmentSpeech = { audio: string; mime: string };
        const fetchSpeech = async (text: string): Promise<SegmentSpeech | null> => {
            try {
                const pending = AppService.Speak(text, voiceCfg?.tts?.voice || "") as Promise<{audio?: string; mime?: string}>;
                const timeout = new Promise<null>((resolve) => { window.setTimeout(() => resolve(null), SPEECH_TIMEOUT_MS); });
                const r = await Promise.race([pending, timeout]);
                if (r && r.audio) return {audio: r.audio, mime: r.mime || "audio/mpeg"};
                return null;
            } catch {
                return null;
            }
        };
        const paint = () => {
            log.innerHTML = messages.map((m) => {
                if (m.pending) {
                    return `<div class="chat-row ${m.who}"><div class="chat-bubble typing">正在输入…</div></div>`;
                }
                return `<div class="chat-row ${m.who}"><div class="chat-bubble${m.fresh ? " enter" : ""}">${esc(m.text)}</div></div>`;
            }).join("");
            log.scrollTop = log.scrollHeight;
            window.requestAnimationFrame(() => { for (const m of messages) m.fresh = false; });
        };
        // 一段一段地说：每段先把文字放出来、开播，声音播完再发下一段。
        // 合成失败一次就整轮改文字输出，不再逐段弹错。
        const speak = async (reply: ChatReply, opts?: {ack?: boolean}) => {
            const segments = reply.segments && reply.segments.length ? reply.segments : [reply.text];
            const ackOn = opts?.ack !== false && !!reply.messageId;
            if (!reply.messageId && !opts?.ack && !(reply.segments && reply.segments.length)) {
                for (const s of segments) { messages.push({who: "agent", text: s}); paint(); }
                return;
            }
            if (!voiceCfg) await loadVoiceCfg();
            const state = {id: reply.messageId || "", segments, sent: 0, cancelled: false};
            activeReply = state;
            const ttsOn = !!(voiceCfg?.readAloud && voiceCfg?.ttsReady);
            let voiceOff = !ttsOn;
            let warned = false;
            // 本地回的短句（澄清、无 Key 提示）不等语音，先把字放出来。
            const instant = reply.mode === "local";
            const prefetch = new Map<number, Promise<SegmentSpeech | null>>();
            for (let i = 0; i < segments.length; i += 1) {
                if (state.cancelled) break;
                const seg = segments[i];
                const idx = messages.length;
                if (instant) {
                    messages.push({who: "agent", text: seg});
                    state.sent = i + 1;
                    paint();
                    if (ackOn) void AppService.AckReplySegment(state.id, i).catch(() => {});
                    if (ttsOn) {
                        const sp = await fetchSpeech(seg);
                        if (sp) await playVoiceBase64(sp.audio, sp.mime);
                    }
                    if (i < segments.length - 1 && !state.cancelled) await sleep(SEG_GAP_MS);
                    continue;
                }
                messages.push({who: "agent", text: "", pending: !voiceOff});
                paint();
                let speech: SegmentSpeech | null = null;
                if (!voiceOff) {
                    if (!prefetch.has(i)) prefetch.set(i, fetchSpeech(seg));
                    if (i + 1 < segments.length && !prefetch.has(i + 1)) prefetch.set(i + 1, fetchSpeech(segments[i + 1]));
                    speech = await prefetch.get(i)!;
                }
                if (state.cancelled) {
                    messages[idx].text = seg;
                    messages[idx].pending = false;
                    paint();
                    break;
                }
                if (speech) {
                    messages[idx].text = seg;
                    messages[idx].pending = false;
                    messages[idx].fresh = true;
                    state.sent = i + 1;
                    paint();
                    if (ackOn) void AppService.AckReplySegment(state.id, i).catch(() => {});
                    void AppService.SetChatActivity("speaking", true);
                    await playVoiceBase64(speech.audio, speech.mime);
                    void AppService.SetChatActivity("speaking", false);
                    if (i < segments.length - 1 && !state.cancelled) await sleep(SEG_GAP_MS);
                } else {
                    if (ttsOn && !warned) {
                        warned = true;
                        toast("朗读失败，本轮改为文字输出");
                        stopPlayback();
                    }
                    voiceOff = true;
                    messages[idx].pending = false;
                    messages[idx].text = seg;
                    messages[idx].fresh = true;
                    state.sent = i + 1;
                    paint();
                    if (ackOn) void AppService.AckReplySegment(state.id, i).catch(() => {});
                    if (i < segments.length - 1 && !state.cancelled) await sleep(SEG_GAP_MS);
                }
                if (state.cancelled) break;
            }
            if (activeReply === state) activeReply = null;
            if (!state.cancelled && state.id) {
                void AppService.FinishReply(state.id, state.sent, false).catch(() => {});
            }
            void AppService.SetReplying(false);
            drainProactive();
        };
        const drainProactive = () => {
            if (activeReply || !proactiveQueue.length) return;
            const m = proactiveQueue.shift()!;
            const segs = m.segments && m.segments.length ? m.segments : [m.content];
            void speak({text: m.content, segments: segs} as ChatReply, {ack: false});
        };
        const runTurn = async (value: string) => {
            const my = ++turnSeq;
            awaiting = true;
            paint();
            let reply: ChatReply;
            try {
                reply = await AppService.SendChat(value) as ChatReply;
            } catch (err) {
                awaiting = false;
                if (my !== turnSeq) return; // 已被新消息打断，错误不显示
                messages.push({who: "agent", text: `内核出错：${String(err)}`});
                paint();
                return;
            }
            awaiting = false;
            if (my !== turnSeq) {
                // 生成阶段就被打断：她还没开口，什么都不该落盘。
                if (reply.messageId) void AppService.FinishReply(reply.messageId, 0, true).catch(() => {});
                return;
            }
            await speak(reply);
        };
        const interrupt = () => {
            // 在"停一下"里说话 = 打断：丢弃还没发出的段，只落盘已发段。
            stopPlayback();
            void stopRecorder(false);
            const cur = activeReply;
            if (cur) {
                cur.cancelled = true;
                activeReply = null;
                void AppService.FinishReply(cur.id, cur.sent, true).catch(() => {});
            }
            if (awaiting) {
                turnSeq += 1; // 让在途请求的结果被丢弃
                awaiting = false;
                AppService.AbortChat();
            }
        };
        const send = async () => {
            const input = document.getElementById("chat-input") as HTMLTextAreaElement;
            const value = input.value.trim();
            if (!value) return;
            // 整行 /wake up bab_nanny 不是聊天：它只打开保姆本体的小窗，不写记忆、不进模型。
            if (value === "/wake up bab_nanny") {
                input.value = "";
                try {
                    await AppService.OpenNannyWindow();
                } catch (err) {
                    toast(String(err));
                }
                return;
            }
            interrupt();
            messages.push({who: "user", text: value});
            input.value = "";
            paint();
            void runTurn(value);
        };
        paint();
        void AppService.ChatHistory().then((turns) => {
            const history = turns as unknown as HistoryTurn[];
            if (!history || history.length === 0) return;
            messages.length = 0;
            for (const turn of history) {
                if (turn.role === "user" || turn.role === "assistant") {
                    messages.push({who: turn.role === "user" ? "user" : "agent", text: turn.content});
                }
            }
            paint();
        }).catch(() => {
            // A failed history read leaves the empty log as is; nothing is
            // invented on the agent's behalf.
        });
        sendBtn.addEventListener("click", send);
        // 按住说话：按住麦克风按钮，或按住配置的键（默认 Alt）。
        const micBtn = document.getElementById("chat-mic") as HTMLButtonElement | null;
        if (micBtn) {
            micBtn.addEventListener("pointerdown", (ev) => {
                ev.preventDefault();
                micBtn.classList.add("recording");
                void startRecorder();
            });
            const stopMic = () => {
                micBtn.classList.remove("recording");
                void stopRecorder(true);
            };
            micBtn.addEventListener("pointerup", stopMic);
            micBtn.addEventListener("pointercancel", stopMic);
            micBtn.addEventListener("pointerleave", () => { if (recorder) stopMic(); });
        }
        let pttDown = false;
        const pttKey = () => (voiceCfg?.pttKey || "Alt");
        window.addEventListener("keydown", (ev) => {
            const target = ev.target as HTMLElement | null;
            if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
            if (pttDown || ev.repeat) return;
            if (!comboMatches(ev, pttKey())) return;
            ev.preventDefault();
            pttDown = true;
            void startRecorder();
        });
        window.addEventListener("keyup", (ev) => {
            if (!pttDown) return;
            if (!comboMatches(ev, pttKey())) return;
            pttDown = false;
            void stopRecorder(true);
        });
        let typingTimer: number | undefined;
        const markTyping = (on: boolean) => {
            window.clearTimeout(typingTimer);
            void AppService.SetChatActivity("typing", on);
            if (on) typingTimer = window.setTimeout(() => { void AppService.SetChatActivity("typing", false); }, 2000);
        };
        const chatInputEl = document.getElementById("chat-input");
        if (chatInputEl) {
            chatInputEl.addEventListener("input", () => markTyping(true));
            chatInputEl.addEventListener("blur", () => markTyping(false));
        }
        window.addEventListener("blur", () => { void AppService.SetChatActivity("unfocused", true); });
        window.addEventListener("focus", () => { void AppService.SetChatActivity("unfocused", false); });
        document.getElementById("chat-input")!.addEventListener("keydown", (event) => {
            const ke = event as KeyboardEvent;
            if (ke.key === "Enter" && !ke.shiftKey) {
                ke.preventDefault();
                void send();
            }
        });
        document.querySelectorAll<HTMLButtonElement>("[data-l4]").forEach((btn) => {
            btn.addEventListener("click", () => toast(`${btn.dataset.l4}会在后续接回`));
        });
        // Her own turns are pulled on a timer: the model never pushes into the
        // renderer, and a missed poll still leaves the line in the history file.
        proactiveTimer = window.setInterval(() => {
            void AppService.TakeProactive().then((items) => {
                const list = (items as unknown as HistoryTurn[]) || [];
                if (!list.length) return;
                for (const m of list) {
                    messages.push({who: "agent", text: m.content});
                }
                paint();
            }).catch(() => {});
        }, 15000);
    };

    const renderServices = () => {
        const kernelState = runtime?.kernelPort
            ? (runtime.kernelState === "no_key" ? "在线 · 无 Key" : "在线")
            : "未启动";
        const rows = [
            ["内核", "core", runtime?.kernelPort ? `Go 内核，端口 ${runtime.kernelPort}` : "负责聊天、记忆、情绪", kernelState],
            ["耳目", "sense", "视觉、听觉、设备", ""],
            ["语音识别", "asr", "把语音转成文字", ""],
            ["语音合成", "tts", "把文字读出来", ""],
            ["模组看门狗", "watchdog", "托管模组进程", ""],
        ];
        body.innerHTML = `
            <div class="card">
                <h2 class="card-title">运行时</h2>
                <div class="kv-grid">
                    <div><span>进程 PID</span><b>${runtime ? runtime.pid : "读不到"}</b></div>
                    <div><span>Go 版本</span><b>${runtime ? esc(runtime.goVersion) : "读不到"}</b></div>
                    <div><span>数据目录</span><b class="path-cell">${esc(runtime?.dataRoot || agent?.dataRoot || "")}</b></div>
                    <div><span>控制面板版本</span><b>${runtime ? esc(runtime.version) : "0.7.0"}</b></div>
                    <div><span>内核端口</span><b>${runtime?.kernelPort || "未启动"}</b></div>
                    <div><span>内核状态</span><b>${esc(kernelState)}</b></div>
                </div>
            </div>
            <div class="service-grid">
                ${rows.map(([label, key, text, state]) => `
                    <div class="card service-card" data-service="${key}">
                        <h3 class="service-name">${label}</h3>
                        <p class="service-desc">${text}</p>
                        ${state ? `<span class="badge ${state.startsWith("在线") ? "green" : "muted"}">${state}</span>` : ""}
                    </div>
                `).join("")}
            </div>
        `;
    };

    const renderMods = async () => {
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
        document.getElementById("refresh-modules")!.addEventListener("click", () => void renderMods());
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
                    await renderMods();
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
                    await renderMods();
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
                    await renderMods();
                } catch (err) {
                    btn.disabled = false;
                    toast(String(err));
                    // 失败多半是状态过期（别处已绑走/引用不一致），刷新让按钮回到真实状态。
                    await renderMods();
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
                    await renderMods();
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
                    await renderMods();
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
                await renderMods();
            } catch (err) {
                installBtn.disabled = false;
                toast(String(err));
            }
        });
    };

    const renderSettings = () => {
        type PermFn = { id: string; displayName?: string; capabilities?: string[]; defaultIntent?: string; memory?: string };
        type PermMod = { moduleId: string; projectId: string; displayName?: string; functions?: PermFn[] };
        type PermCat = { builtin?: PermFn[]; modules?: PermMod[]; issues?: { module?: string; field?: string; message?: string }[]; note?: string };
        type VoiceCfgView = {
            enabled: boolean; readAloud: boolean; pttKey?: string;
            tts: {engine: string; voice?: string; rate?: string; openai?: {base?: string; model?: string; voice?: string}};
            asr: {enabled: boolean; engine: string; language?: string; openai?: {base?: string; model?: string}};
            level: {enabled: boolean};
            ttsReady: boolean; ttsNote?: string; asrReady: boolean; asrNote?: string;
            ttsKeySet?: boolean; asrKeySet?: boolean; agentVoice?: string; note?: string;
        };
        type MemoryStatsView = {
            started: boolean;
            stats: { files: number; bytes: number; lines: number; oldestDay: string; newestDay: string };
            digest: string;
            layers?: {
                windowLines: number; windowChars: number; dailyFiles: number; mineEntries: number;
                flushes: number; mineFolds: number; failures: number;
                recallAttempts?: number; recallHits?: number; recallRule?: number; recallModel?: number; recallClarify?: number;
                lastRotation?: string; lastAt?: string; enabled?: boolean; useModel?: boolean;
            };
        };
        pageActions.innerHTML = `
            <button class="btn ghost" id="downloads-open">下载</button>
            <button class="btn" id="settings-detail">查看详情</button>
        `;
        document.getElementById("downloads-open")!.addEventListener("click", async () => {
            try {
                await AppService.OpenDownloadsWindow();
            } catch (err) {
                toast(errText(err));
            }
        });
        void (async () => {
            // 有下载在跑时给按钮加一个点，省得用户不知道下载器里还有事。
            try {
                const rows = await AppService.Packs() as unknown as PackRow[];
                if (rows.some((p) => p.status === "downloading")) {
                    const btn = document.getElementById("downloads-open");
                    if (btn) btn.textContent = "下载 ●";
                }
            } catch {
                // 读不到就保持普通按钮。
            }
        })();
        document.getElementById("settings-detail")!.addEventListener("click", () => void showSettingsDetail());
        body.innerHTML = `
            <div class="card">
                <h2 class="card-title">头像</h2>
                <div class="settings-avatar-row">
                    ${avatarMarkup(agent || {name}, "settings-avatar")}
                    <label class="btn ghost avatar-pick">更换头像
                        <input id="settings-avatar-file" type="file" accept="image/*" hidden/>
                    </label>
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">资料</h2>
                <p class="muted">人格与身份在创建时固定下来，之后不能再改；不满意只能删掉重新创建。</p>
                <dl class="profile-facts">
                    <div><dt>名字</dt><dd>${esc(agent?.name || name)}</dd></div>
                    <div><dt>种族</dt><dd>${esc(agent?.race || "—")}</dd></div>
                    <div><dt>身份</dt><dd>${esc(agent?.identity || "—")}</dd></div>
                    <div><dt>性格</dt><dd>${esc(agent?.personality || "—")}</dd></div>
                    <div><dt>关系</dt><dd>${esc(agent?.relation || "—")}</dd></div>
                    <div><dt>年龄</dt><dd>${esc(agent?.age || "—")}</dd></div>
                    <div><dt>身高</dt><dd>${esc(agent?.height || "—")}</dd></div>
                    <div><dt>体重</dt><dd>${esc(agent?.weight || "—")}</dd></div>
                </dl>
                <div class="form-actions">
                    <button class="btn ghost" id="open-data-dir">打开数据目录</button>
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">模型</h2>
                <div class="form-grid">
                    <label>Base URL<input id="llm-base" placeholder="https://api.openai.com/v1"/></label>
                    <label>模型<input id="llm-model" placeholder="gpt-4o-mini"/></label>
                    <label>API Key<input id="llm-key" type="password" placeholder="留空则不修改"/></label>
                </div>
                <div class="form-actions">
                    <button class="btn" id="llm-save">保存模型设置</button>
                    <button class="btn ghost" id="llm-reload">重载配置</button>
                    <span class="muted" id="llm-status">读取中…</span>
                </div>
            </div>
            <div class="card" id="style-profile-card" style="display:none">
                <h2 class="card-title">情绪底色</h2>
                <div id="style-profile-body"><p class="muted">读取中…</p></div>
            </div>
            <div class="card">
                <h2 class="card-title">语音</h2>
                <div class="check-row">
                    <label><input id="voice-enabled" type="checkbox"/> 启用语音</label>
                    <label><input id="voice-read" type="checkbox"/> 朗读回复</label>
                    <label><input id="voice-level" type="checkbox"/> 声音波动</label>
                    <span class="muted" id="voice-status">读取中…</span>
                </div>
                <div class="voice-grid">
                    <label>朗读引擎
                        <select id="voice-tts-engine" class="field-input">
                            <option value="system">系统（Windows 自带）</option>
                            <option value="edge">edge（在线，免费）</option>
                            <option value="openai">OpenAI 兼容</option>
                            <option value="local">离线包（未下载）</option>
                        </select>
                    </label>
                    <div id="voice-tts-voice-wrap"></div>
                    <div id="voice-tts-rate-wrap"></div>
                    <label>识别引擎
                        <select id="voice-asr-engine" class="field-input">
                            <option value="system">系统（Windows 自带）</option>
                            <option value="openai">OpenAI 兼容</option>
                            <option value="local">离线包（未下载）</option>
                        </select>
                    </label>
                    <label>识别语言
                        <input id="voice-asr-lang" class="field-input" placeholder="zh"/>
                    </label>
                    <label>按住说话的键
                        <input id="voice-ptt" class="field-input" readonly placeholder="点一下，再按组合键"/>
                    </label>
                </div>
                <details class="voice-openai">
                    <summary>OpenAI 兼容接口（朗读与识别可以分开填）</summary>
                    <div class="voice-grid">
                        <label>朗读地址<input id="voice-tts-base" class="field-input" placeholder="https://api.openai.com/v1"/></label>
                        <label>朗读 Key<input id="voice-tts-key" class="field-input" type="password" placeholder="留空 = 不修改"/></label>
                        <label>朗读模型<input id="voice-tts-model" class="field-input" placeholder="tts-1"/></label>
                        <label>朗读音色<input id="voice-tts-o-voice" class="field-input" placeholder="alloy"/></label>
                        <label>识别地址<input id="voice-asr-base" class="field-input" placeholder="https://api.openai.com/v1"/></label>
                        <label>识别 Key<input id="voice-asr-key" class="field-input" type="password" placeholder="留空 = 不修改"/></label>
                        <label>识别模型<input id="voice-asr-model" class="field-input" placeholder="whisper-1"/></label>
                    </div>
                </details>
                <div class="form-actions">
                    <button class="btn" id="voice-save">保存语音设置</button>
                    <button class="btn ghost" id="voice-test">试听一句</button>
                    <span class="muted" id="voice-cache"></span>
                </div>
                <p class="muted" id="voice-local-hint" style="display:none">
                    离线语音还没下载（约 82 MB）。 <button class="text-btn" id="voice-go-pack">下载</button>
                    <span class="hint-sep">·</span>
                    <button class="text-btn" id="voice-import-pack">导入解压好的文件夹</button>
                </p>
            </div>
            <div class="card">
                <h2 class="card-title">记忆与归档</h2>
                <div class="mem-stats" id="mem-stats">
                    <div><span>天数</span><b>—</b></div>
                </div>
                <pre class="digest-preview" id="mem-digest">还没有摘要。</pre>
                <div class="form-actions">
                    <button class="btn" id="mem-digest-now">立即整理一次</button>
                    <button class="btn ghost" id="mem-export">导出我的记忆</button>
                    <button class="btn ghost" id="mem-open">打开记忆目录</button>
                    <button class="btn ghost" id="mem-refresh">刷新</button>
                    <span class="muted" id="mem-status"></span>
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">桥权限（只读）</h2>
                <div id="bridge-perm"><p class="muted">读取中…</p></div>
            </div>
            <div class="card">
                <h2 class="card-title">运行时</h2>
                <div class="kv-grid">
                    <div><span>PID</span><b>${runtime ? runtime.pid : "读不到"}</b></div>
                    <div><span>数据根</span><b class="path-cell">${esc(runtime?.dataRoot || agent?.dataRoot || "")}</b></div>
                    <div><span>智能体目录</span><b class="path-cell">${esc(runtime?.agentRoot || "")}</b></div>
                    <div><span>模式</span><b>${runtime ? esc(runtime.mode) : "agent"}</b></div>
                </div>
            </div>
        `;
        document.getElementById("open-data-dir")!.addEventListener("click", async () => {
            try {
                await AppService.OpenDataDir(slug);
            } catch (err) {
                toast(String(err));
            }
        });
        const avatarFile = document.getElementById("settings-avatar-file") as HTMLInputElement;
        avatarFile.addEventListener("change", () => {
            const file = avatarFile.files?.[0];
            if (!file) return;
            if (file.size > 3 * 1024 * 1024) {
                toast("头像不能超过 3 MB");
                avatarFile.value = "";
                return;
            }
            const reader = new FileReader();
            reader.onload = async () => {
                try {
                    const updated = await AppService.SetAvatar(slug, String(reader.result || "")) as unknown as AgentView;
                    agent = updated;
                    const oldAvatar = document.querySelector(".panel-avatar");
                    if (oldAvatar) oldAvatar.outerHTML = avatarMarkup(updated, "panel-avatar");
                    renderSettings();
                    toast("头像已更新");
                } catch (err) {
                    toast(String(err));
                }
            };
            reader.readAsDataURL(file);
        });
        const loadLLM = async () => {
            const base = document.getElementById("llm-base") as HTMLInputElement;
            const model = document.getElementById("llm-model") as HTMLInputElement;
            const status = document.getElementById("llm-status")!;
            try {
                const cfg = await AppService.GetLLMConfig() as unknown as LLMConfig;
                base.value = cfg.baseUrl || "";
                model.value = cfg.model || "";
                const key = document.getElementById("llm-key") as HTMLInputElement;
                key.placeholder = cfg.hasKey ? `已保存 ${cfg.keyHint}，留空不修改` : "未保存 Key";
                status.textContent = cfg.hasKey ? `已配置 · ${cfg.model}` : "未配置 Key，本地回显";
            } catch (err) {
                status.textContent = String(err);
            }
        };
        document.getElementById("llm-save")!.addEventListener("click", async () => {
            const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value.trim();
            try {
                const cfg = await AppService.SaveLLMConfig(value("llm-key"), value("llm-base"), value("llm-model")) as unknown as LLMConfig;
                (document.getElementById("llm-key") as HTMLInputElement).value = "";
                (document.getElementById("llm-key") as HTMLInputElement).placeholder = cfg.hasKey ? `已保存 ${cfg.keyHint}，留空不修改` : "未保存 Key";
                document.getElementById("llm-status")!.textContent = cfg.hasKey ? `已配置 · ${cfg.model}` : "未配置 Key，本地回显";
                toast("模型设置已保存");
            } catch (err) {
                toast(String(err));
            }
        });
        document.getElementById("llm-reload")!.addEventListener("click", async () => {
            const status = document.getElementById("llm-status")!;
            status.textContent = "重载中…";
            try {
                const cfg = await AppService.ReloadKernel() as unknown as LLMConfig;
                (document.getElementById("llm-base") as HTMLInputElement).value = cfg.baseUrl || "";
                (document.getElementById("llm-model") as HTMLInputElement).value = cfg.model || "";
                status.textContent = cfg.hasKey ? `已重载 · ${cfg.model}` : "已重载 · 未配置 Key";
                toast("配置已重载");
            } catch (err) {
                status.textContent = String(err);
                toast(String(err));
            }
        });
        const voiceInput = (id: string) => document.getElementById(id) as HTMLInputElement | null;
        const voiceSelect = (id: string) => document.getElementById(id) as HTMLSelectElement | null;
        // edge 的音色与语速用下拉；其余引擎仍是自由输入（SAPI/OpenAI 的音色名不固定）。
        const EDGE_VOICES: [string, string][] = [
            ["", "默认（晓晓）"],
            ["zh-CN-XiaoxiaoNeural", "晓晓 · 女 · 温和"],
            ["zh-CN-XiaoyiNeural", "晓伊 · 女 · 活泼"],
            ["zh-CN-YunxiNeural", "云希 · 男 · 少年"],
            ["zh-CN-YunjianNeural", "云健 · 男 · 沉稳"],
            ["zh-CN-XiaobeiNeural", "晓北 · 女 · 东北"],
            ["zh-CN-YunyangNeural", "云扬 · 男 · 播音"],
        ];
        const EDGE_RATES = ["-20%", "-10%", "+0%", "+10%", "+20%"];
        const renderTTSFields = (engine: string, voice: string, rate: string) => {
            const vWrap = document.getElementById("voice-tts-voice-wrap");
            const rWrap = document.getElementById("voice-tts-rate-wrap");
            if (!vWrap || !rWrap) return;
            if (engine === "edge") {
                const voices = [...EDGE_VOICES];
                if (voice && !voices.some(([v]) => v === voice)) voices.push([voice, voice]);
                const rates = [...EDGE_RATES];
                if (rate && !rates.includes(rate)) rates.push(rate);
                vWrap.innerHTML = `<label>音色<select id="voice-tts-voice" class="field-input">${voices.map(([v, label]) => `<option value="${v}" ${v === voice ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></label>`;
                rWrap.innerHTML = `<label>语速<select id="voice-tts-rate" class="field-input">${rates.map((r) => `<option ${r === rate ? "selected" : ""}>${r}</option>`).join("")}</select></label>`;
            } else {
                vWrap.innerHTML = `<label>音色<input id="voice-tts-voice" class="field-input" value="${esc(voice)}" placeholder="留空 = 智能体默认 / alloy"/></label>`;
                rWrap.innerHTML = `<label>语速<input id="voice-tts-rate" class="field-input" value="${esc(rate)}" placeholder="+0%"/></label>`;
            }
        };
        const loadVoice = async () => {
            const status = document.getElementById("voice-status")!;
            try {
                const v = await AppService.VoiceConfig() as unknown as VoiceCfgView;
                (voiceInput("voice-enabled")!).checked = !!v.enabled;
                (voiceInput("voice-read")!).checked = !!v.readAloud;
                (voiceInput("voice-level")!).checked = !!(v.level && v.level.enabled);
                const ttsEngine = v.tts?.engine || "system";
                if (voiceSelect("voice-tts-engine")) voiceSelect("voice-tts-engine")!.value = ttsEngine;
                if (voiceSelect("voice-asr-engine")) voiceSelect("voice-asr-engine")!.value = v.asr?.engine || "system";
                renderTTSFields(ttsEngine, v.tts?.voice || "", v.tts?.rate || "+0%");
                (voiceInput("voice-asr-lang")!).value = v.asr?.language || "zh";
                (voiceInput("voice-ptt")!).value = v.pttKey || "Alt";
                (voiceInput("voice-tts-base")!).value = v.tts?.openai?.base || "";
                (voiceInput("voice-tts-model")!).value = v.tts?.openai?.model || "";
                (voiceInput("voice-tts-o-voice")!).value = v.tts?.openai?.voice || "";
                (voiceInput("voice-asr-base")!).value = v.asr?.openai?.base || "";
                (voiceInput("voice-asr-model")!).value = v.asr?.openai?.model || "";
                (voiceInput("voice-tts-key")!).placeholder = v.ttsKeySet ? "已保存，留空不修改" : "未保存 Key";
                (voiceInput("voice-asr-key")!).placeholder = v.asrKeySet ? "已保存，留空不修改" : "未保存 Key";
                const bits = [v.ttsReady ? "朗读就绪" : `朗读：${v.ttsNote || "未就绪"}`,
                              v.asrReady ? "识别就绪" : `识别：${v.asrNote || "未就绪"}`];
                status.textContent = bits.join(" · ");
                const hint = document.getElementById("voice-local-hint");
                if (hint) hint.style.display = (v.tts?.engine === "local" && !v.ttsReady) ? "" : "none";
                try {
                    const cache = await AppService.TTSCacheStats() as unknown as {files?: number; bytes?: number};
                    document.getElementById("voice-cache")!.textContent =
                        `语音缓存 ${cache.files || 0} 段 · ${fmtBytes(Number(cache.bytes || 0))}`;
                } catch { /* 缓存统计读不到不影响设置 */ }
            } catch (err) {
                status.textContent = String(err);
            }
        };
        voiceSelect("voice-tts-engine")?.addEventListener("change", () => {
            const engine = voiceSelect("voice-tts-engine")!.value;
            let voice = voiceInput("voice-tts-voice")?.value || "";
            let rate = voiceInput("voice-tts-rate")?.value || "+0%";
            if (engine === "edge") {
                if (!voice.startsWith("zh-CN-")) voice = "";
                if (!/^[+-]?\d+%$/.test(rate)) rate = "+0%";
            }
            renderTTSFields(engine, voice, rate);
        });
        document.getElementById("voice-save")!.addEventListener("click", async () => {
            const value = (id: string) => (voiceInput(id)?.value || "").trim();
            const payload = {
                enabled: (voiceInput("voice-enabled")!).checked,
                readAloud: (voiceInput("voice-read")!).checked,
                pttKey: value("voice-ptt") || "Alt",
                level: {enabled: (voiceInput("voice-level")!).checked},
                tts: {
                    engine: voiceSelect("voice-tts-engine")?.value || "system",
                    voice: value("voice-tts-voice"),
                    rate: value("voice-tts-rate") || "+0%",
                    openai: {
                        base: value("voice-tts-base"),
                        key: value("voice-tts-key"),
                        model: value("voice-tts-model"),
                        voice: value("voice-tts-o-voice"),
                    },
                },
                asr: {
                    enabled: true,
                    engine: voiceSelect("voice-asr-engine")?.value || "system",
                    language: value("voice-asr-lang") || "zh",
                    openai: {
                        base: value("voice-asr-base"),
                        key: value("voice-asr-key"),
                        model: value("voice-asr-model"),
                    },
                },
            };
            try {
                const v = await AppService.SaveVoiceConfig(payload) as unknown as VoiceCfgView;
                (voiceInput("voice-tts-key")!).value = "";
                (voiceInput("voice-asr-key")!).value = "";
                const bits = [v.ttsReady ? "朗读就绪" : `朗读：${v.ttsNote || "未就绪"}`,
                              v.asrReady ? "识别就绪" : `识别：${v.asrNote || "未就绪"}`];
                document.getElementById("voice-status")!.textContent = `已保存 · ${bits.join(" · ")}`;
                const hint = document.getElementById("voice-local-hint");
                if (hint) hint.style.display = (v.tts?.engine === "local" && !v.ttsReady) ? "" : "none";
                toast("语音设置已保存");
            } catch (err) {
                toast(String(err));
            }
        });
        // 按住说话的键：点一下输入框，再按一次组合键就记下。
        const pttInput = voiceInput("voice-ptt");
        if (pttInput) {
            pttInput.addEventListener("focus", () => {
                pttInput.value = "";
                pttInput.placeholder = "请按组合键…";
                pttInput.classList.add("capturing");
            });
            pttInput.addEventListener("blur", () => {
                pttInput.classList.remove("capturing");
                if (!pttInput.value) pttInput.value = "Alt";
            });
            pttInput.addEventListener("keydown", (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                if (ev.key === "Escape") { pttInput.value = "Alt"; pttInput.blur(); return; }
                const combo = keyCombo(ev);
                if (combo) {
                    pttInput.value = combo;
                    pttInput.blur();
                }
            });
        }
        document.getElementById("voice-test")!.addEventListener("click", async () => {
            const btn = document.getElementById("voice-test") as HTMLButtonElement;
            btn.disabled = true;
            const old = btn.textContent;
            btn.textContent = "合成中…";
            try {
                const r = await AppService.Speak("你好，我是这儿的智能体。语音已经接上了。", (voiceInput("voice-tts-voice")?.value || "")) as {audio?: string; mime?: string; engine?: string};
                if (!r?.audio) throw new Error("没有拿到音频");
                await playVoiceBase64(r.audio, r.mime || "audio/mpeg");
            } catch (err) {
                toast(String(err));
            } finally {
                btn.disabled = false;
                btn.textContent = old;
            }
        });
        // 离线语音：点一下就开始下载，剩下的交给下载器窗口。
        document.getElementById("voice-go-pack")?.addEventListener("click", async () => {
            const btn = document.getElementById("voice-go-pack") as HTMLButtonElement;
            btn.disabled = true;
            try {
                const state = await AppService.EnsurePack("piper-zh");
                toast(state === "installed" ? "离线语音已经装好了"
                    : state === "busy" ? "正在下载别的包，等它完成"
                        : "下载已开始");
                if (state !== "installed") {
                    try { await AppService.OpenDownloadsWindow(); } catch { /* 窗口打不开就算了，任务已经在跑 */ }
                }
            } catch (err) {
                toast(errText(err));
            } finally {
                btn.disabled = false;
            }
        });
        // 已有解压好的离线包？不用重新下，直接认。
        document.getElementById("voice-import-pack")?.addEventListener("click", async () => {
            const btn = document.getElementById("voice-import-pack") as HTMLButtonElement;
            btn.disabled = true;
            try {
                const r = await AppService.ImportPackDialog("piper-zh");
                toast(r && (r as any).files ? "离线语音已装好" : "导入完成");
                await loadVoice();
            } catch (err) {
                const msg = errText(err);
                if (!/没有选择文件夹/.test(msg)) toast(msg);
            } finally {
                btn.disabled = false;
            }
        });
        const loadMemory = async () => {
            const stats = document.getElementById("mem-stats")!;
            const digest = document.getElementById("mem-digest")!;
            const status = document.getElementById("mem-status")!;
            try {
                const info = await AppService.MemoryStats() as unknown as MemoryStatsView;
                if (!info.started) {
                    stats.innerHTML = `<div><span>状态</span><b>内核还没启动</b></div>`;
                    digest.textContent = "还没有摘要。";
                    return;
                }
                const s = info.stats || ({} as MemoryStatsView["stats"]);
                const l = info.layers || ({} as NonNullable<MemoryStatsView["layers"]>);
                const rows: [string, string][] = [
                    ["天数", `${s.files ?? 0} 天`],
                    ["行数", `${s.lines ?? 0} 行`],
                    ["大小", fmtBytes(Number(s.bytes || 0))],
                    ["范围", s.oldestDay ? `${s.oldestDay} → ${s.newestDay}` : "还没有记忆"],
                ];
                const layerCards: [string, string, string][] = [
                    ["在读日志", `${l.windowLines ?? 0} 条`, `${l.windowChars ?? 0} 字`],
                    ["日志摘要", `${l.dailyFiles ?? 0} 天`, "前天 · 昨天 · 今天"],
                    ["我的记忆", `${l.mineEntries ?? 0} 条`, "只增不删"],
                    ["上次整理", l.lastRotation || "还没滚动过", l.enabled === false ? "压缩已关" : "每天 00:00"],
                ];
                stats.innerHTML =
                    `<div class="kv-grid">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>` +
                    `<div class="mem-cards">${layerCards.map(([k, v, sub]) => `<div class="mem-card"><span>${esc(k)}</span><b>${esc(v)}</b><i>${esc(sub)}</i></div>`).join("")}</div>` +
                    `<p class="mem-recall">回忆命中 ${esc(`${l.recallHits ?? 0}/${l.recallAttempts ?? 0}（规则 ${l.recallRule ?? 0} · 模型 ${l.recallModel ?? 0} · 澄清 ${l.recallClarify ?? 0}）`)}</p>`;
                digest.textContent = (info.digest || "").trim() || "还没有摘要。";
                status.textContent = "";
            } catch (err) {
                status.textContent = String(err);
            }
        };
        document.getElementById("mem-digest-now")!.addEventListener("click", async () => {
            const btn = document.getElementById("mem-digest-now") as HTMLButtonElement;
            const status = document.getElementById("mem-status")!;
            btn.disabled = true;
            status.textContent = "整理中…（要调用模型，可能要几十秒）";
            try {
                const r = await AppService.DigestMemoryNow() as unknown as { skipped: boolean; reason?: string; digest?: string };
                const msg = r.skipped ? `这次没整理：${r.reason || "还没有新的流水"}` : (r.digest || "已整理");
                await loadMemory();
                document.getElementById("mem-status")!.textContent = msg;
            } catch (err) {
                status.textContent = String(err);
            } finally {
                btn.disabled = false;
            }
        });
        document.getElementById("mem-export")!.addEventListener("click", async () => {
            const status = document.getElementById("mem-status")!;
            try {
                const path = await AppService.ExportMineMarkdown() as unknown as string;
                status.textContent = `已导出：${path}`;
                toast(`已导出到 ${path}`);
            } catch (err) {
                status.textContent = String(err);
            }
        });
        document.getElementById("mem-open")!.addEventListener("click", async () => {
            try { await AppService.OpenMemoryDir(); } catch (err) { toast(String(err)); }
        });
        document.getElementById("mem-refresh")!.addEventListener("click", () => void loadMemory());
        const loadBridgePerm = async () => {
            const box = document.getElementById("bridge-perm")!;
            try {
                const cat = await AppService.BridgeCatalog() as unknown as PermCat;
                const builtin = (cat.builtin || []).map((f) => `
                    <div class="perm-row">
                        <b>${esc(f.displayName || f.id)}</b>
                        <span class="perm-meta">${esc((f.capabilities || []).join(" / "))} · ${esc(f.defaultIntent || "")} · ${esc(f.memory || "")}</span>
                    </div>`).join("");
                const mods = (cat.modules || []).map((m) => `
                    <div class="perm-row">
                        <b>${esc(m.displayName || m.projectId)}</b>
                        <span class="perm-meta">${esc(m.moduleId)} · ${(m.functions || []).length} 个功能</span>
                    </div>`).join("");
                const issues = (cat.issues || []).map((i) => `<div class="perm-issue">${esc(i.module || "")} ${esc(i.field || "")}：${esc(i.message || "")}</div>`).join("");
                box.innerHTML = `
                    <h3 class="perm-sub">内置功能</h3>${builtin || '<p class="muted">没有</p>'}
                    <h3 class="perm-sub">已登记模组</h3>${mods || '<p class="muted">还没有模组声明 bridge 块</p>'}
                    ${issues ? `<h3 class="perm-sub">问题</h3>${issues}` : ""}
                    <p class="muted">${esc(cat.note || "")}</p>`;
            } catch (err) {
                box.innerHTML = `<p class="muted">${esc(String(err))}</p>`;
            }
        };
        const loadStyleProfile = async () => {
            const card = document.getElementById("style-profile-card");
            const box = document.getElementById("style-profile-body");
            if (!card || !box) return;
            const style = String((agent as unknown as {style?: string})?.style || "");
            if (style !== "自定义") { card.style.display = "none"; return; }
            card.style.display = "";
            const paintProfile = (p: CustomStyleProfile | null) => {
                if (!p) {
                    box.innerHTML = `<p class="muted">还没有情绪底色：让保姆生成一次（需要模型）。</p>
                        <div class="form-actions"><button class="btn" id="sp-gen">生成</button></div>`;
                } else {
                    box.innerHTML = `
                        <p class="sp-summary">${esc(p.summary || "")}</p>
                        ${p.logic ? `<p class="sp-line">${esc(p.logic)}</p>` : ""}
                        <div class="sp-grid">${Object.keys(EMOTION_LABELS).map((key) => {
                            const v = Number(p.seeds?.[key] ?? 0);
                            return `<div class="sp-cell"><span>${EMOTION_LABELS[key]}</span><b>${v > 0 ? "+" + v : v}</b></div>`;
                        }).join("")}</div>
                        <p class="sp-line">理智基线 <b>${p.reasonHome > 0 ? "+" + p.reasonHome : p.reasonHome}</b>
                            ${p.rationale ? `　${esc(p.rationale)}` : ""}</p>
                        <div class="form-actions"><button class="btn ghost" id="sp-gen">重新生成</button>
                            <span class="muted">生成的数值不能在界面里改；要改就自己开存档文件。</span></div>`;
                }
                document.getElementById("sp-gen")!.addEventListener("click", async () => {
                    const btn = document.getElementById("sp-gen") as HTMLButtonElement;
                    btn.disabled = true;
                    btn.textContent = "保姆在想…";
                    try {
                        const p2 = await AppService.RegenerateCustomStyle(agent!.slug) as unknown as CustomStyleProfile;
                        paintProfile(p2);
                        toast("情绪底色已重新生成");
                    } catch (err) {
                        btn.disabled = false;
                        btn.textContent = "重新生成";
                        toast(String(err));
                    }
                });
            };
            try {
                const p = await AppService.GetCustomStyle(agent!.slug) as unknown as CustomStyleProfile | null;
                paintProfile(p);
            } catch (err) {
                box.innerHTML = `<p class="muted">${esc(String(err))}</p>`;
            }
        };
        void loadLLM();
        void loadVoice();
        void loadMemory();
        void loadBridgePerm();
        void loadStyleProfile();
    };

    const renderAppearance = async () => {
        const current = localStorage.getItem("bab.theme") || "light";
        // 缩略图必须打在内核端口上；内核还没起来时先退回相对地址，
        // 等 loadRuntime 拿到端口后再补一次（否则图会裂成一张白块）。
        let base = "";
        try { base = await AppService.KernelBaseURL(); } catch { /* 内核没起来 */ }
        if (!base && runtime?.kernelPort) base = `http://127.0.0.1:${runtime.kernelPort}`;
        type GalleryItem = { name: string; size: number; updatedAt: string; active: boolean };
        type AppearanceView = { hasImage: boolean; opacity: number; font: string; fontSize: number; images: number };
        const fontOptions: [string, string][] = [
            ["", "系统默认"],
            ["Microsoft YaHei UI", "微软雅黑 UI"],
            ["Microsoft YaHei", "微软雅黑"],
            ["DengXian", "等线"],
            ["SimSun", "宋体"],
            ["Segoe UI", "Segoe UI"],
        ];
        body.innerHTML = `
            <div class="card">
                <h2 class="card-title">主题</h2>
                <div class="theme-grid">
                    ${[
                        ["light", "浅色", "晨雾白"],
                        ["dark", "深色", "极光黑"],
                        ["system", "跟随系统", "由 Windows 决定"],
                    ].map(([key, label, sub]) => `
                        <button class="theme-card${current === key ? " active" : ""}" data-theme="${key}">
                            <b>${label}</b><span>${sub}</span>
                        </button>
                    `).join("")}
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">字体与字号</h2>
                <div class="form-grid">
                    <label>字体
                        <select id="ui-font">
                            ${fontOptions.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join("")}
                        </select>
                    </label>
                    <label>字号
                        <select id="ui-font-size">
                            <option value="100">100%</option>
                            <option value="110">110%</option>
                            <option value="120">120%</option>
                        </select>
                    </label>
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">背景图册</h2>
                <div class="gallery-grid" id="bg-gallery"></div>
                <div class="bg-row">
                    <div class="bg-controls">
                        <div class="bg-buttons">
                            <button class="btn primary" id="bg-pick">导入图片</button>
                            <button class="btn ghost" id="bg-reset">用默认图</button>
                        </div>
                        <label class="bg-opacity">浓淡
                            <input type="range" id="bg-opacity" min="30" max="100" step="5" value="100">
                            <span id="bg-opacity-val">100%</span>
                        </label>
                        <p class="bg-hint">PNG / JPEG / GIF，至少 320×240，单张最大 24 MB；图册最多 24 张。</p>
                        <input type="file" id="bg-file" accept="image/png,image/jpeg,image/gif" hidden>
                    </div>
                </div>
            </div>
        `;
        document.querySelectorAll<HTMLButtonElement>(".theme-card").forEach((btn) => {
            btn.addEventListener("click", () => {
                const theme = btn.dataset.theme || "light";
                localStorage.setItem("bab.theme", theme);
                applyTheme(theme);
                document.querySelectorAll(".theme-card").forEach((el) => el.classList.toggle("active", el === btn));
                toast(`主题：${btn.querySelector("b")?.textContent || theme}`);
            });
        });
        const fileInput = document.getElementById("bg-file") as HTMLInputElement | null;
        const opacityInput = document.getElementById("bg-opacity") as HTMLInputElement;
        const opacityVal = document.getElementById("bg-opacity-val");
        const gallery = document.getElementById("bg-gallery")!;
        const fontSelect = document.getElementById("ui-font") as HTMLSelectElement;
        const sizeSelect = document.getElementById("ui-font-size") as HTMLSelectElement;
        const paintGallery = (items: GalleryItem[], hasImage: boolean) => {
            const tiles = items.map((it) => `
                <div class="gallery-tile${it.active ? " active" : ""}" data-name="${esc(it.name)}" title="${esc(it.name)}">
                    <img src="${base || ""}/background?img=${encodeURIComponent(it.name)}&v=${encodeURIComponent(it.updatedAt)}" alt=""/>
                    <button class="gallery-del" data-del="${esc(it.name)}" title="删除">×</button>
                </div>`).join("");
            gallery.innerHTML = `
                <button class="gallery-tile gallery-default${hasImage ? "" : " active"}" id="bg-default" title="自带默认图">
                    <span>默认图</span>
                </button>
                ${tiles || `<div class="empty-state">还没有导入的图；点「导入图片」加一张。</div>`}`;
            // 内核刚起来那一瞬缩略图可能 404：给它一次重试，再失败就明说。
            gallery.querySelectorAll<HTMLImageElement>(".gallery-tile img").forEach((img) => {
                img.addEventListener("error", () => {
                    const tile = img.closest<HTMLElement>(".gallery-tile");
                    if (!tile) return;
                    if (tile.dataset.retried === "1") {
                        tile.classList.add("failed");
                        img.remove();
                        return;
                    }
                    tile.dataset.retried = "1";
                    const src = img.getAttribute("src") || "";
                    window.setTimeout(() => { img.src = src + "&r=1"; }, 500);
                });
            });
        };
        const loadGallery = async () => {
            let items: GalleryItem[] = [];
            let hasImage = false;
            try {
                items = await AppService.AppearanceGallery() as unknown as GalleryItem[];
                const app = await AppService.Appearance() as unknown as AppearanceView;
                hasImage = !!app.hasImage;
                fontSelect.value = app.font || "";
                sizeSelect.value = String(app.fontSize || 100);
                const value = Math.round(Number(app.opacity || 1) * 100);
                opacityInput.value = String(value);
                if (opacityVal) opacityVal.textContent = `${value}%`;
            } catch { /* 保持默认 */ }
            paintGallery(items, hasImage);
        };
        const switchTo = async (name: string) => {
            try {
                if (name) await AppService.UseBackground(name);
                else await AppService.ResetBackground();
                await applyBackdrop();
                await loadGallery();
                toast(name ? "背景已切换" : "已用默认背景");
            } catch (err) {
                toast(String(err));
            }
        };
        gallery.addEventListener("click", async (ev) => {
            const target = ev.target as HTMLElement;
            const del = target.closest<HTMLElement>("[data-del]");
            if (del) {
                ev.stopPropagation();
                const name = del.dataset.del || "";
                if (!window.confirm("从图册里删掉这张图？")) return;
                try {
                    await AppService.DeleteBackground(name);
                    await applyBackdrop();
                    await loadGallery();
                    toast("已删除");
                } catch (err) {
                    toast(String(err));
                }
                return;
            }
            const tile = target.closest<HTMLElement>(".gallery-tile");
            if (!tile) return;
            if (tile.id === "bg-default") await switchTo("");
            else if (tile.dataset.name) await switchTo(tile.dataset.name);
        });
        document.getElementById("bg-pick")?.addEventListener("click", () => fileInput?.click());
        document.getElementById("bg-reset")?.addEventListener("click", () => void switchTo(""));
        fontSelect.addEventListener("change", async () => {
            applyFont(fontSelect.value, Number(sizeSelect.value));
            try {
                await AppService.SaveTypography(fontSelect.value, Number(sizeSelect.value));
                toast("字体已保存");
            } catch (err) {
                toast(String(err));
            }
        });
        sizeSelect.addEventListener("change", async () => {
            applyFont(fontSelect.value, Number(sizeSelect.value));
            try {
                await AppService.SaveTypography(fontSelect.value, Number(sizeSelect.value));
                toast(`字号 ${sizeSelect.value}%`);
            } catch (err) {
                toast(String(err));
            }
        });
        opacityInput.addEventListener("input", () => {
            const value = Number(opacityInput.value);
            if (opacityVal) opacityVal.textContent = `${value}%`;
            document.documentElement.style.setProperty("--bg-opacity", String(value / 100));
        });
        opacityInput.addEventListener("change", () => {
            void AppService.SetBackgroundOpacity(Number(opacityInput.value) / 100).catch((err) => toast(String(err)));
        });
        fileInput?.addEventListener("change", () => {
            const file = fileInput.files && fileInput.files[0];
            if (!file) return;
            if (file.size > 24 * 1024 * 1024) {
                toast("图片太大，上限 24 MB");
                fileInput.value = "";
                return;
            }
            const reader = new FileReader();
            reader.onload = async () => {
                try {
                    const opacity = Number(opacityInput.value || 100) / 100;
                    await AppService.SaveBackground(String(reader.result || ""), opacity);
                    await applyBackdrop();
                    await loadGallery();
                    toast("已加入图册并切换");
                } catch (err) {
                    toast(String(err));
                }
                fileInput.value = "";
            };
            reader.readAsDataURL(file);
        });
        void loadGallery();
    };

    const renderLogs = async () => {
        body.innerHTML = `
            <div class="card">
                <div class="mod-head">
                    <div>
                        <h2 class="card-title">控制面板日志</h2>
                    </div>
                    <button class="btn ghost" id="log-refresh">刷新</button>
                </div>
                <pre class="log-view" id="log-view">读取中…</pre>
            </div>
            <div class="card">
                <div class="mod-head">
                    <div>
                        <h2 class="card-title">信息统筹（日志）</h2>
                    </div>
                    <div class="panel-head-actions">
                        <input class="hub-search" id="hub-search" placeholder="搜索事件…"/>
                        <button class="btn ghost" id="hub-refresh">刷新</button>
                    </div>
                </div>
                <div class="hub-log" id="hub-log"><p class="muted">读取中…</p></div>
                <p class="muted hub-log-note">最近 3 天，最多 1000 条；悬停一行看原始字段。</p>
            </div>
            <div class="card">
                <div class="mod-head">
                    <div>
                        <h2 class="card-title">功能与桥（壳）</h2>
                        <p class="muted">临时保留，后期删除。</p>
                    </div>
                    <button class="btn ghost" id="bridge-refresh">刷新</button>
                </div>
                <div class="bridge-view" id="bridge-view">读取中…</div>
            </div>
        `;
        const pre = document.getElementById("log-view")!;
        const load = async () => {
            try {
                const lines = await AppService.ReadLog(300) as unknown as string[];
                pre.textContent = lines.length ? lines.join("\n") : "还没有日志。";
            } catch (err) {
                pre.textContent = String(err);
            }
        };
        document.getElementById("log-refresh")!.addEventListener("click", () => void load());
        await load();

        type HubRow = {
            seq: number; at: string; project: string; function: string; actor: string; role?: string; text: string; summary?: string;
            intent: string; references?: string[]; memory: string; visibility: string; importance: number; knowledge: string;
        };
        const hubLog = document.getElementById("hub-log")!;
        const hubSearch = document.getElementById("hub-search") as HTMLInputElement;
        let hubRows: HubRow[] = [];
        const intentLabel = (i: string) => i === "reply" ? "回复" : i === "hint" ? "提示" : i === "call" ? "调用" : i || "回复";
        const memoryLabel = (m: string) => m === "write" ? "写记忆" : m === "digest" ? "只归档" : "内部";
        // 日志只写规范行：[时间][项目][功能][对象]：事件；其余字段只进悬停。
        const hubLine = (r: HubRow): string => {
            const at = (r.at || "").trim();
            const clock = at.length >= 16 ? at.slice(11, 16) : at;
            // 旧数据里还有「小脑」「调试」两个功能名：显示上一律并入「大脑」。
            const fn = r.function === "小脑" || r.function === "调试" ? "大脑" : r.function;
            let text = r.text;
            if (r.function === "调试") text = text.replace(/^小脑判断：/, "");
            // 旧数据里「大脑」的念头外面包着一层全角括号；新数据不再包，这里只剥历史行。
            if (fn === "大脑" && text.length > 2 && text.startsWith("（") && text.endsWith("）")) {
                text = text.slice(1, -1);
            }
            // 档位是给人看的，和内心话同属一条事件；智能体只读括号里那句。
            const summary = (r.summary || "").trim();
            if (summary) {
                const inner = text.replace(/^（/, "").replace(/）$/, "");
                text = `小脑：${summary}` + (inner ? `（${inner}）` : "");
            }
            const head = `[${clock}][${r.project}][${fn}][${r.actor}]`;
            const meta = JSON.stringify({
                seq: r.seq, at: r.at, role: r.role || "", intent: r.intent, memory: r.memory,
                knowledge: r.knowledge, importance: r.importance, summary: r.summary || "",
                visibility: r.visibility, references: r.references || [],
            });
            // 调试行是仪器读数：照旧显示，但压暗，和「想法」区分开。
            const cls = r.visibility === "debug" ? "hub-line hub-debug" : "hub-line";
            return `<div class="${cls}" title="${esc(meta)}">${esc(head)}：${esc(text)}</div>`;
        };
        const paintHub = () => {
            const q = hubSearch.value.trim().toLowerCase();
            const shown = hubRows.filter((r) => !q
                || (`${r.at} ${r.project} ${r.function} ${r.actor} ${r.text}`).toLowerCase().includes(q));
            const atBottom = hubLog.scrollHeight - hubLog.scrollTop - hubLog.clientHeight < 24;
            const keepTop = hubLog.scrollTop;
            if (!shown.length) {
                hubLog.innerHTML = `<p class="muted">还没有事件。</p>`;
                return;
            }
            hubLog.innerHTML = shown.map(hubLine).join("");
            // 跟日志一样：停在底部就跟着新行走，翻上去看旧的就别把人拽回来。
            hubLog.scrollTop = atBottom ? hubLog.scrollHeight : keepTop;
        };
        const loadHub = async () => {
            try {
                hubRows = await AppService.HubLog(1000, 3) as unknown as HubRow[];
                paintHub();
            } catch (err) {
                hubLog.innerHTML = `<p class="muted">${esc(errText(err))}</p>`;
            }
        };
        hubSearch.addEventListener("input", paintHub);
        document.getElementById("hub-refresh")!.addEventListener("click", () => void loadHub());
        await loadHub();
        // 日志是「正在发生」的东西，停在这一页时每 2 秒自动看一次。
        hubPollTimer = window.setInterval(() => void loadHub(), 2000);

        type FunctionRow = {
            project: string; id: string; displayName: string;
            capabilities: string[]; defaultIntent: string; memory: string;
        };
        type BridgeCatalog = {
            builtin: FunctionRow[];
            modules: { moduleId: string; projectId: string; displayName: string; version?: string; functions?: FunctionRow[] }[];
            issues: { module: string; field: string; message: string }[];
            note: string;
        };
        const bridgeView = document.getElementById("bridge-view")!;
        const capLabel = (caps: string[]) => caps.map((c) => c === "callable" ? "可调用" : c === "replyable" ? "可回复" : c === "hint_only" ? "只提示" : c).join(" / ");
        const paintBridge = (catalog: BridgeCatalog) => {
            const fnRows = (rows: FunctionRow[]) => rows.map((f) => `
                <div class="bridge-row">
                    <span class="bridge-name">${esc(f.displayName || f.id)}</span>
                    <span class="bridge-caps">${esc(capLabel(f.capabilities || []))}</span>
                    <span class="hub-intent ${esc(f.defaultIntent)}">${intentLabel(f.defaultIntent)}</span>
                    <span class="hub-badge ${esc(f.memory)}">${memoryLabel(f.memory)}</span>
                </div>
            `).join("");
            const modules = (catalog.modules || []).length
                ? catalog.modules.map((m) => `
                    <div class="bridge-module">
                        <div class="bridge-module-head"><b>${esc(m.displayName || m.moduleId)}</b><span class="bridge-caps">${esc(m.projectId)}${m.version ? ` · v${esc(m.version)}` : ""}</span></div>
                        ${m.functions && m.functions.length ? fnRows(m.functions) : `<div class="empty-state">这个模块还没声明功能。</div>`}
                    </div>
                `).join("")
                : `<div class="empty-state">还没有模块声明 bridge 块。模组桥本身排在后面，这里先留壳。</div>`;
            const issues = (catalog.issues || []).length
                ? `<div class="bridge-issues">${catalog.issues.map((i) => `<div class="bridge-issue">${esc(i.module)} · ${esc(i.field)}：${esc(i.message)}</div>`).join("")}</div>`
                : "";
            bridgeView.innerHTML = `
                <h3 class="bridge-sub">启动器自己的功能</h3>
                ${fnRows(catalog.builtin || [])}
                <h3 class="bridge-sub">模组声明（${(catalog.modules || []).length}）</h3>
                ${modules}
                ${issues}
            `;
        };
        const loadBridge = async () => {
            try {
                const catalog = await AppService.BridgeCatalog() as unknown as BridgeCatalog;
                paintBridge(catalog);
            } catch (err) {
                bridgeView.innerHTML = `<div class="empty-state">${esc(String(err))}</div>`;
            }
        };
        document.getElementById("bridge-refresh")!.addEventListener("click", () => void loadBridge());
        await loadBridge();
    };

    const fmtBytes = (n: number) => {
        if (!n) return "0 B";
        if (n < 1024) return `${n} B`;
        if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
        return `${(n / 1024 / 1024).toFixed(1)} MB`;
    };
    const settle = async (p: Promise<unknown>): Promise<any> => {
        try {
            return await p;
        } catch {
            return null;
        }
    };

    // The details sheet is the "看现在" surface: it reads state and never
    // writes it. Nothing shown here is ever fed back into a prompt.
    type EmotionDebugView = {
        style?: string;
        updatedAt?: string;
        samples?: Array<{ at: number; values: Record<string, number>; reason: number }>;
        params?: {
            halfLife?: Record<string, number>;
            bands?: number[];
            promptEnter?: number;
            promptExit?: number;
            promptHold?: number;
            promptEveryMinutes?: number;
            reasonHigh?: number;
            reasonLow?: number;
            ruleCount?: number;
            stimuliCount?: number;
        };
    };

    const drawEmotionChart = (cv: HTMLCanvasElement, samples: Array<{ values: Record<string, number> }>): void => {
        const ctx = cv.getContext("2d");
        if (!ctx) return;
        const W = cv.width;
        const H = cv.height;
        const pad = 8;
        ctx.clearRect(0, 0, W, H);
        const lo = 4000;
        const hi = 10000;
        const y = (v: number): number => H - pad - ((v - lo) / (hi - lo)) * (H - pad * 2);
        ctx.font = "10px sans-serif";
        ctx.strokeStyle = "rgba(120,140,170,.45)";
        ctx.fillStyle = "rgba(90,110,140,.85)";
        ctx.setLineDash([3, 3]);
        ([
            [7000, "7000 我有点"],
            [7500, "7500 我非常"],
            [8500, "8500 我极度"],
        ] as Array<[number, string]>).forEach(([v, label]) => {
            const yy = y(v);
            ctx.beginPath();
            ctx.moveTo(0, yy);
            ctx.lineTo(W, yy);
            ctx.stroke();
            ctx.fillText(label, 4, yy - 2);
        });
        ctx.setLineDash([]);
        if (samples.length < 2) {
            ctx.fillStyle = "rgba(90,110,140,.9)";
            ctx.fillText("历史还不够（每 60 秒一个点）", 8, H / 2);
            return;
        }
        const colors: Record<string, string> = { anger: "#d9534f", joy: "#2e9e5b", sadness: "#4a7bd0", love: "#b0559e" };
        const x = (i: number): number => (i / (samples.length - 1)) * W;
        Object.entries(colors).forEach(([key, color]) => {
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            samples.forEach((s, i) => {
                const v = Number(s.values?.[key] ?? 5000);
                const px = x(i);
                const py = y(v);
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            });
            ctx.stroke();
        });
    };

    const loadEmotionDebug = async (): Promise<void> => {
        const host = document.getElementById("debug-body");
        if (!host) return;
        let d: EmotionDebugView | null = null;
        try {
            d = (await settle(AppService.EmotionDebug())) as unknown as EmotionDebugView | null;
        } catch {
            d = null;
        }
        if (!host.isConnected) return;
        if (!d || !d.params) {
            host.innerHTML = `<p class="detail-sub">读不到调试数据（内核可能没起）。</p>`;
            return;
        }
        const p = d.params;
        const samples = d.samples || [];
        const halfText = Object.entries(p.halfLife || {})
            .map(([k, v]) => `${EMOTION_LABELS[k] || k} ${v}m`)
            .join(" · ");
        host.innerHTML = `
            <p class="mem-line">
                <span>分段 7000 我有点 / 7500 我非常 / 8500 我极度</span>
                <span>理智 ${p.reasonHigh ?? "—"} / ${p.reasonLow ?? "—"}</span>
                <span>规则 ${p.ruleCount ?? 0} 条 · 刺激 ${p.stimuliCount ?? 0} 种</span>
                <span>${samples.length} 个点</span>
            </p>
            <p class="detail-sub">半衰期：${esc(halfText || "—")}</p>
            <canvas id="emo-chart" class="emo-chart" width="900" height="170"></canvas>
            <p class="detail-sub">红=愤怒 · 绿=开心 · 蓝=难过 · 紫=爱意；虚线是 7000 / 7500 / 8500，横轴每个点一分钟。</p>
        `;
        const cv = document.getElementById("emo-chart") as HTMLCanvasElement | null;
        if (cv) drawEmotionChart(cv, samples);
    };

    const showSettingsDetail = async () => {
        // 旧版的做法：详情就在设置页原位展开，不再开第二个窗口或遮罩。
        pageActions.innerHTML = `<button class="btn ghost" id="detail-back">返回设置</button>`;
        document.getElementById("detail-back")!.addEventListener("click", () => {
            renderSettings();
        });
        body.innerHTML = `<div class="detail-inline"><p class="detail-sub">读取中…</p></div>`;

        const [emo, mem, cfg, dr] = await Promise.all([
            settle(AppService.EmotionState()),
            settle(AppService.MemoryStats()),
            settle(AppService.GetLLMConfig()),
            settle(AppService.DrivesState()),
        ]);
        const driveValues = (dr?.values as Array<Record<string, any>>) || [];
        const currentID = String(dr?.currentId || "");
        const currentText = String(dr?.currentText || "").trim();
        const driveRows = driveValues
            .map((item) => {
                const value = Math.round(Math.max(0, Math.min(100, Number(item.value ?? 0))));
                const urgency = Number(item.urgency ?? 0);
                const cooled = Boolean(item.cooled);
                const hot = String(item.id) === currentID && urgency > 0 ? " hot" : cooled ? " cooled" : "";
                return `<div class="drive-row${hot}"><span class="drive-name">${esc(String(item.name || item.id))}</span><span class="drive-bar"><i style="width:${value}%"></i></span><b class="drive-val">${value}</b></div>`;
            })
            .join("");
        const names = (emo?.names as Record<string, string>) || {};
        const values = (emo?.values as Record<string, number>) || {};
        const levels = (emo?.levels as Record<string, number>) || {};
        // 对外只给旧版的刻度：5000 以下映射到 -10…0，以上映射到 0…100，取整。
        const showEmotion = (raw: number): number => {
            const out = raw >= 5000 ? (raw - 5000) / 50 : (raw - 5000) / 500;
            return Math.round(out);
        };
        const fmtVal = (v: number): string => String(Math.round(v));
        const pct = (v: number, min: number, max: number): number =>
            Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100));
        const basicKeys = ["joy", "sadness", "anger", "fear", "disgust", "surprise"];
        const compoundKeys = ["love", "pride", "anxiety", "shame", "envy", "confusion"];
        const meter = (key: string, label: string): string => {
            const v = showEmotion(Number(values[key] ?? 0));
            const band = Math.max(0, Math.min(4, Number(levels[key] ?? 0)));
            const dim = v < 0 ? " dim" : "";
            return `<div class="meter-row"><span class="meter-name">${esc(label)}</span><span class="meter b${band}${dim}"><i style="width:${pct(v, -10, 100).toFixed(1)}%"></i></span><b class="meter-val">${fmtVal(v)}</b></div>`;
        };

        const stats = (mem?.stats as Record<string, any>) || {};
        const digest = typeof mem?.digest === "string" ? (mem.digest as string).trim() : "";
        const reason = Math.round(Number(emo?.reason ?? 0));
        const style = String(emo?.style || "");
        const started = Boolean(emo?.started);
        const keyState = cfg?.hasKey ? (cfg?.keyHint ? `已保存（${esc(String(cfg.keyHint))}）` : "已保存") : "未填写";
        const kernelPort = runtime?.kernelPort ? Number(runtime.kernelPort) : 0;
        const online = Boolean(kernelPort) && String(runtime?.kernelState || "") !== "离线";
        const model = String(cfg?.model || runtime?.kernelModel || "未设置");

        const top = [...basicKeys, ...compoundKeys]
            .map((key) => ({ key, v: showEmotion(Number(values[key] ?? 0)) }))
            .filter((item) => item.v >= 20)
            .sort((a, b) => b.v - a.v);
        const head = style ? `性格「${esc(style)}」` : "";
        let emoNow = "";
        if (!started) {
            emoNow = "还没开始——人格配好、说第一句话之后，这几栏才开始动。";
        } else if (top.length) {
            const list = top.slice(0, 3).map((item) => `${esc(names[item.key] || item.key)}（${fmtVal(item.v)}）`).join("、");
            emoNow = (head ? head + "　·　" : "") + "现在最明显：" + list;
        } else {
            emoNow = (head ? head + "　·　" : "") + "现在没什么特别强的情绪。";
        }

        const gateClass = online ? "on" : "off";
        const reasonWidth = pct(reason, -100, 100).toFixed(1);

        const sheet = body.querySelector(".detail-inline") as HTMLElement;
        sheet.innerHTML = `
            <div class="detail-sheet-head">
                <div>
                    <h2>${esc(name)} · 现在</h2>
                </div>
            </div>
            <div class="detail-stack">
                <section class="detail-band kernel-band">
                    <span class="band-label">内核</span>
                    <b class="band-strong">${kernelPort ? `端口 ${kernelPort}` : "未启动"}</b>
                    <span class="band-dot ${gateClass}"></span>
                    <span class="band-value">${esc(String(runtime?.kernelState || "—"))}</span>
                    <span class="band-sep"></span>
                    <span class="band-value">${esc(model)}</span>
                    <span class="band-sep"></span>
                    <span class="band-value">Key ${keyState}</span>
                </section>

                <div class="detail-pair">
                    <section class="detail-band emo-band">
                        <div class="band-head">
                            <h3>情绪</h3>
                            <span class="band-note">${emoNow}</span>
                        </div>
                        <div class="emo-cols">
                            <div class="emo-col">
                                <h4>基础</h4>
                                ${basicKeys.map((key) => meter(key, names[key] || key)).join("")}
                            </div>
                            <div class="emo-col">
                                <h4>复合</h4>
                                ${compoundKeys.map((key) => meter(key, names[key] || key)).join("")}
                            </div>
                        </div>
                        <div class="meter-row calm">
                            <span class="meter-name">理智</span>
                            <span class="meter reason"><i style="width:${reasonWidth}%"></i></span>
                            <b class="meter-val">${reason}</b>
                        </div>
                    </section>

                    <section class="detail-band thought-band">
                        <div class="band-head"><h3>念头</h3></div>
                        ${driveRows || `<p class="detail-sub">还没开始——说第一句话之后，这几栏才开始动。</p>`}
                        <p class="detail-sub drive-thought">${currentText ? esc(currentText) : "现在没什么特别想干的。"}</p>
                    </section>
                </div>

                <section class="detail-band self-band">
                    <div class="band-head"><h3>自我档案</h3></div>
                    <p class="self-text">${digest ? esc(digest.slice(0, 600)) : "还没有摘要。"}</p>
                </section>

                <section class="detail-band mem-band">
                    <div class="band-head"><h3>记忆</h3></div>
                    <p class="mem-line">
                        <b>${Number(stats.files || 0)} 天</b>
                        <span>${Number(stats.lines || 0)} 行</span>
                        <span>${fmtBytes(Number(stats.bytes || 0))}</span>
                        <span>${esc(String(stats.oldestDay || "—"))} → ${esc(String(stats.newestDay || "—"))}</span>
                    </p>
                    <p class="detail-sub">${digest ? "摘要由小脑整理，原文只追加、不覆盖。" : "记忆满 450 KB 后小脑会整理一次。"}</p>
                </section>

                <section class="detail-band debug-band">
                    <div class="band-head">
                        <h3>情绪调试（开发）</h3>
                        <button class="mini-btn" id="debug-refresh">刷新</button>
                    </div>
                    <div id="debug-body"><p class="detail-sub">读取中…</p></div>
                </section>
            </div>
        `;
        document.getElementById("debug-refresh")?.addEventListener("click", () => {
            void loadEmotionDebug();
        });
        void loadEmotionDebug();
    };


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
        if (proactiveTimer) {
            window.clearInterval(proactiveTimer);
            proactiveTimer = undefined;
        }
        if (hubPollTimer) {
            window.clearInterval(hubPollTimer);
            hubPollTimer = undefined;
        }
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
    const savedTheme = localStorage.getItem("bab.theme");
    applyTheme(savedTheme || "light");
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
        if ((localStorage.getItem("bab.theme") || "light") === "system") applyTheme("system");
    });
    // 拖窗口改大小时先关掉所有过渡/动画，松手 180ms 后再恢复，
    // 否则每帧都在跑动画和整窗重绘，缩放过程会很卡。
    let resizeTimer = 0;
    window.addEventListener("resize", () => {
        document.body.classList.add("is-resizing");
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => document.body.classList.remove("is-resizing"), 180);
    });
    const reopen = sessionStorage.getItem("bab.reopenLive2d") === "1";
    if (reopen) sessionStorage.removeItem("bab.reopenLive2d");
    renderPage(reopen ? "live2d" : initialPage);
}

void boot();




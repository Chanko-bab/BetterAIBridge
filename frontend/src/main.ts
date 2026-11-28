import {AppService} from "../bindings/betteraibridge";
import {Window as WailsWindow} from "@wailsio/runtime";

type AgentView = {
    slug: string;
    name: string;
    avatar?: string;
    avatarData?: string;
    personality?: string;
    relation?: string;
    age?: string;
    height?: string;
    weight?: string;
    isNew: boolean;
    lastUsed?: string;
    running: boolean;
    dataRoot?: string;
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

type AboutInfo = {
    version: string;
    dataRoot: string;
    installDir: string;
    installed: boolean;
    running?: string[];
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
const mode: "selector" | "agent" | "create" | "detail" | "nanny" =
    rawMode === "agent" ? "agent"
        : rawMode === "create" ? "create"
            : rawMode === "detail" ? "detail"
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

function toast(message: string) {
    let el = document.querySelector<HTMLDivElement>(".toast");
    if (!el) {
        el = document.createElement("div");
        el.className = "toast";
        document.body.appendChild(el);
    }
    el.textContent = message;
    el.classList.add("show");
    window.setTimeout(() => el?.classList.remove("show"), 2600);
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

function relativeTime(iso?: string): string {
    if (!iso) return "还没打开过";
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return "还没打开过";
    const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
    if (mins < 1) return "刚刚用过";
    if (mins < 60) return `${mins} 分钟前用过`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} 小时前用过`;
    return `${Math.floor(hours / 24)} 天前用过`;
}

async function boot() {
    if (mode === "agent") {
        await renderAgent();
    } else if (mode === "create") {
        renderCreate();
    } else if (mode === "detail") {
        await renderDetail();
    } else if (mode === "nanny") {
        await renderNanny();
    } else {
        renderSelector();
    }
}

function renderSelector() {
    app.innerHTML = `
        <div class="selector-shell">
            ${titlebarMarkup(
                "",
                "",
                `<a class="winlink" href="https://github.com/Chanko-bab/BetterAIBridge" target="_blank" rel="noreferrer">GitHub</a>
                 <button class="winlink" id="about-top">关于</button>`,
            )}

            <main class="selector-main">
                <div class="selector-heading">选择或创建智能体</div>
                <div class="agent-row" id="agent-grid"></div>
            </main>

            <footer class="selector-footer">
                <div class="selector-version">0.7.0</div>
                <div class="selector-foot-actions">
                    <button class="text-btn" id="import-btn">导入存档</button>
                    <button class="text-btn danger-link" id="about-btn">卸载整个 BAB</button>
                </div>
            </footer>
        </div>
    `;

    bindWindowButtons();
    const grid = document.getElementById("agent-grid")!;
    const about = document.getElementById("about-btn")!;
    about.addEventListener("click", () => { void openAbout(); });
    document.getElementById("about-top")?.addEventListener("click", () => { void openAbout(); });
    const importBtn = document.getElementById("import-btn")!;
    importBtn.addEventListener("click", async () => {
        try {
            await AppService.ImportArchiveDialog();
            await refresh();
            toast("存档已导入，头像墙末尾会出现 NEW");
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
            if (!agents.length) {
                const empty = document.createElement("div");
                empty.className = "empty-state";
                empty.textContent = "还没有智能体。点下面的「+」创建第一个。";
                grid.appendChild(empty);
            }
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
                    <div class="agent-meta">${esc(relativeTime(a.lastUsed))}</div>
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

async function openAbout() {
    let info: AboutInfo | null = null;
    try {
        info = await AppService.About() as unknown as AboutInfo;
    } catch (err) {
        toast(String(err));
        return;
    }
    if (!info) return;
    const back = document.createElement("div");
    back.className = "about-backdrop";
    back.innerHTML = `
        <div class="about-card">
            <div class="create-kicker">ABOUT</div>
            <h1 class="create-title">BetterAIBridge</h1>
            <p class="muted">版本 ${esc(info.version)} · ${info.installed ? "安装版" : "解压版"}</p>
            <div class="about-rows">
                <div><span>数据目录</span><b class="path-cell">${esc(info.dataRoot)}</b></div>
                <div><span>程序目录</span><b class="path-cell">${esc(info.installDir)}</b></div>
                <div><span>当前运行</span><b>${info.running && info.running.length ? esc(info.running.join("、")) : "没有"}</b></div>
            </div>
            <div class="create-actions">
                <button class="btn ghost" id="about-update">检查更新</button>
                <button class="btn ghost" id="about-install" style="display:none">下载并安装</button>
                <button class="btn ghost" id="about-data">打开数据目录</button>
                <button class="btn ghost danger-text" id="about-uninstall">卸载</button>
                <button class="btn primary" id="about-close">关闭</button>
            </div>
            <p class="create-note" id="about-update-note">卸载会先检查正在运行的智能体；数据是否删除由卸载器询问。</p>
        </div>
    `;
    document.body.appendChild(back);
    const close = () => back.remove();
    back.addEventListener("click", (ev) => { if (ev.target === back) close(); });
    back.querySelector("#about-close")!.addEventListener("click", close);
    const updateNote = back.querySelector("#about-update-note") as HTMLElement;
    const installBtn = back.querySelector("#about-install") as HTMLButtonElement;
    let updateReady = false;
    back.querySelector("#about-update")!.addEventListener("click", async () => {
        updateNote.textContent = "正在检查…";
        installBtn.style.display = "none";
        updateReady = false;
        try {
            const info = await AppService.CheckUpdate() as unknown as {
                current: string; latest: string; available: boolean; url?: string;
            };
            if (info.available) {
                updateReady = true;
                installBtn.style.display = "";
                updateNote.textContent = `发现新版本 ${info.latest}（当前 ${info.current}）${info.url ? " · " + info.url : ""}`;
            } else {
                updateNote.textContent = `已是最新版本 ${info.current}`;
            }
        } catch (err) {
            updateNote.textContent = String(err);
        }
    });
    installBtn.addEventListener("click", async () => {
        if (!updateReady) return;
        installBtn.disabled = true;
        updateNote.textContent = "正在下载并校验安装包…";
        try {
            await AppService.InstallUpdate();
            updateNote.textContent = "安装器已启动，程序即将退出。";
        } catch (err) {
            installBtn.disabled = false;
            updateNote.textContent = String(err);
        }
    });
    back.querySelector("#about-data")!.addEventListener("click", async () => {
        try { await AppService.OpenRootDir(); } catch (err) { toast(String(err)); }
    });
    back.querySelector("#about-uninstall")!.addEventListener("click", async () => {
        if (!window.confirm("确定要卸载 BetterAIBridge 吗？正在运行的智能体会阻止卸载。")) return;
        try {
            await AppService.Uninstall();
            close();
        } catch (err) {
            toast(String(err));
        }
    });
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
        try {
            const path = await AppService.ExportAgent(a.slug);
            toast(`已存档到 ${path}`);
        } catch (err) {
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

function renderCreate() {
    const draft = {
        apiKey: "", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat",
        userNickname: "", name: "", gender: "女", selfName: "我", relation: "陌生",
        userTitle: "", age: "", height: "", weight: "", likes: "", supplement: "",
        personality: "",
        style: "温柔共情", customStyle: "", voice: "zh-CN-XiaoxiaoNeural",
    };
    let step = 0;
    let persona = "";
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
    const err = () => error ? `<p class="wizard-error">${esc(error)}</p>` : "";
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
                    <label class="field-label wide">自称（可多个，用 / 分开）<input id="w-self" class="field-input"
                        value="${esc(draft.selfName)}" placeholder="我 / 本人 / 本小姐"/></label>
                </div>
                ${err()}
                <div class="wizard-actions"><button class="btn" id="w-back">上一步</button>
                    <button class="btn primary" id="w-next">下一步</button></div>`;
        } else if (step === 2) {
            body = `
                ${head("再补一点详细资料", "这部分可跳过，之后在设置里也能改。")}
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
            const presets = ["陌生", "主人", "朋友", "家人", "恋人", "搭档", "老师"];
            const current = presets.includes(draft.relation) ? draft.relation : (draft.relation ? "自定义" : "陌生");
            const customRelation = current === "自定义" ? draft.relation : "";
            body = `
                ${head("TA 该怎么称呼您？", "关系只是预设；就算填了，第一次见面 TA 也要重新认识您。")}
                <div class="wizard-fields two">
                    <label class="field-label">TA 把您当作<select id="w-relation" class="field-input">
                        ${presets.map((v) => `<option ${v === current ? "selected" : ""}>${v}</option>`).join("")}
                        <option ${current === "自定义" ? "selected" : ""}>自定义</option>
                    </select></label>
                    <label class="field-label">TA 叫您（可不填）<input id="w-title" class="field-input"
                        value="${esc(draft.userTitle)}" placeholder="您 / 名字，可写多个"/></label>
                </div>
                <label class="field-label wide" id="w-relation-custom-wrap" style="${current === "自定义" ? "" : "display:none"}">
                    自定义关系<input id="w-relation-custom" class="field-input" value="${esc(customRelation)}"
                        placeholder="例如：同班同学、邻居、网友"/></label>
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
                <div class="wizard-actions"><button class="btn ghost" id="w-generate" ${busy ? "disabled" : ""}>${busy ? "保姆在写…" : "让保姆整理"}</button>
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
                    ${progress()}
                    <div class="wizard-card">${body}</div>
                </div>
            </div>`;
        bindWindowButtons();
        bindStep();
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

    const testKey = async (advance: boolean) => {
        collectKey();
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
            busy = false; error = String(e); paint();
        }
    };

    const next = async () => {
        error = "";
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
            busy = false; error = String(e); paint();
        }
    };

    const generate = async () => {
        collectStyle();
        if (draft.style === "自定义" && draft.customStyle.replace(/\s/g, "").length < 30) {
            error = "自定义性格至少写 30 字：脾气、说话方式、遇事反应。"; paint(); return;
        }
        busy = true; error = ""; paint();
        try {
            persona = String(await AppService.CompilePersona(draft));
            busy = false; paint();
        } catch (e) {
            busy = false; error = String(e); paint();
        }
    };

    const create = async () => {
        collectStyle();
        if (!draft.style) { error = "先选一个性格底子。"; paint(); return; }
        if (draft.style === "自定义" && draft.customStyle.replace(/\s/g, "").length < 30) {
            error = "自定义性格至少写 30 字：脾气、说话方式、遇事反应。"; paint(); return;
        }
        const el = document.getElementById("w-persona") as HTMLTextAreaElement | null;
        if (el) persona = el.value.trim();
        if (!persona) { toast("人物还没生成，先让保姆整理。"); return; }
        busy = true; error = ""; paint();
        try {
            const created = await AppService.CreateAgentFromDraft(draft, persona) as unknown as AgentView;
            if (avatarData) await AppService.SetAvatar(created.slug, avatarData);
            await close();
        } catch (e) {
            busy = false; error = String(e); paint();
        }
    };

    function bindStep() {
        document.getElementById("w-cancel")?.addEventListener("click", () => void close());
        document.getElementById("w-back")?.addEventListener("click", back);
        document.getElementById("w-next")?.addEventListener("click", () => void next());
        document.getElementById("w-test")?.addEventListener("click", () => void testKey(false));
        document.getElementById("w-skip")?.addEventListener("click", () => { collectDetails(); step = 3; paint(); });
        document.getElementById("w-think")?.addEventListener("click", () => void think());
        document.getElementById("w-generate")?.addEventListener("click", () => void generate());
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
        const personaBox = document.getElementById("w-persona") as HTMLTextAreaElement | null;
        personaBox?.addEventListener("input", (e) => { persona = (e.target as HTMLTextAreaElement).value; });
        const avatar = document.getElementById("w-avatar") as HTMLInputElement | null;
        avatar?.addEventListener("change", () => {
            const file = avatar.files?.[0];
            if (!file) return;
            if (file.size > 3 * 1024 * 1024) { toast("头像不能超过 3 MB"); avatar.value = ""; return; }
            const reader = new FileReader();
            reader.onload = () => { avatarData = String(reader.result || ""); paint(); };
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
                    ${agent.age ? `<div class="detail-row"><span>年龄</span><b>${esc(agent.age)}</b></div>` : ""}
                    ${agent.height ? `<div class="detail-row"><span>身高</span><b>${esc(agent.height)}</b></div>` : ""}
                    ${agent.weight ? `<div class="detail-row"><span>体重</span><b>${esc(agent.weight)}</b></div>` : ""}
                    <div class="detail-row"><span>最近使用</span><b>${esc(relativeTime(agent.lastUsed))}</b></div>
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

async function renderNanny() {
    type Check = { id: string; level: string; title: string; detail: string };
    type Report = { at: string; summary: string; checks: Check[] };
    const levelLabel: Record<string, string> = { ok: "正常", warn: "留意", bad: "要处理" };
    app.innerHTML = `
        <div class="nanny-shell">
            ${titlebarMarkup("保姆")}
            <div class="nanny-head">
                <div>
                    <div class="nanny-kicker">NANNY</div>
                    <h1 class="nanny-title">${esc(initialName || "保姆")}</h1>
                </div>
                <button class="btn ghost mini-btn" id="nanny-refresh">再检查一次</button>
            </div>
            <p class="nanny-summary" id="nanny-summary">正在看…</p>
            <div class="nanny-checks" id="nanny-checks"></div>
            <p class="nanny-foot">保姆只看启动器看得见的事：内核、模型、记忆体积、模组进程、桥登记、语音开关、日志大小。它不读聊天、不进提示词、不写记忆；会说话的那个保姆还没接。</p>
        </div>
    `;
    bindWindowButtons();
    const summaryEl = document.getElementById("nanny-summary")!;
    const listEl = document.getElementById("nanny-checks")!;
    const paint = (report: Report) => {
        summaryEl.textContent = report.summary;
        listEl.innerHTML = report.checks.map((c) => `
            <div class="nanny-check ${esc(c.level)}">
                <span class="nanny-dot"></span>
                <div class="nanny-check-body">
                    <div class="nanny-check-head">
                        <b>${esc(c.title)}</b>
                        <span class="nanny-level">${esc(levelLabel[c.level] || c.level)}</span>
                    </div>
                    <p>${esc(c.detail)}</p>
                </div>
            </div>
        `).join("");
    };
    const load = async () => {
        summaryEl.textContent = "正在看…";
        try {
            paint(await AppService.NannyReport() as unknown as Report);
        } catch (err) {
            summaryEl.textContent = String(err);
        }
    };
    document.getElementById("nanny-refresh")!.addEventListener("click", () => void load());
    await load();
    setInterval(() => void load(), 15000);
}

const PAGES = [
    ["chat", "聊天"],
    ["services", "服务"],
    ["mods", "模组"],
    ["settings", "设置"],
    ["appearance", "外观"],
    ["logs", "日志"],
] as const;

type ChatMessage = { who: "agent" | "user"; text: string };
type HistoryTurn = { role: string; content: string; at: string };
type ChatReply = { text: string; mode: string; segments?: string[] };
type LLMConfig = { baseUrl: string; model: string; hasKey: boolean; keyHint: string };

async function renderAgent() {
    let agent: AgentView | null = null;
    let runtime: RuntimeInfo | null = null;
let proactiveTimer: number | undefined;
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

    app.innerHTML = `
        <div class="panel-shell">
            ${titlebarMarkup("", "", '<span class="winbar-brand">BetterAIBridgeLauncher</span>')}
            <div class="panel-body">
                <aside class="panel-side">
                    <div class="panel-agent">
                        ${avatarMarkup({name, avatarData: agent?.avatarData}, "panel-avatar")}
                        <div class="panel-name" id="side-name">${esc(name)}</div>
                    </div>
                    <nav class="panel-nav" id="panel-nav">
                        ${PAGES.slice(0, 4).map(([key, label], i) => `<button class="nav-item${i === 0 ? " active" : ""}" data-page="${key}">${label}</button>`).join("")}
                    </nav>
                    <div class="panel-nav-bottom">
                        ${PAGES.slice(4).map(([key, label]) => `<button class="nav-item" data-page="${key}">${label}</button>`).join("")}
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
                                <button class="presence-btn" data-presence="away">离开</button>
                                <label class="read-toggle" title="语音还没接，等 TTS 接入后这里显示波形"><input type="checkbox" id="read-toggle"/> 朗读</label>
                            </div>
                        </div>
                    </div>
                    <div class="chat-card">
                        <div class="chat-log" id="chat-log"></div>
                        <div class="chat-composer">
                            <div class="chat-actions">
                                <button class="btn ghost" data-l4="图片">图片</button>
                                <button class="btn ghost" data-l4="语音">语音</button>
                            </div>
                            <textarea id="chat-input" rows="2" placeholder="跟她说点什么…（Enter 发送，Shift+Enter 换行）"></textarea>
                            <button class="btn" id="chat-send">发送</button>
                        </div>
                    </div>
                </section>
                <aside class="nanny-card" id="nanny-card">
                    <div class="nanny-head">
                        <span class="nanny-title">保姆程序</span>
                        <span class="nanny-head-actions">
                            <button class="mini-btn" id="nanny-window" title="打开保姆窗口">窗口</button>
                            <button class="mini-btn" id="nanny-clear">清空</button>
                            <button class="btn ghost nanny-open active" id="nanny-open" title="收起保姆栏">收起</button>
                        </span>
                    </div>
                    <div class="nanny-log" id="nanny-log">
                        <div class="nanny-empty" id="nanny-empty">还没有提醒。</div>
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
        document.getElementById("nanny-window")!.addEventListener("click", async () => {
            try {
                await AppService.OpenNannyWindow();
            } catch (err) {
                toast(String(err));
            }
        });
        const nannyLog = document.getElementById("nanny-log")!;
        document.getElementById("nanny-clear")!.addEventListener("click", () => {
            const items = nannyLog.querySelectorAll(".nanny-item");
            if (items.length === 0) {
                toast("保姆还没有提醒。");
                return;
            }
            items.forEach((item) => item.remove());
            toast("保姆日志已清空");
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
                toast(state === "online" ? "已切换为在线" : state === "busy" ? "已切换为忙碌" : "已切换为离开");
            } catch (err) { toast(String(err)); }
        }));
        document.getElementById("read-toggle")!.addEventListener("change", () => {
            toast("语音还没接，等 TTS 接入后这里显示实时波形。");
        });
        const sendBtn = document.getElementById("chat-send") as HTMLButtonElement;
        let busy = false;
        const paint = () => {
            log.innerHTML = messages.map((m) => `
                <div class="chat-row ${m.who}">
                    <div class="chat-bubble">${esc(m.text)}</div>
                </div>
            `).join("") + (busy ? `
                <div class="chat-row agent">
                    <div class="chat-bubble typing">正在想…</div>
                </div>
            ` : "");
            log.scrollTop = log.scrollHeight;
        };
        const send = async () => {
            if (busy) return;
            const input = document.getElementById("chat-input") as HTMLTextAreaElement;
            const value = input.value.trim();
            if (!value) return;
            messages.push({who: "user", text: value});
            input.value = "";
            busy = true;
            sendBtn.disabled = true;
            paint();
            try {
                const reply = await AppService.SendChat(value) as ChatReply;
                const segments = reply.segments && reply.segments.length ? reply.segments : [reply.text];
                for (let i = 0; i < segments.length; i += 1) {
                    messages.push({who: "agent", text: segments[i]});
                    paint();
                    if (i < segments.length - 1) {
                        await new Promise((resolve) => setTimeout(resolve, 260));
                    }
                }
            } catch (err) {
                messages.push({who: "agent", text: `内核出错：${String(err)}`});
            } finally {
                busy = false;
                sendBtn.disabled = false;
                paint();
            }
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
            ["耳目", "sense", "视觉、听觉、设备", "未接入"],
            ["语音识别", "asr", "把语音转成文字", "未接入"],
            ["语音合成", "tts", "把文字读出来", "未接入"],
            ["模组看门狗", "watchdog", "托管模组进程", "未接入"],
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
                    <div class="card service-card">
                        <div class="service-head"><h3>${label}</h3><span class="badge ${state.startsWith("在线") ? "green" : "muted"}">${state}</span></div>
                        <p class="card-text">${text}</p>
                        <button class="btn ghost" disabled>待接入 · ${key}</button>
                    </div>
                `).join("")}
            </div>
        `;
    };

    const renderMods = async () => {
        const modes = [
            ["exclusive", "独占", "同一时间只给一个智能体用，例如微信桥。"],
            ["shared", "共享", "多个智能体可以同时用，各自有独立数据。"],
            ["service", "服务", "不绑定智能体，只提供后台能力。"],
        ];
        let modules: ModuleView[] = [];
        let loadError = "";
        try {
            modules = await AppService.ListModules() as unknown as ModuleView[];
        } catch (err) {
            loadError = String(err);
        }
        body.innerHTML = `
            <div class="card">
                <div class="mod-head">
                    <div>
                        <h2 class="card-title">已安装模组</h2>
                        <p class="card-text">模组从 <code>.pbab</code> 包安装；绑定模式由模组自己的 manifest 决定。</p>
                    </div>
                    <div class="mod-actions">
                        <button class="btn" id="install-module">安装 .pbab</button>
                        <button class="btn ghost" id="refresh-modules">刷新</button>
                        <button class="btn ghost" id="open-agent-dir">打开目录</button>
                    </div>
                </div>
                ${loadError ? `<div class="empty-state">读取失败：${esc(loadError)}</div>` : ""}
                ${!loadError && modules.length === 0 ? `<div class="empty-state">还没有安装模组。点「安装 .pbab」导入一个包。</div>` : ""}
                <div class="module-list">
                    ${modules.map((m) => {
                        const locked = m.mode === "exclusive" && !!m.boundTo && m.boundTo !== slug;
                        return `
                            <div class="module-card${locked ? " locked" : ""}">
                                <div class="module-main">
                                    <div class="module-line">
                                        <b>${esc(m.name || m.id)}</b>
                                        <span class="badge">${esc(m.mode)}</span>
                                        ${m.running ? `<span class="badge green">运行中 · ${m.pid ?? ""}</span>` : `<span class="badge muted">未运行</span>`}
                                    </div>
                                    <div class="module-meta">v${esc(m.version || "?")} · ${esc(m.id)}${m.description ? ` · ${esc(m.description)}` : ""}</div>
                                    <div class="module-meta">${m.boundTo ? `绑定到 ${esc(m.boundTo)}` : "未绑定"}${m.port ? ` · 端口 ${m.port}` : ""}</div>
                                </div>
                                <div class="module-actions">
                                    ${m.running
                                        ? `<button class="btn ghost" data-stop="${esc(m.id)}">停止</button>`
                                        : `<button class="btn" data-start="${esc(m.id)}" ${locked ? "disabled" : ""}>${locked ? `已被 ${esc(m.boundTo || "")} 占用` : "启动"}</button>`}
                                    <button class="btn ghost" data-logs="${esc(m.id)}">日志</button>
                                    <button class="btn ghost" data-settings="${esc(m.id)}">设置</button>
                                    <button class="btn ghost danger-text" data-remove="${esc(m.id)}" title="停止并卸载，配置会备份">卸载</button>
                                </div>
                            </div>
                        `;
                    }).join("")}
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">绑定模式</h2>
                <p class="card-text">启动器只负责“看”和“分”；模组写 <code>binding.mode</code>，不写死在某个人格上。</p>
                <div class="mode-grid">
                    ${modes.map(([key, label, text]) => `
                        <div class="mode-card">
                            <div class="mode-key">${key}</div>
                            <b>${label}</b>
                            <p>${text}</p>
                        </div>
                    `).join("")}
                </div>
            </div>
        `;
        document.getElementById("open-agent-dir")!.addEventListener("click", async () => {
            try {
                await AppService.OpenDataDir(slug);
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
        type VoiceConfigView = { enabled: boolean; readAloud: boolean; engine?: string; engineReady: boolean; note: string };
        type MemoryStatsView = {
            started: boolean;
            stats: { files: number; bytes: number; lines: number; oldestDay: string; newestDay: string };
            digest: string;
        };
        pageActions.innerHTML = `
            <button class="btn" id="settings-detail">查看详情</button>
        `;
        document.getElementById("settings-detail")!.addEventListener("click", () => void showAgentDetails());
        body.innerHTML = `
            <div class="card">
                <h2 class="card-title">头像</h2>
                <p class="card-text">只影响「${esc(name)}」；存成这个智能体自己的头像文件，不上传网络。</p>
                <div class="settings-avatar-row">
                    ${avatarMarkup(agent || {name}, "settings-avatar")}
                    <label class="btn ghost avatar-pick">更换头像
                        <input id="settings-avatar-file" type="file" accept="image/*" hidden/>
                    </label>
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">资料</h2>
                <p class="card-text">只影响「${esc(name)}」这个智能体；先存进 agent.json，L4 再接人格文件。</p>
                <div class="form-grid">
                    <label>名字<input id="profile-name" value="${esc(agent?.name || name)}"/></label>
                    <label>性格<input id="profile-personality" value="${esc(agent?.personality || "")}" placeholder="例如：安静、嘴硬心软"/></label>
                    <label>关系<input id="profile-relation" value="${esc(agent?.relation || "")}" placeholder="例如：搭档"/></label>
                    <label>年龄<input id="profile-age" value="${esc(agent?.age || "")}"/></label>
                    <label>身高<input id="profile-height" value="${esc(agent?.height || "")}"/></label>
                    <label>体重<input id="profile-weight" value="${esc(agent?.weight || "")}"/></label>
                </div>
                <div class="form-actions">
                    <button class="btn" id="profile-save">保存资料</button>
                    <button class="btn ghost" id="open-data-dir">打开数据目录</button>
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">模型</h2>
                <p class="card-text">写进「${esc(name)}」自己的 <code>entity/config/llm.json</code>；Key 不会回显。</p>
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
            <div class="card">
                <h2 class="card-title">语音</h2>
                <p class="card-text">语音引擎还没接入：这里的开关只会记住你的选择，等 TTS / ASR 落地后按它工作。</p>
                <div class="check-row">
                    <label><input id="voice-enabled" type="checkbox"/> 启用语音</label>
                    <label><input id="voice-read" type="checkbox"/> 朗读回复</label>
                    <span class="muted" id="voice-status">读取中…</span>
                </div>
                <div class="form-actions">
                    <button class="btn" id="voice-save">保存语音设置</button>
                    <button class="btn ghost" id="voice-test">试听</button>
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">记忆与归档</h2>
                <p class="card-text">只读统计。摘要由小脑写进 <code>entity/memory/_summary/</code>；原文只追加、不覆盖。</p>
                <div class="kv-grid" id="mem-stats">
                    <div><span>天数</span><b>—</b></div>
                </div>
                <pre class="digest-preview" id="mem-digest">还没有摘要。</pre>
                <div class="form-actions">
                    <button class="btn" id="mem-digest-now">立即整理一次</button>
                    <button class="btn ghost" id="mem-open">打开记忆目录</button>
                    <button class="btn ghost" id="mem-refresh">刷新</button>
                    <span class="muted" id="mem-status"></span>
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">桥权限（只读）</h2>
                <p class="card-text">模组桥还没接上；这里只显示内置功能与已登记模组的声明，不代表已经放行。</p>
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
        document.getElementById("profile-save")!.addEventListener("click", async () => {
            const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value.trim();
            try {
                const updated = await AppService.UpdateProfile(
                    slug,
                    value("profile-name"),
                    value("profile-personality"),
                    value("profile-relation"),
                    value("profile-age"),
                    value("profile-height"),
                    value("profile-weight"),
                ) as unknown as AgentView;
                agent = updated;
                name = updated.name;
                const side = document.getElementById("side-name");
                if (side) side.textContent = name;
                toast("资料已保存");
            } catch (err) {
                toast(String(err));
            }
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
        const loadVoice = async () => {
            const on = document.getElementById("voice-enabled") as HTMLInputElement;
            const read = document.getElementById("voice-read") as HTMLInputElement;
            const status = document.getElementById("voice-status")!;
            try {
                const v = await AppService.VoiceConfig() as unknown as VoiceConfigView;
                on.checked = !!v.enabled;
                read.checked = !!v.readAloud;
                status.textContent = v.engineReady ? "引擎已接入" : "引擎未接入";
            } catch (err) {
                status.textContent = String(err);
            }
        };
        document.getElementById("voice-save")!.addEventListener("click", async () => {
            const on = (document.getElementById("voice-enabled") as HTMLInputElement).checked;
            const read = (document.getElementById("voice-read") as HTMLInputElement).checked;
            try {
                const v = await AppService.SaveVoiceConfig(on, read) as unknown as VoiceConfigView;
                document.getElementById("voice-status")!.textContent = v.engineReady ? "引擎已接入" : "已保存 · 引擎未接入";
                toast("语音设置已保存（引擎还没接入）");
            } catch (err) {
                toast(String(err));
            }
        });
        document.getElementById("voice-test")!.addEventListener("click", () => {
            toast("语音引擎还没接入，现在发不出声音。");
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
                const rows: [string, string][] = [
                    ["天数", `${s.files ?? 0} 天`],
                    ["行数", `${s.lines ?? 0} 行`],
                    ["大小", fmtBytes(Number(s.bytes || 0))],
                    ["范围", s.oldestDay ? `${s.oldestDay} → ${s.newestDay}` : "还没有记忆"],
                ];
                stats.innerHTML = rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("");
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
                const r = await AppService.DigestMemoryNow() as unknown as { skipped: boolean; reason?: string; bytes?: number; digest?: string };
                const msg = r.skipped ? `跳过：${r.reason || "还没到容量"}` : `已整理 ${fmtBytes(Number(r.bytes || 0))}，摘要 ${(r.digest || "").length} 字`;
                await loadMemory();
                document.getElementById("mem-status")!.textContent = msg;
            } catch (err) {
                status.textContent = String(err);
            } finally {
                btn.disabled = false;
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
        void loadLLM();
        void loadVoice();
        void loadMemory();
        void loadBridgePerm();
    };

    const renderAppearance = () => {
        const current = localStorage.getItem("bab.theme") || "light";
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
                <p class="card-text">存到本机 localStorage；跟随系统会读取 Windows 的浅色/深色设置。</p>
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
                <p class="card-text">只影响这个窗口；字号按 100% / 110% / 120% 整页缩放。</p>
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
                <p class="bg-hint">白名单字体；字号只影响本机显示，不改数据。</p>
            </div>
            <div class="card">
                <h2 class="card-title">背景图册</h2>
                <p class="card-text">只影响「${esc(name)}」；图片存在本机，不上传。点图切换，悬停可删。</p>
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
                    <img src="/background?img=${encodeURIComponent(it.name)}&v=${encodeURIComponent(it.updatedAt)}" alt=""/>
                    <button class="gallery-del" data-del="${esc(it.name)}" title="删除">×</button>
                </div>`).join("");
            gallery.innerHTML = `
                <button class="gallery-tile gallery-default${hasImage ? "" : " active"}" id="bg-default" title="自带默认图">
                    <span>默认图</span>
                </button>
                ${tiles || `<div class="empty-state">还没有导入的图；点「导入图片」加一张。</div>`}`;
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
                        <p class="card-text">来自 <code>debug.log</code>；内核和模组日志会在 L4/L3 分开。</p>
                    </div>
                    <button class="btn ghost" id="log-refresh">刷新</button>
                </div>
                <pre class="log-view" id="log-view">读取中…</pre>
            </div>
            <div class="card">
                <div class="mod-head">
                    <div>
                        <h2 class="card-title">信息统筹（只读）</h2>
                        <p class="card-text">路径固定为 <code>[时间][项目][功能][对象]：事件</code>。<b>回复</b> 进对话，<b>提示</b> 只当上下文、永不写记忆，<b>写记忆</b> 才落当天文件。</p>
                    </div>
                    <div class="panel-head-actions">
                        <input class="hub-search" id="hub-search" placeholder="搜索事件…"/>
                        <button class="btn ghost" id="hub-refresh">刷新</button>
                    </div>
                </div>
                <div class="hub-chips" id="hub-chips">
                    <button class="chip active" data-intent="all">全部</button>
                    <button class="chip" data-intent="reply">回复</button>
                    <button class="chip" data-intent="hint">提示</button>
                    <button class="chip" data-intent="call">调用</button>
                    <button class="chip" data-intent="write">写记忆</button>
                </div>
                <div class="hub-list" id="hub-list">读取中…</div>
            </div>
            <div class="card">
                <div class="mod-head">
                    <div>
                        <h2 class="card-title">功能与桥（壳）</h2>
                        <p class="card-text">启动器自己的四个功能，加上模组在 <code>module.json</code> 里声明的 <code>bridge</code> 块。只注册、只校验：不启动模组、不联网、不发令牌。</p>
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
            seq: number; at: string; project: string; function: string; actor: string; text: string;
            intent: string; references?: string[]; memory: string; visibility: string; importance: number; knowledge: string;
        };
        const hubList = document.getElementById("hub-list")!;
        const hubSearch = document.getElementById("hub-search") as HTMLInputElement;
        const hubChips = document.getElementById("hub-chips")!;
        let hubRows: HubRow[] = [];
        let hubFilter = "all";
        const intentLabel = (i: string) => i === "reply" ? "回复" : i === "hint" ? "提示" : i === "call" ? "调用" : i || "回复";
        const memoryLabel = (m: string) => m === "write" ? "写记忆" : m === "digest" ? "只归档" : "内部";
        const paintHub = () => {
            const q = hubSearch.value.trim().toLowerCase();
            const shown = hubRows.filter((r) => {
                if (hubFilter === "write" && r.memory !== "write") return false;
                if (hubFilter !== "all" && hubFilter !== "write" && r.intent !== hubFilter) return false;
                if (!q) return true;
                return (`${r.text} ${r.function} ${r.actor} ${r.project}`).toLowerCase().includes(q);
            });
            if (!shown.length) {
                hubList.innerHTML = `<div class="empty-state">没有符合条件的事件。</div>`;
                return;
            }
            const groups = new Map<string, HubRow[]>();
            for (const r of shown) {
                const key = `${r.project}|${r.function}`;
                const list = groups.get(key);
                if (list) list.push(r); else groups.set(key, [r]);
            }
            hubList.innerHTML = Array.from(groups.entries()).map(([key, rows]) => {
                const [project, fn] = key.split("|");
                return `
                    <div class="hub-group">
                        <div class="hub-group-head">
                            <span class="hub-group-name">${esc(`${project} · ${fn}`)}</span>
                            <span class="hub-group-count">${rows.length}</span>
                        </div>
                        ${rows.map((r) => `
                            <div class="hub-row ${esc(r.memory)}">
                                <span class="hub-at">${esc((r.at || "").slice(11) || r.at || "")}</span>
                                <span class="hub-intent ${esc(r.intent)}">${intentLabel(r.intent)}</span>
                                <span class="hub-actor">${esc(r.actor)}</span>
                                <span class="hub-badge ${esc(r.memory)}">${memoryLabel(r.memory)}</span>
                                <span class="hub-text">${esc(r.text)}${r.references && r.references.length ? `<span class="hub-ref"> ↳ ${r.references.length} 条引用</span>` : ""}</span>
                            </div>
                        `).join("")}
                    </div>
                `;
            }).join("");
        };
        const loadHub = async () => {
            try {
                hubRows = await AppService.HubEvents(160) as unknown as HubRow[];
                paintHub();
            } catch (err) {
                hubList.innerHTML = `<div class="empty-state">${esc(String(err))}</div>`;
            }
        };
        hubChips.addEventListener("click", (ev) => {
            const btn = (ev.target as HTMLElement).closest("button[data-intent]") as HTMLButtonElement | null;
            if (!btn) return;
            hubFilter = btn.dataset.intent || "all";
            hubChips.querySelectorAll(".chip").forEach((el) => el.classList.toggle("active", el === btn));
            paintHub();
        });
        hubSearch.addEventListener("input", paintHub);
        document.getElementById("hub-refresh")!.addEventListener("click", () => void loadHub());
        await loadHub();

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
                <p class="card-text">${esc(catalog.note || "")}</p>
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
    const showAgentDetails = async () => {
        const overlay = document.createElement("div");
        overlay.className = "detail-overlay";
        overlay.innerHTML = `<div class="detail-sheet"><p class="detail-sub">读取中…</p></div>`;
        document.body.appendChild(overlay);
        requestAnimationFrame(() => overlay.classList.add("show"));
        const close = () => {
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), 180);
        };
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) close();
        });

        const [emo, mem, cfg, dr] = await Promise.all([
            settle(AppService.EmotionState()),
            settle(AppService.MemoryStats()),
            settle(AppService.GetLLMConfig()),
            settle(AppService.DrivesState()),
        ]);
        const driveValues = (dr?.values as Array<Record<string, any>>) || [];
        const battery = Math.round(Number(dr?.battery ?? 0));
        const batteryText = battery > 70 ? "还好" : battery > 40 ? "有点累" : battery > 15 ? "累了" : "快没电了";
        const currentID = String(dr?.currentId || "");
        const currentText = String(dr?.currentText || "").trim();
        const driveRows = driveValues
            .map((item) => {
                const value = Math.max(0, Math.min(100, Number(item.value ?? 0)));
                const urgency = Number(item.urgency ?? 0);
                const cooled = Boolean(item.cooled);
                const hot = String(item.id) === currentID && urgency > 0 ? " hot" : cooled ? " cooled" : "";
                const tail = cooled ? "刚做过" : urgency > 0 ? `${Math.round(value)}` : "—";
                return `<div class="drive-row${hot}"><span class="drive-name">${esc(String(item.name || item.id))}</span><span class="drive-bar"><i style="width:${value.toFixed(1)}%"></i></span><b class="drive-val">${esc(tail)}</b></div>`;
            })
            .join("");
        const names = (emo?.names as Record<string, string>) || {};
        const values = (emo?.values as Record<string, number>) || {};
        const levels = (emo?.levels as Record<string, number>) || {};
        // 对外只给旧版的刻度：5000 以下映射到 -10…0，以上映射到 0…100。
        const showEmotion = (raw: number): number => {
            const out = raw >= 5000 ? (raw - 5000) / 50 : (raw - 5000) / 500;
            return Math.round(out * 10) / 10;
        };
        const fmtVal = (v: number): string => (Number.isInteger(v) ? String(v) : v.toFixed(1));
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
        const reasonHome = Math.round(Number(emo?.reasonHome ?? 0));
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
        const gateText = online ? "在线" : "离线";
        const reasonWidth = pct(reason, -100, 100).toFixed(1);

        const sheet = overlay.querySelector(".detail-sheet") as HTMLElement;
        sheet.innerHTML = `
            <div class="detail-sheet-head">
                <div>
                    <h2>${esc(name)} · 现在</h2>
                    <p class="detail-sub">只读快照；这里的数字不会进提示词。</p>
                </div>
                <button class="btn ghost" id="detail-close">关闭</button>
            </div>
            <div class="detail-grid">
                <section class="detail-card">
                    <h3>门</h3>
                    <p class="gate-row ${gateClass}">内核 ${kernelPort || "—"}　${gateText}</p>
                    <p class="gate-row off">语音 未接入</p>
                </section>
                <section class="detail-card">
                    <h3>记忆</h3>
                    <p class="card-value">${Number(stats.files || 0)} 天</p>
                    <p class="detail-sub">${Number(stats.lines || 0)} 行 · ${fmtBytes(Number(stats.bytes || 0))}</p>
                    <p class="detail-sub">${esc(String(stats.oldestDay || "—"))} → ${esc(String(stats.newestDay || "—"))}</p>
                </section>
                <section class="detail-card">
                    <h3>内核</h3>
                    <p class="card-value">${kernelPort ? `端口 ${kernelPort}` : "未启动"}</p>
                    <p class="detail-sub">${esc(String(runtime?.kernelState || "—"))} · ${esc(model)}</p>
                    <p class="detail-sub">Key ${keyState}</p>
                </section>
                <section class="detail-card emo-card">
                    <h3>情绪（6 基础 · 6 复合 · 理智）</h3>
                    <p class="detail-sub emo-now">${emoNow}</p>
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
                        <b class="meter-val">${reason > 0 ? "+" + reason : reason}</b>
                    </div>
                    <p class="detail-sub">基线 ${reasonHome > 0 ? "+" + reasonHome : reasonHome}${emo?.reasonBand ? " · " + esc(String(emo.reasonBand)) : ""}</p>
                </section>
                <section class="detail-card drives-card">
                    <h3>现在想干什么</h3>
                    <div class="drive-row battery">
                        <span class="drive-name">力气</span>
                        <span class="drive-bar"><i style="width:${battery.toFixed(0)}%"></i></span>
                        <b class="drive-val">${battery} · ${batteryText}</b>
                    </div>
                    ${driveRows || `<p class="detail-sub">还没开始——说第一句话之后，这几栏才开始动。</p>`}
                    <p class="detail-sub drive-thought">${currentText ? "念头：" + esc(currentText) : "现在没什么特别想干的。"}</p>
                </section>
                <section class="detail-card self-card">
                    <h3>自我档案</h3>
                    <p class="self-text">${digest ? "最新摘要：\n" + esc(digest.slice(0, 600)) : "她还没写过自己的近况。记忆满 450 KB 后，小脑会整理一次摘要，这里就会显示。"}</p>
                    <p class="detail-sub">能力证据 · 经历 · 账本：未接入</p>
                </section>
            </div>
        `;
        sheet.querySelector("#detail-close")!.addEventListener("click", close);
    };

    const renderPage = (key: string) => {
        const label = PAGES.find(([k]) => k === key)?.[1] || "聊天";
        title.textContent = label;
        panelHead.style.display = key === "chat" ? "none" : "";
        pageActions.innerHTML = "";
        if (proactiveTimer) {
            window.clearInterval(proactiveTimer);
            proactiveTimer = undefined;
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
            desc.textContent = "这个智能体自己的模组";
            void renderMods();
        } else if (key === "settings") {
            desc.textContent = "只影响「" + name + "」这个智能体";
            renderSettings();
        } else if (key === "appearance") {
            desc.textContent = "这个控制面板的外观";
            renderAppearance();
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
        if (!event.altKey || !/^[1-6]$/.test(event.key)) return;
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
    renderPage(initialPage);
}

void boot();



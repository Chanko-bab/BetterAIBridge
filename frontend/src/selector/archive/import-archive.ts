// #BAB主页 · #存档
/** BAB主页：纸面导入存档向导（身份确认 → 智能体身份核验 2 页 → 智能体档案 2 页）。 */
import {AppService} from "../../../bindings/betteraibridge";
import {esc, errText, toast} from "../../panel/shell/core";
import {bindWindowButtons, titlebarMarkup} from "../../panel/shell/chrome";
import {fadeOutWindow, MOTION_MS} from "../../panel/shell/motion";
import {initialImportPath, RACES} from "../context";
import {parsePersonaSections} from "../create/create-paper";
import {archiveSize, showArchiveProgress} from "./archive";

type ImportForm = {
    userNickname: string;
    apiKey: string;
    baseUrl: string;
    model: string;
    relation: string;
    userTitle: string;
    name: string;
    gender: string;
    race: string;
    identity: string;
    selfName: string;
    speechFeature: string;
    style: string;
    customStyle: string;
    age: string;
    height: string;
    weight: string;
    likes: string;
    supplement: string;
};

type ArchiveDirectory = {path: string; files: number; bytes: number};

type ArchiveDraft = {
    userNickname?: string; userTitle?: string; relation?: string; baseUrl?: string; model?: string;
    name?: string; gender?: string; race?: string; identity?: string; selfName?: string;
    speechFeature?: string; style?: string; customStyle?: string; personality?: string;
    age?: string; height?: string; weight?: string; likes?: string; supplement?: string;
    persona?: string; avatar?: string; scene?: string;
    memoryLines?: number; chatLines?: number; relationCount?: number; notebookCount?: number;
    folderFiles?: number; folderBytes?: number; directories?: ArchiveDirectory[];
};

type ImportArchiveInfo = {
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
    template?: boolean;
    legacy?: boolean;
    memory?: {lines: number; days: number; digests: number};
    chat?: {lines: number};
    draft?: ArchiveDraft;
};

const app = document.getElementById("app")!;
const relationPresets = ["搭档", "主人", "朋友", "家人", "恋人", "老师"];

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

function formFromDraft(info: ImportArchiveInfo): {form: ImportForm; avatar: string} {
    const d = info.draft ?? {};
    return {
        form: {
            userNickname: d.userNickname || "",
            apiKey: "",
            baseUrl: d.baseUrl || "",
            model: d.model || "",
            relation: d.relation || "",
            userTitle: d.userTitle || "",
            name: d.name || info.name || "",
            gender: d.gender || "",
            race: d.race || "",
            identity: d.identity || "",
            selfName: d.selfName || "我",
            speechFeature: d.speechFeature || "",
            style: d.style || "",
            customStyle: d.customStyle || "",
            age: d.age || "",
            height: d.height || "",
            weight: d.weight || "",
            likes: d.likes || "",
            supplement: d.supplement || "",
        },
        avatar: d.avatar || "",
    };
}

const diffKeys: (keyof ImportForm)[] = [
    "userNickname", "baseUrl", "model", "relation", "userTitle",
    "name", "gender", "race", "identity", "selfName", "speechFeature",
    "age", "height", "weight", "likes", "supplement",
];

function cloneForm(f: ImportForm): ImportForm {
    return {...f};
}

/** 把用户改过的字段算成 patch；空 patch = 完全按存档原样导入。 */
function buildPatch(draft: ImportForm, original: ImportForm, avatar: string, originalAvatar: string): Record<string, string> {
    const patch: Record<string, string> = {};
    for (const k of diffKeys) {
        if (draft[k] !== original[k]) patch[k] = draft[k];
    }
    // 清空 baseUrl/model 不写回去，避免把存档里可用连接写坏；其它可清空字段照写。
    if (patch.baseUrl === "") delete patch.baseUrl;
    if (patch.model === "") delete patch.model;
    if (draft.apiKey.trim() && draft.apiKey.trim() !== original.apiKey.trim()) {
        patch.apiKey = draft.apiKey.trim();
    }
    if (avatar !== originalAvatar) patch.avatarData = avatar;
    return patch;
}

export async function renderImportArchive(): Promise<void> {
    if (!initialImportPath) {
        renderLoadError("没有选择存档。");
        return;
    }
    let info: ImportArchiveInfo;
    try {
        info = await AppService.InspectArchivePath(initialImportPath) as unknown as ImportArchiveInfo;
    } catch (e) {
        renderLoadError(errText(e));
        return;
    }
    if (!info || !info.draft) {
        renderLoadError("读取不到这个存档的内容。");
        return;
    }
    const draftInfo: ArchiveDraft = info.draft;

    const initial = formFromDraft(info);
    const original = cloneForm(initial.form);
    let draft = cloneForm(initial.form);
    const originalAvatar = initial.avatar;
    let avatarData = originalAvatar;
    const hasKey = !!info.hasKey;
    let step = 0;
    let busy = false;
    let error = "";
    let lastPaintStep = -1;

    const persona = (draftInfo.persona || "").trim();

    const head = (stepLine: string, title: string, sub = "") => `
        <header class="paper-head">
            <div class="paper-step">${esc(stepLine)}</div>
            <h1 class="paper-title">${esc(title)}</h1>
            ${sub ? `<p class="paper-sub">${esc(sub)}</p>` : ""}
        </header>`;
    const err = () => error ? `<div class="paper-alert" role="alert"><p>${esc(error)}</p></div>` : "";
    const avatarPreview = () => avatarData
        ? `<div class="paper-avatar has-image"><img src="${avatarData}" alt=""/></div>`
        : `<div class="paper-avatar" aria-hidden="true">?</div>`;

    const foot = () => {
        const dis = busy ? " disabled" : "";
        const left = step === 0
            ? `<button type="button" class="paper-link" id="i-cancel"${dis}>取消</button>`
            : `<button type="button" class="paper-link" id="i-back"${dis}>上一页</button>`;
        const right = step === 4
            ? `<button type="button" class="paper-btn" id="i-import"${dis}>${busy ? "正在导入…" : "导入"}</button>`
            : `<button type="button" class="paper-link next" id="i-next"${dis}>下一页</button>`;
        return `<div class="paper-foot">${left}${right}</div>`;
    };

    const paintNow = () => {
        const repaintSameStep = lastPaintStep === step;
        const currentScroll = lastPaintStep === step
            ? (document.querySelector<HTMLElement>(".paper-scroll")?.scrollTop ?? 0)
            : 0;
        let body = "";
        let scrollClass = "paper-scroll";

        if (step === 0) {
            const currentRelation = relationPresets.includes(draft.relation)
                ? draft.relation
                : (draft.relation ? "自定义" : "");
            const customRelation = currentRelation === "自定义" ? draft.relation : "";
            body = `
                ${head("导入存档 · 1 / 5", "身份确认", "存档写入，可改：先确认您是谁，以及 TA 如何找到您。")}
                <section class="form-sec">
                    <h2 class="form-sec-title">连接</h2>
                    <div class="paper-grid">
                        <label class="paper-field full"><span class="paper-label">您的昵称 <em>必填</em></span>
                            <input id="i-nick" class="paper-input" value="${esc(draft.userNickname)}" placeholder="昵称、网名、代号" autocomplete="off"/></label>
                        <label class="paper-field full"><span class="paper-label">API Key</span>
                            <input id="i-key" class="paper-input" type="password" value="${esc(draft.apiKey)}" placeholder="${hasKey ? "存档已带 Key，留空保持原 Key；要换就填新的" : "sk-...（这个存档没带 Key，请填写）"}" autocomplete="off"/></label>
                        <label class="paper-field"><span class="paper-label">API 地址</span>
                            <input id="i-base" class="paper-input" value="${esc(draft.baseUrl)}" autocomplete="off"/></label>
                        <label class="paper-field"><span class="paper-label">模型</span>
                            <input id="i-model" class="paper-input" value="${esc(draft.model)}" autocomplete="off"/></label>
                    </div>
                    <p class="paper-hint">导入前会由后端验证这里的 API Key（存档自带的 Key 也会验证）：没有可用的 Key 或验证失败时导入会取消，不会创建智能体。</p>
                </section>
                <section class="form-sec">
                    <h2 class="form-sec-title">在 TA 眼里</h2>
                    <div class="paper-grid">
                        <label class="paper-field"><span class="paper-label">TA 把您当作</span>
                            <select id="i-relation" class="paper-input">
                                ${draft.relation === "" ? `<option value="" selected>未设置</option>` : ""}
                                ${relationPresets.map((v) => `<option value="${v}" ${v === currentRelation ? "selected" : ""}>${v}</option>`).join("")}
                                <option value="自定义" ${currentRelation === "自定义" ? "selected" : ""}>自定义</option>
                            </select></label>
                        <label class="paper-field"><span class="paper-label">TA 叫您 <em>可不填</em></span>
                            <input id="i-title" class="paper-input" value="${esc(draft.userTitle)}" placeholder="您 / 名字，可写多个"/></label>
                        <label class="paper-field full" id="i-relation-custom-wrap" style="${currentRelation === "自定义" ? "" : "display:none"}"><span class="paper-label">自定义身份</span>
                            <input id="i-relation-custom" class="paper-input" value="${esc(customRelation)}" placeholder="例如：同班同学、邻居、网友"/></label>
                    </div>
                    <p class="paper-hint">称呼可以留空；留空时 TA 会先叫「你」。</p>
                </section>`;
        } else if (step === 1) {
            const raceKnown = RACES.includes(draft.race);
            const currentRace = draft.race === "" ? "" : (raceKnown ? draft.race : "其他");
            body = `
                ${head("导入存档 · 2 / 5", "智能体身份核验", "存档写入，部分可更改；第 1 页 / 共 2 页。已存档的人格不会在这里重写。")}
                <div class="paper-avatar-row">
                    ${avatarPreview()}
                    <div class="paper-avatar-side">
                        <label class="paper-btn light avatar-pick">选择头像<input id="i-avatar" type="file" accept="image/*" hidden/></label>
                        <p class="paper-hint">方形头像，建议 1:1；不选就留空。图片不超过 3 MB。</p>
                        ${avatarData ? `<button type="button" class="paper-link small" id="i-avatar-clear">移除头像</button>` : ""}
                    </div>
                </div>
                <section class="form-sec">
                    <h2 class="form-sec-title">TA 是谁</h2>
                    <div class="paper-grid">
                        <label class="paper-field"><span class="paper-label">名字 <em>必填</em></span>
                            <input id="i-name" class="paper-input" maxlength="24" value="${esc(draft.name)}" placeholder="例：小满、阿岚、Echo"/></label>
                        <label class="paper-field"><span class="paper-label">性别</span>
                            <select id="i-gender" class="paper-input">
                                ${draft.gender === "" ? `<option value="" selected>未设置</option>` : ""}
                                ${[["女", "女（她）"], ["男", "男（他）"], ["无性别", "无性别（它）"], ["不设定", "不设定（祂）"]].map(([value, label]) => `<option value="${value}" ${value === draft.gender ? "selected" : ""}>${label}</option>`).join("")}
                            </select></label>
                        <label class="paper-field"><span class="paper-label">种族</span>
                            <select id="i-race" class="paper-input">
                                ${draft.race === "" ? `<option value="" selected>未设置</option>` : ""}
                                ${RACES.map((r) => `<option ${r === currentRace ? "selected" : ""}>${r}</option>`).join("")}
                            </select></label>
                        <label class="paper-field"><span class="paper-label"><span id="i-identity-text">${identityLabel(draft.race)}</span></span>
                            <input id="i-identity" class="paper-input" value="${esc(draft.identity)}" placeholder="${identityHint(draft.race)}"/></label>
                        <label class="paper-field full" id="i-race-custom-label" style="${currentRace === "其他" ? "" : "display:none"}"><span class="paper-label">自定义种族</span>
                            <input id="i-race-custom" class="paper-input" value="${esc(raceKnown || draft.race === "" ? "" : draft.race)}" placeholder="例：海底族、梦魇"/></label>
                        <label class="paper-field full"><span class="paper-label">自称 <em>可多个，用 / 分开</em></span>
                            <input id="i-self" class="paper-input" value="${esc(draft.selfName)}" placeholder="我 / 本人 / 本小姐"/></label>
                        <label class="paper-field full"><span class="paper-label">[说话特征] <em>可改</em></span>
                            <textarea id="i-speech" class="paper-input" rows="2">${esc(draft.speechFeature)}</textarea></label>
                    </div>
                </section>
                <section class="form-sec">
                    <h2 class="form-sec-title">TA 的脾气 <em class="paper-label-note">（人格已存档，性格底子只读）</em></h2>
                    <p class="paper-readonly-value">${esc(draft.style || "未设置")}</p>
                </section>`;
        } else if (step === 2) {
            body = `
                ${head("导入存档 · 3 / 5", "智能体身份核验", "存档写入，部分可改；第 2 页 / 共 2 页。这里只补详细资料，不改已存档的人格。")}
                <section class="form-sec">
                    <div class="paper-grid">
                        <label class="paper-field"><span class="paper-label">年龄</span>
                            <input id="i-age" class="paper-input" value="${esc(draft.age)}"/></label>
                        <label class="paper-field"><span class="paper-label">身高</span>
                            <input id="i-height" class="paper-input" value="${esc(draft.height)}" placeholder="cm"/></label>
                        <label class="paper-field"><span class="paper-label">体重</span>
                            <input id="i-weight" class="paper-input" value="${esc(draft.weight)}" placeholder="kg"/></label>
                        <label class="paper-field"><span class="paper-label">喜好</span>
                            <input id="i-likes" class="paper-input" value="${esc(draft.likes)}" placeholder="喜欢的东西、常做的事"/></label>
                        <label class="paper-field full"><span class="paper-label">补充资料</span>
                            <textarea id="i-supplement" class="paper-input" rows="5" placeholder="经历、说话习惯、禁忌，或者直接粘一段设定">${esc(draft.supplement)}</textarea></label>
                    </div>
                </section>`;
        } else if (step === 3) {
            scrollClass = "paper-scroll archive-scroll";
            const parts = parsePersonaSections(persona);
            const hasParts = Boolean(parts.who || parts.personality || parts.relation || parts.profile);
            const field = (label: string, value: string) =>
                `<div class="archive-field"><span class="archive-field-k">${esc(label)}：</span><span class="archive-field-v">${esc(value || "")}</span></div>`;
            const cell = (label: string, text: string) =>
                `<div class="archive-cell"><div class="archive-cell-label">${esc(label)}</div>${text ? `<div class="archive-text">${esc(text)}</div>` : ""}</div>`;
            const photo = avatarData
                ? `<div class="archive-photo has-image"><img src="${avatarData}" alt=""/></div>`
                : `<div class="archive-photo"><span>头像</span></div>`;
            const fallback = !hasParts
                ? `<section class="archive-sec"><h2 class="archive-sec-title">人格原文</h2><div class="archive-text">${esc(persona || "（还没有人格原文）")}</div></section>`
                : "";
            body = `
                <div class="archive">
                    <header class="paper-head archive-head"><h1 class="paper-title">智能体档案</h1></header>
                    <div class="archive-top">
                        ${photo}
                        <div class="archive-fields">
                            ${field("姓名", draft.name)}
                            ${field("性别", draft.gender)}
                            ${field("种族", draft.race)}
                            ${field("身份", draft.identity)}
                        </div>
                    </div>
                    <section class="archive-sec">
                        <h2 class="archive-sec-title">人设</h2>
                        <div class="archive-grid">
                            ${cell("我是谁", parts.who)}
                            ${cell("我的性格", parts.personality)}
                        </div>
                    </section>
                    <section class="archive-sec">
                        <h2 class="archive-sec-title">资料</h2>
                        <div class="archive-grid">
                            ${cell("我和对方的关系", parts.relation)}
                            ${cell("我的资料", parts.profile)}
                        </div>
                    </section>
                    ${fallback}
                </div>`;
        } else {
            scrollClass = "paper-scroll archive-scroll";
            const dirs = draftInfo.directories || [];
            const folderText = (draftInfo.folderFiles || 0) > 0
                ? `${archiveSize(draftInfo.folderBytes || 0)}（${draftInfo.folderFiles} 个文件）`
                : "0 B（本存档未携带文件夹）";
            const metaRows: [string, string][] = [
                ["存档位置", info.path],
                ["存档大小", `${archiveSize(info.bytes)}（解压后 ${archiveSize(info.unpacked)}）`],
                ["包内文件", `${info.files} 个`],
                ["格式 / 版本", `${info.format}${info.appVersion ? " · " + info.appVersion : ""}`],
                ["创建时间", info.created || "—"],
                ["记忆", `${draftInfo.memoryLines || 0} 条`],
                ["聊天记录", `${draftInfo.chatLines || 0} 条`],
                ["关系网", `${draftInfo.relationCount || 0} 条`],
                ["记事本", `${draftInfo.notebookCount || 0} 条`],
                ["文件夹", folderText],
            ];
            body = `
                ${head("导入存档 · 5 / 5", "智能体档案", "第 2 页 / 共 2 页 · 该存档的目录与主要信息。")}
                <section class="form-sec">
                    <h2 class="form-sec-title">主要信息</h2>
                    <div class="import-meta">
                        ${metaRows.map(([k, v]) => `<div class="import-meta-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}
                    </div>
                </section>
                <section class="form-sec">
                    <h2 class="form-sec-title">目录详细</h2>
                    <div class="import-dirs">
                        <div class="import-dir-row head"><span>目录</span><span>文件</span><span>大小</span></div>
                        ${dirs.map((d) => `<div class="import-dir-row"><span>${esc(d.path)}</span><span>${d.files} 个</span><span>${archiveSize(d.bytes)}</span></div>`).join("") || `<div class="import-dir-row"><span>（没有目录记录）</span><span></span><span></span></div>`}
                    </div>
                </section>`;
        }

        app.innerHTML = `
            <div class="create-shell paper-shell import-shell">
                ${titlebarMarkup("导入存档")}
                <div class="paper-stage">
                    <div class="paper" data-page="${step}">
                        <div class="${scrollClass}">${body}</div>
                        ${err()}
                        ${foot()}
                    </div>
                </div>
            </div>`;
        if (repaintSameStep) app.querySelector<HTMLElement>(".create-shell")?.classList.add("no-window-anim");
        bindWindowButtons();
        bindStep();
        const sc = document.querySelector<HTMLElement>(".paper-scroll");
        if (sc) sc.scrollTop = currentScroll;
        lastPaintStep = step;
    };

    let stepPaintTimer = 0;
    let stepPaintSeq = 0;
    // 步骤切换：旧页淡出 300ms → 重建新步骤（新 .create-shell 自动淡入 300ms）。
    const paint = (): void => {
        const root = app.querySelector<HTMLElement>(".create-shell");
        const stepping = lastPaintStep !== -1 && lastPaintStep !== step;
        if (!root || !stepping) {
            paintNow();
            return;
        }
        const seq = ++stepPaintSeq;
        window.clearTimeout(stepPaintTimer);
        root.classList.add("is-window-leaving");
        stepPaintTimer = window.setTimeout(() => {
            if (seq !== stepPaintSeq) return;
            paintNow();
        }, MOTION_MS);
    };

    const close = async (): Promise<void> => {
        await fadeOutWindow();
        try { await AppService.CloseImportWindow(); } catch { /* window may already be closing */ }
    };

    const collectAll = (): void => {
        const val = (id: string) => (document.getElementById(id) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null)?.value.trim() ?? "";
        if (document.getElementById("i-nick")) {
            draft.userNickname = val("i-nick");
            draft.apiKey = val("i-key");
            draft.baseUrl = val("i-base");
            draft.model = val("i-model");
            const rel = document.getElementById("i-relation") as HTMLSelectElement | null;
            if (rel) {
                const custom = document.getElementById("i-relation-custom") as HTMLInputElement | null;
                draft.relation = rel.value === "自定义" ? (custom?.value.trim() ?? "") : rel.value;
            }
            draft.userTitle = val("i-title");
        }
        if (document.getElementById("i-name")) {
            draft.name = val("i-name");
            draft.gender = val("i-gender");
            const raceSel = val("i-race");
            const raceCustom = (document.getElementById("i-race-custom") as HTMLInputElement | null)?.value.trim() ?? "";
            if (raceSel === "其他") draft.race = raceCustom || "其他";
            else draft.race = raceSel;
            draft.identity = val("i-identity");
            draft.selfName = val("i-self");
            draft.speechFeature = val("i-speech");
        }
        if (document.getElementById("i-age")) {
            draft.age = val("i-age");
            draft.height = val("i-height");
            draft.weight = val("i-weight");
            draft.likes = val("i-likes");
            draft.supplement = val("i-supplement");
        }
    };

    const bindSync = (): void => {
        const root = document.querySelector(".paper");
        if (!root) return;
        root.querySelectorAll<HTMLElement>("input,select,textarea").forEach((el) => {
            if (el.id === "i-avatar") return;
            const sync = () => {
                error = "";
                document.querySelector(".paper-alert")?.remove();
                collectAll();
            };
            el.addEventListener("input", sync);
            el.addEventListener("change", sync);
        });
    };

    const askUseChanges = (): Promise<"use" | "discard" | "cancel"> => new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.className = "detail-overlay";
        document.body.appendChild(overlay);
        let settled = false;
        const finish = (v: "use" | "discard" | "cancel") => {
            if (settled) return;
            settled = true;
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), MOTION_MS);
            resolve(v);
        };
        overlay.innerHTML = `
            <div class="detail-sheet ic-modal">
                <div class="detail-sheet-head">
                    <div>
                        <h2>修改确认</h2>
                        <p class="detail-sub">检查到对部分信息进行了修改，选择使用修改，或者不使用修改</p>
                    </div>
                </div>
                <div class="ms-foot">
                    <span class="ms-note">不使用修改时会恢复为存档原来的内容。</span>
                    <span>
                        <button class="btn ghost" id="ic-cancel">取消</button>
                        <button class="btn" id="ic-discard">不使用修改</button>
                        <button class="btn primary" id="ic-use">使用修改</button>
                    </span>
                </div>
            </div>`;
        requestAnimationFrame(() => {
            if (!settled) overlay.classList.add("show");
        });
        overlay.addEventListener("click", (ev) => { if (ev.target === overlay) finish("cancel"); });
        overlay.querySelector("#ic-cancel")!.addEventListener("click", () => finish("cancel"));
        overlay.querySelector("#ic-discard")!.addEventListener("click", () => finish("discard"));
        overlay.querySelector("#ic-use")!.addEventListener("click", () => finish("use"));
    });

    const validate = (s: number): boolean => {
        if (s === 0) {
            if (!draft.userNickname.trim()) { error = "先填您的昵称。"; return false; }
            if (!hasKey && !draft.apiKey.trim()) { error = "这个存档没有携带 API Key，请填写后再继续。"; return false; }
        }
        if (s === 1 && !draft.name.trim()) {
            error = "先给智能体取个名字。";
            return false;
        }
        return true;
    };

    const back = (): void => {
        if (busy) return;
        error = "";
        collectAll();
        if (step > 0) { step -= 1; paint(); }
    };

    const next = async (): Promise<void> => {
        if (busy) return;
        error = "";
        collectAll();
        if (!validate(step)) { paint(); return; }
        if (step < 2) { step += 1; paint(); return; }
        if (step === 2) {
            // “前三项”= 前三个页面（身份确认、智能体身份核验两页）里的任何改动。
            const changes = buildPatch(draft, original, avatarData, originalAvatar);
            if (Object.keys(changes).length > 0) {
                const choice = await askUseChanges();
                if (choice === "cancel") return;
                if (choice === "discard") {
                    draft = cloneForm(original);
                    draft.apiKey = "";
                    avatarData = originalAvatar;
                }
            }
            step = 3;
            paint();
            return;
        }
        if (step === 3) { step = 4; paint(); }
    };

    const doImport = async (): Promise<void> => {
        if (busy) return;
        error = "";
        busy = true;
        paint();
        const patch = buildPatch(draft, original, avatarData, originalAvatar);
        const progress = showArchiveProgress("导入");
        try {
            const result = await AppService.ImportArchiveWithDraft(info.path, patch);
            progress.done(true);
            // 保姆修正分支：改过身份字段时会尝试“修正而非重写”人格原文。
            // 成功/无改动静默完成；回退原文或软提醒时，先在导入窗里把提示给用户看清再关窗。
            const correction = result?.personaCorrection;
            if (correction?.warning) {
                toast(correction.warning);
                await new Promise((resolve) => window.setTimeout(resolve, 2700));
            }
            await close();
        } catch (e) {
            progress.done(false);
            busy = false;
            error = errText(e);
            // Key 是唯一会在导入时才验证的字段：失败时直接回到第 1 页让用户改，
            // 不必从第 5 页开始一页页往回翻。
            if (/API Key/i.test(error)) step = 0;
            paint();
        }
    };

    function bindStep(): void {
        bindSync();
        document.getElementById("i-cancel")?.addEventListener("click", () => { if (!busy) void close(); });
        document.getElementById("i-back")?.addEventListener("click", back);
        document.getElementById("i-next")?.addEventListener("click", () => void next());
        document.getElementById("i-import")?.addEventListener("click", () => void doImport());
        const rel = document.getElementById("i-relation") as HTMLSelectElement | null;
        const relWrap = document.getElementById("i-relation-custom-wrap");
        rel?.addEventListener("change", () => {
            if (relWrap) relWrap.style.display = rel.value === "自定义" ? "" : "none";
            if (rel.value === "自定义") (document.getElementById("i-relation-custom") as HTMLInputElement | null)?.focus();
        });
        const race = document.getElementById("i-race") as HTMLSelectElement | null;
        const raceCustomLabel = document.getElementById("i-race-custom-label");
        const identityText = document.getElementById("i-identity-text");
        const identityInput = document.getElementById("i-identity") as HTMLInputElement | null;
        race?.addEventListener("change", () => {
            if (raceCustomLabel) raceCustomLabel.style.display = race.value === "其他" ? "" : "none";
            if (identityText) identityText.textContent = identityLabel(race.value);
            if (identityInput) identityInput.placeholder = identityHint(race.value);
            if (race.value === "其他") (document.getElementById("i-race-custom") as HTMLInputElement | null)?.focus();
        });
        const avatar = document.getElementById("i-avatar") as HTMLInputElement | null;
        avatar?.addEventListener("change", () => {
            const file = avatar.files?.[0];
            if (!file) return;
            if (file.size > 3 * 1024 * 1024) { toast("头像不能超过 3 MB"); avatar.value = ""; return; }
            const reader = new FileReader();
            reader.onload = () => {
                collectAll();
                error = "";
                avatarData = String(reader.result || "");
                paint();
            };
            reader.readAsDataURL(file);
        });
        document.getElementById("i-avatar-clear")?.addEventListener("click", () => {
            collectAll();
            error = "";
            avatarData = "";
            paint();
        });
    }

    paint();
}

function renderLoadError(message: string): void {
    app.innerHTML = `
        <div class="create-shell paper-shell import-shell">
            ${titlebarMarkup("导入存档")}
            <div class="paper-stage">
                <div class="paper">
                    <div class="paper-scroll">
                        <header class="paper-head"><h1 class="paper-title">导入存档</h1></header>
                        <div class="paper-alert" role="alert"><p>${esc(message)}</p></div>
                    </div>
                    <div class="paper-foot">
                        <span></span>
                        <button class="paper-btn" id="i-load-close">关闭</button>
                    </div>
                </div>
            </div>
        </div>`;
    bindWindowButtons();
    document.getElementById("i-load-close")?.addEventListener("click", async () => {
        await fadeOutWindow();
        try { await AppService.CloseImportWindow(); } catch { /* ignore */ }
    });
}

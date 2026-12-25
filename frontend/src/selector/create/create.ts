// #BAB主页 · #创建
/** BAB主页：创建新智能体的纸面流程（身份确认 → 智能体生成 2 页 → 智能体档案 → 场景与图标）。 */
import {AppService} from "../../../bindings/betteraibridge";
import type {AgentView, CustomStyleProfile} from "../../panel/shell/types";
import {esc, errText, toast, EMOTION_LABELS} from "../../panel/shell/core";
import {formatSeedValue} from "../../emotion-visual/ui/emotion-display";
import {bindWindowButtons, titlebarMarkup} from "../../panel/shell/chrome";
import {fadeOutWindow, MOTION_MS} from "../../panel/shell/motion";
import {RACES} from "../context";
import {parsePersonaSections, personaGenerationKey, splitPersonaFailure} from "./create-paper";
import {createTrayIconPicker} from "./tray-icon";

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

/**
 * 新建向导的初始草稿。默认接 DeepSeek 最新 Flash（官方模型 ID 是
 * `deepseek-flash`，不是 `deepseek-chat`）；旧配置不受影响。
 * `speechFeature` 是创建页新增的「说话特征」；`voice` 为运行时默认声音，
 * 创建界面不再显示/修改它，但保留该值，不删运行时的语音支持。
 */
export const createDefaultDraft = () => ({
    apiKey: "", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-flash",
    userNickname: "", name: "", gender: "女", race: "正常人类", identity: "", selfName: "我",
    speechFeature: "", relation: "搭档",
    userTitle: "", age: "", height: "", weight: "", likes: "", supplement: "",
    personality: "",
    style: "温柔共情", customStyle: "", voice: "zh-CN-XiaoxiaoNeural",
    customProfile: "",
    // 场景（BAB = 设备本身）。只写入 scene.json，不改人格。
    scene: "BAB",
});

type BusyKind = "" | "test" | "think" | "generate" | "style" | "create";

export function renderCreate() {
    const app = document.getElementById("app")!;
    const draft = createDefaultDraft();
    let step = 0;
    let persona = "";
    // 生成人格时的表单指纹：之后改了影响生成的资料，人格就“过期”，翻页前自动重写。
    let personaSource = "";
    let styleProfile: CustomStyleProfile | null = null;
    let busy: BusyKind = "";
    let error = "";
    let connOk = false;
    let avatarData = "";
    let titleIdeas: string[] = [];
    let lastPaintStep = -1;
    const tray = createTrayIconPicker({onChange: () => { if (step === 4) paint(); }});
    const styleGroups: [string, string, string[]][] = [
        ["网红二创", "二创、网文圈流行的标签，味道重、好演。",
            ["傲娇", "雌小鬼", "软萌夹子", "腹黑", "毒舌", "小恶魔"]],
        ["常规经典", "通用性格，日常聊天最稳的一档。",
            ["温柔共情", "清冷理智", "热烈乐天", "内敛敏感", "直率火爆", "佛系淡然", "强势自律"]],
        ["特殊慎用", "剧情向，不建议日常长聊。",
            ["病娇", "悲观厌世", "偏执研究者"]],
    ];
    const relationPresets = ["搭档", "主人", "朋友", "家人", "恋人", "老师"];

    const runeCount = (value: string) => Array.from(value.trim()).length;
    const currentSource = () => personaGenerationKey(draft);
    const personaStale = () => !!persona && personaSource !== currentSource();
    // 用户一开始改输入，上一轮的错误就不再是“当前问题”：立刻收起提示条
    // （不整页重绘，免得打断输入/丢焦点）。
    const clearError = () => {
        if (!error) return;
        error = "";
        document.querySelector(".paper-alert")?.remove();
    };

    const err = () => {
        if (!error) return "";
        const {head, detail, canUseAnyway} = splitPersonaFailure(error);
        return `<div class="paper-alert" role="alert"><p>${esc(head)}</p>${detail
            ? `<details><summary>查看详情</summary><pre>${esc(detail)}</pre>${canUseAnyway
                ? `<button type="button" class="paper-btn light" id="w-use-detail">仍要使用</button>` : ""}</details>` : ""}</div>`;
    };
    const head = (stepLine: string, title: string, sub = "") => `
        <header class="paper-head">
            <div class="paper-step">${esc(stepLine)}</div>
            <h1 class="paper-title">${esc(title)}</h1>
            ${sub ? `<p class="paper-sub">${esc(sub)}</p>` : ""}
        </header>`;
    const avatarPreview = () => avatarData
        ? `<div class="paper-avatar has-image"><img src="${avatarData}" alt=""/></div>`
        : `<div class="paper-avatar" aria-hidden="true">?</div>`;
    const emotionProfile = () => {
        if (draft.style !== "自定义" || !styleProfile) return "";
        return `<div class="style-profile paper-profile">
            <div class="sp-head"><b>情绪底色</b>
                <span>保姆按您写的脾气配的，不能在界面里改。</span>
                <button type="button" class="mini-btn" id="w-style-regen" ${busy ? "disabled" : ""}>${busy === "style" ? "正在配…" : "重新生成"}</button></div>
            <p class="sp-summary">${esc(styleProfile.summary || "")}</p>
            ${styleProfile.logic ? `<p class="sp-line">${esc(styleProfile.logic)}</p>` : ""}
            <div class="sp-grid">
                ${Object.keys(EMOTION_LABELS).map((key) => {
                    const shown = formatSeedValue(Number(styleProfile?.seeds?.[key] ?? 5000));
                    return `<div class="sp-cell"><span>${EMOTION_LABELS[key]}</span><b>${shown}</b></div>`;
                }).join("")}
            </div>
            <p class="sp-line">理智基线 <b>${styleProfile.reasonHome > 0 ? "+" + styleProfile.reasonHome : styleProfile.reasonHome}</b>
                ${styleProfile.rationale ? `　${esc(styleProfile.rationale)}` : ""}</p>
        </div>`;
    };
    const personaState = (): string => {
        if (busy === "generate") return "正在按前两页的资料写人格，请稍候…";
        if (!persona) return "写好后会生成「我是谁 / 我的性格 / 我和对方的关系 / 我的资料」四节，并自动翻到下一页的档案。";
        if (personaStale()) return "资料有改动，人格还是旧的：点「下一页」会按新资料重新写一遍，也可以现在点「重新生成人格」。";
        return `人格已生成（${runeCount(persona)} 字）。可以翻页看档案，也可以改了资料再重新生成。`;
    };

    const foot = () => {
        const dis = busy ? " disabled" : "";
        const left = step === 0
            ? `<button type="button" class="paper-link" id="w-cancel"${dis}>取消</button>`
            : `<button type="button" class="paper-link" id="w-back"${dis}>上一页</button>`;
        let right = "";
        if (step === 0) {
            right = `<button type="button" class="paper-link next" id="w-next"${dis}>${busy === "test" ? "正在验证…" : "验证并继续"}</button>`;
        } else if (step === 1 || step === 3) {
            right = `<button type="button" class="paper-link next" id="w-next"${dis}>下一页</button>`;
        } else if (step === 2) {
            right = `<button type="button" class="paper-link next" id="w-next"${dis}>${busy === "generate" ? "保姆在写…" : "下一页"}</button>`;
        } else {
            right = `<button type="button" class="paper-btn" id="w-create"${dis}>${busy === "create" ? "正在创建…" : "创建"}</button>`;
        }
        return `<div class="paper-foot">${left}${right}</div>`;
    };

    const paintNow = () => {
        const repaintSameStep = lastPaintStep === step;
        const oldScroll = lastPaintStep === step
            ? (document.querySelector<HTMLElement>(".paper-scroll")?.scrollTop ?? 0) : 0;
        let body = "";
        let scrollClass = "paper-scroll";

        if (step === 0) {
            // 身份确认确认的是“用户身份”：这里只有用户资料与连接配置，
            // 绝不出现头像、名字、性别、种族、身份、自称等智能体字段。
            const current = relationPresets.includes(draft.relation) ? draft.relation : (draft.relation ? "自定义" : "搭档");
            const customRelation = current === "自定义" ? draft.relation : "";
            body = `
                ${head("新建智能体 · 1 / 5", "身份确认", "先确认您是谁，以及 TA 如何找到您。")}
                <section class="form-sec">
                    <h2 class="form-sec-title">连接</h2>
                    <div class="paper-grid">
                        <label class="paper-field full"><span class="paper-label">您的昵称 <em>必填</em></span>
                            <input id="w-nick" class="paper-input" value="${esc(draft.userNickname)}" placeholder="昵称、网名、代号——程序内部只按昵称认识您" autocomplete="off"/></label>
                        <label class="paper-field full"><span class="paper-label">API Key</span>
                            <input id="w-key" class="paper-input" type="password" value="${esc(draft.apiKey)}" placeholder="sk-..." autocomplete="off"/></label>
                        <label class="paper-field"><span class="paper-label">API 地址</span>
                            <input id="w-base" class="paper-input" value="${esc(draft.baseUrl)}" autocomplete="off"/></label>
                        <label class="paper-field"><span class="paper-label">模型</span>
                            <input id="w-model" class="paper-input" value="${esc(draft.model)}" autocomplete="off"/></label>
                    </div>
                    <div class="paper-conn-row">
                        <button type="button" class="paper-btn light" id="w-test" ${busy ? "disabled" : ""}>${busy === "test" ? "验证中…" : "验证一下"}</button>
                        <span class="paper-conn-state${connOk ? " ok" : ""}">${busy === "test" ? "正在验证连接…" : (connOk ? "连接正常，可以继续。" : "继续前会先验证一次连接。")}</span>
                    </div>
                </section>
                <section class="form-sec">
                    <h2 class="form-sec-title">在 TA 眼里</h2>
                    <div class="paper-grid">
                        <label class="paper-field"><span class="paper-label">TA 把您当作</span>
                            <select id="w-relation" class="paper-input">
                                ${relationPresets.map((v) => `<option ${v === current ? "selected" : ""}>${v}</option>`).join("")}
                                <option ${current === "自定义" ? "selected" : ""}>自定义</option>
                            </select></label>
                        <label class="paper-field"><span class="paper-label">TA 叫您 <em>可不填</em></span>
                            <input id="w-title" class="paper-input" value="${esc(draft.userTitle)}" placeholder="您 / 名字，可写多个"/></label>
                        <label class="paper-field full" id="w-relation-custom-wrap" style="${current === "自定义" ? "" : "display:none"}"><span class="paper-label">自定义身份</span>
                            <input id="w-relation-custom" class="paper-input" value="${esc(customRelation)}" placeholder="例如：同班同学、邻居、网友"/></label>
                    </div>
                    <div class="paper-suggest">
                        <button type="button" class="paper-btn light" id="w-think" ${busy ? "disabled" : ""}>${busy === "think" ? "保姆在想…" : "让保姆想几个称呼"}</button>
                        <div class="paper-chips" id="w-chips">${titleIdeas.map((t) => `<button type="button" class="paper-chip" data-title="${esc(t)}">${esc(t)}</button>`).join("")}</div>
                    </div>
                    <p class="paper-hint">称呼可以留空；留空时 TA 会先叫「你」。</p>
                </section>
                <p class="paper-note">创建时退出不保存填写内容。</p>`;
        } else if (step === 1) {
            // 智能体生成·第 1 页：从这里开始创建智能体。声音项不进创建流程，
            // draft.voice 保持默认值不动。
            body = `
                ${head("新建智能体 · 2 / 5", "智能体生成", "第 1 页 / 共 2 页 · 从这里开始创建智能体：先定下 TA 的模样与脾气。")}
                <div class="paper-avatar-row">
                    ${avatarPreview()}
                    <div class="paper-avatar-side">
                        <label class="paper-btn light avatar-pick">选择头像<input id="w-avatar" type="file" accept="image/*" hidden/></label>
                        <p class="paper-hint">方形头像，建议 1:1；不选就留空。图片不超过 3 MB。</p>
                        ${avatarData ? `<button type="button" class="paper-link small" id="w-avatar-clear">移除头像</button>` : ""}
                    </div>
                </div>
                <section class="form-sec">
                    <h2 class="form-sec-title">TA 是谁</h2>
                    <div class="paper-grid">
                        <label class="paper-field"><span class="paper-label">名字 <em>必填</em></span>
                            <input id="w-name" class="paper-input" maxlength="24" value="${esc(draft.name)}" placeholder="例：小满、阿岚、Echo"/></label>
                        <label class="paper-field"><span class="paper-label">性别</span>
                            <select id="w-gender" class="paper-input">
                                ${[["女", "女（她）"], ["男", "男（他）"], ["无性别", "无性别（它）"], ["不设定", "不设定（祂）"]].map(([value, label]) => `<option value="${value}" ${value === draft.gender ? "selected" : ""}>${label}</option>`).join("")}
                            </select></label>
                        <label class="paper-field"><span class="paper-label">种族</span>
                            <select id="w-race" class="paper-input">
                                ${RACES.map((r) => `<option ${(RACES.includes(draft.race) ? r === draft.race : r === "其他") ? "selected" : ""}>${r}</option>`).join("")}
                            </select></label>
                        <label class="paper-field"><span class="paper-label"><span id="w-identity-text">${identityLabel(draft.race)}</span></span>
                            <input id="w-identity" class="paper-input" value="${esc(draft.identity)}" placeholder="${identityHint(draft.race)}"/></label>
                        <label class="paper-field full" id="w-race-custom-label" style="${RACES.includes(draft.race) ? "display:none" : ""}"><span class="paper-label">自定义种族</span>
                            <input id="w-race-custom" class="paper-input" value="${esc(RACES.includes(draft.race) ? "" : draft.race)}" placeholder="例：海底族、梦魇"/></label>
                        <label class="paper-field full"><span class="paper-label">自称 <em>可多个，用 / 分开</em></span>
                            <input id="w-self" class="paper-input" value="${esc(draft.selfName)}" placeholder="我 / 本人 / 本小姐"/></label>
                        <label class="paper-field full"><span class="paper-label">[说话特征] <em>生成说话方式时作「特征」；留空回退「种族·身份」</em></span>
                            <textarea id="w-speech" class="paper-input" rows="2" placeholder="例：语速慢、尾音上扬，爱用「呀」「嘛」收尾；用词客气，很少说重话。">${esc(draft.speechFeature)}</textarea></label>
                    </div>
                </section>
                <section class="form-sec">
                    <h2 class="form-sec-title">TA 的脾气</h2>
                    <div class="paper-grid">
                        <label class="paper-field full"><span class="paper-label">性格底子</span>
                            <select id="w-style" class="paper-input">
                                ${styleGroups.map(([group, , members]) => `<optgroup label="${group}">
                                    ${members.map((s) => `<option ${s === draft.style ? "selected" : ""}>${s}</option>`).join("")}
                                </optgroup>`).join("")}
                                <option ${draft.style === "自定义" ? "selected" : ""}>自定义</option>
                            </select></label>
                        <label class="paper-field full" id="w-custom-wrap" style="${draft.style === "自定义" ? "" : "display:none"}"><span class="paper-label">自定义性格 <em>至少 30 字</em></span>
                            <textarea id="w-custom" class="paper-input" rows="4" placeholder="脾气、说话习惯、被夸/被冷落时怎么反应、忌讳什么…">${esc(draft.customStyle)}</textarea></label>
                    </div>
                    ${emotionProfile()}
                </section>`;
        } else if (step === 2) {
            // 智能体生成·第 2 页：只有详细资料与“生成人格”，不加声音或别的输入区。
            body = `
                ${head("新建智能体 · 3 / 5", "智能体生成", "第 2 页 / 共 2 页 · 这里只补详细资料与「生成人格」；可整页留空。")}
                <section class="form-sec">
                    <div class="paper-grid">
                        <label class="paper-field"><span class="paper-label">年龄</span>
                            <input id="w-age" class="paper-input" value="${esc(draft.age)}"/></label>
                        <label class="paper-field"><span class="paper-label">身高</span>
                            <input id="w-height" class="paper-input" value="${esc(draft.height)}" placeholder="cm"/></label>
                        <label class="paper-field"><span class="paper-label">体重</span>
                            <input id="w-weight" class="paper-input" value="${esc(draft.weight)}" placeholder="kg"/></label>
                        <label class="paper-field"><span class="paper-label">喜好</span>
                            <input id="w-likes" class="paper-input" value="${esc(draft.likes)}" placeholder="喜欢的东西、常做的事"/></label>
                        <label class="paper-field full"><span class="paper-label">补充资料</span>
                            <textarea id="w-supplement" class="paper-input" rows="5" placeholder="经历、说话习惯、禁忌，或者直接粘一段设定">${esc(draft.supplement)}</textarea></label>
                    </div>
                </section>
                <div class="paper-generate">
                    <button type="button" class="paper-btn" id="w-generate" ${busy ? "disabled" : ""}>${busy === "generate" ? "保姆在写…" : (persona ? "重新生成人格" : "生成人格")}</button>
                    <p class="paper-hint" id="w-persona-state">${esc(personaState())}</p>
                </div>`;
        } else if (step === 3) {
            // 最终确认：只读的“智能体档案”，按 docx 版式解析 CompilePersona 的四节。
            scrollClass = "paper-scroll archive-scroll";
            const parts = parsePersonaSections(persona);
            const field = (label: string, value: string) =>
                `<div class="archive-field"><span class="archive-field-k">${esc(label)}：</span><span class="archive-field-v">${esc(value || "")}</span></div>`;
            const cell = (label: string, text: string) =>
                `<div class="archive-cell"><div class="archive-cell-label">${esc(label)}</div>${text ? `<div class="archive-text">${esc(text)}</div>` : ""}</div>`;
            const photo = avatarData
                ? `<div class="archive-photo has-image"><img src="${avatarData}" alt=""/></div>`
                : `<div class="archive-photo"><span>头像</span></div>`;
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
                </div>`;
        } else {
            // 场景与图标：场景留空 = BAB；托盘图标只在这里选一次。创建按钮直接完成并关窗。
            body = `
                ${head("新建智能体 · 5 / 5", "场景与图标", "TA 现在住在哪儿，以及出现在系统托盘里的样子。")}
                <section class="form-sec">
                    <label class="paper-field full"><span class="paper-label">场景 <em>可不填</em></span>
                        <input id="w-scene" class="paper-input" maxlength="24" value="${esc(draft.scene === "BAB" ? "" : draft.scene)}" placeholder="家、住所、房间…（留空就是 BAB，您的设备）" autocomplete="off"/></label>
                </section>
                <p class="paper-hint">默认 BAB 表示您的设备本身；写成具体场景名后，提示词里会多一行「你所在的场景叫「…」」，窗口标题也会跟着换。场景随时可以再换。</p>
                ${tray.render()}
                <div class="paper-scene-skip"><button type="button" class="paper-link small" id="w-scene-skip" ${busy ? "disabled" : ""}>跳过场景，直接用 BAB 创建</button></div>
                <p class="paper-note">点「创建」会直接完成并关闭本窗口，不弹确认框。创建后人格与身份就固定了，在 BAB 里不能再改；不满意只能删掉这个智能体、重新创建。</p>`;
        }

        app.innerHTML = `
            <div class="create-shell paper-shell">
                ${titlebarMarkup("新建智能体")}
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
        // 先挂通用收集，再挂各控件自己的显隐/清状态处理，保证事件顺序是
        // “先把当前屏幕的值收进草稿，再切换界面”。
        bindDraftSync();
        bindStep();
        const sc = document.querySelector<HTMLElement>(".paper-scroll");
        if (sc && oldScroll > 0) sc.scrollTop = oldScroll;
        lastPaintStep = step;
    };

    let stepPaintTimer = 0;
    let stepPaintSeq = 0;
    // 步骤切换：旧页淡出 100ms → 重建新步骤（新 .create-shell 自动淡入 100ms）。
    // 同一步内的 busy/错误重绘仍即时刷新，不制造整页闪烁。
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

    const close = async () => {
        await fadeOutWindow();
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
        draft.speechFeature = (document.getElementById("w-speech") as HTMLTextAreaElement).value.trim();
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
        // 性格底子就是保姆写人格时的“我的性格”材料，也是落盘后的 Agent.Personality。
        // （旧向导只写 Agent.Personality，生成时材料里缺了这一段；这里补上接线。）
        draft.personality = draft.style === "自定义" ? draft.customStyle : draft.style;
        // 声音项不在创建流程里：draft.voice 保持默认，不在这里改写。
    };
    const collectScene = () => {
        const input = document.getElementById("w-scene") as HTMLInputElement | null;
        if (input) draft.scene = input.value.trim() || "BAB";
    };
    // collectAll 读当前屏幕上的所有输入。generate/next/back 与输入框本身
    // 都走这里，重绘不会丢掉还没提交的编辑。
    const collectAll = () => {
        if (document.getElementById("w-nick")) collectKey();
        if (document.getElementById("w-name")) collectBasic();
        if (document.getElementById("w-style")) collectStyle();
        if (document.getElementById("w-age")) collectDetails();
        if (document.getElementById("w-title")) collectTitle();
        if (document.getElementById("w-scene")) collectScene();
    };
    const bindDraftSync = () => {
        const root = document.querySelector(".paper");
        if (!root) return;
        root.querySelectorAll<HTMLElement>("input,select,textarea").forEach((el) => {
            if (el.id === "w-avatar" || el.id === "w-tray-file") return; // 文件选择单独走 FileReader / 压缩流程
            const sync = () => {
                clearError();
                if (el.id === "w-key" || el.id === "w-base" || el.id === "w-model") {
                    // 连接信息一改，之前那次“验证通过”就不再算数；下次翻页会重新验证。
                    connOk = false;
                    const state = document.querySelector(".paper-conn-state");
                    if (state) {
                        state.classList.remove("ok");
                        state.textContent = "继续前会先验证一次连接。";
                    }
                }
                collectAll();
            };
            el.addEventListener("input", sync);
            el.addEventListener("change", sync);
        });
    };

    const testKey = async (advance: boolean) => {
        if (busy) return;
        collectAll();
        error = "";
        if (!draft.userNickname) { error = "先填您的昵称——程序内部只按昵称认识您。"; paint(); return; }
        if (!draft.apiKey) { error = "先填 API Key。"; paint(); return; }
        busy = "test"; connOk = false; paint();
        try {
            await AppService.TestNanny(draft.apiKey, draft.baseUrl, draft.model);
            busy = ""; connOk = true;
            if (advance) step = 1;
            paint();
        } catch (e) {
            busy = ""; connOk = false; error = errText(e); paint();
        }
    };

    const next = async () => {
        if (busy) return;
        error = "";
        collectAll();
        if (step === 0) { await testKey(true); return; }
        if (step === 1) {
            if (!draft.name) { error = "先给智能体取个名字。"; paint(); return; }
            if (!draft.style) { error = "先选一个性格底子。"; paint(); return; }
            if (draft.style === "自定义" && draft.customStyle.replace(/\s/g, "").length < 30) {
                error = "自定义性格至少写 30 字：脾气、说话方式、遇事反应。"; paint(); return;
            }
            step = 2; paint(); return;
        }
        if (step === 2) {
            // 还没生成、生成后又改过会进人格的资料、或自定义性格缺情绪底子：
            // 翻页时先让保姆重写一遍，再进档案，避免看到过期/缺失的人格。
            if (draft.style === "自定义" && draft.customStyle.replace(/\s/g, "").length < 30) {
                error = "自定义性格至少写 30 字：脾气、说话方式、遇事反应。"; step = 1; paint(); return;
            }
            if (!persona || personaStale() || (draft.style === "自定义" && !styleProfile)) {
                await generate(true); return;
            }
            step = 3; paint(); return;
        }
        if (step === 3) {
            if (!persona) { error = "还没有生成人格。"; step = 2; paint(); return; }
            if (personaStale()) { error = "资料改过了，人格还是旧的：先回上一页重新生成。"; step = 2; paint(); return; }
            step = 4; paint(); return;
        }
    };

    const back = () => {
        if (busy) return;
        error = "";
        collectAll();
        if (step > 0) { step -= 1; paint(); }
    };

    const think = async () => {
        if (busy) return;
        collectAll();
        error = "";
        if (!draft.apiKey) { error = "先填好 API Key，才能让保姆想称呼。"; paint(); return; }
        busy = "think"; paint();
        try {
            const raw = await AppService.SuggestTitles(draft) as unknown;
            // 绑定返回 string[]；旧代码 String(array) 会把多个候选用逗号粘成一个。
            const list = (Array.isArray(raw) ? raw : String(raw ?? "").split(/\r?\n/))
                .map((s) => String(s).trim()).filter(Boolean).slice(0, 4);
            titleIdeas = list;
            busy = "";
            if (!titleIdeas.length) error = "保姆没有想出可用的称呼，直接手写一个也行。";
            paint();
        } catch (e) {
            busy = ""; error = errText(e); paint();
        }
    };

    const generate = async (advance: boolean) => {
        if (busy) return;
        collectAll();
        error = "";
        if (!draft.name) { error = "先给智能体取个名字。"; step = 1; paint(); return; }
        if (!draft.style) { error = "先选一个性格底子。"; step = 1; paint(); return; }
        if (draft.style === "自定义" && draft.customStyle.replace(/\s/g, "").length < 30) {
            error = "自定义性格至少写 30 字：脾气、说话方式、遇事反应。"; step = 1; paint(); return;
        }
        const source = currentSource();
        busy = "generate"; paint();
        try {
            const out = String((await AppService.CompilePersona(draft)) ?? "");
            if (!out.trim()) throw new Error("保姆没有写出人格，请再试一次。");
            if (draft.style === "自定义") {
                try {
                    const profile = await AppService.AnalyzeCustomStyle(draft) as unknown as CustomStyleProfile | null;
                    if (!profile) {
                        persona = out; personaSource = source;
                        styleProfile = null; draft.customProfile = "";
                        busy = ""; error = "人物写好了，但情绪底子没生成：保姆这次没有给出数值。再点一次「生成人格」可重试。"; paint(); return;
                    }
                    styleProfile = profile;
                    draft.customProfile = JSON.stringify(profile);
                } catch (e) {
                    // 人格已经写好：保留它，把情绪底子的问题留在本页说清楚，不悄悄吞掉。
                    persona = out; personaSource = source;
                    styleProfile = null; draft.customProfile = "";
                    busy = ""; error = `人物写好了，但情绪底子没生成：${errText(e)}。再点一次「生成人格」可重试。`; paint(); return;
                }
            } else {
                styleProfile = null;
                draft.customProfile = "";
            }
            persona = out;
            personaSource = source;
            busy = "";
            if (advance) step = 3;
            paint();
        } catch (e) {
            busy = ""; error = errText(e); paint();
        }
    };

    const regenerateStyle = async () => {
        if (busy) return;
        collectAll();
        error = "";
        if (draft.style !== "自定义") return;
        if (draft.customStyle.replace(/\s/g, "").length < 30) {
            error = "自定义性格至少写 30 字：脾气、说话方式、遇事反应。"; paint(); return;
        }
        busy = "style"; paint();
        try {
            const profile = await AppService.AnalyzeCustomStyle(draft) as unknown as CustomStyleProfile | null;
            if (!profile) { busy = ""; error = "保姆这次没有给出可用的数值，再试一次。"; paint(); return; }
            styleProfile = profile;
            draft.customProfile = JSON.stringify(profile);
            busy = ""; paint();
        } catch (e) {
            busy = ""; error = errText(e); paint();
        }
    };

    const create = async () => {
        if (busy) return;
        collectAll();
        error = "";
        if (!draft.name) { error = "先给智能体取个名字。"; step = 1; paint(); return; }
        if (!persona) { error = "人物还没生成，先回上一页点「生成人格」。"; step = 2; paint(); return; }
        if (personaStale()) { error = "资料改过了，人格还是旧的：先回上一页重新生成人格。"; step = 2; paint(); return; }
        if (draft.style === "自定义" && !styleProfile) {
            error = "自定义性格还没有情绪底色：回上一页重新生成人格。"; step = 2; paint(); return;
        }
        busy = "create"; paint();
        try {
            const trayChoice = await tray.payload();
            const created = await AppService.CreateAgentFromDraft({
                ...draft,
                trayIcon: trayChoice.trayIcon,
                trayIconData: trayChoice.trayIconData,
            }, persona) as unknown as AgentView;
            // 创建已经成功：头像/场景写失败只提示，不再抛回错误（否则重试会重复创建）。
            if (avatarData) {
                try { await AppService.SetAvatar(created.slug, avatarData); }
                catch (err) { toast(`人物已创建，但头像没写进去：${String(err)}`); }
            }
            // 场景单独落 scene.json；写失败不拦创建，面板里还能再改。
            if (draft.scene && draft.scene !== "BAB") {
                try { await AppService.SetScene(created.slug, draft.scene); }
                catch (err) { toast(`人物已创建，但场景没写进去：${String(err)}`); }
            }
            // 不弹确认框、不设成功页：直接关窗，回到 BAB主页（CloseCreateWindow 会聚焦它）。
            await close();
        } catch (e) {
            busy = ""; error = errText(e); paint();
        }
    };

    function bindStep() {
        document.getElementById("w-cancel")?.addEventListener("click", () => { if (!busy) void close(); });
        document.getElementById("w-back")?.addEventListener("click", back);
        document.getElementById("w-next")?.addEventListener("click", () => void next());
        document.getElementById("w-test")?.addEventListener("click", () => void testKey(false));
        document.getElementById("w-think")?.addEventListener("click", () => void think());
        document.getElementById("w-generate")?.addEventListener("click", () => void generate(true));
        document.getElementById("w-use-detail")?.addEventListener("click", () => {
            const {detail, canUseAnyway} = splitPersonaFailure(error);
            if (!canUseAnyway) return;
            collectAll();
            // 生成失败但原文里有内容：用户主动确认后，直接把它作为人格继续。
            persona = detail;
            personaSource = currentSource();
            styleProfile = null;
            draft.customProfile = "";
            error = "";
            step = 3;
            paint();
        });
        document.getElementById("w-scene-skip")?.addEventListener("click", () => {
            if (busy) return;
            // 清空输入框再走 create()，否则 create() 里的 collectAll 会把刚填的
            // 场景名读回来，覆盖掉“跳过=BAB”的意图。
            const input = document.getElementById("w-scene") as HTMLInputElement | null;
            if (input) input.value = "";
            draft.scene = "BAB";
            void create();
        });
        document.getElementById("w-style-regen")?.addEventListener("click", () => void regenerateStyle());
        document.getElementById("w-create")?.addEventListener("click", () => void create());
        document.querySelectorAll<HTMLButtonElement>(".paper-chip").forEach((chip) => {
            chip.addEventListener("click", () => {
                clearError();
                const input = document.getElementById("w-title") as HTMLInputElement | null;
                if (input) {
                    input.value = chip.dataset.title || chip.textContent || "";
                    draft.userTitle = input.value.trim();
                }
            });
        });
        const style = document.getElementById("w-style") as HTMLSelectElement | null;
        const customWrap = document.getElementById("w-custom-wrap");
        style?.addEventListener("change", () => {
            if (customWrap) customWrap.style.display = style.value === "自定义" ? "" : "none";
            // 换了脾气/改了自定义性格：旧的“情绪底色”不再对应当前输入，先作废。
            if (styleProfile || draft.customProfile) {
                styleProfile = null;
                draft.customProfile = "";
                document.querySelector(".paper .style-profile")?.remove();
            }
            if (style.value === "自定义") (document.getElementById("w-custom") as HTMLTextAreaElement | null)?.focus();
        });
        const customBox = document.getElementById("w-custom") as HTMLTextAreaElement | null;
        customBox?.addEventListener("input", () => {
            // 只摘掉过期的情绪底色卡片，不重绘整页，避免打断输入。
            if (styleProfile || draft.customProfile) {
                styleProfile = null;
                draft.customProfile = "";
                document.querySelector(".paper .style-profile")?.remove();
            }
        });
        const rel = document.getElementById("w-relation") as HTMLSelectElement | null;
        const relWrap = document.getElementById("w-relation-custom-wrap");
        rel?.addEventListener("change", () => {
            if (relWrap) relWrap.style.display = rel.value === "自定义" ? "" : "none";
            if (rel.value === "自定义") (document.getElementById("w-relation-custom") as HTMLInputElement | null)?.focus();
        });
        const race = document.getElementById("w-race") as HTMLSelectElement | null;
        const raceCustomLabel = document.getElementById("w-race-custom-label");
        const identityText = document.getElementById("w-identity-text");
        const identityInput = document.getElementById("w-identity") as HTMLInputElement | null;
        race?.addEventListener("change", () => {
            if (raceCustomLabel) raceCustomLabel.style.display = race.value === "其他" ? "" : "none";
            if (identityText) identityText.textContent = identityLabel(race.value);
            if (identityInput) identityInput.placeholder = identityHint(race.value);
            if (race.value === "其他") (document.getElementById("w-race-custom") as HTMLInputElement | null)?.focus();
        });
        const avatar = document.getElementById("w-avatar") as HTMLInputElement | null;
        avatar?.addEventListener("change", () => {
            const file = avatar.files?.[0];
            if (!file) return;
            if (file.size > 3 * 1024 * 1024) { toast("头像不能超过 3 MB"); avatar.value = ""; return; }
            const reader = new FileReader();
            reader.onload = () => {
                // 重绘前先把当前屏幕的值收进草稿，避免未提交的输入被回滚。
                collectAll();
                clearError();
                avatarData = String(reader.result || "");
                void tray.syncAvatar(avatarData);
                paint();
            };
            reader.readAsDataURL(file);
        });
        document.getElementById("w-avatar-clear")?.addEventListener("click", () => {
            collectAll();
            clearError();
            avatarData = "";
            void tray.syncAvatar("");
            paint();
        });
        if (step === 4) tray.bind(document.querySelector(".paper")!);
    }

    void tray.loadPresets();
    paint();
}

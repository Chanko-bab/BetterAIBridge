/** 选择器：创建表单（人设/外观/模型/语音）与身份字段。 */
import {AppService} from "../../bindings/betteraibridge";
import type {AgentView, CustomStyleProfile} from "../panel/types";
import {esc, errText, toast, EMOTION_LABELS} from "../panel/core";
import {formatSeedValue} from "../emotion-visual/ui/emotion-display";
import {bindWindowButtons, titlebarMarkup} from "../panel/chrome";
import {RACES} from "./context";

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
 */
export const createDefaultDraft = () => ({
    apiKey: "", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-flash",
    userNickname: "", name: "", gender: "女", race: "正常人类", identity: "", selfName: "我", relation: "搭档",
    userTitle: "", age: "", height: "", weight: "", likes: "", supplement: "",
    personality: "",
    style: "温柔共情", customStyle: "", voice: "zh-CN-XiaoxiaoNeural",
    customProfile: "",
    // 场景（BAB = 设备本身）。只写入 scene.json，不改人格。
    scene: "BAB",
});

export function renderCreate() {
    const app = document.getElementById("app")!;
    const draft = createDefaultDraft();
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
    const progress = () => `<div class="wizard-progress">${[0, 1, 2, 3, 4, 5].map((i) =>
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
        } else if (step === 4) {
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
                            const shown = formatSeedValue(Number(styleProfile?.seeds?.[key] ?? 5000));
                            return `<div class="sp-cell"><span>${EMOTION_LABELS[key]}</span><b>${shown}</b></div>`;
                        }).join("")}
                    </div>
                    <p class="sp-line">理智基线 <b>${styleProfile.reasonHome > 0 ? "+" + styleProfile.reasonHome : styleProfile.reasonHome}</b>
                        ${styleProfile.rationale ? `　${esc(styleProfile.rationale)}` : ""}</p>
                </div>` : ""}
                <div class="wizard-actions"><button class="btn ghost" id="w-generate" ${busy ? "disabled" : ""}>${busy ? "保姆在写…" : (persona ? "让其重新整理" : "让保姆整理")}</button>
                    <span class="grow"></span>
                    <button class="btn" id="w-back" ${busy ? "disabled" : ""}>上一步</button>
                    <button class="btn primary" id="w-next" ${busy ? "disabled" : ""}>下一步</button></div>
                ${persona ? `<textarea id="w-persona" class="field-input persona-preview" rows="14">${esc(persona)}</textarea>` : ""}
                ${err()}`;
        } else {
            // 第 6 页：场景。留空 / 跳过 = BAB（用户自己的设备）。
            body = `
                ${head("TA 现在在哪？", "场景可以随时更换，但建议真正该改变时才换。")}
                <div class="wizard-fields">
                    <label class="field-label">场景<input id="w-scene" class="field-input" maxlength="24"
                        value="${esc(draft.scene === "BAB" ? "" : draft.scene)}"
                        placeholder="家、住所、房间…（留空就是 BAB，您的设备）"/></label>
                </div>
                <p class="create-hint">默认 BAB 表示您的设备本身；写成具体场景名后，提示词里会多一行
                    「你所在的场景叫「…」」，窗口标题也会跟着换。</p>
                ${err()}
                <div class="wizard-actions"><button class="btn" id="w-back">上一步</button>
                    <button class="btn ghost" id="w-scene-skip">跳过</button>
                    <button class="btn primary" id="w-create" ${busy ? "disabled" : ""}>完成</button></div>`;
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
    const collectScene = () => {
        const input = document.getElementById("w-scene") as HTMLInputElement | null;
        if (input) draft.scene = input.value.trim() || "BAB";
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
        if (document.getElementById("w-scene")) collectScene();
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
        if (step === 4) { collectStyle(); step = 5; paint(); return; }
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
        if (step === 5) collectScene();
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
        if (!draft.style) { error = "先选一个性格底子。"; paint(); return; }        if (draft.style === "自定义" && draft.customStyle.replace(/\s/g, "").length < 30) {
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
            // 场景单独落 scene.json；写失败不拦创建，面板里还能再改。
            if (draft.scene && draft.scene !== "BAB") {
                try {
                    await AppService.SetScene(created.slug, draft.scene);
                } catch (err) {
                    toast(`人物已创建，但场景没写进去：${String(err)}`);
                }
            }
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
        document.getElementById("w-scene-skip")?.addEventListener("click", () => {
            collectScene();
            draft.scene = "BAB";
            void create();
        });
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

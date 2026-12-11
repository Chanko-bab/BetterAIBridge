from pathlib import Path

path = Path(r"E:\NEWBABprogram\BetterAIBridge\frontend\src\main.ts")
text = path.read_text(encoding="utf-8")
start = text.index("function renderCreate() {")
end = text.index("\nasync function renderDetail()", start)
new = r'''function renderCreate() {
    const draft = {
        apiKey: "", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat",
        userNickname: "", name: "", gender: "女", selfName: "我", relation: "搭档",
        ownerTitle: "你", age: "", height: "", weight: "", likes: "", supplement: "",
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
    const head = (title: string, hint: string) => `
        <div class="wizard-head">
            <div class="create-kicker">NEW AGENT</div>
            <h1 class="create-title">${title}</h1>
            <p class="create-hint">${hint}</p>
        </div>`;
    const avatarPreview = () => avatarData
        ? `<div class="create-avatar has-image"><img src="${avatarData}" alt=""/></div>`
        : `<div class="create-avatar">?</div>`;

    const paint = () => {
        let body = "";
        if (step === 0) {
            body = `
                ${head("先接上大脑", "Key 只用于创建过程中整理人格；确认创建后才写进新智能体。")}
                <div class="wizard-fields">
                    <label class="field-label">您的昵称<input id="w-nick" class="field-input"
                        value="${esc(draft.userNickname)}" placeholder="我该怎么叫你？"/></label>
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
                <p class="create-note">Key 不会写进日志；取消创建就丢弃。</p>`;
        } else if (step === 1) {
            body = `
                ${head("请给您的智能体取个名字", "名字会写进人格第一行，之后也能改。")}
                <div class="create-avatar-row">${avatarPreview()}
                    <label class="btn ghost avatar-pick">选择头像<input id="w-avatar" type="file" accept="image/*" hidden/></label>
                </div>
                <div class="wizard-fields two">
                    <label class="field-label">名字<input id="w-name" class="field-input" maxlength="24"
                        value="${esc(draft.name)}" placeholder="例：小满、阿岚、Echo"/></label>
                    <label class="field-label">性别<select id="w-gender" class="field-input">
                        ${["女", "男", "无性别", "不设定"].map((v) => `<option ${v === draft.gender ? "selected" : ""}>${v}</option>`).join("")}
                    </select></label>
                    <label class="field-label wide">自称（可多个，用 / 分开）<input id="w-self" class="field-input"
                        value="${esc(draft.selfName)}" placeholder="我 / 本人 / 本小姐"/></label>
                </div>
                <p class="create-note">性别只影响代词和一句硬规则，不做声线。</p>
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
            body = `
                ${head("TA 该怎么称呼您？", "可以让保姆想几个，也可以直接写。")}
                <div class="wizard-fields two">
                    <label class="field-label">您和 TA 的关系<select id="w-relation" class="field-input">
                        ${["主人", "朋友", "家人", "恋人", "搭档", "老师"].map((v) => `<option ${v === draft.relation ? "selected" : ""}>${v}</option>`).join("")}
                    </select></label>
                    <label class="field-label">TA 叫您<input id="w-title" class="field-input"
                        value="${esc(draft.ownerTitle)}" placeholder="您 / 大人 / 主人，可写多个"/></label>
                </div>
                <div class="title-row">
                    <button class="btn ghost" id="w-think" ${busy ? "disabled" : ""}>${busy ? "保姆在想…" : "让保姆想"}</button>
                    <div class="title-chips" id="w-chips">${titleIdeas.map((t) => `<button class="chip" data-title="${esc(t)}">${esc(t)}</button>`).join("")}</div>
                </div>
                <label class="confirm-row"><input id="w-confirm" type="checkbox"/> 对，就是这样——称呼写错，智能体以后会一直叫错。</label>
                ${err()}
                <div class="wizard-actions"><button class="btn" id="w-back">上一步</button>
                    <button class="btn primary" id="w-next">下一步</button></div>`;
        } else {
            body = `
                ${head("您需要 TA 是什么样的脾气？", "挑一个底子，或自己写；选完让保姆整理成完整人格。")}
                <div class="wizard-fields two">
                    <label class="field-label wide">底子<select id="w-style" class="field-input">
                        ${styleGroups.map(([group, desc, members]) => `<optgroup label="${group} · ${desc}">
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
                    <button class="btn primary" id="w-create" ${busy || !persona ? "disabled" : ""}>完成</button></div>
                ${persona ? `<textarea id="w-persona" class="field-input persona-preview" rows="14">${esc(persona)}</textarea>` : `<div class="wizard-loading">先点「让保姆整理」生成草稿，生成后「完成」才会亮。</div>`}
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
        draft.relation = (document.getElementById("w-relation") as HTMLSelectElement).value;
        draft.ownerTitle = (document.getElementById("w-title") as HTMLInputElement).value.trim();
    };
    const collectStyle = () => {
        draft.style = (document.getElementById("w-style") as HTMLSelectElement).value;
        const custom = document.getElementById("w-custom") as HTMLTextAreaElement | null;
        if (custom) draft.customStyle = custom.value.trim();
        draft.voice = (document.getElementById("w-voice") as HTMLSelectElement).value;
    };

    const testKey = async (advance: boolean) => {
        collectKey();
        if (!draft.apiKey) { error = "先填 API Key"; paint(); return; }
        busy = true; error = ""; paint();
        try {
            await AppService.TestNanny(draft.apiKey, draft.baseUrl, draft.model);
            busy = false;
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
            if (!draft.ownerTitle) { error = "填一个称呼，或者点「让保姆想」。"; paint(); return; }
            const ok = document.getElementById("w-confirm") as HTMLInputElement;
            if (!ok.checked) { error = "勾一下「对，就是这样」——称呼写错，智能体以后会一直叫错。"; paint(); return; }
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
        collectKey();
        if (!draft.apiKey) { error = "先回第一步验证 Key。"; paint(); return; }
        collectTitle();
        busy = true; error = ""; paint();
        try {
            titleIdeas = String(await AppService.SuggestTitles(draft)).split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 4);
            if (!draft.ownerTitle && titleIdeas[0]) draft.ownerTitle = titleIdeas[0];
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
        const el = document.getElementById("w-persona") as HTMLTextAreaElement | null;
        if (el) persona = el.value.trim();
        if (!persona) { error = "人格内容为空，先让保姆整理"; paint(); return; }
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
'''
path.write_text(text[:start] + new + text[end:], encoding="utf-8")
print("replaced", len(text), "->", len(text[:start] + new + text[end:]))

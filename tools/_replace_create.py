from pathlib import Path

path = Path(r"E:\NEWBABprogram\BetterAIBridge\frontend\src\main.ts")
text = path.read_text(encoding="utf-8")
start = text.index("function renderCreate() {")
end = text.index("\nasync function renderDetail()", start)
new = r'''function renderCreate() {
    const draft = {
        apiKey: "", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat",
        name: "", gender: "女", selfName: "", relation: "", ownerTitle: "你",
        personality: "", age: "", height: "", weight: "", likes: "", supplement: "", style: "安静",
    };
    let step = 0;
    let persona = "";
    let busy = false;
    let error = "";
    let avatarData = "";
    const styles = [
        ["安静", "话不多，先听完再回答。"],
        ["活泼", "愿意接话，情绪明亮。"],
        ["嘴硬心软", "嘴上不饶人，实际会照顾你。"],
        ["温柔", "慢一点，软一点，不催促。"],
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
                ${head("先给保姆一把钥匙", "Key 只用于创建过程中整理人格；确认创建后才写进新智能体。")}
                <div class="wizard-fields">
                    <label class="field-label">API Key<input id="w-key" class="field-input" type="password"
                        value="${esc(draft.apiKey)}" placeholder="sk-..."/></label>
                    <label class="field-label">Base URL<input id="w-base" class="field-input"
                        value="${esc(draft.baseUrl)}"/></label>
                    <label class="field-label">模型<input id="w-model" class="field-input"
                        value="${esc(draft.model)}"/></label>
                </div>
                ${err()}
                <div class="wizard-actions"><button class="btn" id="w-cancel">取消</button>
                    <button class="btn primary" id="w-next" ${busy ? "disabled" : ""}>${busy ? "测试中…" : "测试并继续"}</button></div>
                <p class="create-note">Key 不会写进日志；取消创建就丢弃。</p>`;
        } else if (step === 1) {
            body = `
                ${head("先认识一下", "名字必填，其他都可以之后补。")}
                <div class="create-avatar-row">${avatarPreview()}
                    <label class="btn ghost avatar-pick">选择头像<input id="w-avatar" type="file" accept="image/*" hidden/></label>
                </div>
                <div class="wizard-fields two">
                    <label class="field-label">名字<input id="w-name" class="field-input" maxlength="24"
                        value="${esc(draft.name)}" placeholder="比如：小琛"/></label>
                    <label class="field-label">性别<select id="w-gender" class="field-input">
                        ${["女", "男", "无性别", "不设定"].map((v) => `<option ${v === draft.gender ? "selected" : ""}>${v}</option>`).join("")}
                    </select></label>
                    <label class="field-label">自称<input id="w-self" class="field-input"
                        value="${esc(draft.selfName)}" placeholder="我 / 本小姐"/></label>
                    <label class="field-label">关系<input id="w-relation" class="field-input"
                        value="${esc(draft.relation)}" placeholder="搭档 / 家人"/></label>
                    <label class="field-label">TA 怎么称呼你<input id="w-title" class="field-input"
                        value="${esc(draft.ownerTitle)}" placeholder="你 / 大人"/></label>
                </div>
                ${err()}
                <div class="wizard-actions"><button class="btn" id="w-back">上一步</button>
                    <button class="btn primary" id="w-next">下一步</button></div>`;
        } else if (step === 2) {
            body = `
                ${head("再补一点详细资料", "这部分可跳过，之后在设置里也能改。")}
                <div class="wizard-fields two">
                    <label class="field-label">性格<input id="w-personality" class="field-input"
                        value="${esc(draft.personality)}" placeholder="安静、嘴硬心软"/></label>
                    <label class="field-label">年龄<input id="w-age" class="field-input" value="${esc(draft.age)}"/></label>
                    <label class="field-label">身高<input id="w-height" class="field-input" value="${esc(draft.height)}" placeholder="cm"/></label>
                    <label class="field-label">体重<input id="w-weight" class="field-input" value="${esc(draft.weight)}" placeholder="kg"/></label>
                    <label class="field-label wide">喜好<input id="w-likes" class="field-input"
                        value="${esc(draft.likes)}" placeholder="喜欢的东西、常做的事"/></label>
                    <label class="field-label wide">补充资料<textarea id="w-supplement" class="field-input" rows="4"
                        placeholder="经历、说话习惯、禁忌，或者直接粘一段设定">${esc(draft.supplement)}</textarea></label>
                </div>
                ${err()}
                <div class="wizard-actions"><button class="btn" id="w-back">上一步</button>
                    <button class="btn ghost" id="w-skip">跳过</button>
                    <button class="btn primary" id="w-next">下一步</button></div>`;
        } else if (step === 3) {
            body = `
                ${head("挑一个性格底子", "保姆会按这个方向整理人格。")}
                <div class="style-grid" id="w-styles">
                    ${styles.map(([name, desc]) => `<button class="style-card ${draft.style === name ? "selected" : ""}" data-style="${name}">
                        <b>${name}</b><span>${desc}</span></button>`).join("")}
                </div>
                ${err()}
                <div class="wizard-actions"><button class="btn" id="w-back">上一步</button>
                    <button class="btn primary" id="w-next">交给保姆整理</button></div>`;
        } else {
            body = `
                ${head("保姆整理好了", "确认后再创建；也可以直接改。")}
                ${busy ? `<div class="wizard-loading">保姆正在整理人格…</div>` : `
                    <textarea id="w-persona" class="field-input persona-preview" rows="14">${esc(persona)}</textarea>`}
                ${err()}
                <div class="wizard-actions"><button class="btn" id="w-back" ${busy ? "disabled" : ""}>上一步</button>
                    <button class="btn ghost" id="w-generate" ${busy ? "disabled" : ""}>重新整理</button>
                    <button class="btn primary" id="w-create" ${busy || !persona ? "disabled" : ""}>确认创建</button></div>`;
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
        draft.apiKey = (document.getElementById("w-key") as HTMLInputElement).value.trim();
        draft.baseUrl = (document.getElementById("w-base") as HTMLInputElement).value.trim();
        draft.model = (document.getElementById("w-model") as HTMLInputElement).value.trim();
    };
    const collectBasic = () => {
        draft.name = (document.getElementById("w-name") as HTMLInputElement).value.trim();
        draft.gender = (document.getElementById("w-gender") as HTMLSelectElement).value;
        draft.selfName = (document.getElementById("w-self") as HTMLInputElement).value.trim();
        draft.relation = (document.getElementById("w-relation") as HTMLInputElement).value.trim();
        draft.ownerTitle = (document.getElementById("w-title") as HTMLInputElement).value.trim();
    };
    const collectDetails = () => {
        draft.personality = (document.getElementById("w-personality") as HTMLInputElement).value.trim();
        draft.age = (document.getElementById("w-age") as HTMLInputElement).value.trim();
        draft.height = (document.getElementById("w-height") as HTMLInputElement).value.trim();
        draft.weight = (document.getElementById("w-weight") as HTMLInputElement).value.trim();
        draft.likes = (document.getElementById("w-likes") as HTMLInputElement).value.trim();
        draft.supplement = (document.getElementById("w-supplement") as HTMLTextAreaElement).value.trim();
    };

    const next = async () => {
        error = "";
        if (step === 0) {
            collectKey();
            if (!draft.apiKey) { error = "先填 API Key"; paint(); return; }
            busy = true; paint();
            try {
                await AppService.TestNanny(draft.apiKey, draft.baseUrl, draft.model);
                busy = false; step = 1; paint();
            } catch (e) {
                busy = false; error = String(e); paint();
            }
            return;
        }
        if (step === 1) {
            collectBasic();
            if (!draft.name) { error = "先起个名字"; paint(); return; }
            step = 2; paint(); return;
        }
        if (step === 2) {
            collectDetails(); step = 3; paint(); return;
        }
        if (step === 3) {
            step = 4; paint(); void generate(); return;
        }
    };

    const back = () => {
        error = "";
        if (step === 2) collectDetails();
        if (step === 1) collectBasic();
        if (step === 4) {
            const el = document.getElementById("w-persona") as HTMLTextAreaElement | null;
            if (el) persona = el.value;
        }
        if (step > 0) { step -= 1; paint(); }
    };

    const generate = async () => {
        if (busy) return;
        busy = true; error = ""; paint();
        try {
            persona = String(await AppService.CompilePersona(draft));
            busy = false; paint();
        } catch (e) {
            busy = false; error = String(e); paint();
        }
    };

    const create = async () => {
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
        document.getElementById("w-skip")?.addEventListener("click", () => { collectDetails(); step = 3; paint(); });
        document.getElementById("w-generate")?.addEventListener("click", () => void generate());
        document.getElementById("w-create")?.addEventListener("click", () => void create());
        document.getElementById("w-persona")?.addEventListener("input", (e) => {
            persona = (e.target as HTMLTextAreaElement).value;
        });
        document.querySelectorAll<HTMLButtonElement>(".style-card").forEach((btn) => {
            btn.addEventListener("click", () => {
                draft.style = btn.dataset.style || "安静";
                document.querySelectorAll(".style-card").forEach((x) => x.classList.remove("selected"));
                btn.classList.add("selected");
                error = "";
            });
        });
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

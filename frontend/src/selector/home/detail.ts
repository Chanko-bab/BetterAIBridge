// #BAB主页 · #主页
/** BAB主页：智能体档案确认页（与创建第 3 步同一张只读档案纸）。 */
import {AppService} from "../../../bindings/betteraibridge";
import type {AgentView} from "../../panel/shell/types";
import {esc, toast} from "../../panel/shell/core";
import {bindWindowButtons, titlebarMarkup} from "../../panel/shell/chrome";
import {fadeOutWindow} from "../../panel/shell/motion";
import {initialSlug} from "../context";
import {parsePersonaSections} from "../create/create-paper";

const app = document.getElementById("app")!;

export async function renderDetail() {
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
    const persona = (agent.persona || "").trim();
    const parts = parsePersonaSections(persona);
    const hasParts = Boolean(parts.who || parts.personality || parts.relation || parts.profile);
    const field = (label: string, value: string): string =>
        `<div class="archive-field"><span class="archive-field-k">${esc(label)}：</span><span class="archive-field-v">${esc(value || "")}</span></div>`;
    const cell = (label: string, text: string): string =>
        `<div class="archive-cell"><div class="archive-cell-label">${esc(label)}</div>${text ? `<div class="archive-text">${esc(text)}</div>` : ""}</div>`;
    const photo = agent.avatarData
        ? `<div class="archive-photo has-image"><img src="${agent.avatarData}" alt=""/></div>`
        : `<div class="archive-photo"><span>头像</span></div>`;
    const fallback = !hasParts
        ? `<section class="archive-sec"><h2 class="archive-sec-title">人格原文</h2><div class="archive-text">${esc(persona || "（还没有人格原文）")}</div></section>`
        : "";
    app.innerHTML = `
        <div class="create-shell paper-shell detail-archive-shell">
            ${titlebarMarkup("智能体档案")}
            <div class="paper-stage">
                <div class="paper">
                    <div class="paper-scroll archive-scroll">
                        <div class="archive">
                            <header class="paper-head archive-head"><h1 class="paper-title">智能体档案</h1></header>
                            <div class="archive-top">
                                ${photo}
                                <div class="archive-fields">
                                    ${field("姓名", agent.name || "")}
                                    ${field("性别", agent.gender || "")}
                                    ${field("种族", agent.race || "")}
                                    ${field("身份", agent.identity || "")}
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
                        </div>
                    </div>
                    <div class="paper-foot">
                        <span></span>
                        <button class="paper-btn" id="detail-close">关闭</button>
                    </div>
                </div>
            </div>
        </div>
    `;
    bindWindowButtons();
    document.getElementById("detail-close")!.addEventListener("click", async () => {
        await fadeOutWindow();
        try {
            await AppService.CloseDetailWindow();
        } catch (err) {
            toast(String(err));
        }
    });
}

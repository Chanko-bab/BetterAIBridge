/** 选择器：智能体详情窗（只读事实 + 打开面板）。 */
import {AppService} from "../../bindings/betteraibridge";
import type {AgentView} from "../panel/types";
import {esc, toast} from "../panel/core";
import {avatarMarkup, bindWindowButtons, titlebarMarkup} from "../panel/chrome";
import {initialSlug} from "./context";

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




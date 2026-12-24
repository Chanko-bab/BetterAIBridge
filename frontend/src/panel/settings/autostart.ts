// #控制面板 · #设置
// 设置 · 自启：每个智能体自己的开关。打开 BAB主页时，BAB 会拉起
// 已开启自启且未在运行的智能体；已在运行的只会被叫到前面。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";
import type {AgentView} from "../shell/types";
import type {SettingsCtx} from "./context";

const statusText = (on: boolean): string =>
    on
        ? "已开启：下次打开 BAB 时，会自动启动这个智能体（已在运行则只显示窗口）。"
        : "已关闭：打开 BAB 时不会自动启动这个智能体；仍可在这里或BAB主页手动打开。";

export const autostartSection = (ctx: SettingsCtx): string => {
    const on = !!ctx.agent?.autoStart;
    return `
        <div class="card" id="agent-autostart-card">
            <h2 class="card-title">自启</h2>
            <div class="settings-row">
                <div>
                    <div class="settings-label">打开 BAB 时自动启动这个智能体</div>
                    <div class="settings-hint">只对本智能体生效，默认关闭。和 BAB主页「设置」里的“开机自启 BAB”是两项独立设置：那一项管 BAB 本身，这里管 BAB 起来后要不要拉起这个智能体。</div>
                </div>
                <div class="check-row">
                    <label><input id="agent-autostart" type="checkbox" ${on ? "checked" : ""}/> 自启</label>
                </div>
            </div>
            <p class="muted" id="agent-autostart-status">${esc(statusText(on))}</p>
        </div>`;
};

export const bindAutostart = (ctx: SettingsCtx): void => {
    const box = document.getElementById("agent-autostart") as HTMLInputElement | null;
    const status = document.getElementById("agent-autostart-status");
    if (!box || !status) return;
    let busy = false;
    box.addEventListener("change", async () => {
        if (busy) return;
        busy = true;
        const want = box.checked;
        box.disabled = true;
        status.textContent = "保存中…";
        try {
            const updated = await AppService.SetAgentAutoStart(ctx.slug, want) as unknown as AgentView;
            const saved = !!updated.autoStart;
            ctx.agent = updated;
            box.checked = saved;
            status.textContent = statusText(saved);
            toast(saved ? "已开启自启：下次打开 BAB 会自动启动这个智能体" : "已关闭自启");
        } catch (err) {
            box.checked = !want;
            status.textContent = statusText(!want);
            toast(`保存自启设置失败：${String(err)}`);
        } finally {
            box.disabled = false;
            busy = false;
        }
    });
};

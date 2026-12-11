import {esc} from "./core";
import type {PanelCtx} from "./shell";

// 服务页：只读地展示内核/耳目/语音等服务的在线状态。
export const renderServicesPage = (ctx: PanelCtx): void => {
    const {body, runtime, agent} = ctx;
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

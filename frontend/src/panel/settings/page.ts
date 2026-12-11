// 设置页组装：页头动作 + 八个区，只负责拼装与接线，业务都在各 section 模块里。
import {AppService} from "../../../bindings/betteraibridge";
import {errText, esc, toast} from "../core";
import type {PanelCtx} from "../shell";
import type {PackRow} from "../types";
import {makeSettingsCtx} from "./context";
import {bindProfile, profileSection} from "./profile";
import {bindScene, sceneSection} from "./scene";
import {bindModel, modelSection} from "./model";
import {bindEmotion, emotionSection} from "./emotion";
import {bindVoice, voiceSection} from "./voice";
import {bindMemory, memorySection} from "./memory";
import {bindBridge, bridgeSection} from "./bridge";
import {showSettingsDetail} from "./detail";

const runtimeSection = (ctx: PanelCtx): string => {
    const {runtime} = ctx;
    const agent = ctx.agent;
    return `
        <div class="card">
            <h2 class="card-title">运行时</h2>
            <div class="kv-grid">
                <div><span>PID</span><b>${runtime ? runtime.pid : "读不到"}</b></div>
                <div><span>数据根</span><b class="path-cell">${esc(runtime?.dataRoot || agent?.dataRoot || "")}</b></div>
                <div><span>智能体目录</span><b class="path-cell">${esc(runtime?.agentRoot || "")}</b></div>
                <div><span>模式</span><b>${runtime ? esc(runtime.mode) : "agent"}</b></div>
            </div>
        </div>`;
};

const downloadsButton = (): void => {
    document.getElementById("downloads-open")!.addEventListener("click", async () => {
        try {
            await AppService.OpenDownloadsWindow();
        } catch (err) {
            toast(errText(err));
        }
    });
    void (async () => {
        // 有下载在跑时给按钮加一个点，省得用户不知道下载器里还有事。
        try {
            const rows = await AppService.Packs() as unknown as PackRow[];
            if (rows.some((p) => p.status === "downloading")) {
                const btn = document.getElementById("downloads-open");
                if (btn) btn.textContent = "下载 ●";
            }
        } catch {
            // 读不到就保持普通按钮。
        }
    })();
};

export const renderSettingsPage = (ctx: PanelCtx): void => {
    const reload = () => renderSettingsPage(ctx);
    const settings = makeSettingsCtx(ctx, reload);

    ctx.pageActions.innerHTML = `
        <button class="btn ghost" id="downloads-open">下载</button>
        <button class="btn" id="settings-detail">查看详情</button>
    `;
    downloadsButton();
    document.getElementById("settings-detail")!.addEventListener("click", () => void showSettingsDetail(ctx, reload));

    ctx.body.innerHTML = [
        profileSection(ctx),
        sceneSection(settings),
        modelSection(),
        emotionSection(settings),
        voiceSection(),
        memorySection(),
        bridgeSection(),
        runtimeSection(ctx),
    ].join("");

    bindProfile(ctx, reload);
    bindScene(settings);
    bindModel();
    bindEmotion(settings);
    bindVoice();
    bindMemory();
    bindBridge();
};

import {AppService} from "../../bindings/betteraibridge";
import {toast, pageErrorCard} from "./core";
import {buildShell} from "./shell";
import {renderChatPage, stopProactiveLoop} from "./chat";
import {renderServicesPage} from "./services";
import {renderModsPage} from "./mods";
import {renderSettingsPage} from "./settings";
import {renderAppearancePage} from "./appearance";
import {renderLogsPage, stopLogsPoll} from "./logs";
import {parkLive2D, renderLive2DPage} from "./live2d";
import {prefetchLive2D} from "../live2d-stage";
import type {AgentView, PageKey, RuntimeInfo} from "./types";

// 控制面板的路由：建外壳、登记侧栏、按页签派发到各页模块。
export const PAGES = [
    ["chat", "聊天"],
    ["services", "服务"],
    ["mods", "模组"],
    ["settings", "设置"],
    ["live2d", "立绘"],
    ["appearance", "外观"],
    ["logs", "日志"],
] as const satisfies readonly (readonly [PageKey, string])[];

export type AgentMountInput = {
    app: HTMLElement;
    agent: AgentView | null;
    runtime: RuntimeInfo | null;
    initialName: string;
    initialSlug: string;
    initialPage: PageKey;
};

// 每个页签自己负责"离开时"要收的摊子：聊天停轮询、日志停轮询、
// 立绘卸舞台。集中登记，切页时只跑上一个页签的 leave。
export const PAGE_LEAVE: Partial<Record<PageKey, () => void>> = {
    chat: stopProactiveLoop,
    live2d: parkLive2D,
    logs: stopLogsPoll,
};

export function mountAgentPanel(input: AgentMountInput): void {
    const {app, agent, runtime, initialName, initialSlug, initialPage} = input;
    const ctx = buildShell({app, agent, runtime, initialName, initialSlug, pages: PAGES});
    const {title, desc, body, panelHead, pageActions, panelMain} = ctx;

    const renderChat = () => renderChatPage(ctx);
    const renderServices = () => renderServicesPage(ctx);
    const renderMods = () => renderModsPage(ctx);
    const renderSettings = () => renderSettingsPage(ctx);
    const renderAppearance = () => renderAppearancePage(ctx);
    const renderLogs = () => renderLogsPage(ctx);
    let currentPage: PageKey | null = null;
    const renderPage = (key: PageKey) => {
        const label = PAGES.find(([k]) => k === key)?.[1] || "聊天";
        title.textContent = label;
        if (currentPage) PAGE_LEAVE[currentPage]?.();
        currentPage = key;
        panelMain.scrollTop = 0;
        panelHead.style.display = key === "chat" ? "none" : "";
        pageActions.innerHTML = "";
        panelMain.classList.toggle("chat-mode", key === "chat");
        document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.page === key);
        });
        // 单页异常不升级成白屏：同步抛出和异步 reject 都落到兜底卡片。
        const fail = (err: unknown) => {
            body.innerHTML = pageErrorCard(label, err);
            body.querySelector<HTMLButtonElement>("[data-page-retry]")
                ?.addEventListener("click", () => renderPage(key));
        };
        const run = (fn: () => void | Promise<void>) => {
            try {
                const ret = fn();
                if (ret && typeof (ret as Promise<void>).catch === "function") {
                    void (ret as Promise<void>).catch(fail);
                }
            } catch (err) {
                fail(err);
            }
        };
        if (key === "chat") {
            desc.textContent = `和「${ctx.name}」的窗口`;
            run(renderChat);
        } else if (key === "services") {
            desc.textContent = "这个智能体的内核、耳目和语音";
            run(renderServices);
        } else if (key === "mods") {
            desc.textContent = "";
            run(renderMods);
        } else if (key === "settings") {
            desc.textContent = "";
            run(renderSettings);
        } else if (key === "live2d") {
            desc.textContent = "给这个智能体一个能动的身体";
            run(() => renderLive2DPage(ctx));
        } else if (key === "appearance") {
            desc.textContent = "这个控制面板的外观";
            run(renderAppearance);
        } else {
            desc.textContent = "这个智能体的控制面板日志";
            run(renderLogs);
        }
        body.classList.remove("page-in");
        void body.offsetWidth;
        body.classList.add("page-in");
    };

    document.getElementById("side-quit")!.addEventListener("click", async () => {
        if (!window.confirm(`退出「${ctx.name}」的控制面板？\n数据会保留，下次还能从启动器打开。`)) return;
        try {
            await AppService.QuitControl();
        } catch (err) {
            toast(String(err));
        }
    });
    document.querySelectorAll<HTMLButtonElement>(".nav-item[data-page]").forEach((btn) => {
        btn.addEventListener("click", () => renderPage((btn.dataset.page || "chat") as PageKey));
        // 悬停立绘页签就预取 1.2 MB 引擎（本地资源，省掉点开后的解析等待）。
        if (btn.dataset.page === "live2d") btn.addEventListener("pointerenter", prefetchLive2D);
    });
    window.addEventListener("keydown", (event) => {
        if (!event.altKey || !/^[1-7]$/.test(event.key)) return;
        const page = PAGES[Number(event.key) - 1];
        if (page) {
            event.preventDefault();
            renderPage(page[0]);
        }
    });

    const reopen = sessionStorage.getItem("bab.reopenLive2d") === "1";
    if (reopen) sessionStorage.removeItem("bab.reopenLive2d");
    renderPage(reopen ? "live2d" : initialPage);
}

import {AppService} from "../../bindings/betteraibridge";
import {toast, pageErrorCard} from "./core";
import {buildShell} from "./shell";
import {renderChatPage, disposeChatPage} from "./chat";
import {renderServicesPage} from "./services";
import {renderModsPage} from "./mods";
import {renderModulePage} from "./module/page";
import {renderSettingsPage} from "./settings";
import {renderAppearancePage} from "./appearance";
import {renderLogsPage, stopLogsPoll} from "./logs";
import {parkLive2D, renderLive2DPage} from "./live2d";
import {prefetchLive2D} from "../live2d-stage";
import type {AgentView, NavTarget, PageKey, RuntimeInfo} from "./types";

// 控制面板的路由：建外壳、登记菜单栏、按页签或模组页派发。
// 固定页只有这七个；模组页是动态页（{module:id}），标题与内容都属于那个 PBAB。
export const PAGES = [
    ["chat", "聊天"],
    ["services", "服务"],
    ["mods", "PBAB"],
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

// 路由目标归一：固定页 key，或模组页 id。
export const isModuleTarget = (target: NavTarget): target is { module: string } =>
    typeof target === "object" && target !== null && "module" in target;

export const fixedPageOf = (target: NavTarget): PageKey | null =>
    isModuleTarget(target) ? null : target;

// 每个固定页自己负责"离开时"要收的摊子：聊天停轮询、日志停轮询、
// 立绘卸舞台。集中登记，切页时只跑上一个固定页的 leave。
export const PAGE_LEAVE: Partial<Record<PageKey, () => void>> = {
    chat: disposeChatPage,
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

    let currentKey: PageKey | null = null;
    let currentModule: string | null = null;

    const markActive = (target: NavTarget): void => {
        document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
            if (isModuleTarget(target)) {
                btn.classList.toggle("active", btn.dataset.module === target.module);
            } else {
                btn.classList.toggle("active", btn.dataset.page === target);
            }
        });
    };

    const renderPage = (target: NavTarget): void => {
        const fixed = fixedPageOf(target);
        const label = fixed ? (PAGES.find(([k]) => k === fixed)?.[1] || "聊天") : "模组";
        if (fixed) title.textContent = label;
        if (currentKey) PAGE_LEAVE[currentKey]?.();
        currentKey = fixed;
        currentModule = isModuleTarget(target) ? target.module : null;
        panelMain.scrollTop = 0;
        panelHead.style.display = fixed === "chat" ? "none" : "";
        pageActions.innerHTML = "";
        panelMain.classList.toggle("chat-mode", fixed === "chat");
        markActive(target);
        // 单页异常不升级成白屏：同步抛出和异步 reject 都落到兜底卡片。
        const fail = (err: unknown) => {
            body.innerHTML = pageErrorCard(label, err);
            body.querySelector<HTMLButtonElement>("[data-page-retry]")
                ?.addEventListener("click", () => renderPage(target));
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
        if (isModuleTarget(target)) {
            desc.textContent = "";
            run(() => renderModulePage(ctx, target.module));
        } else if (fixed === "chat") {
            desc.textContent = `和「${ctx.name}」的窗口`;
            run(renderChat);
        } else if (fixed === "services") {
            desc.textContent = "这个智能体的内核、耳目和语音";
            run(renderServices);
        } else if (fixed === "mods") {
            desc.textContent = "";
            run(renderMods);
        } else if (fixed === "settings") {
            desc.textContent = "";
            run(renderSettings);
        } else if (fixed === "live2d") {
            desc.textContent = "给这个智能体一个能动的身体";
            run(() => renderLive2DPage(ctx));
        } else if (fixed === "appearance") {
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

    // 页面代码（PBAB 列表、模组页、菜单栏）通过 ctx.navigate 跳转。
    ctx.navigate = renderPage;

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
    // 绑定的模组被解绑/卸载后，当前模组页失效：回 PBAB 页。
    window.addEventListener("bab:modules-changed", () => {
        if (!currentModule) return;
        void AppService.ListModules()
            .then((mods) => {
                const mine = (mods as unknown as { id: string; boundToMe?: boolean; mode?: string }[])
                    .some((m) => m.id === currentModule && (m.boundToMe || (m.mode || "").toLowerCase() === "shared"));
                if (!mine) renderPage("mods");
            })
            .catch(() => {});
    });

    const reopen = sessionStorage.getItem("bab.reopenLive2d") === "1";
    if (reopen) sessionStorage.removeItem("bab.reopenLive2d");
    renderPage(reopen ? "live2d" : initialPage);
}

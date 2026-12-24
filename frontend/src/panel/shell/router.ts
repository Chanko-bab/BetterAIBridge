// #控制面板 · #外壳
import {AppService} from "../../../bindings/betteraibridge";
import {pageErrorCard} from "./core";
import {buildShell} from "./shell";
import {closeWindowWithFade, MOTION_MS, waitMotion} from "./motion";
import {renderChatPage, disposeChatPage} from "../chat/page";
import {renderModsPage} from "../mods/page";
import {renderModulePage} from "../module/page";
import {renderSettingsPage} from "../settings/page";
import {disposeScenePop} from "../settings/scene";
import {renderAppearancePage} from "../appearance/page";
import {renderLogsPage, stopLogsPoll} from "../logs/page";
import {renderRelationsPage} from "../relations/page";
import {renderNotesPage} from "../notes/page";
import {disposeFolderPage, renderFolderPage} from "../folder/page";
import {parkLive2D, renderLive2DPage} from "../live2d/page";
import {prefetchLive2D} from "../../live2d-stage";
import type {AgentView, NavTarget, PageKey, RuntimeInfo} from "./types";

// 控制面板的路由：建外壳、按三层菜单登记入口、按页签或模组页派发。
// 菜单分三段：上（智能体自己的页）、中（绑定/选中它的模组入口）、下（面板设置与日志）。
export const NAV_UPPER = [
    ["chat", "聊天"],
    ["relations", "关系网"],
    ["notes", "记事本"],
    ["folder", "文件夹"],
    ["live2d", "立绘"],
    ["mods", "PBAB"],
] as const satisfies readonly (readonly [PageKey, string])[];

export const NAV_LOWER = [
    ["settings", "设置"],
    ["appearance", "外观界面"],
    ["logs", "日志"],
] as const satisfies readonly (readonly [PageKey, string])[];

// 快捷键与标题查表共用一组；上栏 1–5，下栏 6–8。
export const PAGES = [...NAV_UPPER, ...NAV_LOWER] as const satisfies readonly (readonly [PageKey, string])[];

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
// 立绘卸舞台、设置收掉挂到 <html> 下的场景气泡。集中登记，切页时只跑上一个固定页的 leave。
export const PAGE_LEAVE: Partial<Record<PageKey, () => void>> = {
    chat: disposeChatPage,
    live2d: parkLive2D,
    logs: stopLogsPoll,
    settings: disposeScenePop,
    folder: disposeFolderPage,
};

export function mountAgentPanel(input: AgentMountInput): void {
    const {app, agent, runtime, initialName, initialSlug, initialPage} = input;
    const ctx = buildShell({app, agent, runtime, initialName, initialSlug, nav: {upper: NAV_UPPER, lower: NAV_LOWER}});
    const {title, desc, body, panelHead, pageActions, panelMain} = ctx;

    const renderChat = () => renderChatPage(ctx);
    const renderMods = () => renderModsPage(ctx);
    const renderSettings = () => renderSettingsPage(ctx);
    const renderAppearance = () => renderAppearancePage(ctx);
    const renderLogs = () => renderLogsPage(ctx);
    const renderRelations = () => renderRelationsPage(ctx);
    const renderNotes = () => renderNotesPage(ctx);
    const renderFolder = () => renderFolderPage(ctx);

    let currentKey: PageKey | null = null;
    let currentModule: string | null = null;
    let hasRendered = false;
    let transitioning = false;
    let desiredTarget: NavTarget | null = null;
    let renderSeq = 0;

    const markActive = (target: NavTarget): void => {
        document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
            if (isModuleTarget(target)) {
                btn.classList.toggle("active", btn.dataset.module === target.module);
            } else {
                btn.classList.toggle("active", btn.dataset.page === target);
            }
        });
    };

    // 中菜单栏会在「模组启用/停用」后重建；重建时把当前页重新点亮。
    ctx.markActiveCurrent = () => {
        if (currentModule) markActive({module: currentModule});
        else if (currentKey) markActive(currentKey);
    };

    const performPage = (target: NavTarget): void => {
        const fixed = fixedPageOf(target);
        const label = fixed ? (PAGES.find(([k]) => k === fixed)?.[1] || "聊天") : "模组";
        if (fixed) title.textContent = label;
        currentKey = fixed;
        currentModule = isModuleTarget(target) ? target.module : null;
        panelMain.scrollTop = 0;
        panelHead.style.display = fixed === "chat" ? "none" : "";
        pageActions.innerHTML = "";
        panelMain.classList.toggle("chat-mode", fixed === "chat");
        markActive(target);
        // 单页异常不升级成白屏：同步抛出和异步 reject 都落到兜底卡片。
        const seq = ++renderSeq;
        const fail = (err: unknown) => {
            if (seq !== renderSeq) return;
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
        } else if (fixed === "relations") {
            desc.textContent = "";
            run(renderRelations);
        } else if (fixed === "notes") {
            desc.textContent = "";
            run(renderNotes);
        } else if (fixed === "folder") {
            desc.textContent = "这个智能体自己的目录；模组物料与依赖不放在这里。";
            run(renderFolder);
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
        } else if (fixed === "logs") {
            desc.textContent = "这个智能体的控制面板日志";
            run(renderLogs);
        } else {
            desc.textContent = "";
            run(renderMods);
        }
    };

    // 统一转场：旧页先完整显示着淡出（同时先 flush/清理旧页状态），再替换 DOM，新页淡入。
    // 淡出/淡入各 150ms（保姆栏收起 300ms 的一半）；中途点别的页只保留最新目标，绝不叠页或留下旧定时器。
    const transitionTo = async (target: NavTarget): Promise<void> => {
        if (!hasRendered) {
            performPage(target);
            hasRendered = true;
            panelMain.classList.remove("page-leaving");
            panelMain.classList.add("page-in");
            await waitMotion(MOTION_MS);
            panelMain.classList.remove("page-in");
            return;
        }
        panelMain.classList.remove("page-in");
        panelMain.classList.add("page-leaving");
        try {
            if (currentKey) PAGE_LEAVE[currentKey]?.();
        } catch {
            // 旧页清理失败不把整窗锁死在淡出状态。
        }
        await waitMotion(MOTION_MS);
        panelMain.classList.remove("page-leaving");
        let next = target;
        if (desiredTarget) {
            next = desiredTarget;
            desiredTarget = null;
        }
        performPage(next);
        panelMain.classList.add("page-in");
        await waitMotion(MOTION_MS);
        panelMain.classList.remove("page-in");
    };

    const renderPage = (target: NavTarget): void => {
        desiredTarget = target;
        if (transitioning) return;
        transitioning = true;
        void (async () => {
            try {
                while (desiredTarget) {
                    const target = desiredTarget;
                    desiredTarget = null;
                    await transitionTo(target);
                }
            } finally {
                transitioning = false;
            }
        })();
    };

    // 页面代码（PBAB 列表、模组页、菜单栏）通过 ctx.navigate 跳转。
    ctx.navigate = renderPage;

    document.getElementById("side-quit")!.addEventListener("click", async () => {
        if (!window.confirm(`退出「${ctx.name}」的控制面板？\n数据会保留，下次还能从 BAB主页打开。`)) return;
        closeWindowWithFade(() => AppService.QuitControl());
    });
    document.querySelectorAll<HTMLButtonElement>(".nav-item[data-page]").forEach((btn) => {
        btn.addEventListener("click", () => renderPage((btn.dataset.page || "chat") as PageKey));
        // 悬停立绘页签就预取 1.2 MB 引擎（本地资源，省掉点开后的解析等待）。
        if (btn.dataset.page === "live2d") btn.addEventListener("pointerenter", prefetchLive2D);
    });
    window.addEventListener("keydown", (event) => {
        if (!event.altKey || !/^[1-9]$/.test(event.key)) return;
        const page = PAGES[Number(event.key) - 1];
        if (page) {
            event.preventDefault();
            renderPage(page[0]);
        }
    });
    // 模组被卸载（列表里没了）才回 PBAB 页；启用/停用/解绑都不该把用户弹走。
    // 早前用「是否仍属于我」判断，启用的瞬间绑定状态在异步写入，会概率性误判为“不属于我”。
    window.addEventListener("bab:modules-changed", () => {
        if (!currentModule) return;
        void AppService.ListModules()
            .then((mods) => {
                const still = (mods as unknown as { id: string }[]).some((m) => m.id === currentModule);
                if (!still) renderPage("mods");
            })
            .catch(() => {});
    });

    const reopen = sessionStorage.getItem("bab.reopenLive2d") === "1";
    if (reopen) sessionStorage.removeItem("bab.reopenLive2d");
    renderPage(reopen ? "live2d" : initialPage);
}

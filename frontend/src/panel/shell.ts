/**
 * 面板外壳：标题栏与窗口按钮、菜单栏三段（上=头像/名字/五页面、中=已绑定 PBAB 入口、下=外观/日志/退出），
 * 以及品牌名（BAB 显示产品名，自定义场景显示场景名）。中段随模块绑定变化刷新，只给入口不给语义。
 */
import {AppService} from "../../bindings/betteraibridge";
import type {Live2DStageHandle} from "../live2d-stage";
import {avatarMarkup, bindWindowButtons, titlebarMarkup} from "./chrome";
import {esc} from "./core";
import type {AgentView, ChatMessage, PageKey, RuntimeInfo} from "./types";

// 控制面板外壳：标题栏、侧栏、主区域骨架 + 主题/字号/背景。
// 页面代码通过 PanelCtx 读这些共享对象，页面之间不再穿过 main.ts 的闭包。

export type PanelCtx = {
    app: HTMLElement;
    title: HTMLElement;
    desc: HTMLElement;
    body: HTMLElement;
    panelHead: HTMLElement;
    pageActions: HTMLElement;
    panelMain: HTMLElement;
    agent: AgentView | null;
    runtime: RuntimeInfo | null;
    name: string;
    slug: string;
    messages: ChatMessage[];
    // 她自己开口的句子先排队，等上一段说完再开口，避免抢话。
    proactiveQueue: { content: string; segments?: string[] }[];
    live2d: Live2DStageHandle | null;
    applyTheme: (theme: string) => void;
    applyFont: (font: string, size: number) => void;
    applyBackdrop: () => Promise<void>;
    parkLive2D: () => void;
    navigate: (page: PageKey) => void;
};

export type ShellInput = {
    app: HTMLElement;
    agent: AgentView | null;
    runtime: RuntimeInfo | null;
    initialName: string;
    initialSlug: string;
    pages: readonly (readonly [PageKey, string])[];
};

export function buildShell(input: ShellInput): PanelCtx {
    const {app, agent, runtime, initialName, initialSlug, pages} = input;

    let backdropGhost: HTMLDivElement | null = null;
    const ghostBackdrop = () => {
        if (backdropGhost) return backdropGhost;
        backdropGhost = document.createElement("div");
        backdropGhost.className = "bg-ghost";
        document.body.appendChild(backdropGhost);
        return backdropGhost;
    };
    const applyTheme = (theme: string) => {
        const dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
        document.body.dataset.theme = dark ? "dark" : "light";
        localStorage.setItem("bab.theme", theme);
    };
    const applyFont = (font: string, size: number) => {
        const root = document.documentElement;
        if (font) {
            root.style.setProperty("--font-ui", `"${font}", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif`);
        } else {
            root.style.removeProperty("--font-ui");
        }
        // 尺寸由 CSS 的 calc(100vw / zoom) 跟着变，这里只改缩放值，
        // 不在 resize 里逐帧写 px（那会让每帧多一次全量布局）。
        root.style.setProperty("--ui-zoom", String((size || 100) / 100));
    };
    const applyBackdrop = async () => {
        const root = document.documentElement;
        let opacity = 1;
        let url = "";
        let font = "";
        let fontSize = 100;
        try {
            const appearance = await AppService.Appearance() as unknown as { opacity: number; hasImage: boolean; version: string; font: string; fontSize: number };
            opacity = Number(appearance.opacity) || 1;
            font = appearance.font || "";
            fontSize = Number(appearance.fontSize) || 100;
            if (appearance.hasImage && runtime?.kernelPort) {
                const version = encodeURIComponent(appearance.version || String(Date.now()));
                url = `http://127.0.0.1:${runtime.kernelPort}/background?v=${version}`;
            }
        } catch {
            url = "";
        }
        applyFont(font, fontSize);
        // Preload first: swapping an image URL that is not cached flashes white.
        if (url) {
            await new Promise<void>((resolve) => {
                const img = new Image();
                img.onload = () => resolve();
                img.onerror = () => resolve();
                img.src = url;
            });
        }
        const next = url ? `url("${url}")` : `url("./bab-bg.jpg")`;
        const current = root.style.getPropertyValue("--bg-image").trim();
        const currentOpacity = Number(root.style.getPropertyValue("--bg-opacity") || 1) || 1;
        if (current && current !== next) {
            const ghost = ghostBackdrop();
            ghost.style.transition = "none";
            ghost.style.backgroundImage = current;
            ghost.style.opacity = String(currentOpacity);
            void ghost.offsetWidth;
            ghost.style.transition = "";
            ghost.style.opacity = "0";
        }
        root.style.setProperty("--bg-image", next);
        root.style.setProperty("--bg-opacity", "0");
        void document.body.offsetWidth;
        requestAnimationFrame(() => {
            root.style.setProperty("--bg-opacity", String(opacity));
        });
    };
    void applyBackdrop();

    const name = agent?.name || initialName || initialSlug || "智能体";
    const slug = agent?.slug || initialSlug;
    const messages: ChatMessage[] = [];
    const proactiveQueue: { content: string; segments?: string[] }[] = [];

    app.innerHTML = `
        <div class="panel-shell">
            ${titlebarMarkup("", "", '<span class="winbar-brand">BetterAIBridge</span>')}
            <div class="panel-body">
                <aside class="panel-side menu-bar">
                    <div class="menu-upper">
                        <div class="panel-agent">
                            ${avatarMarkup({name, avatarData: agent?.avatarData}, "panel-avatar")}
                            <div class="panel-name" id="side-name">${esc(name)}</div>
                        </div>
                        <nav class="panel-nav" id="panel-nav">
                            ${pages.slice(0, 5).map(([key, label], i) => `<button class="nav-item${i === 0 ? " active" : ""}" data-page="${key}">${label}</button>`).join("")}
                        </nav>
                    </div>
                    <div class="menu-middle">
                        <div class="menu-label">PBAB</div>
                        <nav class="panel-nav" id="module-nav"></nav>
                        <div class="menu-empty" id="module-empty" hidden>暂无 PBAB</div>
                    </div>
                    <div class="menu-lower">
                        ${pages.slice(5).map(([key, label]) => `<button class="nav-item" data-page="${key}">${label}</button>`).join("")}
                        <button class="nav-item side-quit" id="side-quit">退出控制面板</button>
                    </div>
                </aside>
                <main class="panel-main">
                    <div class="panel-head" id="panel-head">
                        <div>
                            <h1 class="panel-title" id="page-title">聊天</h1>
                            <p class="panel-desc" id="page-desc">和「${esc(name)}」的窗口</p>
                        </div>
                        <div class="panel-head-actions" id="page-actions"></div>
                    </div>
                    <div id="page-body"></div>
                </main>
            </div>
        </div>
    `;
    bindWindowButtons();

    // 品牌串读场景：BAB 显示产品名，自定义场景显示场景名（窗口标题由 Go 侧同步）。
    const paintBrand = (sceneName: string): void => {
        const title = sceneName && sceneName !== "BAB" ? sceneName : "BetterAIBridge";
        const brand = document.querySelector<HTMLElement>(".winbar-brand");
        if (brand) brand.textContent = title;
        document.title = title;
    };
    paintBrand("BAB");
    void AppService.Scene().then((st) => paintBrand(st?.current || "BAB")).catch(() => {});

    const title = document.getElementById("page-title")!;
    const desc = document.getElementById("page-desc")!;
    const body = document.getElementById("page-body")!;
    const panelHead = document.getElementById("panel-head")!;
    const pageActions = document.getElementById("page-actions")!;
    const panelMain = document.querySelector<HTMLElement>(".panel-main")!;

    const ctx: PanelCtx = {
        app,
        title,
        desc,
        body,
        panelHead,
        pageActions,
        panelMain,
        agent,
        runtime,
        name,
        slug,
        messages,
        proactiveQueue,
        live2d: null,
        applyTheme,
        applyFont,
        applyBackdrop,
        // 路由与立绘句柄在 T6/T7 接上，之前是空实现，保持当前行为。
        parkLive2D: () => {},
        navigate: () => {},
    };

    // 中菜单栏：只列已绑定的 PBAB；点名字跳到 PBAB 页并定位到那张卡。
    // 安装/绑定/解绑后由 mods 页派发 bab:modules-changed 触发刷新。
    const moduleNav = document.getElementById("module-nav")!;
    const moduleEmpty = document.getElementById("module-empty")!;
    // 状态点：运行中且 10 分钟内有事件 = 亮；不确定的一律暗点，别把菜单栏做成第二个日志页。
    const isLit = (m: { running?: boolean; lastEventAt?: string }): boolean => {
        if (!m.running || !m.lastEventAt) return false;
        const at = Date.parse(m.lastEventAt);
        return Number.isFinite(at) && Date.now() - at < 10 * 60 * 1000;
    };
    const fillModuleMenu = async (): Promise<void> => {
        try {
            const mods = await AppService.ListModules() as unknown as {
                id: string; name?: string; mode?: string; boundToMe?: boolean;
                running?: boolean; lastEventAt?: string;
            }[];
            const mine = mods.filter((m) => m.boundToMe || (m.mode || "").toLowerCase() === "shared");
            moduleNav.innerHTML = mine.map((m) => `<button class="nav-item" data-module="${esc(m.id)}">
                <span class="menu-dot${isLit(m) ? " on" : ""}"></span>${esc(m.name || m.id)}</button>`).join("");
            moduleEmpty.hidden = mine.length > 0;
            moduleNav.querySelectorAll<HTMLButtonElement>("[data-module]").forEach((btn) => {
                btn.addEventListener("click", () => {
                    ctx.navigate("mods");
                    const id = btn.dataset.module || "";
                    window.setTimeout(() => {
                        const card = document.querySelector<HTMLElement>(`[data-module-id="${CSS.escape(id)}"]`);
                        if (!card) return;
                        card.scrollIntoView({block: "start", behavior: "smooth"});
                        card.classList.add("menu-flash");
                        window.setTimeout(() => card.classList.remove("menu-flash"), 1200);
                    }, 120);
                });
            });
        } catch {
            moduleEmpty.hidden = false;
        }
    };
    void fillModuleMenu();
    window.addEventListener("bab:modules-changed", () => void fillModuleMenu());

    const savedTheme = localStorage.getItem("bab.theme");
    applyTheme(savedTheme || "light");
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
        if ((localStorage.getItem("bab.theme") || "light") === "system") applyTheme("system");
    });
    // 拖窗口改大小时先关掉所有过渡/动画，松手 180ms 后再恢复，
    // 否则每帧都在跑动画和整窗重绘，缩放过程会很卡。
    let resizeTimer = 0;
    window.addEventListener("resize", () => {
        document.body.classList.add("is-resizing");
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => document.body.classList.remove("is-resizing"), 180);
    });

    return ctx;
}

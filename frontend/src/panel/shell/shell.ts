// #控制面板 · #外壳
/**
 * 面板外壳：标题栏与窗口按钮、菜单栏三段（上=头像/名字/五页面、中=已绑定 PBAB 入口、下=外观/日志/退出），
 * 以及品牌名（BAB 显示产品名，自定义场景显示场景名）。中段随模块绑定变化刷新，只给入口不给语义。
 */
import {AppService} from "../../../bindings/betteraibridge";
import type {Live2DStageHandle} from "../../live2d-stage";
import {avatarMarkup, bindWindowButtons, paintBrand as paintBrandText, titlebarMarkup} from "./chrome";
import {esc} from "./core";
import {installWindowScale} from "./window-scale";
import {installWindowedSizeMemory} from "./window-controls";
import type {AgentView, ChatMessage, NavTarget, PageKey, RuntimeInfo} from "./types";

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
    navigate: (target: NavTarget) => void;
    // 菜单重建后由路由提供，用于按当前页重新点亮 active。
    markActiveCurrent?: () => void;
};

export type ShellInput = {
    app: HTMLElement;
    agent: AgentView | null;
    runtime: RuntimeInfo | null;
    initialName: string;
    initialSlug: string;
    nav: {upper: readonly (readonly [PageKey, string])[]; lower: readonly (readonly [PageKey, string])[]};
};

export function buildShell(input: ShellInput): PanelCtx {
    const {app, agent, runtime, initialName, initialSlug, nav} = input;

    // 控制面板以「全屏 1920×1080 排版」为唯一设计基准，窗口尺寸变化时整张画布等比缩放；
    // 不再把侧栏/保姆栏固定小尺寸、把中间页拉宽。
    document.documentElement.classList.add("panel-window");
    installWindowScale();

    // 控制面板随窗口拉伸：菜单栏贴左，菜单页（主内容）吃掉右侧剩余宽度。
    // 拖动尺寸期间只关过渡/动画/阴影，避免整窗重排时卡顿（不缩放整张画布）。
    let resizeTimer = 0;
    window.addEventListener("resize", () => {
        document.body.classList.add("is-resizing");
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => document.body.classList.remove("is-resizing"), 180);
    });

    let backdropGhost: HTMLDivElement | null = null;
    const ghostBackdrop = () => {
        if (backdropGhost) return backdropGhost;
        backdropGhost = document.createElement("div");
        backdropGhost.className = "bg-ghost";
        document.body.appendChild(backdropGhost);
        return backdropGhost;
    };
    // 主题跟着智能体走：启动时先按上次的本地值铺底，再以 Appearance() 里的为准。
    let activeTheme = localStorage.getItem("bab.theme") || "light";
    const applyTheme = (theme: string) => {
        activeTheme = theme;
        const dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
        document.body.dataset.theme = dark ? "dark" : "light";
    };
    const applyFont = (font: string, size: number) => {
        const root = document.documentElement;
        if (font) {
            root.style.setProperty("--font-ui", `"${font}", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif`);
        } else {
            root.style.removeProperty("--font-ui");
        }
        // 面板窗口里 --ui-zoom 是 1180×780 设计画布的第二缩放因子（见 style.css 文末）；
        // 其它锁尺寸小窗仍由 #app 的 zoom 跟着变。这里只改缩放值，不在 resize 里逐帧写 px。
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
        const next = url ? `url("${url}")` : `url("../bab-bg.jpg")`;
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
            ${titlebarMarkup("", "", '<span class="winbar-brand">BetterAIBridge</span>', {windowControls: true})}
            <div class="panel-body">
                <aside class="panel-side menu-bar">
                    <div class="menu-upper">
                        <div class="panel-agent">
                            ${avatarMarkup({name, avatarData: agent?.avatarData}, "panel-avatar")}
                            <div class="panel-name" id="side-name">${esc(name)}</div>
                        </div>
                        <nav class="panel-nav" id="panel-nav" aria-label="页面">
                            ${nav.upper.map(([key, label], i) => `<button class="nav-item${i === 0 ? " active" : ""}" data-page="${key}">${label}</button>`).join("")}
                        </nav>
                    </div>
                    <div class="menu-middle">
                        <nav class="panel-nav" id="module-nav" aria-label="模组入口"></nav>
                    </div>
                    <div class="menu-lower">
                        ${nav.lower.map(([key, label]) => `<button class="nav-item" data-page="${key}">${label}</button>`).join("")}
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
    installWindowedSizeMemory();

    // 品牌串读场景：BAB 显示产品名，自定义场景显示场景名（窗口标题由 Go 侧同步）。
    const brand = document.querySelector<HTMLElement>(".winbar-brand");
    const paintBrand = (sceneName: string): void => {
        const title = sceneName && sceneName !== "BAB" ? sceneName : "BetterAIBridge";
        paintBrandText(brand, title);
        document.title = title;
    };
    paintBrand("BAB");
    void AppService.Scene().then((st) => paintBrand(st?.current || "BAB")).catch(() => {});
    // 设置页改场景时直接写 .winbar-brand 的 textContent；跟着同步 title（长场景名截断后仍可悬停看全名）。
    if (brand) {
        new MutationObserver(() => paintBrandText(brand, brand.textContent || "")).observe(brand, {
            childList: true,
            characterData: true,
            subtree: true,
        });
    }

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

    // 中菜单栏：**模组的页入口**，不是功能菜单。
    // 只显示「绑定给我的」、「我是成员的」以及「我使用其门的」模组；
    // 功能（functions[]）属于模组页内部，不在这里展开成行——这是两套概念，别混。
    const moduleNav = document.getElementById("module-nav")!;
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
                members?: string[]; enabled?: boolean; gateUse?: boolean;
                running?: boolean; lastEventAt?: string;
            }[];
            // 中菜单栏 = 模组页入口：绑定/选中/采用即“使用者成立”，不做额外启用。
            const mine = mods.filter((m) =>
                m.boundToMe || (m.members || []).includes(slug) || !!m.gateUse);
            // 中菜单栏只列入口，没有模组时保持空白——不写标题、不写空态。
            moduleNav.innerHTML = mine.map((m) => `<button class="nav-item" data-module="${esc(m.id)}">
                <span class="menu-dot${isLit(m) ? " on" : ""}"></span>${esc(m.name || m.id)}</button>`).join("");
            moduleNav.querySelectorAll<HTMLButtonElement>("[data-module]").forEach((btn) => {
                btn.addEventListener("click", () => ctx.navigate({module: btn.dataset.module || ""}));
            });
            // 重建菜单会清掉 active；重建后按当前页重新点亮，别让「启用/停用」把位置弄丢。
            ctx.markActiveCurrent?.();
        } catch {
            moduleNav.innerHTML = "";
        }
    };
    void fillModuleMenu();
    window.addEventListener("bab:modules-changed", () => void fillModuleMenu());

    // 先用本地值铺底（首启迁移），再读这个智能体自己的 appearance.json。
    applyTheme(activeTheme);
    void AppService.Appearance()
        .then((raw) => {
            const saved = String((raw as Record<string, unknown>)?.theme || "");
            if (saved) applyTheme(saved);
        })
        .catch(() => {});
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
        if (activeTheme === "system") applyTheme("system");
    });
    return ctx;
}

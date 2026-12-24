// #控制面板 · #外观
/**
 * 外观页：主题、字体字号、背景图册（三小节都属于"这个面板长什么样"，单概念）。
 * 不改其他页的状态；主题/字体/背景的应用都走 PanelCtx 注入的回调。
 */

import {Screens, Window as WailsWindow} from "@wailsio/runtime";
import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";
import type {PanelCtx} from "../shell/shell";
import {
    WINDOW_PRESETS,
    findWindowPreset,
    fitWindowToScreen,
    formatWindowSize,
    type WindowRect,
} from "../shell/window-size";

export const renderAppearancePage = async (ctx: PanelCtx): Promise<void> => {
    const {body, runtime, applyTheme, applyFont, applyBackdrop} = ctx;
        // 主题存在这个智能体自己的 appearance.json 里；先按铺底值渲染，
        // loadGallery() 读到真实值后再点亮对应卡片。
        let current = localStorage.getItem("bab.theme") || "light";
        // 缩略图必须打在内核端口上；内核还没起来时先退回相对地址，
        // 等 loadRuntime 拿到端口后再补一次（否则图会裂成一张白块）。
        let base = "";
        try { base = await AppService.KernelBaseURL(); } catch { /* 内核没起来 */ }
        if (!base && runtime?.kernelPort) base = `http://127.0.0.1:${runtime.kernelPort}`;
        type GalleryItem = { name: string; size: number; updatedAt: string; active: boolean };
        type AppearanceView = { hasImage: boolean; opacity: number; font: string; fontSize: number; images: number; theme?: string };
        const fontOptions: [string, string][] = [
            ["", "系统默认"],
            ["Microsoft YaHei UI", "微软雅黑 UI"],
            ["Microsoft YaHei", "微软雅黑"],
            ["DengXian", "等线"],
            ["SimSun", "宋体"],
            ["Segoe UI", "Segoe UI"],
        ];
        body.innerHTML = `
            <div class="card">
                <h2 class="card-title">主题</h2>
                <div class="theme-grid">
                    ${[
                        ["light", "浅色", "晨雾白"],
                        ["dark", "深色", "极光黑"],
                        ["system", "跟随系统", "由 Windows 决定"],
                    ].map(([key, label, sub]) => `
                        <button class="theme-card${current === key ? " active" : ""}" data-theme="${key}">
                            <b>${label}</b><span>${sub}</span>
                        </button>
                    `).join("")}
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">字体与字号</h2>
                <div class="form-grid">
                    <label>字体
                        <select id="ui-font">
                            ${fontOptions.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join("")}
                        </select>
                    </label>
                    <label>字号
                        <select id="ui-font-size">
                            <option value="100">100%</option>
                            <option value="110">110%</option>
                            <option value="120">120%</option>
                        </select>
                    </label>
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">背景图册</h2>
                <div class="gallery-grid" id="bg-gallery"></div>
                <div class="bg-row">
                    <div class="bg-controls">
                        <div class="bg-buttons">
                            <button class="btn primary" id="bg-pick">导入图片</button>
                            <button class="btn ghost" id="bg-reset">用默认图</button>
                        </div>
                        <label class="bg-opacity">浓淡
                            <input type="range" id="bg-opacity" min="30" max="100" step="5" value="100">
                            <span id="bg-opacity-val">100%</span>
                        </label>
                        <p class="bg-hint">PNG / JPEG / GIF，至少 320×240，单张最大 24 MB；图册最多 24 张。</p>
                        <input type="file" id="bg-file" accept="image/png,image/jpeg,image/gif" hidden>
                    </div>
                </div>
            </div>
            <div class="card" id="window-card">
                <h2 class="card-title">窗口</h2>
                <div class="window-current">当前 <strong id="window-current-size">—</strong></div>
                <div class="window-grid">
                    ${WINDOW_PRESETS.map((preset) => `
                        <button class="window-preset" data-window-preset="${preset.id}" title="切换到 ${preset.width} × ${preset.height}">
                            <b>${preset.label}</b><span>${preset.width} × ${preset.height}</span>
                        </button>
                    `).join("")}
                </div>
                <p class="window-hint">点击切换窗口大小（紧凑 / 标准 / 宽屏 / 全屏）；拖边缩放已关闭，全屏也可把窗口拖到屏幕顶部。</p>
            </div>
        `;
        document.querySelectorAll<HTMLButtonElement>(".theme-card").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const theme = btn.dataset.theme || "light";
                applyTheme(theme);
                document.querySelectorAll(".theme-card").forEach((el) => el.classList.toggle("active", el === btn));
                try {
                    await AppService.SaveTheme(theme);
                    current = theme;
                    toast(`主题：${btn.querySelector("b")?.textContent || theme}`);
                } catch (err) {
                    toast(String(err));
                }
            });
        });
        const fileInput = document.getElementById("bg-file") as HTMLInputElement | null;
        const opacityInput = document.getElementById("bg-opacity") as HTMLInputElement;
        const opacityVal = document.getElementById("bg-opacity-val");
        const gallery = document.getElementById("bg-gallery")!;
        const fontSelect = document.getElementById("ui-font") as HTMLSelectElement;
        const sizeSelect = document.getElementById("ui-font-size") as HTMLSelectElement;
        const paintGallery = (items: GalleryItem[], hasImage: boolean) => {
            const tiles = items.map((it) => `
                <div class="gallery-tile${it.active ? " active" : ""}" data-name="${esc(it.name)}" title="${esc(it.name)}">
                    <img src="${base || ""}/background?img=${encodeURIComponent(it.name)}&v=${encodeURIComponent(it.updatedAt)}" alt=""/>
                    <button class="gallery-del" data-del="${esc(it.name)}" title="删除">×</button>
                </div>`).join("");
            gallery.innerHTML = `
                <button class="gallery-tile gallery-default${hasImage ? "" : " active"}" id="bg-default" title="自带默认图">
                    <span>默认图</span>
                </button>
                ${tiles || `<div class="empty-state">还没有导入的图；点「导入图片」加一张。</div>`}`;
            // 内核刚起来那一瞬缩略图可能 404：给它一次重试，再失败就明说。
            gallery.querySelectorAll<HTMLImageElement>(".gallery-tile img").forEach((img) => {
                img.addEventListener("error", () => {
                    const tile = img.closest<HTMLElement>(".gallery-tile");
                    if (!tile) return;
                    if (tile.dataset.retried === "1") {
                        tile.classList.add("failed");
                        img.remove();
                        return;
                    }
                    tile.dataset.retried = "1";
                    const src = img.getAttribute("src") || "";
                    window.setTimeout(() => { img.src = src + "&r=1"; }, 500);
                });
            });
        };
        const loadGallery = async () => {
            let items: GalleryItem[] = [];
            let hasImage = false;
            try {
                items = await AppService.AppearanceGallery() as unknown as GalleryItem[];
                const app = await AppService.Appearance() as unknown as AppearanceView;
                hasImage = !!app.hasImage;
                if (app.theme) {
                    current = app.theme;
                    applyTheme(app.theme);
                    document.querySelectorAll<HTMLButtonElement>(".theme-card").forEach((el) => {
                        el.classList.toggle("active", el.dataset.theme === app.theme);
                    });
                }
                fontSelect.value = app.font || "";
                sizeSelect.value = String(app.fontSize || 100);
                const value = Math.round(Number(app.opacity || 1) * 100);
                opacityInput.value = String(value);
                if (opacityVal) opacityVal.textContent = `${value}%`;
            } catch { /* 保持默认 */ }
            paintGallery(items, hasImage);
        };
        const switchTo = async (name: string) => {
            try {
                if (name) await AppService.UseBackground(name);
                else await AppService.ResetBackground();
                await applyBackdrop();
                await loadGallery();
                toast(name ? "背景已切换" : "已用默认背景");
            } catch (err) {
                toast(String(err));
            }
        };
        gallery.addEventListener("click", async (ev) => {
            const target = ev.target as HTMLElement;
            const del = target.closest<HTMLElement>("[data-del]");
            if (del) {
                ev.stopPropagation();
                const name = del.dataset.del || "";
                if (!window.confirm("从图册里删掉这张图？")) return;
                try {
                    await AppService.DeleteBackground(name);
                    await applyBackdrop();
                    await loadGallery();
                    toast("已删除");
                } catch (err) {
                    toast(String(err));
                }
                return;
            }
            const tile = target.closest<HTMLElement>(".gallery-tile");
            if (!tile) return;
            if (tile.id === "bg-default") await switchTo("");
            else if (tile.dataset.name) await switchTo(tile.dataset.name);
        });
        document.getElementById("bg-pick")?.addEventListener("click", () => fileInput?.click());
        document.getElementById("bg-reset")?.addEventListener("click", () => void switchTo(""));
        fontSelect.addEventListener("change", async () => {
            applyFont(fontSelect.value, Number(sizeSelect.value));
            try {
                await AppService.SaveTypography(fontSelect.value, Number(sizeSelect.value));
                toast("字体已保存");
            } catch (err) {
                toast(String(err));
            }
        });
        sizeSelect.addEventListener("change", async () => {
            applyFont(fontSelect.value, Number(sizeSelect.value));
            try {
                await AppService.SaveTypography(fontSelect.value, Number(sizeSelect.value));
                toast(`字号 ${sizeSelect.value}%`);
            } catch (err) {
                toast(String(err));
            }
        });
        opacityInput.addEventListener("input", () => {
            const value = Number(opacityInput.value);
            if (opacityVal) opacityVal.textContent = `${value}%`;
            document.documentElement.style.setProperty("--bg-opacity", String(value / 100));
        });
        opacityInput.addEventListener("change", () => {
            void AppService.SetBackgroundOpacity(Number(opacityInput.value) / 100).catch((err) => toast(String(err)));
        });
        fileInput?.addEventListener("change", () => {
            const file = fileInput.files && fileInput.files[0];
            if (!file) return;
            if (file.size > 24 * 1024 * 1024) {
                toast("图片太大，上限 24 MB");
                fileInput.value = "";
                return;
            }
            const reader = new FileReader();
            reader.onload = async () => {
                try {
                    const opacity = Number(opacityInput.value || 100) / 100;
                    await AppService.SaveBackground(String(reader.result || ""), opacity);
                    await applyBackdrop();
                    await loadGallery();
                    toast("已加入图册并切换");
                } catch (err) {
                    toast(String(err));
                }
                fileInput.value = "";
            };
            reader.readAsDataURL(file);
        });
        const windowCard = document.getElementById("window-card");
        const windowSizeLabel = document.getElementById("window-current-size");
        const windowPresetButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-window-preset]"));
        const renderWindowSize = (width: number, height: number, maximised = false) => {
            if (windowSizeLabel) windowSizeLabel.textContent = formatWindowSize(width, height);
            const match = findWindowPreset(width, height);
            for (const btn of windowPresetButtons) {
                btn.classList.toggle("active", maximised
                    ? btn.dataset.windowPreset === "fullscreen"
                    : match?.id === btn.dataset.windowPreset);
            }
        };
        const readWorkAreas = async (): Promise<WindowRect[]> => {
            try {
                const screens = await Screens.GetAll();
                return (screens || []).flatMap((screen) => {
                    const area = screen?.WorkArea;
                    if (!area || area.Width <= 0 || area.Height <= 0) return [];
                    return [{x: area.X, y: area.Y, width: area.Width, height: area.Height}];
                });
            } catch {
                return [];
            }
        };
        const refreshWindowSize = async () => {
            try {
                const size = await WailsWindow.Size();
                let maximised = false;
                try { maximised = await WailsWindow.IsMaximised(); } catch { /* 旧运行时忽略 */ }
                renderWindowSize(size.width, size.height, maximised);
            } catch {
                // 浏览器预览没有 Wails 桥：保持占位，不影响外观页其余功能。
            }
        };
        const onWindowResize = () => {
            if (!windowCard?.isConnected) {
                window.removeEventListener("resize", onWindowResize);
                return;
            }
            void refreshWindowSize();
        };
        window.addEventListener("resize", onWindowResize);
        windowPresetButtons.forEach((btn) => {
            btn.addEventListener("click", async () => {
                const preset = WINDOW_PRESETS.find((p) => p.id === btn.dataset.windowPreset);
                if (!preset) return;
                try {
                    if (preset.id === "fullscreen") {
                        await WailsWindow.Maximise();
                        toast("窗口：全屏");
                        window.setTimeout(() => { if (windowCard?.isConnected) void refreshWindowSize(); }, 150);
                        return;
                    }
                    const currentSize = await WailsWindow.Size();
                    const currentPos = await WailsWindow.Position();
                    let maximised = false;
                    try { maximised = await WailsWindow.IsMaximised(); } catch { /* 旧运行时忽略 */ }
                    const target = fitWindowToScreen(
                        {x: currentPos.x, y: currentPos.y, width: currentSize.width, height: currentSize.height},
                        preset,
                        await readWorkAreas(),
                    );
                    if (maximised) await WailsWindow.UnMaximise();
                    await WailsWindow.SetSize(target.width, target.height);
                    await WailsWindow.SetPosition(target.x, target.y);
                    renderWindowSize(target.width, target.height);
                    toast(`窗口：${formatWindowSize(target.width, target.height)}`);
                    window.setTimeout(() => { if (windowCard?.isConnected) void refreshWindowSize(); }, 100);
                } catch (err) {
                    toast(`调整窗口失败：${String(err)}`);
                }
            });
        });
        void refreshWindowSize();
        void loadGallery();
};

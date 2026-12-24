// #控制面板 · #外壳
import {Window as WailsWindow} from "@wailsio/runtime";
import {esc} from "./core";
import type {AgentView} from "./types";
import {syncWindowToggleButtons, toggleMaximizedWindow} from "./window-controls";
import {closeWindowWithFade} from "./motion";

// 三个窗口骨架共用的小块：头像、标题栏、窗口按钮绑定。
// 从 main.ts 原样搬出，行为不变。

export function avatarLetter(name: string): string {
    const trimmed = name.trim();
    return trimmed ? Array.from(trimmed)[0].toUpperCase() : "?";
}

export function avatarMarkup(a: Pick<AgentView, "name" | "avatarData">, className: string): string {
    if (a.avatarData) {
        return `<div class="${className} has-image"><img src="${a.avatarData}" alt=""/></div>`;
    }
    return `<div class="${className}">${esc(avatarLetter(a.name))}</div>`;
}

export type TitlebarOptions = {windowControls?: boolean};

export function titlebarMarkup(title: string, subtitle = "", leftHtml = "", options: TitlebarOptions = {}): string {
    return `
        <div class="winbar" style="--wails-draggable: drag">
            <div class="winbar-left">${leftHtml}</div>
            <div class="winbar-center">
                <span class="winbar-title">${esc(title)}</span>
                ${subtitle ? `<span class="winbar-sub">${esc(subtitle)}</span>` : ""}
            </div>
            <div class="winbar-actions" style="--wails-draggable: no-drag">
                ${options.windowControls ? `
                <button class="winbtn wide" data-win="toggle" title="最大化（全屏）" aria-label="最大化">最大化</button>` : ""}
                <button class="winbtn" data-win="min" title="最小化">–</button>
                <button class="winbtn close" data-win="close" title="关闭">×</button>
            </div>
        </div>
    `;
}

/**
 * 设置标题栏品牌文字（BAB 显示产品名，自定义场景显示场景名），并同步 title 属性。
 * 面板外栏左侧与菜单栏同宽的槽位放这段内容：短则居中，超出槽宽则从最左墙
 * 起向右溢出（同主页智能体卡片行的 safe center），不截断；悬停 title 看全名。
 */
export function paintBrand(brand: HTMLElement | null, label: string): void {
    if (!brand) return;
    const text = label.trim() || "BetterAIBridge";
    if (brand.textContent !== text) brand.textContent = text;
    if (brand.title !== text) brand.title = text;
}

export function bindWindowButtons(): void {
    document.querySelectorAll<HTMLElement>("[data-win]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const action = btn.dataset.win;
            try {
                if (action === "min") void WailsWindow.Minimise();
                if (action === "toggle") {
                    void toggleMaximizedWindow()
                        .then(() => syncWindowToggleButtons())
                        .catch(() => undefined);
                }
                if (action === "close") closeWindowWithFade(() => WailsWindow.Close());
            } catch {
                // Browser preview without the Wails bridge: keep the layout usable.
            }
        });
    });
    void syncWindowToggleButtons();
    if (!toggleResizeBound) {
        toggleResizeBound = true;
        window.addEventListener("resize", () => void syncWindowToggleButtons());
    }
}

let toggleResizeBound = false;

// #控制面板 · #模组
// 明细弹窗基座：模组设置 / 日志 / 安装检查三处共用。
// 只负责遮罩的创建、淡入淡出与点遮罩关闭，不碰业务。

export type Sheet = { overlay: HTMLElement; close: () => void };
import {MOTION_MS} from "../shell/motion";

export const openSheet = (innerHTML: string): Sheet => {
    const overlay = document.createElement("div");
    overlay.className = "detail-overlay";
    document.body.appendChild(overlay);
    overlay.innerHTML = innerHTML;
    let closing = false;
    requestAnimationFrame(() => {
        if (!closing) overlay.classList.add("show");
    });
    const close = () => {
        if (closing) return;
        closing = true;
        overlay.classList.remove("show");
        window.setTimeout(() => overlay.remove(), MOTION_MS);
    };
    overlay.addEventListener("click", (event) => {
        if (event.target === overlay) close();
    });
    return {overlay, close};
};

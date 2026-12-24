// #控制面板 · #模组
// 明细弹窗基座：模组设置 / 日志 / 安装检查三处共用。
// 只负责遮罩的创建、淡入淡出与点遮罩关闭，不碰业务。

export type Sheet = { overlay: HTMLElement; close: () => void };

export const openSheet = (innerHTML: string): Sheet => {
    const overlay = document.createElement("div");
    overlay.className = "detail-overlay";
    document.body.appendChild(overlay);
    overlay.innerHTML = innerHTML;
    requestAnimationFrame(() => overlay.classList.add("show"));
    const close = () => {
        overlay.classList.remove("show");
        window.setTimeout(() => overlay.remove(), 180);
    };
    overlay.addEventListener("click", (event) => {
        if (event.target === overlay) close();
    });
    return {overlay, close};
};

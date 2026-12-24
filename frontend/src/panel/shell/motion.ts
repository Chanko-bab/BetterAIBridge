// #控制面板 · #外壳
/**
 * 页面/窗口统一转场：淡入、淡出各 150ms（保姆栏收起 `--t-fold` 300ms 的一半），只动 opacity。
 * CSS 负责动画，JS 只负责等待同样时长再换内容/真正关闭；禁止在别处再写局部时长。
 */
export const MOTION_MS = 150;

export const waitMotion = (ms = MOTION_MS): Promise<void> =>
    new Promise((resolve) => globalThis.setTimeout(resolve, ms));

export const windowRoot = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(
        "#app > .panel-shell, #app > .selector-shell, #app > .create-shell, #app > .dlg-shell, #app > .l2d-mirror",
    );

/** 给当前顶层窗口加退场类并等淡出结束；没有窗口根时直接返回。 */
export async function fadeOutWindow(ms = MOTION_MS): Promise<void> {
    const root = windowRoot();
    if (!root) return;
    if (root.classList.contains("is-window-leaving")) {
        await waitMotion(ms);
        return;
    }
    root.classList.add("is-window-leaving");
    await waitMotion(ms);
}

/** 程序控制的窗口关闭：先淡出，再执行真正关闭动作。 */
export function closeWindowWithFade(close: () => void | Promise<void>, ms = MOTION_MS): void {
    void (async () => {
        try {
            await fadeOutWindow(ms);
            await close();
        } catch {
            // 关闭动作失败不把窗口留在半透明；真实错误由调用方自己的 catch 处理。
        }
    })();
}

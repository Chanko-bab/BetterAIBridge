// #控制面板 · #模组页
// 作者视图的加载控制器：iframe 懒加载 + 连续两帧后才赋 src（WebView2 防灰屏），
// 加载/超时/失败状态、重试与显式刷新；HTML 视图是 sandboxed srcdoc，重新克隆即重载。

const VIEW_TIMEOUT_MS = 12000;

const withRetryStamp = (raw: string): string => {
    try {
        const url = new URL(raw);
        url.searchParams.set("_pbab_retry", String(Date.now()));
        return url.toString();
    } catch {
        return raw;
    }
};

export const mountModuleViews = (root: HTMLElement): void => {
    const loadFrame = (frame: HTMLIFrameElement, bust: boolean): void => {
        const target = frame.dataset.src || "";
        if (!target || frame.dataset.viewLoading === "1") return;
        const card = frame.closest<HTMLElement>(".mod-view");
        const status = card?.querySelector<HTMLElement>(".view-status");
        const statusText = status?.querySelector<HTMLElement>("[data-view-status-text]");
        const retry = status?.querySelector<HTMLButtonElement>("[data-view-retry]");
        frame.dataset.viewLoading = "1";
        if (status) {
            status.hidden = false;
            status.dataset.state = "loading";
        }
        if (statusText) statusText.textContent = "正在加载视图…";
        if (retry) retry.hidden = true;
        let settled = false;
        let timer = 0;
        const finish = (ok: boolean, message = ""): void => {
            if (settled) {
                // 超时提示之后 iframe 才加载完：成功事件仍应撤掉错误占位。
                if (ok && status) status.hidden = true;
                return;
            }
            settled = true;
            window.clearTimeout(timer);
            frame.dataset.viewLoading = "0";
            if (ok) {
                if (status) status.hidden = true;
                return;
            }
            if (status) {
                status.hidden = false;
                status.dataset.state = "error";
            }
            if (statusText) statusText.textContent = message || "视图加载失败";
            if (retry) retry.hidden = false;
        };
        frame.onload = () => finish(true);
        frame.onerror = () => finish(false, "视图加载失败");
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                if (!frame.isConnected) return;
                timer = window.setTimeout(() => finish(false, "视图加载超时，请重试"), VIEW_TIMEOUT_MS);
                frame.src = bust ? withRetryStamp(target) : target;
            });
        });
    };

    root.querySelectorAll<HTMLButtonElement>("[data-view-retry]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
            ev.preventDefault();
            const frame = btn.closest<HTMLElement>(".mod-view")?.querySelector<HTMLIFrameElement>("iframe.view-frame[data-src]");
            if (frame) loadFrame(frame, true);
        });
    });

    root.querySelectorAll<HTMLButtonElement>("[data-view-refresh]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const card = btn.closest<HTMLElement>(".mod-view");
            const frame = card?.querySelector<HTMLIFrameElement>("iframe.view-frame");
            if (!frame) return;
            if (frame.dataset.src) {
                loadFrame(frame, true);
                return;
            }
            // HTML 静态视图：克隆同一 srcdoc iframe 触发重新解析，不需要脚本或额外路由。
            const clone = frame.cloneNode(false) as HTMLIFrameElement;
            if (frame.isConnected) frame.replaceWith(clone);
        });
    });

    const lazyFrames = Array.from(root.querySelectorAll<HTMLIFrameElement>("iframe.view-frame[data-src]"));
    if (lazyFrames.length === 0) return;
    if ("IntersectionObserver" in window) {
        const observer = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                const frame = entry.target as HTMLIFrameElement;
                observer.unobserve(frame);
                loadFrame(frame, false);
            }
        }, {rootMargin: "160px"});
        lazyFrames.forEach((frame) => observer.observe(frame));
        return;
    }
    // 老 WebView 兜底：仍不直接赋 src，由 loadFrame 的连续两帧再赋值。
    lazyFrames.forEach((frame) => loadFrame(frame, false));
};

// #控制面板 · #立绘
// 立绘页「窗口设置」：在 [替换][移除][打开文件夹] 下方。打开/关闭独立透明立绘窗，
// 调独立窗口尺寸（不是模型「大小/左右/上下」）、重置位置；窗口打开时才展开详细设置。
// 独立窗的 Alt+左键拖动、背景、镜像渲染都在独立窗页面里；这里只发命令 + 显示状态。
import {Events} from "@wailsio/runtime";
import {AppService} from "../../../../bindings/betteraibridge";
import {toast} from "../../shell/core";

export type Live2DWindowInfo = {
    open?: boolean;
    width?: number;
    height?: number;
    x?: number;
    y?: number;
    minWidth?: number;
    minHeight?: number;
    maxWidth?: number;
    maxHeight?: number;
};

export const LIVE2D_WINDOW_PRESETS: ReadonlyArray<readonly [number, number, string]> = [
    [280, 380, "小"],
    [360, 520, "中"],
    [460, 660, "大"],
];

/** 纯计算：把输入框里的宽高压回允许区间（后端还会再夹一次）。 */
export function clampWindowInput(raw: number, min: number, max: number): number {
    const n = Number.isFinite(raw) ? Math.round(raw) : min;
    return Math.max(min, Math.min(max, n));
}

export const mountLive2DWindowControls = (deps: {
    side: HTMLElement;
    target: string;
    onState?: (open: boolean) => void;
}): {dispose: () => void} => {
    const {side, onState} = deps;
    if (side.querySelector("[data-l2d-window-box]")) return {dispose: () => undefined};
    const box = document.createElement("div");
    box.className = "l2d-window-box";
    box.dataset.l2dWindowBox = "1";
    box.innerHTML = `
        <div class="l2d-motion-head l2d-window-head">窗口设置</div>
        <div class="l2d-window-row">
            <button type="button" class="btn" data-l2d-window-toggle>打开独立窗口</button>
            <span class="l2d-window-status" data-l2d-window-status>未开启</span>
        </div>
        <div class="l2d-window-settings" data-l2d-window-settings hidden>
            <div class="l2d-window-size">
                <label>宽 <input type="number" data-l2d-window-w min="140" max="900" step="10" value="360"></label>
                <label>高 <input type="number" data-l2d-window-h min="140" max="1400" step="10" value="520"></label>
                <button type="button" class="btn" data-l2d-window-apply>应用</button>
            </div>
            <div class="l2d-window-presets">
                ${LIVE2D_WINDOW_PRESETS.map(([w, h, label]) =>
                    `<button type="button" class="btn" data-l2d-window-preset="${w}x${h}">${label}</button>`).join("")}
            </div>
            <div class="l2d-window-row">
                <button type="button" class="btn" data-l2d-window-reset>重置位置</button>
                <button type="button" class="btn danger" data-l2d-window-close>关闭小窗</button>
            </div>
            <p class="l2d-tip">Alt + 左键拖动小窗，普通左键留给模型；可拖出桌面边缘，至少留一小段可抓回。大小范围 140–900 × 140–1400（DIP）；小窗大小不是模型「大小/左右/上下」。</p>
        </div>`;
    side.appendChild(box);

    const toggle = box.querySelector<HTMLButtonElement>("[data-l2d-window-toggle]")!;
    const status = box.querySelector<HTMLElement>("[data-l2d-window-status]")!;
    const settings = box.querySelector<HTMLElement>("[data-l2d-window-settings]")!;
    const wInput = box.querySelector<HTMLInputElement>("[data-l2d-window-w]")!;
    const hInput = box.querySelector<HTMLInputElement>("[data-l2d-window-h]")!;
    let open = false;
    let minW = 140, maxW = 900, minH = 140, maxH = 1400;
    let disposed = false;

    const apply = (raw: unknown) => {
        if (disposed) return;
        const st = (raw ?? {}) as Live2DWindowInfo;
        open = st.open === true;
        minW = Number.isFinite(st.minWidth) ? Number(st.minWidth) : minW;
        maxW = Number.isFinite(st.maxWidth) ? Number(st.maxWidth) : maxW;
        minH = Number.isFinite(st.minHeight) ? Number(st.minHeight) : minH;
        maxH = Number.isFinite(st.maxHeight) ? Number(st.maxHeight) : maxH;
        wInput.min = String(minW);
        wInput.max = String(maxW);
        hInput.min = String(minH);
        hInput.max = String(maxH);
        if (Number.isFinite(st.width)) wInput.value = String(Math.round(Number(st.width)));
        if (Number.isFinite(st.height)) hInput.value = String(Math.round(Number(st.height)));
        toggle.textContent = open ? "关闭独立窗口" : "打开独立窗口";
        status.textContent = open ? "已开启 · Alt+左键拖动" : "未开启";
        settings.hidden = !open;
        onState?.(open);
    };
    const refresh = async () => {
        try {
            apply(await AppService.Live2DWindowState());
        } catch {
            // 读不到状态时保留当前 UI，不把页面弄坏
        }
    };
    const fail = (what: string, err: unknown) => {
        toast(`${what}失败：${String(err)}`);
        void refresh();
    };

    toggle.addEventListener("click", async () => {
        if (toggle.disabled) return;
        toggle.disabled = true;
        try {
            if (open) await AppService.CloseLive2DWindow();
            else await AppService.OpenLive2DWindow();
        } catch (err) {
            fail(open ? "关闭独立窗口" : "打开独立窗口", err);
        } finally {
            toggle.disabled = false;
            void refresh();
        }
    });
    box.querySelector("[data-l2d-window-apply]")?.addEventListener("click", async () => {
        const w = clampWindowInput(Number(wInput.value), minW, maxW);
        const h = clampWindowInput(Number(hInput.value), minH, maxH);
        wInput.value = String(w);
        hInput.value = String(h);
        try {
            await AppService.SetLive2DWindowSize(w, h);
        } catch (err) {
            fail("调整窗口大小", err);
        }
        void refresh();
    });
    box.querySelectorAll<HTMLButtonElement>("[data-l2d-window-preset]").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const [w, h] = (btn.dataset.l2dWindowPreset || "").split("x").map((v) => Number(v));
            if (!Number.isFinite(w) || !Number.isFinite(h)) return;
            try {
                await AppService.SetLive2DWindowSize(w, h);
            } catch (err) {
                fail("调整窗口大小", err);
            }
            void refresh();
        });
    });
    box.querySelector("[data-l2d-window-reset]")?.addEventListener("click", async () => {
        try {
            await AppService.ResetLive2DWindowPosition();
        } catch (err) {
            fail("重置位置", err);
        }
        void refresh();
    });
    box.querySelector("[data-l2d-window-close]")?.addEventListener("click", async () => {
        try {
            await AppService.CloseLive2DWindow();
        } catch (err) {
            fail("关闭独立窗口", err);
        }
        void refresh();
    });

    // 独立窗被用户从自己那边关掉（× / Esc / Alt+F4）时，Go 会广播 live2d:window。
    const offWindow = Events.On("live2d:window", (ev: {data?: unknown}) => {
        const data = ev?.data;
        if (data && typeof data === "object") apply(data);
    });
    void refresh();

    return {
        dispose() {
            if (disposed) return;
            disposed = true;
            try {
                offWindow?.();
            } catch {
                // ignore
            }
            box.remove();
        },
    };
};

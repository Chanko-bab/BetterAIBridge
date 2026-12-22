/**
 * 独立透明立绘窗（O-09）的页面入口（mode=live2d-mirror）。
 *
 * 这一页只做四件事：
 * 1. 透明窗口 + 外观选中的背景（没选图就完全透明，不画默认 bab-bg）；
 * 2. 用 mirror-render 载同一模型，吃 BroadcastChannel 的「最终参数帧」原样显示；
 * 3. Alt + 鼠标左键拖动窗口（普通左键不拖，留给模型交互），落点绝不越出屏幕工作区；
 * 4. Esc / 右上角 × 只关小窗，不影响主程序。
 * 这里没有 BodyRuntime/CoordRuntime/自动机/随机源/情绪轮询/动作轮询——唯一权威在主立绘页。
 */
import {Screens, Window as WailsWindow} from "@wailsio/runtime";
import {AppService} from "../../bindings/betteraibridge";
import {errText} from "../panel/core";
import {mountMirrorModel, type MirrorModelHandle} from "./mirror-render";
import {
    isMirrorFrame,
    MIRROR_CHANNEL,
    mirrorBackdrop,
    type MirrorFrame,
    type MirrorHello,
    type MirrorMessage,
} from "./mirror-protocol";
import {readViewSettings} from "./view-settings";
import {dragWindowPosition, isAltDragStart, type WorkAreaRect, type WindowPoint} from "./window-drag";
import type {ViewSettings} from "./types";

type AppearanceLike = {hasImage?: boolean; opacity?: number; version?: string; theme?: string};

const APPEARANCE_POLL_MS = 1500;

async function readWorkAreas(): Promise<WorkAreaRect[]> {
    try {
        const list = await Screens.GetAll();
        return (list || []).map((s) => {
            const a = s?.WorkArea;
            return {x: Number(a?.X) || 0, y: Number(a?.Y) || 0, width: Number(a?.Width) || 0, height: Number(a?.Height) || 0};
        }).filter((a) => a.width > 0 && a.height > 0);
    } catch {
        return [];
    }
}

export async function renderLive2DMirrorWindow(): Promise<void> {
    const appRoot = document.getElementById("app")!;
    const slug = new URLSearchParams(location.search).get("slug") || "";
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    document.body.classList.add("live2d-mirror-body");
    appRoot.innerHTML = `
        <div class="l2d-mirror" data-mirror-root>
            <div class="l2d-mirror-bg" data-mirror-bg aria-hidden="true"></div>
            <div class="l2d-mirror-host" data-mirror-host></div>
            <div class="l2d-mirror-msg" data-mirror-msg hidden></div>
            <button type="button" class="l2d-mirror-close" data-mirror-close title="关闭独立窗口（主程序与立绘页不受影响）">×</button>
        </div>`;
    const root = appRoot.querySelector<HTMLElement>("[data-mirror-root]")!;
    const bgEl = appRoot.querySelector<HTMLElement>("[data-mirror-bg]")!;
    const host = appRoot.querySelector<HTMLElement>("[data-mirror-host]")!;
    const msgEl = appRoot.querySelector<HTMLElement>("[data-mirror-msg]")!;
    const showMsg = (text: string) => {
        msgEl.hidden = false;
        msgEl.textContent = text;
    };
    const hideMsg = () => {
        msgEl.hidden = true;
        msgEl.textContent = "";
    };

    // ---- 外观背景：外观选中的图才显示；无图完全透明（不画默认 bab-bg）----
    const paintBackdrop = async () => {
        try {
            const [appearance, runtime] = await Promise.all([
                AppService.Appearance() as Promise<AppearanceLike | null>,
                AppService.RuntimeInfo() as Promise<{kernelPort?: number} | null>,
            ]);
            const bd = mirrorBackdrop(appearance, runtime?.kernelPort);
            if (bd.url) {
                bgEl.style.backgroundImage = `url("${bd.url}")`;
                bgEl.style.opacity = String(bd.opacity);
                bgEl.style.display = "block";
            } else {
                bgEl.style.backgroundImage = "none";
                bgEl.style.opacity = "0";
                bgEl.style.display = "none";
            }
            const theme = appearance?.theme || "light";
            const dark = theme === "dark"
                || (theme === "system" && !!window.matchMedia?.("(prefers-color-scheme: dark)").matches);
            document.body.dataset.theme = dark ? "dark" : "light";
        } catch {
            bgEl.style.backgroundImage = "none";
            bgEl.style.display = "none";
        }
    };
    void paintBackdrop();
    const backdropTimer = window.setInterval(() => void paintBackdrop(), APPEARANCE_POLL_MS);
    window.addEventListener("focus", () => void paintBackdrop());

    // ---- 镜像帧：只接收，不产生、不模拟 ----
    let initialView: ViewSettings = readViewSettings(null);
    try {
        initialView = readViewSettings(await AppService.Live2DView(slug));
    } catch {
        // 读不到就用默认大小/位置；后续帧里会带主页面当前 view。
    }
    let model: MirrorModelHandle | null = null;
    let latestFrame: MirrorFrame | null = null;
    const channel = new BroadcastChannel(MIRROR_CHANNEL);
    channel.onmessage = (ev: MessageEvent) => {
        const data = ev.data as MirrorMessage;
        if (!isMirrorFrame(data, slug)) return;
        latestFrame = data;
        if (model) {
            model.applyFrame(data.params, {...data.view, idleMotion: initialView.idleMotion});
            hideMsg();
        }
    };

    // ---- 载入同一模型（不创建任何运行时）----
    try {
        const info = await AppService.Live2DStatus(slug) as {installed?: boolean; model3?: string};
        if (!info?.installed || !info.model3) {
            showMsg("还没有安装立绘");
        } else {
            const modelURL = `/live2d/${encodeURIComponent(slug)}/${info.model3.split("/").map(encodeURIComponent).join("/")}`;
            model = await mountMirrorModel({host, modelURL, initialView});
            // 读取回调期间可能已到达的最新帧（TS 不追踪闭包赋值，这里显式取值）。
            const pending = latestFrame as MirrorFrame | null;
            if (pending) model.applyFrame(pending.params, {...pending.view, idleMotion: initialView.idleMotion});
        }
    } catch (err) {
        showMsg(`立绘加载失败：${errText(err)}`);
    }
    try {
        channel.postMessage({type: "mirror-hello", slug} satisfies MirrorHello);
    } catch {
        // 主窗口还没开始广播时，等下一帧即可
    }

    // ---- 关闭：× / Esc 只关小窗 ----
    const closeWindow = () => {
        try {
            void WailsWindow.Close();
        } catch {
            window.close();
        }
    };
    root.querySelector("[data-mirror-close]")?.addEventListener("click", closeWindow);
    const onKey = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") closeWindow();
    };
    window.addEventListener("keydown", onKey);

    // ---- 拖动：只认 Alt + 鼠标左键；普通左键留给模型交互 ----
    type DragState = {
        winX: number;
        winY: number;
        pointerX: number;
        pointerY: number;
        width: number;
        height: number;
        areas: WorkAreaRect[];
    };
    let drag: DragState | null = null;
    let pending: {pointerX: number; pointerY: number} | null = null;
    let lastPos: WindowPoint | null = null;
    const endDrag = async () => {
        pending = null;
        if (!drag) return;
        drag = null;
        root.classList.remove("is-dragging");
        const pos = lastPos;
        lastPos = null;
        if (pos) {
            try {
                await AppService.SaveLive2DWindowRect(Math.round(pos.x), Math.round(pos.y));
            } catch {
                // 存不下只影响下次位置，不挡当前拖动
            }
        }
    };
    root.addEventListener("pointerdown", (ev: PointerEvent) => {
        if (!isAltDragStart(ev)) return;
        if ((ev.target as HTMLElement | null)?.closest?.("[data-mirror-close]")) return;
        ev.preventDefault();
        pending = {pointerX: ev.screenX, pointerY: ev.screenY};
        const start = pending;
        void (async () => {
            try {
                const [pos, size, areas] = await Promise.all([
                    WailsWindow.Position(),
                    WailsWindow.Size(),
                    readWorkAreas(),
                ]);
                if (pending !== start) return;
                drag = {
                    winX: pos.x, winY: pos.y,
                    pointerX: start.pointerX, pointerY: start.pointerY,
                    width: size.width, height: size.height, areas,
                };
                lastPos = {x: pos.x, y: pos.y};
                root.classList.add("is-dragging");
                try {
                    root.setPointerCapture(ev.pointerId);
                } catch {
                    // 合成事件/指针已失焦时忽略，window 级 move/up 仍可收尾
                }
            } catch {
                pending = null;
            }
        })();
    });
    // move/up 挂在 window 上：指针捕获失效或指针短暂离开小窗时也能收尾/继续跟手。
    window.addEventListener("pointermove", (ev: PointerEvent) => {
        if (!drag) return;
        if (typeof ev.buttons === "number" && (ev.buttons & 1) === 0) {
            void endDrag();
            return;
        }
        ev.preventDefault();
        const next = dragWindowPosition(
            drag,
            {x: ev.screenX, y: ev.screenY},
            drag.width,
            drag.height,
            drag.areas,
        );
        if (lastPos && next.x === lastPos.x && next.y === lastPos.y) return;
        lastPos = next;
        void WailsWindow.SetPosition(next.x, next.y).catch(() => undefined);
    });
    window.addEventListener("pointerup", () => void endDrag());
    window.addEventListener("pointercancel", () => void endDrag());
    window.addEventListener("blur", () => void endDrag());

    window.addEventListener("beforeunload", () => {
        window.clearInterval(backdropTimer);
        window.removeEventListener("keydown", onKey);
        try {
            channel.close();
        } catch {
            // ignore
        }
        model?.dispose();
        model = null;
    });
}

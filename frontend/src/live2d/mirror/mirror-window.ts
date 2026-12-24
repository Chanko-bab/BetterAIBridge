// #舞台 · #镜像窗
/**
 * 独立透明立绘窗（O-09 修复版）的页面入口（mode=live2d-mirror）。
 *
 * 这一页只做四件事：
 * 1. 透明窗口 + 「立绘舞台自己的背景」（不是外观页背景；没选舞台背景就完全透明，不画默认 bab-bg）；
 * 2. 用 mirror-render 载同一模型，吃主窗口经 Go 中转的「最终参数帧」原样显示
 *    （Wails 事件 live2d:frame + 启动/低频 LatestLive2DFrame 拉取；不再用 BroadcastChannel）；
 * 3. Alt + 左键拖动窗口（可越界但留抓回区）；Alt + 滚轮缩放窗口（以中心为锚，普通滚轮不处理）；
 * 4. Esc / 右上角 × 只关小窗，不影响主程序。
 * 这里没有 BodyRuntime/CoordRuntime/自动机/随机源/情绪轮询/动作轮询——唯一权威在主立绘页。
 * 首帧超时/模型失败会把原因显示在窗内并写 debug.log（ReportLive2DMirror）便于真机排查。
 */
import {Events, Screens, Window as WailsWindow} from "@wailsio/runtime";
import {AppService} from "../../../bindings/betteraibridge";
import {errText} from "../../panel/shell/core";
import {fadeOutWindow} from "../../panel/shell/motion";
import {mountMirrorModel, type MirrorModelHandle} from "./mirror-render";
import {parseMirrorFrame, type MirrorFrame} from "./mirror-protocol";
import {readViewSettings} from "../view/view-settings";
import {stageBackdropStyle} from "../view/stage-background";
import {dragWindowPosition, isAltDragStart, type WorkAreaRect, type WindowPoint} from "./window-drag";
import {LatestTaskQueue} from "./latest-queue";
import {
    isAltWheelResize,
    normalizeWheelDelta,
    resizeRectByWheel,
    type WheelResizeRect,
    type WheelSizeLimits,
} from "./window-resize";
import type {ViewSettings} from "../stage/types";

const STAGE_BG_POLL_MS = 900;
const FRAME_POLL_MS = 250;
const FIRST_FRAME_TIMEOUT_MS = 9000;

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
    const report = (status: string) => {
        try {
            void Promise.resolve(AppService.ReportLive2DMirror(slug, status)).catch(() => undefined);
        } catch {
            // 旧后端没有该方法时不让独立窗崩
        }
    };
    report("boot");

    // ---- 舞台背景（独立于外观页）：有选图才画；无背景 → 整窗透明 ----
    const paintStageBackdrop = async () => {
        try {
            const sb = await AppService.StageBackground();
            const bd = stageBackdropStyle(slug, sb);
            if (bd.image !== "none") {
                bgEl.style.backgroundImage = bd.image;
                bgEl.style.opacity = String(bd.opacity);
                bgEl.style.display = "block";
            } else {
                bgEl.style.backgroundImage = "none";
                bgEl.style.opacity = "0";
                bgEl.style.display = "none";
            }
        } catch {
            bgEl.style.backgroundImage = "none";
            bgEl.style.opacity = "0";
            bgEl.style.display = "none";
        }
    };
    void paintStageBackdrop();
    const backdropTimer = window.setInterval(() => void paintStageBackdrop(), STAGE_BG_POLL_MS);
    const onFocus = () => void paintStageBackdrop();
    window.addEventListener("focus", onFocus);

    // ---- 初始显示设置（之后每帧 view 会带上主页面当前值）----
    let initialView: ViewSettings = readViewSettings(null);
    try {
        initialView = readViewSettings(await AppService.Live2DView(slug));
    } catch {
        // 读不到就用默认大小/位置
    }

    // ---- 镜像帧：Go 中转（事件 + 最新帧拉取/轮询），只收不产生 ----
    let model: MirrorModelHandle | null = null;
    let latestFrame: MirrorFrame | null = null;
    let lastFrameKey = "";
    let gotFirstFrame = false;
    let firstFrameReported = false;
    let modelFailed = false;

    const markFirstFrame = (frame: MirrorFrame) => {
        if (modelFailed) return;
        hideMsg();
        if (!gotFirstFrame) {
            gotFirstFrame = true;
            window.clearTimeout(firstFrameTimer);
        }
        if (!firstFrameReported) {
            firstFrameReported = true;
            report(`first-frame seq=${frame.seq} params=${frame.params.length}`);
        }
    };
    const applyToModel = (frame: MirrorFrame): boolean => {
        if (!model || modelFailed) return false;
        const ok = model.applyFrame(frame.params, {...frame.view, idleMotion: initialView.idleMotion}, frame.capture);
        if (ok) markFirstFrame(frame);
        return ok;
    };
    // 事件 payload / latest 字符串都可能是同一个帧；用原始 key 去重（轮询不会反复写同一帧）。
    const applyPayload = (raw: unknown): boolean => {
        let key = "";
        if (typeof raw === "string") key = raw;
        else if (raw && typeof raw === "object") {
            try {
                key = JSON.stringify(raw);
            } catch {
                key = "";
            }
        }
        if (!key || key === lastFrameKey) return false;
        const frame = parseMirrorFrame(raw, slug);
        if (!frame) return false;
        lastFrameKey = key;
        latestFrame = frame;
        return model ? applyToModel(frame) : true;
    };

    // 先订阅事件，再载模型：载入期间到达的帧会被记住，挂好后补写。
    let offFrame: (() => void) | null = null;
    try {
        offFrame = Events.On("live2d:frame", (ev: {data?: unknown}) => {
            applyPayload(ev?.data);
        }) ?? null;
    } catch {
        // 订阅失败也有下面轮询兜底
    }
    let pollInFlight = false;
    const pollLatest = async () => {
        if (pollInFlight) return;
        pollInFlight = true;
        try {
            const latest = await AppService.LatestLive2DFrame(slug);
            if (typeof latest === "string" && latest) applyPayload(latest);
        } catch {
            // 拉取失败不打断；下一拍重试
        } finally {
            pollInFlight = false;
        }
    };
    const framePoll = window.setInterval(() => void pollLatest(), FRAME_POLL_MS);

    // 首帧超时：不闪默认姿态；超时后把原因显示出来并写日志（帧/模型一旦就绪会自动隐藏）。
    const firstFrameTimer = window.setTimeout(() => {
        if (gotFirstFrame || modelFailed) return;
        showMsg("还没有收到主立绘页的立绘画面：请确认立绘页已打开并显示模型");
        report("timeout waiting first frame");
    }, FIRST_FRAME_TIMEOUT_MS);

    // ---- 载入同一模型（不创建任何运行时）----
    try {
        const info = await AppService.Live2DStatus(slug) as {installed?: boolean; model3?: string};
        if (!info?.installed || !info.model3) {
            modelFailed = true;
            window.clearTimeout(firstFrameTimer);
            showMsg("还没有安装立绘");
            report("error: model not installed");
        } else {
            const modelURL = `/live2d/${encodeURIComponent(slug)}/${info.model3.split("/").map(encodeURIComponent).join("/")}`;
            model = await mountMirrorModel({
                host, modelURL, initialView,
                onFirstFrame: () => {
                    // mirror-render 在首帧写入后的回调；具体原因/序号由 markFirstFrame 记日志
                },
            });
            report("model-ready");
            // 载入期间（事件/轮询）可能已收到帧：挂好后补写一次。
            if (latestFrame) applyToModel(latestFrame);
            await pollLatest();
        }
    } catch (err) {
        modelFailed = true;
        window.clearTimeout(firstFrameTimer);
        const detail = errText(err);
        showMsg(`立绘加载失败：${detail}`);
        report(`error: model load: ${detail}`);
    }

    // ---- 关闭：× / Esc 只关小窗 ----
    let closing = false;
    const closeWindow = () => {
        if (closing) return;
        closing = true;
        void (async () => {
            await fadeOutWindow();
            try {
                await WailsWindow.Close();
            } catch {
                window.close();
            }
        })();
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
    const dragQueue = new LatestTaskQueue<WindowPoint>(
        (p) => WailsWindow.SetPosition(p.x, p.y),
        (err) => console.debug("[live2d][mirror-drag]", err),
    );
    const endDrag = async () => {
        pending = null;
        if (!drag) return;
        drag = null;
        root.classList.remove("is-dragging");
        const pos = lastPos;
        lastPos = null;
        if (pos) {
            try {
                await dragQueue.flush();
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
        dragQueue.push(next);
    });
    window.addEventListener("pointerup", () => void endDrag());
    window.addEventListener("pointercancel", () => void endDrag());
    window.addEventListener("blur", () => void endDrag());

    // ---- Alt + 滚轮：连续缩放整个窗口（保持窗口中心），普通滚轮不处理 ----
    // 上下限与 Go live2d_window.go / 设置弹层一致；初始值兜底，窗口状态返回后再同步。
    let wheelLimits: WheelSizeLimits = {minWidth: 140, minHeight: 140, maxWidth: 900, maxHeight: 1400};
    void AppService.Live2DWindowState().then((raw) => {
        const st = (raw ?? {}) as Record<string, unknown>;
        const num = (key: string, fallback: number) => Number.isFinite(Number(st[key])) ? Number(st[key]) : fallback;
        wheelLimits = {
            minWidth: num("minWidth", wheelLimits.minWidth),
            minHeight: num("minHeight", wheelLimits.minHeight),
            maxWidth: num("maxWidth", wheelLimits.maxWidth),
            maxHeight: num("maxHeight", wheelLimits.maxHeight),
        };
    }).catch(() => undefined);
    let wheelRect: WheelResizeRect | null = null;
    // 同一串连续滚轮用固定浮点中心做锚：每一步取整只影响当前位置，不把半像素误差累加进下一步。
    let wheelAnchor: {x: number; y: number} | null = null;
    let wheelEndTimer = 0;
    let wheelGeneration = 0;
    let wheelPendingDelta = 0;
    let wheelBusy = false;
    const waitWheelIdle = async (): Promise<void> => {
        while (wheelBusy || wheelPendingDelta !== 0) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 16));
        }
    };
    const finishWheelResize = () => {
        const generation = wheelGeneration;
        wheelEndTimer = window.setTimeout(() => {
            if (generation !== wheelGeneration) return;
            wheelEndTimer = 0;
            void (async () => {
                await waitWheelIdle();
                // 定时器期间又来了新的滚轮：批次尚未结束，不保存/清状态，让新批次续算。
                if (generation !== wheelGeneration) return;
                const final = wheelRect;
                if (!final) return;
                try {
                    await AppService.SaveLive2DWindowRect(Math.round(final.x), Math.round(final.y));
                } catch {
                    // 尺寸已实时改到窗口；存盘失败不把当前缩放弹回去
                }
                if (generation === wheelGeneration && wheelRect === final) {
                    wheelRect = null;
                    wheelAnchor = null;
                }
            })();
        }, 320);
    };
    const applyWheelResize = async (deltaPixels: number) => {
        try {
            if (!wheelRect) {
                const [pos, size] = await Promise.all([WailsWindow.Position(), WailsWindow.Size()]);
                wheelRect = {
                    x: Number(pos?.x) || 0,
                    y: Number(pos?.y) || 0,
                    width: Math.max(1, Math.round(Number(size?.width) || 1)),
                    height: Math.max(1, Math.round(Number(size?.height) || 1)),
                };
                wheelAnchor = {x: wheelRect.x + wheelRect.width / 2, y: wheelRect.y + wheelRect.height / 2};
            }
            const next = resizeRectByWheel(wheelRect, deltaPixels, wheelLimits);
            if (next.width === wheelRect.width && next.height === wheelRect.height) return;
            // 先改尺寸再居中落位；合并后的 delta 已包含同批滚轮，不再逐刻度排队读尺寸。
            await WailsWindow.SetSize(next.width, next.height);
            const anchor = wheelAnchor ?? {x: wheelRect.x + wheelRect.width / 2, y: wheelRect.y + wheelRect.height / 2};
            const placed = {
                width: next.width,
                height: next.height,
                x: Math.round(anchor.x - next.width / 2),
                y: Math.round(anchor.y - next.height / 2),
            };
            await WailsWindow.SetPosition(placed.x, placed.y);
            wheelRect = placed;
        } catch {
            // Wails 窗口已关/不可用时停止本刻度；不打断页面其余功能
        }
    };
    const scheduleWheel = (): void => {
        if (wheelBusy) return;
        wheelBusy = true;
        void (async () => {
            try {
                while (wheelPendingDelta !== 0) {
                    const delta = wheelPendingDelta;
                    wheelPendingDelta = 0;
                    await applyWheelResize(delta);
                }
            } finally {
                wheelBusy = false;
            }
        })();
    };
    const onWheel = (ev: WheelEvent) => {
        if (!isAltWheelResize(ev)) return; // 普通滚轮绝不缩放窗口
        ev.preventDefault();
        const deltaPixels = normalizeWheelDelta(ev.deltaY, ev.deltaMode || 0, window.innerHeight);
        if (!deltaPixels) return;
        window.clearTimeout(wheelEndTimer);
        wheelGeneration += 1;
        wheelPendingDelta += deltaPixels;
        scheduleWheel();
        finishWheelResize();
    };
    window.addEventListener("wheel", onWheel, {passive: false});

    window.addEventListener("beforeunload", () => {
        window.clearInterval(backdropTimer);
        window.clearInterval(framePoll);
        window.clearTimeout(firstFrameTimer);
        window.clearTimeout(wheelEndTimer);
        wheelGeneration += 1;
        window.removeEventListener("wheel", onWheel);
        window.removeEventListener("focus", onFocus);
        window.removeEventListener("keydown", onKey);
        try {
            offFrame?.();
        } catch {
            // ignore
        }
        report("unload");
        model?.dispose();
        model = null;
    });
}

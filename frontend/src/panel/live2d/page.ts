// #控制面板 · #立绘
/**
 * 立绘页：模型挂载、标定表、动作/表情/背景/几何绑定与空闲自动动作。
 * 正式提线四动作（手动接线 / 自动接线 / 查看标定 / 全部归正）、三档常驻开关与接线中遮罩也在这里编排。
 *
 * 边界：只管这一页的编排与生命周期（park 收摊），不碰渲染细节（全在 live2d/）、
 * 不碰标定算法（在 tether/）与弹窗实现（在 panel/live2d/）。
 * 410 行是"一页"的体量：挂载 + 轮询 + 导入导出 + 五个入口的接线，暂按单页面概念登记例外；
 * 真要压，就按"挂载 / 动作 / 模型管理"三块拆（见 P1 计划）。
 */

import {AppService} from "../../../bindings/betteraibridge";
import {Events} from "@wailsio/runtime";
import {ActionScheduler, type SchedulerAction} from "../shared/action-scheduler";
import {mountLive2DStage, type Live2DStageHandle, type StageAction, type ExpressionSpec} from "../../live2d-stage";
import {BodyBridge, type BodyCommand} from "../../emotion-visual/body/runtime/bridge";
import {runPreExtract, runDeepExtract} from "../../emotion-visual/tether/probe/runner";
import {toCalib} from "../../emotion-visual/tether/probe/index";
import type {ActionSpec, Live2DModelInfo} from "../../../bindings/betteraibridge/models";
import {esc, toast} from "../shell/core";
import type {PanelCtx} from "../shell/shell";
import {calibKey, clearCalib, closeCalibModals, loadCalib, loadSavedTable, live2dModelName} from "./storage";
import {openCalibModal} from "./calib";
import {openWiringModal} from "./wiring";
import {mountTetherControls} from "./mount/tether";
import {mountProfileSwitch} from "./mount/profile";
import {mountBodyModeSwitch} from "./mount/body-mode";
import {mountViewControls} from "./mount/view";
import {mountStageBackground} from "./mount/stage-background";
import {mountLive2DWindowControls} from "./mount/mirror-window";
import {mountDetailSwitches, type DetailUiHandle} from "./mount/detail-switches";
import {createWiringOverlay, WIRING_TEXT} from "./wiring-overlay";
import {applyEmotionFeed} from "./emotion-feed";
import {syncStoredProfile} from "./profile";
import {createMirrorPublisher, type MirrorPublisher} from "./mirror-publisher";
import {readViewSettings} from "../../live2d/view/view-settings";
import {getVoicePlaybackClock, isSpeechExpected, isSpeechFailed, onVoicePlaybackChange} from "../shared/voice";
import {ActionCueGate, type CueGateCommand} from "../../emotion-visual/body/runtime/action-cue-gate";
import {ConsciousSpeechGate} from "../../emotion-visual/body/conscious/gate";
import {createConsciousExecutor} from "../../emotion-visual/body/conscious/executor";
import {syncVoicePlaybackToStage} from "../shared/voice-stage-sync";
import type {MouthCue} from "../../live2d/mouth/mouth-timeline";

let activeBodyBridge: BodyBridge | null = null;
let activeActionGate: ActionCueGate | null = null;
let activeConsciousGate: ConsciousSpeechGate | null = null;
let activeConsciousExecutor: ReturnType<typeof createConsciousExecutor> | null = null;
let activeDetailTarget = "";
let activeDetailUi: DetailUiHandle | null = null;
let bodyCommandBound = false;
const ensureBodyCommandListener = () => {
    if (bodyCommandBound) return;
    bodyCommandBound = true;
    Events.On("body:command", (ev: {data?: unknown}) => {
        const cmd = ev?.data as BodyCommand | undefined;
        if (!cmd) return;
        const kind = String(cmd.kind || "").toLowerCase().trim();
        if (kind === "detail") {
            const switchID = String(cmd.id || "").trim();
            const optionID = String(cmd.value || "").trim();
            const target = activeDetailTarget;
            if (target && switchID && optionID) {
                const revert = Number(cmd.autoRevertMs ?? 0);
                if (revert > 0) {
                    // 自动动作模型的细节只在渲染层短暂叠加；不写 Go 状态、不跨页持久化。
                    activeDetailUi?.applyTransient(switchID, optionID, revert);
                } else {
                    void AppService.SetLive2DSwitch(target, switchID, optionID).catch((err) => toast(String(err)));
                }
            } else {
                toast("细节开关指令缺少目标");
            }
            return;
        }
        if (!activeBodyBridge) return;
        const id = String(cmd.id || "").toLowerCase().trim();
        if (kind === "conscious" || cmd.source === "conscious" || cmd.source === "natural") {
            if (activeConsciousExecutor) void activeConsciousExecutor.handle(cmd);
            return;
        }
        const clear = (kind === "action" || kind === "form") && (id === "none" || id === "off" || id === "cancel");
        if (activeActionGate && (kind === "action" || clear)) {
            activeActionGate.submit(cmd as CueGateCommand);
        } else {
            void activeBodyBridge.handleCommand(cmd);
        }
    });
};

// 立绘页：模型挂载、标定表、动作/表情/背景/几何绑定与空闲自动动作。
// 状态与关系统一收在一个实例里，模块只暴露 render / park 两个口子。
export function createLive2DPage(ctx: PanelCtx) {
    const {body} = ctx;
    let live2dStage: Live2DStageHandle | null = null;
    let live2dStageKey = "";
    let live2dScheduler: ActionScheduler | null = null;
    let live2dBodyBridge: BodyBridge | null = null;
    let live2dActionPoll: number | null = null;
    let live2dPageToken = 0;
    let live2dVoiceAnalyser: AnalyserNode | null = null;
    let live2dVoicePlaying = false;
    let live2dVoiceCue: MouthCue | null = null;
    let live2dVoiceUnsub: (() => void) | null = null;
    let live2dEmotionPoll: number | null = null;
    let live2dEmotionPolling = false;
    /** 离开立绘页后停在 park 态；独立窗仍开时唯一运行时/轮询不真正停下。 */
    let live2dParked = false;
    /** 独立透明立绘窗是否打开（Go 的 live2d:window 事件 / 初始状态查询同步）。 */
    let mirrorOpen = false;
    let mirrorPublisher: MirrorPublisher | null = null;
    let mirrorControlsDispose: (() => void) | null = null;
    let stageBgDispose: (() => void) | null = null;
    let detailUi: DetailUiHandle | null = null;
    let detailUiSide: HTMLElement | null = null;
    let detailUiTarget = "";
    let mirrorPump: number | null = null;
    const live2dSlug = () => new URLSearchParams(location.search).get("slug") || "";

    // 接线中遮罩：隐藏立绘 + 居中字幕；结束（成功/失败/取消）后再保留约 1 秒。
    // DOM 操作集中在这个回调里；重绘/离开页面由 dispose() 清定时并恢复。
    const wiringOverlay = createWiringOverlay({
        onChange: (active) => {
            const stage = body.querySelector<HTMLElement>(".l2d-stage");
            if (!stage) return;
            stage.classList.toggle("is-wiring", active);
            const overlay = stage.querySelector<HTMLElement>(".l2d-wiring-overlay");
            if (overlay) overlay.hidden = !active;
        },
    });

    const live2dBytes = (n: number) => {
        if (!n) return "—";
        if (n < 1024) return `${n} B`;
        if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
        return `${(n / 1024 / 1024).toFixed(1)} MB`;
    };

    const live2dPreviewSrc = (target: string, preview: string) => {
        const parts = preview.split("/").filter(Boolean).map(encodeURIComponent);
        return `/live2d/${encodeURIComponent(target)}/model/${parts.join("/")}`;
    };

    const live2dWhen = (iso: string) => {
        if (!iso) return "—";
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return iso;
        const pad = (v: number) => String(v).padStart(2, "0");
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };


    const live2dRows = (info: Live2DModelInfo): [string, string][] => [
        ["模型", live2dModelName(info)],
        ["体积", live2dBytes(info.bytes)],
        ["贴图 / 动作 / 表情", `${info.textures} / ${info.motions} / ${info.expressions}`],
        ["嘴型参数", (info.lipSync || []).join(", ") || "—"],
        ["来源", info.source || "—"],
        ["导入时间", live2dWhen(info.installedAt)],
    ];

    // 页面内确认条：插在右栏操作按钮上方，返回 true/false。
    const askLive2D = (text: string, okLabel: string): Promise<boolean> =>
        new Promise((resolve) => {
            const actions = body.querySelector<HTMLElement>(".l2d-actions");
            const host = actions?.parentElement;
            if (!actions || !host) {
                resolve(false);
                return;
            }
            host.querySelectorAll(":scope > .l2d-confirm").forEach((node) => node.remove());
            const bar = document.createElement("div");
            bar.className = "l2d-confirm";
            bar.innerHTML = `
                <p class="l2d-confirm-text">${esc(text)}</p>
                <div class="l2d-confirm-actions">
                    <button class="btn" data-l2d-no>取消</button>
                    <button class="btn danger" data-l2d-yes>${esc(okLabel)}</button>
                </div>`;
            const done = (value: boolean) => {
                bar.remove();
                resolve(value);
            };
            bar.querySelector<HTMLButtonElement>("[data-l2d-no]")?.addEventListener("click", () => done(false));
            bar.querySelector<HTMLButtonElement>("[data-l2d-yes]")?.addEventListener("click", () => done(true));
            host.insertBefore(bar, actions);
        });

    const stopActionPoll = () => {
        if (live2dActionPoll !== null) {
            window.clearInterval(live2dActionPoll);
            live2dActionPoll = null;
        }
    };

    const stopEmotionFeed = () => {
        if (live2dEmotionPoll !== null) {
            window.clearInterval(live2dEmotionPoll);
            live2dEmotionPoll = null;
        }
    };

    const feedEmotionsOnce = async () => {
        if (live2dEmotionPolling || document.visibilityState === "hidden") return;
        const stage = live2dStage;
        if (!stage || !stage.isReady) return;
        live2dEmotionPolling = true;
        try {
            const state = await AppService.EmotionState();
            if (live2dStage !== stage) return;
            // 自动选神只在尚未开启时启用；每拍重复 setAutoSpirit(true) 会清掉「全部归正」的手动覆盖。
            applyEmotionFeed(stage.body(), state);
        } catch {
            // 内核尚未就绪或状态暂不可读时静默跳过，下一拍再试。
        } finally {
            live2dEmotionPolling = false;
        }
    };

    const syncEmotionFeed = () => {
        // 独立窗开着时主窗口可能隐藏到托盘/最小化：情绪喂入继续（配合定时器兜底推进唯一运行时），
        // 这样独立窗里的角色仍会跟随情绪/待机；普通离开页面且没有独立窗时保持原行为。
        const should = !!live2dStage && (document.visibilityState !== "hidden" || mirrorOpen);
        if (should && live2dEmotionPoll === null) {
            live2dEmotionPoll = window.setInterval(() => { void feedEmotionsOnce(); }, 100);
            void feedEmotionsOnce();
        } else if (!should) {
            stopEmotionFeed();
        }
    };

    document.addEventListener("visibilitychange", syncEmotionFeed);

    // ---- 独立透明立绘窗（O-09）：唯一运行时只在这里，独立窗只吃最终参数帧 ----
    // 独立窗开着 → 把主舞台每帧最终参数经 BroadcastChannel 发出去；关掉就摘 sink，零额外开销。
    const syncMirrorPublishing = () => {
        if (mirrorOpen && live2dStage && live2dStage.isReady) {
            // 可靠 IPC：交给 Go 中转（存储最新帧 + 广播 live2d:frame），不再用 BroadcastChannel。
            mirrorPublisher ??= createMirrorPublisher({
                slug: live2dSlug(),
                publishFrame: (payload) => AppService.PublishLive2DFrame(live2dSlug(), payload),
                onError: (message) => {
                    void AppService.ReportLive2DMirror(live2dSlug(), message).catch(() => undefined);
                },
                maxFps: 30,
            });
            mirrorPublisher.attach(live2dStage);
            // 主窗口隐藏/最小化/被完全遮挡时 rAF 会停；独立窗仍开就约 30fps 探测并兜底推进同一个运行时。
            if (mirrorPump === null) {
                mirrorPump = window.setInterval(() => {
                    if (mirrorOpen && live2dStage) live2dStage.pumpMirrorWhileStalled?.();
                }, 33);
            }
        } else {
            mirrorPublisher?.detach();
            if (mirrorPump !== null) {
                window.clearInterval(mirrorPump);
                mirrorPump = null;
            }
        }
    };
    // 离开页面且独立窗已关：才真正收摊（停轮询、卸舞台）。独立窗还开时保持运行时继续供帧。
    const releaseParkedRuntime = () => {
        if (!live2dParked || mirrorOpen) return;
        stopActionPoll();
        stopEmotionFeed();
        live2dScheduler?.reset();
        live2dStage?.detach();
    };
    const setMirrorOpen = (open: boolean) => {
        mirrorOpen = open;
        syncMirrorPublishing();
        syncEmotionFeed();
        if (!open) releaseParkedRuntime();
    };
    // Go 开/关/调尺寸/重置位置都会广播 live2d:window；主页面据此更新窗口设置并驱动发布端。
    Events.On("live2d:window", (ev: {data?: unknown}) => {
        const data = ev?.data as {open?: unknown} | null | undefined;
        if (data && typeof data.open === "boolean") setMirrorOpen(data.open);
    });
    const refreshMirrorState = async () => {
        try {
            const st = await AppService.Live2DWindowState() as {open?: unknown} | null;
            setMirrorOpen(st?.open === true);
        } catch {
            // 读不到窗口状态时保持当前判断，不挡立绘页
        }
    };

    const disposeDetailUi = () => {
        detailUi?.dispose();
        detailUi = null;
        activeDetailUi = null;
        detailUiSide = null;
        detailUiTarget = "";
    };
    const ensureDetailUi = (side: HTMLElement, target: string): DetailUiHandle => {
        if (detailUi && detailUiSide === side && detailUiTarget === target) return detailUi;
        disposeDetailUi();
        detailUi = mountDetailSwitches({side, target, getStage: () => live2dStage});
        activeDetailUi = detailUi;
        detailUiSide = side;
        detailUiTarget = target;
        return detailUi;
    };

    const discardLive2D = () => {
        disposeDetailUi();
        wiringOverlay.dispose();
        mirrorPublisher?.detach();
        stopActionPoll();
        stopEmotionFeed();
        if (live2dVoiceUnsub) {
            live2dVoiceUnsub();
            live2dVoiceUnsub = null;
        }
        if (live2dBodyBridge) {
            const bridge = live2dBodyBridge;
            live2dBodyBridge = null;
            if (activeBodyBridge === bridge) activeBodyBridge = null;
            activeActionGate?.stop();
            activeActionGate = null;
            activeConsciousGate?.stop();
            activeConsciousGate = null;
            activeConsciousExecutor?.stop();
            activeConsciousExecutor = null;
            bridge.stop();
        }
        // 只重置调度器，不要置空：动作条挂载时刚创建，置空会让按钮彻底失效。
        live2dScheduler?.reset();
        if (live2dStage) {
            live2dStage.setVoiceAnalyser(null, false);
            live2dStage.dispose();
            live2dStage = null;
            live2dStageKey = "";
        }
    };

    const parkLive2D = () => {
        // 离开页面：立即撤遮罩、清未到期定时，并收掉可能还挂在 body 上的接线/标定模态。
        disposeDetailUi();
        wiringOverlay.dispose();
        closeCalibModals();
        live2dParked = true;
        mirrorControlsDispose?.();
        mirrorControlsDispose = null;
        stageBgDispose?.();
        stageBgDispose = null;
        if (mirrorOpen && live2dStage) {
            // 独立窗仍开：唯一 BodyRuntime/渲染器与喂情绪、动作轮询保持运行（只撤页面级 UI）。
            // 画布虽随旧 DOM 脱离文档，Pixi ticker 仍继续推进；回立绘页时由 attachLive2D 重新挂回新舞台。
            return;
        }
        stopActionPoll();
        stopEmotionFeed();
        live2dScheduler?.reset();
        live2dStage?.detach();
    };

    const toSchedulerAction = (action: ActionSpec, source: "user" | "model"): SchedulerAction => ({
        id: action.id,
        label: action.label,
        class: action.class === "state" ? "state" : "exec",
        kind: (action.kind === "expression" && action.class !== "exec"
            ? "expression"
            : action.kind) as StageAction["kind"],
        group: action.group,
        index: action.index,
        name: action.name,
        preset: action.preset,
        ms: action.ms,
        source,
    });

    const startBodyBridge = (handle: Live2DStageHandle) => {
        live2dBodyBridge?.stop();
        activeActionGate?.stop();
        activeActionGate = null;
        activeConsciousGate?.stop();
        activeConsciousGate = null;
        activeConsciousExecutor?.stop();
        activeConsciousExecutor = null;
        if (live2dVoiceUnsub) live2dVoiceUnsub();
        live2dVoiceUnsub = onVoicePlaybackChange((playing, state) => {
            live2dVoicePlaying = playing;
            live2dVoiceAnalyser = state.analyser;
            live2dVoiceCue = state.cue;
            if (live2dStage === handle && live2dStage.isReady) {
                syncVoicePlaybackToStage(live2dStage, state);
            }
        });
        ensureBodyCommandListener();
        const bridge = new BodyBridge({
            stage: handle,
            baseURL: async () => {
                try {
                    const base = await AppService.KernelBaseURL();
                    if (base) return base;
                } catch {
                    // 内核还没起来时退回 runtime 里缓存的端口
                }
                const port = ctx.runtime?.kernelPort;
                return port ? `http://127.0.0.1:${port}` : "";
            },
            onError: (err) => console.debug("[live2d][body-bridge]", err),
            // 时机统一交给 ActionCueGate：音频期间按锚点/音频窗口执行，无朗读/失效才随机回退。
            actionFormDelay: () => 0,
        });
        live2dBodyBridge = bridge;
        activeBodyBridge = bridge;
        activeActionGate = new ActionCueGate({
            execute: (cmd) => bridge.handleCommand(cmd as unknown as BodyCommand),
            cancelActive: () => {
                handle.body().cancelLibraryForeground();
                handle.stopAction();
            },
            isSpeechExpected,
            isSpeechFailed,
            getClock: () => getVoicePlaybackClock(),
            isFormPlayed: (id) => {
                try {
                    return handle.body().actionPlayedThisRound(id);
                } catch {
                    return false;
                }
            },
            beginRound: () => {
                try {
                    handle.body().beginActionRound();
                } catch {
                    // 舞台尚未挂好：本轮去重退化为门控本地记录。
                }
            },
            endRound: () => {
                try {
                    handle.body().endActionRound();
                } catch {
                    // 同上
                }
            },
        });
        const consciousExecutor = createConsciousExecutor({stage: handle, bridge});
        activeConsciousExecutor = consciousExecutor;
        const consciousGate = new ConsciousSpeechGate({
            getClock: () => getVoicePlaybackClock(),
            isForeground: () => {
                try {
                    const snap = handle.body().snapshot() as unknown as {libraryForm?: unknown; form?: unknown};
                    return !!(snap.libraryForm || snap.form);
                } catch {
                    return false;
                }
            },
            request: async (windowMs) => {
                const profile = String((handle.body().snapshot() as unknown as {profile?: string}).profile || "");
                const res = await AppService.ConsciousSpeechPoint(windowMs, profile) as unknown as {triggered?: boolean; hasForm?: boolean};
                return {triggered: !!res?.triggered, hasForm: !!res?.hasForm};
            },
        });
        activeConsciousGate = consciousGate;
        consciousGate.start();
        bridge.start();
    };

    // 舞台重挂/新加载时，用缓存的完整播放态补一次同步；cue 只交嘴型，说话形仍只收 analyser/playing。
    const replayVoiceTo = (target: Live2DStageHandle) => syncVoicePlaybackToStage(target, {
        playing: live2dVoicePlaying,
        analyser: live2dVoicePlaying ? live2dVoiceAnalyser : null,
        cue: live2dVoicePlaying ? live2dVoiceCue : null,
    });

    const attachLive2D = async (stage: HTMLElement, target: string, info: Live2DModelInfo, token: number) => {
        activeDetailTarget = target;
        const caption = stage.querySelector<HTMLElement>(".l2d-stage-cap");
        const side = stage.closest<HTMLElement>(".live2d-page")?.querySelector<HTMLElement>(".l2d-side") ?? null;
        const key = `${target}|${info.model3}|${info.installedAt}`;
        try {
            if (live2dStage && live2dStageKey === key && live2dStage.isReady) {
                live2dStage.attach(stage);
                live2dStage.setPaused(false);
                replayVoiceTo(live2dStage);
                stage.classList.add("is-live");
                if (!live2dBodyBridge) startBodyBridge(live2dStage);
                syncEmotionFeed();
                syncMirrorPublishing();
                if (side) {
                    ensureDetailUi(side, target).syncStage(live2dStage);
                }
                return;
            }
            discardLive2D();
            if (side) ensureDetailUi(side, target);
            // 初次进入/退出智能体后再回来：模型加载期间也和后端标定接线一样
            // 隐藏立绘并覆盖「接入中...」，避免只看到半透明预览或空舞台。
            wiringOverlay.begin();
            stage.classList.add("is-loading");
            if (caption) caption.textContent = "正在准备模型…";
            const expressions = await AppService.Live2DExpressions(target).catch(() => []);
            const view = await AppService.Live2DView(target).catch(() => null);
            if (token !== live2dPageToken) return;
            const handle = await mountLive2DStage({
                host: stage,
                modelURL: `/live2d/${encodeURIComponent(target)}/${info.model3.split("/").map(encodeURIComponent).join("/")}`,
                slug: target,
                expressions: expressions as unknown as ExpressionSpec[],
                onStatus: (status, message) => {
                    if (token !== live2dPageToken) return;
                    if (status === "error") {
                        stage.classList.remove("is-live", "is-loading");
                        if (caption) caption.textContent = message || "模型加载失败，先显示静态预览";
                        wiringOverlay.end();
                        return;
                    }
                    if (status === "ready") {
                        stage.classList.remove("is-loading");
                        stage.classList.add("is-live");
                        if (caption) caption.textContent = "站立 · 待机";
                    }
                },
            });
            if (token !== live2dPageToken) {
                handle.dispose();
                return;
            }
            live2dStage = handle;
            detailUi?.syncStage(handle);
            (window as unknown as { __babLive2DStage?: Live2DStageHandle }).__babLive2DStage = handle;
            live2dStageKey = key;
            // 正式三档：把存档档位（没有则默认档）同步到身体/动态拟真运行时，再让桥上报初始快照。
            syncStoredProfile(handle, target);
            startBodyBridge(handle);
            syncEmotionFeed();
            syncMirrorPublishing();
            // 已标定过的模型：直接对接（分段仿射），不用每次重测。
            const savedCalib = loadCalib(info);
            if (Object.keys(savedCalib).length) handle.setCalib(savedCalib);
            // 只读当前显示字段（大小/左右/上下/微动）；旧 view.json 里已删除的字段一律忽略。
            if (view) handle.applyView(readViewSettings(view));
            replayVoiceTo(handle);
            stage.classList.remove("is-loading");
            stage.classList.add("is-live");
            if (caption) caption.textContent = "站立 · 待机";
            wiringOverlay.end();
            // 没有已存标定的模型：首帧之后自动接一次线（不弹模态、不调 AI）。
            if (!Object.keys(savedCalib).length) window.setTimeout(() => void autoWire(info), 120);
        } catch (err) {
            stage.classList.remove("is-live", "is-loading");
            if (caption) caption.textContent = "模型没能加载，先显示静态预览";
            wiringOverlay.end();
            (window as unknown as { __babLive2DError?: string }).__babLive2DError = err instanceof Error ? `${err.message}\n${err.stack || ""}` : String(err);
            // 模型加载失败：别让独立窗空挂着一个旧/坏模型。
            if (mirrorOpen) void AppService.CloseLive2DWindow().catch(() => undefined);
        }
    };



    /**
     * 导入即自动接线（通用对照，纯几何、不调 AI）：
     * - 已有该模型的标定 → 什么都不做（调用方已经应用过）；
     * - 没有 → 后台跑一次深提取，写盘、setCalib，状态条报进度；失败则保留设计默认值。
     * 立绘在首帧之后才跑，期间只会有短暂参数抖动。
     */
    const autoWiring = new Set<string>();
    const autoWire = async (info: Live2DModelInfo): Promise<void> => {
        const stageNow = live2dStage;
        if (!stageNow || !stageNow.isReady) return;
        const key = calibKey(info);
        if (autoWiring.has(key)) return;
        if (loadSavedTable(info)) return;
        autoWiring.add(key);
        // 导入后的自动接线也需要让用户看到“接入中…”，避免模型突然抖动却无提示。
        wiringOverlay.begin();
        try {
            await new Promise<void>((r) => requestAnimationFrame(() => r()));
            const device = stageNow.probe;
            const meta = { slug: live2dModelName(info), modelHash: info.model3 };
            const probeTable = runPreExtract(device, meta);
            const deep = await runDeepExtract(device, probeTable);
            stageNow.setCalib(toCalib(deep));
            try {
                localStorage.setItem(key, JSON.stringify(deep));
            } catch {
                // 存不下只影响下次，不阻塞当前使用
            }
        } catch (err) {
            console.warn("[autoWire]", err);
        } finally {
            wiringOverlay.end();
        }
    };


    // 接线生命周期：模态真正打开 → 进入“接入中”；模态关闭（成功/失败/取消）→ 约 1 秒后恢复。
    // 查看标定不注入这两个回调，所以不算接线；若在查看标定里点“改一行 / 重新标定”，
    // 会经下面的 openWiring / openCalib 包装重新带上回调。
    const wiringLifecycle = {
        onOpen: () => wiringOverlay.begin(),
        onClose: () => wiringOverlay.end(),
    };

    // 手动接线是逐行调试工具，打开即停在可操作状态，不显示“接入中…”遮罩。
    const openWiring = (info: Live2DModelInfo): void =>
        openWiringModal(info, {stage: () => live2dStage});

    const openCalib = (info: Live2DModelInfo, opts: {fresh?: boolean; withAI?: boolean} = {}): void =>
        openCalibModal(info, opts, {
            stage: () => live2dStage,
            openWiring: (i) => openWiring(i),
            openCalib: (i, o) => openCalib(i, o),
            ...(opts.fresh ? wiringLifecycle : {}),
        });





    const startActionPoll = (target: string, token: number) => {
        stopActionPoll();
        live2dActionPoll = window.setInterval(() => {
            if (token !== live2dPageToken || !live2dScheduler) return;
            void AppService.TakePendingActions(target)
                .then((list) => {
                    for (const spec of (list || []) as unknown as ActionSpec[]) {
                        void live2dScheduler?.run(toSchedulerAction(spec, "model")).catch(() => undefined);
                    }
                })
                .catch(() => undefined);
        }, 1500);
    };

    const paintLive2D = (info: Live2DModelInfo, target: string, token: number) => {
        const page = body.querySelector<HTMLElement>(".live2d-page");
        const stage = page?.querySelector<HTMLElement>(".l2d-stage");
        const side = page?.querySelector<HTMLElement>(".l2d-side");
        if (!page || !stage || !side) return;
        if (!info.installed) {
            discardLive2D();
            stage.classList.remove("is-live", "is-loading");
            return;
        }
        if (!live2dScheduler) {
            live2dScheduler = new ActionScheduler({
                play: async (action) => {
                    const stageNow = live2dStage;
                    if (!stageNow) return false;
                    // 旧回复动作的 Cubism motion 不经过 BodyRuntime 形库；这里补上一个外部前景标记，
                    // 让说话身体叠加在动作期间让位（只留嘴线），动作结束自动回说话。
                    const external = action.kind === "motion";
                    if (external) stageNow.body().beginExternalForeground();
                    try {
                        return await stageNow.playAction(action as unknown as StageAction);
                    } finally {
                        if (external) stageNow.body().endExternalForeground();
                    }
                },
                setBusy: (busy) => AppService.SetActionBusy(target, busy).catch(() => undefined),
                record: async (action, ms, completed) => {
                    await AppService.RecordAction(target, action.id, action.class, action.source || "user", ms, completed)
                        .catch(() => undefined);
                },
                onChange: (state) => {
                    const box = page.querySelector<HTMLElement>(".l2d-motion-box:not(.l2d-expr-box):not(.l2d-view-box)");
                    (box as unknown as { setChipsBusy?: (b: boolean) => void } | null)?.setChipsBusy?.(state.busy);
                },
            });
        } else {
            live2dScheduler.reset();
        }
        // 操作台重排（2026-12-10）：动作、表情、概率性、微动、全部重置属旧设计，已下线，不再挂载。
        // 侧栏三块各自成模块，状态用 getStage() / isCurrent() 显式注入，不再直读闭包。
        const isCurrent = (t: number) => t === live2dPageToken;
        // 三档常驻开关与提线四动作（手动接线 / 自动接线 / 查看标定 / 全部归正）。
        mountProfileSwitch({side, target, getStage: () => live2dStage});
        // 两机切换（自动机 / 主动机）：挂在三档下面；进页/重绘/重开先读 BodyMode 恢复高亮。
        mountBodyModeSwitch({side});
        mountTetherControls({
            side,
            getStage: () => live2dStage,
            onManualWiring: () => openWiring(info),
            onAutoWiring: () => openCalib(info, {fresh: true, withAI: true}),
            onViewCalib: () => openCalib(info),
        });
        // 窗口设置：底部三按钮下方；独立窗打开时才展开尺寸/位置控件。
        mirrorControlsDispose?.();
        const mirrorControls = mountLive2DWindowControls({
            side,
            target,
            onState: (open) => setMirrorOpen(open),
        });
        mirrorControlsDispose = () => mirrorControls.dispose();
        void mountViewControls({side, target, token, getStage: () => live2dStage, isCurrent});
        // 舞台背景（独立于外观页）：显示三行之后；加载时把舞台自己的 CSS 变量写到 .live2d-page。
        stageBgDispose?.();
        const stageBg = mountStageBackground({side, target});
        stageBgDispose = () => stageBg.dispose();
        void attachLive2D(stage, target, info, token);
        startActionPoll(target, token);
    };

    const renderLive2DPage = async () => {
        const target = live2dSlug();
        const token = ++live2dPageToken;
        live2dParked = false;
        mirrorControlsDispose?.();
        mirrorControlsDispose = null;
        stageBgDispose?.();
        stageBgDispose = null;
        // 重绘：先清掉上一轮的接线遮罩/定时器与可能残留的接线/标定模态，避免永远藏着立绘。
        wiringOverlay.dispose();
        closeCalibModals();
        void refreshMirrorState();
        body.innerHTML = `
            <section class="live2d-page">
                <div class="l2d-stage"><p class="l2d-empty">${WIRING_TEXT}</p></div>
                <aside class="l2d-side"><div class="l2d-side-head">立绘信息</div></aside>
            </section>`;
        let info: Live2DModelInfo | null = null;
        try {
            info = await AppService.Live2DStatus(target) as unknown as Live2DModelInfo;
        } catch (err) {
            info = null;
            if (token === live2dPageToken) {
                body.querySelector(".l2d-stage")!.innerHTML = `<p class="l2d-err">读不到立绘状态：${esc(String(err))}</p>`;
            }
            return;
        }
        if (token !== live2dPageToken) return;
        const page = body.querySelector<HTMLElement>(".live2d-page")!;
        const stage = page.querySelector<HTMLElement>(".l2d-stage")!;
        const side = page.querySelector<HTMLElement>(".l2d-side")!;
        if (!info || !info.installed) {
            stage.innerHTML = `
                <div class="l2d-empty">
                    <div class="l2d-empty-mark">+</div>
                    <h3 class="l2d-empty-title">还没有安装立绘</h3>
                    <p class="l2d-empty-sub">模型包需要你自己准备，导入后这里会显示预览。</p>
                    <button class="btn primary" data-l2d-import>导入模型包</button>
                    <p class="l2d-tip">支持 .zip；需含 .model3.json；压缩包 ≤200 MB，解压后 ≤400 MB。</p>
                </div>`;
            stage.querySelector("[data-l2d-import]")?.addEventListener("click", async () => {
                const picked = await AppService.PickLive2DZip(target).catch((err) => {
                    toast(String(err));
                    return "";
                });
                if (!picked) return;
                toast("正在解压…");
                try {
                    await AppService.ImportLive2DFile(target, picked);
                    toast("立绘已就绪");
                    void AppService.CloseLive2DWindow().catch(() => undefined);
                    sessionStorage.setItem("bab.reopenLive2d", "1");
                    window.setTimeout(() => location.reload(), 700);
                } catch (err) {
                    toast(String(err));
                }
            });
            side.innerHTML = `
                <div class="l2d-side-head">立绘信息</div>
                <div class="l2d-info"><p class="l2d-info-empty">导入后这里会显示模型信息、体积与嘴型参数。</p></div>
                <p class="l2d-tip">模型版权归作者所有。BAB不内置任何立绘，也不重新分发模型文件。</p>
                <div class="l2d-actions"><button class="btn" data-l2d-import2>导入模型包</button></div>`;
            side.querySelector("[data-l2d-import2]")?.addEventListener("click", () => stage.querySelector<HTMLElement>("[data-l2d-import]")?.click());
            // 模型没了，独立窗也不该继续挂着旧模型。
            void AppService.CloseLive2DWindow().catch(() => undefined);
            discardLive2D();
            return;
        }

        const rows = live2dRows(info).map(([k, v]) => `<div class="l2d-row"><span>${esc(k)}</span><b title="${esc(v)}">${esc(v)}</b></div>`).join("");
        const preview = info.preview
            ? `<img class="l2d-preview" src="${live2dPreviewSrc(target, info.preview)}" alt="立绘预览" />`
            : `<p class="l2d-stage-note">这个模型没有可预览的贴图。</p>`;
        // 舞台背景独立于外观页：.l2d-bg 只读本页「舞台背景」写入的 --stage-bg-* 变量；无背景时透明。
        stage.innerHTML = `<div class="l2d-bg" aria-hidden="true"></div>${preview}<p class="l2d-stage-cap">站立 · 待机</p>
            <div class="l2d-wiring-overlay" role="status" aria-live="polite" hidden><p class="l2d-wiring-text">${WIRING_TEXT}</p></div>`;
        side.innerHTML = `
            <div class="l2d-side-head">立绘信息</div>
            <div class="l2d-info">${rows}</div>
            ${info.warning ? `<p class="l2d-warn">${esc(info.warning)}</p>` : ""}
            <div class="l2d-actions">
                <div class="l2d-actions-row">
                    <button class="btn" data-l2d-import>替换</button>
                    <button class="btn danger" data-l2d-remove>移除</button>
                    <button class="btn" data-l2d-open>打开文件夹</button>
                </div>
            </div>`;
        side.querySelector("[data-l2d-open]")?.addEventListener("click", () => { void AppService.OpenLive2DFolder(target).catch((err) => toast(String(err))); });
        side.querySelector("[data-l2d-import]")?.addEventListener("click", async () => {
            const ok = await askLive2D(`替换「${live2dModelName(info)}」？旧模型文件会被删掉。`, "替换");
            if (!ok) return;
            // 换模型 = 换表：旧模型的标定持久化一起清掉，避免新模型顶着旧表跑。
            clearCalib(info, live2dStage);
            const picked = await AppService.PickLive2DZip(target).catch((err) => { toast(String(err)); return ""; });
            if (!picked) return;
            toast("正在解压…");
            try {
                await AppService.ImportLive2DFile(target, picked);
                toast("立绘已就绪");
                void AppService.CloseLive2DWindow().catch(() => undefined);
                sessionStorage.setItem("bab.reopenLive2d", "1");
                window.setTimeout(() => location.reload(), 700);
            } catch (err) {
                toast(String(err));
            }
        });
        side.querySelector("[data-l2d-remove]")?.addEventListener("click", async () => {
            const ok = await askLive2D(`删掉「${live2dModelName(info)}」？模型文件会从磁盘删除，智能体与记忆不受影响。`, "移除");
            if (!ok) return;
            try {
                await AppService.RemoveLive2D(target);
                // 模型没了，它的标定持久化也不该留着（同名模型再导入会被旧表顶掉）。
                clearCalib(info, live2dStage);
                void AppService.CloseLive2DWindow().catch(() => undefined);
                toast("已移除立绘");
                if (live2dPageToken === token) void renderLive2DPage();
            } catch (err) {
                toast(String(err));
            }
        });
        paintLive2D(info, target, token);
    };
    return {render: renderLive2DPage, park: parkLive2D};
};

let page: ReturnType<typeof createLive2DPage> | null = null;  export function renderLive2DPage(ctx: PanelCtx): Promise<void> {     page ??= createLive2DPage(ctx);     return page.render(); }  export function parkLive2D(): void {     page?.park(); }

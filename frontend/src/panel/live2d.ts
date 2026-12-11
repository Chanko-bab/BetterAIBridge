import {AppService} from "../../bindings/betteraibridge";
import {ActionScheduler, type SchedulerAction} from "../action-scheduler";
import {mountLive2DStage, type Live2DStageHandle, type StageAction, type ExpressionSpec} from "../live2d-stage";
import {runPreExtract, runDeepExtract} from "../tether/probeRunner";
import {toCalib} from "../tether/probe";
import {cs} from "../tether/coordinateSystem";
import type {ActionSpec, Live2DModelInfo} from "../../bindings/betteraibridge/models";
import {esc, toast} from "./core";
import type {PanelCtx} from "./shell";
import {calibKey, clearCalib, loadCalib, loadSavedTable, live2dModelName} from "./live2d/storage";
import {openCalibModal} from "./live2d/calib";
import {openWiringModal} from "./live2d/wiring";

// 立绘页：模型挂载、标定表、动作/表情/背景/几何绑定与空闲自动动作。
// 状态与关系统一收在一个实例里，模块只暴露 render / park 两个口子。
export function createLive2DPage(ctx: PanelCtx) {
    const {body} = ctx;
    let live2dStage: Live2DStageHandle | null = null;
    let live2dStageKey = "";
    /** 几何拖动 → 参数调试 Drawer 的回调；舞台可能晚于侧栏创建，故存一份在模块级，ready 时补注册 */
    let tetherDofHook: ((lineId: string, dofKey: string, value: number) => void) | null = null;
    let live2dScheduler: ActionScheduler | null = null;
    let live2dActionPoll: number | null = null;
    let live2dPageToken = 0;
    let live2dVoiceAnalyser: AnalyserNode | null = null;
    let live2dVoicePlaying = false;
    // actions.txt 的动作语义/概率配置 + 空闲自动动作计时器。
    let live2dActionCfg: {
        gapMin: number;
        gapMax: number;
        normalProb: number;
        autoPlay: boolean;
        items: { id: string; name: string; desc: string; prob: number }[];
    } | null = null;
    let live2dIdleTimer: number | null = null;
    let live2dIdleSpecs: ActionSpec[] = [];
    const live2dSlug = () => new URLSearchParams(location.search).get("slug") || "";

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

    const discardLive2D = () => {
        stopActionPoll();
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
        // 空闲自动动作的计时器也必须停：它每 tick 都会续期，
        // 只靠 stage/stage 判空是停不下来的。
        stopIdleRunner();
        stopActionPoll();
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

    const runAction = async (action: ActionSpec) => {
        if (!live2dScheduler) return;
        const mapped = toSchedulerAction(action, "user");
        await live2dScheduler.run(mapped).catch((err) => toast(String(err)));
    };

    const attachLive2D = async (stage: HTMLElement, target: string, info: Live2DModelInfo, token: number) => {
        const caption = stage.querySelector<HTMLElement>(".l2d-stage-cap");
        const key = `${target}|${info.model3}|${info.installedAt}`;
        try {
            if (live2dStage && live2dStageKey === key && live2dStage.isReady) {
                live2dStage.attach(stage);
                live2dStage.setPaused(false);
                live2dStage.setVoiceAnalyser(live2dVoicePlaying ? live2dVoiceAnalyser : null, live2dVoicePlaying);
                stage.classList.add("is-live");
                return;
            }
            discardLive2D();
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
            (window as unknown as { __babLive2DStage?: Live2DStageHandle }).__babLive2DStage = handle;
            if (tetherDofHook) handle.onTetherDof(tetherDofHook);
            live2dStageKey = key;
            // 已标定过的模型：直接对接（分段仿射），不用每次重测。
            const savedCalib = loadCalib(info);
            if (Object.keys(savedCalib).length) handle.setCalib(savedCalib);
            if (view) {
                handle.applyView({
                    scale: view.scale,
                    offsetX: view.offsetX,
                    offsetY: view.offsetY,
                    exprWeight: view.exprWeight,
                    ampScale: view.ampScale,
                    idleMotion: view.idleMotion !== false,
                });
            }
            handle.setVoiceAnalyser(live2dVoicePlaying ? live2dVoiceAnalyser : null, live2dVoicePlaying);
            stage.classList.remove("is-loading");
            stage.classList.add("is-live");
            if (caption) caption.textContent = "站立 · 待机";
            // 没有已存标定的模型：首帧之后自动接一次线（不弹模态、不调 AI）。
            if (!Object.keys(savedCalib).length) window.setTimeout(() => void autoWire(info), 120);
        } catch (err) {
            stage.classList.remove("is-live", "is-loading");
            if (caption) caption.textContent = "模型没能加载，先显示静态预览";
            (window as unknown as { __babLive2DError?: string }).__babLive2DError = err instanceof Error ? `${err.message}\n${err.stack || ""}` : String(err);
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
        }
    };


    const openCalib = (info: Live2DModelInfo, opts: {fresh?: boolean; withAI?: boolean} = {}): void =>
        openCalibModal(info, opts, {stage: () => live2dStage, openWiring: (i) => openWiring(i), openCalib: (i, o) => openCalib(i, o)});

    const openWiring = (info: Live2DModelInfo): void =>
        openWiringModal(info, {stage: () => live2dStage});


    const mountActionChips = async (target: string, side: HTMLElement, token: number) => {
        const box = document.createElement("div");
        box.className = "l2d-motion-box";
        box.innerHTML = `<div class="l2d-motion-head">动作</div><div class="l2d-chips"></div>`;
        side.insertBefore(box, side.querySelector(".l2d-actions"));
        const chips = box.querySelector<HTMLElement>(".l2d-chips")!;
        box.dataset.chips = "1";
        (box as unknown as { setChipsBusy?: (busy: boolean) => void }).setChipsBusy = (busy: boolean) => {
            // 忙时只做视觉提示，不禁用按钮：禁用会把单击吞掉，看起来像「要点两次」。
            chips.classList.toggle("is-busy", busy);
        };
        let actions: ActionSpec[] = [];
        try {
            actions = await AppService.Live2DActions(target) as unknown as ActionSpec[];
        } catch {
            actions = [];
        }
        // 姿态（kind=pose）不进动作条：动作条只放一次性动作；
        // 16 个姿态由下方「姿态」网格手动点选（保持型状态，模型也可用 <<act:pose_xx_xx>> 驱动）。
        actions = actions.filter((a) => a.kind !== "pose");
        if (token !== live2dPageToken || !side.contains(box)) return;
        const badge = (a: ActionSpec) => (a.kind === "motion" ? "motion" : a.kind === "expression" ? "expr" : "proc");
        chips.innerHTML = actions.map((a, i) => `
            <button class="l2d-chip${i === 0 ? " is-current" : ""}" data-act="${esc(a.id)}" title="${esc(a.label)}">
                <span class="l2d-chip-label">${esc(a.label)}</span>
                <i class="l2d-chip-badge">${badge(a)}</i>
            </button>`).join("");
        // 事件委托：chips 容器只绑一次，内部按钮重建也不会丢监听（之前每次刷新
        // 都重建按钮，第一次点击常打在旧 DOM 上，于是「要点两次」）。
        chips.addEventListener("click", (ev) => {
            const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-act]");
            if (!btn || !chips.contains(btn)) return;
            const hit = actions.find((a) => a.id === btn.dataset.act);
            if (hit) void runAction(hit);
        });
    };

    const mountExpressionChips = async (target: string, side: HTMLElement, token: number) => {
        // 先占位再取数据：三个块靠插入顺序排版，异步会让「表情」掉到「显示」后面。
        const box = document.createElement("div");
        box.className = "l2d-motion-box l2d-expr-box";
        box.innerHTML = `<div class="l2d-motion-head">表情</div><div class="l2d-chips"></div>`;
        side.insertBefore(box, side.querySelector(".l2d-actions"));
        let list: ExpressionSpec[] = [];
        try {
            list = await AppService.Live2DExpressions(target) as unknown as ExpressionSpec[];
        } catch {
            list = [];
        }
        if (token !== live2dPageToken || !side.isConnected || !box.isConnected) return;
        const usable = list.filter((e) => !e.utility);
        if (!usable.length) {
            box.remove();
            return;
        }
        const chips = box.querySelector<HTMLElement>(".l2d-chips")!;
        const levelBadge = (e: ExpressionSpec) => {
            switch ((e.level || "").toLowerCase()) {
                case "vts": return "vts";
                case "cdi": return "cdi";
                case "model3": return "m3";
                case "standard": return "std";
                case "builtin": return "base";
                default: return "exp";
            }
        };
        chips.innerHTML = usable.map((e) => `
            <button class="l2d-chip is-expr" data-expr="${esc(e.id)}" title="${esc(e.evidence || e.label)}">
                <span class="l2d-chip-label">${esc(e.label)}</span>
                <i class="l2d-chip-badge">${levelBadge(e)}</i>
            </button>`).join("");
        const refresh = () => {
            const active = live2dStage?.activeExpression || "";
            chips.querySelectorAll<HTMLButtonElement>("[data-expr]").forEach((btn) => {
                btn.classList.toggle("is-active", btn.dataset.expr === active);
            });
        };
        chips.querySelectorAll<HTMLButtonElement>("[data-expr]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const id = btn.dataset.expr || "";
                const stage = live2dStage;
                if (!stage) return;
                if (stage.activeExpression === id) {
                    stage.setExpression(id, 0, 220);
                } else {
                    stage.setExpression(id, 1, 260);
                }
                window.setTimeout(refresh, 120);
            });
        });
        window.setTimeout(refresh, 400);
    };

    /**
     * 背景图层（2026-12-10）：按智能体存，渲染在皮套之下。
     * 只改 .l2d-bg 这个 div 的样式，不动渲染引擎，也不跟随模型缩放。
     */
    const bgUrlOf = (target: string, name: string) => `/live2d/${encodeURIComponent(target)}/bg/${encodeURIComponent(name)}`;
    type BgCfg = { bg?: string; bgType?: string; fit?: string; opacity?: number; enabled?: boolean };
    const paintBackground = (host: HTMLElement | null, target: string, cfg: BgCfg) => {
        if (!host) return;
        let layer = host.querySelector<HTMLElement>(".l2d-bg");
        if (!layer) {
            layer = document.createElement("div");
            layer.className = "l2d-bg";
            host.prepend(layer);
        }
        const layerEl = layer;
        const has = !!cfg.bg;
        const visible = has && cfg.enabled !== false;
        layerEl.style.display = visible ? "" : "none";
        layerEl.style.opacity = String(cfg.opacity && cfg.opacity > 0 ? cfg.opacity : 1);
        const old = layerEl.querySelector<HTMLVideoElement>("video.l2d-bg-video");
        if (!has) {
            layerEl.style.backgroundImage = "";
            if (old) {
                old.pause();
                old.remove();
            }
            return;
        }
        const url = bgUrlOf(target, cfg.bg!);
        if (cfg.bgType === "video") {
            let video = old;
            if (!video) {
                video = document.createElement("video");
                video.className = "l2d-bg-video";
                video.muted = true;
                video.loop = true;
                video.autoplay = true;
                video.playsInline = true;
                video.setAttribute("muted", "");
                video.setAttribute("playsinline", "");
                layerEl.appendChild(video);
            }
            if (video.dataset.src !== url) {
                video.dataset.src = url;
                video.src = url;
            }
            video.style.objectFit = cfg.fit === "contain" ? "contain" : "cover";
            layerEl.style.backgroundImage = "";
            if (visible) void video.play().catch(() => undefined);
            else video.pause();
            return;
        }
        if (old) {
            old.pause();
            old.remove();
        }
        layerEl.style.backgroundImage = `url("${url}")`;
        layerEl.style.backgroundSize = cfg.fit === "contain" ? "contain" : "cover";
        layerEl.style.backgroundPosition = "center center";
        layerEl.style.backgroundRepeat = "no-repeat";
    };
    const mountBackgroundBox = async (side: HTMLElement, target: string, stageEl: HTMLElement, token: number) => {
        if (side.querySelector("[data-bg-box]")) return;
        const box = document.createElement("div");
        box.className = "l2d-motion-box l2d-bg-box";
        box.dataset.bgBox = "1";
        box.innerHTML = `
            <div class="l2d-motion-head">背景</div>
            <div class="l2d-bg-row">
                <button class="btn" data-bg-pick>替换背景</button>
                <label class="l2d-bg-toggle"><input type="checkbox" data-bg-on> 显示</label>
            </div>
            <div class="l2d-bg-row">
                <span class="l2d-bg-label">不透明度</span>
                <input type="range" min="0.05" max="1" step="0.01" value="1" data-bg-opacity>
                <select data-bg-fit><option value="cover">铺满</option><option value="contain">完整</option></select>
            </div>`;
        side.insertBefore(box, side.querySelector(".l2d-actions"));
        let cfg: BgCfg = {};
        try {
            const got = (await AppService.Live2DView(target)) as unknown as Record<string, unknown>;
            cfg = {
                bg: (got.bg as string) || "",
                bgType: (got.bgType as string) === "video" ? "video" : "image",
                fit: (got.bgFit as string) || "cover",
                opacity: typeof got.bgOpacity === "number" ? (got.bgOpacity as number) : 1,
                enabled: got.bgEnabled !== false,
            };
        } catch {
            // 读不到就用空背景。
        }
        if (token !== live2dPageToken || !box.isConnected) return;
        const on = box.querySelector<HTMLInputElement>("[data-bg-on]")!;
        const op = box.querySelector<HTMLInputElement>("[data-bg-opacity]")!;
        const fit = box.querySelector<HTMLSelectElement>("[data-bg-fit]")!;
        const sync = () => {
            on.checked = cfg.enabled !== false;
            on.disabled = !cfg.bg;
            op.disabled = !cfg.bg;
            fit.disabled = !cfg.bg;
            op.value = String(cfg.opacity ?? 1);
            fit.value = cfg.fit === "contain" ? "contain" : "cover";
            paintBackground(stageEl, target, cfg);
        };
        sync();
        const save = () => {
            void (async () => {
                try {
                    const cur = (await AppService.Live2DView(target)) as unknown as Record<string, unknown>;
                    Object.assign(cur, {
                        bg: cfg.bg ?? "",
                        bgType: cfg.bgType === "video" ? "video" : "image",
                        bgFit: cfg.fit ?? "cover",
                        bgOpacity: cfg.opacity ?? 1,
                        bgEnabled: cfg.enabled !== false,
                    });
                    await AppService.SaveLive2DView(target, cur as never);
                } catch {
                    // 存不下只影响下次启动，不阻塞当前画面。
                }
            })();
        };
        box.querySelector("[data-bg-pick]")?.addEventListener("click", async () => {
            const name = await AppService.PickLive2DBackground(target).catch((err) => {
                toast(String(err));
                return "";
            });
            if (!name) return;
            cfg = { ...cfg, bg: name, bgType: /\.mp4$/i.test(name) ? "video" : "image", enabled: true };
            sync();
            save();
            toast(/\.mp4$/i.test(name) ? "背景视频已替换（静音循环）" : "背景已替换");
        });
        on.addEventListener("change", () => {
            cfg.enabled = on.checked;
            sync();
            save();
        });
        op.addEventListener("input", () => {
            cfg.opacity = Number(op.value);
            paintBackground(stageEl, target, cfg);
        });
        op.addEventListener("change", save);
        fit.addEventListener("change", () => {
            cfg.fit = fit.value;
            sync();
            save();
        });
    };

    /**
     * 提线托条（2026-12-10）：**全部我们的参数**（21 行冻结 + 3 条提线层）按线下排，
     * 一条线一块、同一线的各自由度逐行；打开时同时点亮画布上的几何框架（活线/辅线/各线框）。
     */
    const DOF_CN: Record<string, string> = {
        x: "x", y: "y", depth: "前倾", tilt: "歪头",
        elbowL: "左肘", wristL: "左腕", handL: "左手",
        elbowR: "右肘", wristR: "右腕", handR: "右手",
        open: "张嘴", L: "左侧", R: "右侧", corner: "嘴角",
    };
    const mountTetherSliders = (side: HTMLElement) => {
        if (side.querySelector("[data-tether-box]")) return;
        const box = document.createElement("div");
        box.className = "l2d-motion-box l2d-tether-box";
        box.dataset.tetherBox = "1";
        box.style.position = "relative";
        const head = document.createElement("div");
        head.className = "l2d-motion-head";
        head.textContent = "提线";
        const dbgBtn = document.createElement("button");
        dbgBtn.className = "btn tether-debug-btn";
        dbgBtn.type = "button";
        dbgBtn.textContent = "参数调试";
        head.appendChild(dbgBtn);
        const resetBtn = document.createElement("button");
        resetBtn.className = "btn tether-debug-btn";
        resetBtn.type = "button";
        resetBtn.textContent = "全部归正";
        resetBtn.title = "把 24 行提线参数写回模型默认值（不动大小/位置/表情强度/动作幅度）";
        head.appendChild(resetBtn);
        box.appendChild(head);
        // 调试改成右侧 Drawer：点「参数调试」滑出，点 × 或再点按钮关闭；点外部不收回。
        const pop = document.createElement("div");
        pop.className = "tether-popover tether-drawer";
        // 几何框架显隐：直接按 DOM 同步（舞台叠层在页面重渲染后可能换实例，按 handle 调不可靠）
        const syncFrames = (on: boolean) => {
            document.querySelectorAll<HTMLElement>(".tether-debug").forEach((el) => {
                el.style.display = on ? "block" : "none";
            });
        };
        syncFrames(false);
        pop.innerHTML = `<div class="tether-pop-head">
                <div class="tether-pop-title">全部参数<button class="tether-drawer-x" data-tether-close title="关闭">×</button></div>
                <span class="tether-pop-hint">拖动即生效 · 打开时画布显示几何框架</span></div>`;
        const list = document.createElement("div");
        list.className = "tether-pop-list";
        pop.appendChild(list);
        // Drawer 挂到 body：侧栏在滚动容器里且有 transform，挂 box 会让 fixed 相对容器定位
        document.querySelectorAll("body > .tether-drawer").forEach((n) => n.remove());
        document.body.appendChild(pop);
        const closePop = () => {
            if (!pop.classList.contains("is-open")) return;
            pop.classList.remove("is-open");
            dbgBtn.classList.remove("is-on");
            live2dStage?.setDebugVisible(false);
            syncFrames(false);
        };
        pop.querySelector("[data-tether-close]")?.addEventListener("click", closePop);
        dbgBtn.addEventListener("click", () => {
            if (pop.classList.contains("is-open")) {
                closePop();
                return;
            }
            pop.classList.add("is-open");
            dbgBtn.classList.add("is-on");
            live2dStage?.setDebugVisible(true);
            syncFrames(true);
        });
        const push = (id: string, raw: number, min: number, max: number) => {
            const n = Math.max(min, Math.min(max, Number.isFinite(raw) ? raw : 0));
            const [lineId, dofKey] = id.split(".");
            live2dStage?.setTetherDof(lineId, dofKey, n);
            list.querySelectorAll<HTMLInputElement>(`[data-tether="${id}"],[data-tether-num="${id}"]`)
                .forEach((el) => { el.value = String(Math.round(n * 1000) / 1000); });
        };
        resetBtn.addEventListener("click", () => {
            for (const line of cs.lines) {
                for (const dof of line.dofs) {
                    const [min, max] = dof.range;
                    push(`${line.id}.${dof.key}`, 0, min, max);
                }
            }
            toast("提线参数已全部归正");
        });
        for (const line of cs.lines) {
            const block = document.createElement("div");
            block.className = "tether-line-block";
            block.innerHTML = `<div class="tether-line-name">${line.cn}</div>`;
            for (const dof of line.dofs) {
                const [min, max] = dof.range;
                const step = max - min <= 4 ? 0.01 : 0.5;
                const cell = document.createElement("label");
                cell.className = "tether-slider";
                cell.innerHTML = `<span class="tether-slider-name">${DOF_CN[dof.key] ?? dof.key}</span>
                    <input type="range" min="${min}" max="${max}" step="${step}" value="0" data-tether="${line.id}.${dof.key}">
                    <input type="number" min="${min}" max="${max}" step="${step}" value="0" data-tether-num="${line.id}.${dof.key}">
                    <span class="tether-slider-range">${min}..${max}</span>`;
                block.appendChild(cell);
            }
            list.appendChild(block);
        }
        list.addEventListener("input", (ev) => {
            const el = ev.target as HTMLInputElement;
            const id = el.dataset.tether;
            if (!id) return;
            push(id, Number(el.value), Number(el.min), Number(el.max));
        });
        list.addEventListener("change", (ev) => {
            const el = ev.target as HTMLInputElement;
            const id = el.dataset.tetherNum;
            if (!id) return;
            push(id, Number(el.value), Number(el.min), Number(el.max));
        });
        // 画布上拖几何框架 → 回写 Drawer 滑条（双向同步：这边拖了，那边也得动）
        tetherDofHook = (lineId, dofKey, value) => {
            const id = `${lineId}.${dofKey}`;
            const v = String(Math.round(Number(value) * 1000) / 1000);
            list.querySelectorAll<HTMLInputElement>(`[data-tether="${id}"],[data-tether-num="${id}"]`).forEach((el) => {
                if (document.activeElement === el) return; // 正在操作滑条时不抢焦点
                el.value = v;
            });
        };
        live2dStage?.onTetherDof(tetherDofHook);
        side.insertBefore(box, side.querySelector(".l2d-actions"));
    };

    const mountViewControls = async (target: string, token: number) => {
        const side = body.querySelector<HTMLElement>(".l2d-side");
        if (!side) return;
        const box = document.createElement("div");
        box.className = "l2d-motion-box l2d-view-box";
        box.innerHTML = `<div class="l2d-motion-head">显示</div>`;
        side.insertBefore(box, side.querySelector(".l2d-actions"));
        let view = { scale: 1, offsetX: 0, offsetY: 0, exprWeight: 1, ampScale: 1, idleMotion: true };
        try {
            const got = await AppService.Live2DView(target);
            if (got) view = { scale: got.scale, offsetX: got.offsetX, offsetY: got.offsetY, exprWeight: got.exprWeight, ampScale: got.ampScale, idleMotion: got.idleMotion !== false };
        } catch {
            // 读不到就用默认值。
        }
        if (token !== live2dPageToken || !box.isConnected) return;
        type NumKey = "scale" | "offsetX" | "offsetY" | "exprWeight" | "ampScale";
        // 大小 1.0 = 铺满视口不裁切（等比缩放基准）；0.2 起可缩得很小，最大放大到 1.6。
        const rows: [string, NumKey, number, number, number][] = [
            ["大小", "scale", 0.2, 1.6, 0.02],
            ["左右", "offsetX", -100, 100, 1],
            ["上下", "offsetY", -100, 100, 1],
            ["表情强度", "exprWeight", 0.3, 1, 0.01],
            ["动作幅度", "ampScale", 0.2, 2, 0.01],
        ];
        const fmt = (n: number) => String(Math.round(n * 100) / 100);
        for (const [label, key, min, max, step] of rows) {
            const row = document.createElement("div");
            row.className = "l2d-view-row";
            row.innerHTML = `
                <span class="l2d-view-name">${label}</span>
                <span class="l2d-view-edge">${fmt(min)}</span>
                <input class="l2d-view-input" type="range" data-view="${key}" min="${min}" max="${max}" step="${step}" value="${fmt(view[key])}">
                <span class="l2d-view-edge">${fmt(max)}</span>
                <input class="l2d-view-num" type="number" data-view-num="${key}" min="${min}" max="${max}" step="${step}" value="${fmt(view[key])}">
                <button class="l2d-view-ok" data-view-ok="${key}" title="按输入框数值设置">确定</button>`;
            box.appendChild(row);
        }
        side.insertBefore(box, side.querySelector(".l2d-actions"));

        let saveTimer = 0;
        const save = () => {
            window.clearTimeout(saveTimer);
            saveTimer = window.setTimeout(() => {
                void AppService.SaveLive2DView(target, view).catch(() => undefined);
            }, 400);
        };
        const rowOf = (key: string) => box.querySelector<HTMLElement>(`.l2d-view-row:has([data-view="${key}"])`);
        const syncRow = (key: NumKey) => {
            const row = rowOf(key);
            const range = row?.querySelector<HTMLInputElement>(".l2d-view-input");
            const num = row?.querySelector<HTMLInputElement>(".l2d-view-num");
            const text = fmt(view[key]);
            if (range) range.value = text;
            if (num) num.value = text;
        };
        const applyRow = (key: NumKey, raw: number, fromInput = false) => {
            const row = rowOf(key);
            const range = row?.querySelector<HTMLInputElement>(".l2d-view-input");
            const min = Number(range?.min ?? -Infinity);
            const max = Number(range?.max ?? Infinity);
            if (!Number.isFinite(raw)) return;
            const n = Math.max(min, Math.min(max, raw));
            view[key] = n;
            syncRow(key);
            if (fromInput) live2dStage?.applyView(view);
            save();
            return n;
        };
        // 旧设计的下线函数保留（便于回滚），不再挂载。
        void mountActionChips;
        void mountExpressionChips;
        void mountProbabilityBox;
        box.querySelectorAll<HTMLInputElement>("[data-view]").forEach((input) => {
            const key = input.dataset.view as NumKey;
            input.addEventListener("input", () => {
                const n = Number(input.value);
                view[key] = n;
                syncRow(key);
                live2dStage?.applyView(view);
                save();
            });
        });
        box.querySelectorAll<HTMLButtonElement>("[data-view-ok]").forEach((btn) => {
            const key = btn.dataset.viewOk as NumKey;
            const commit = () => {
                const num = rowOf(key)?.querySelector<HTMLInputElement>(".l2d-view-num");
                if (!num) return;
                applyRow(key, Number(num.value), true);
            };
            btn.addEventListener("click", commit);
            rowOf(key)?.querySelector<HTMLInputElement>(".l2d-view-num")?.addEventListener("keydown", (ev) => {
                if ((ev as KeyboardEvent).key === "Enter") commit();
            });
        });
    };

    // 概率性：读 actions.txt（间隔 + 普通动作概率 + 每动作概率），改完即存。
    const mountProbabilityBox = (side: HTMLElement, target: string, token: number) => {
        const box = document.createElement("div");
        box.className = "l2d-motion-box l2d-prob-box";
        box.innerHTML = `<div class="l2d-motion-head">概率性</div><div class="l2d-prob-body">正在读 actions.txt…</div>`;
        side.insertBefore(box, side.querySelector(".l2d-actions"));
        const body = box.querySelector<HTMLElement>(".l2d-prob-body")!;
        let cfg: NonNullable<typeof live2dActionCfg> | null = null;
        const save = () => {
            if (!cfg) return;
            void AppService.SaveLive2DActionConfig(target, cfg as never).catch(() => undefined);
        };
        const row = (label: string, min: number, max: number, value: number, unit: string, on: (v: number) => void) => {
            const wrap = document.createElement("div");
            wrap.className = "l2d-view-row";
            wrap.innerHTML = `<span class="l2d-view-name">${esc(label)}</span><span class="l2d-view-edge">${min}${unit}</span><input class="l2d-view-range" type="range" min="${min}" max="${max}" step="1" value="${value}"><span class="l2d-view-edge">${max}${unit}</span><input class="l2d-view-num" type="number" min="${min}" max="${max}" value="${value}"><button class="l2d-view-ok" type="button">确定</button>`;
            const range = wrap.querySelector<HTMLInputElement>("input[type=range]")!;
            const num = wrap.querySelector<HTMLInputElement>(".l2d-view-num")!;
            const commit = (raw: number, fromInput: boolean) => {
                const n = Math.max(min, Math.min(max, Math.round(fromInput ? raw : Number(range.value))));
                range.value = String(n);
                num.value = String(n);
                on(n);
                save();
            };
            range.addEventListener("input", () => commit(Number(range.value), false));
            wrap.querySelector(".l2d-view-ok")!.addEventListener("click", () => commit(Number(num.value), true));
            num.addEventListener("keydown", (ev) => {
                if (ev.key === "Enter") commit(Number(num.value), true);
            });
            return wrap;
        };
        void Promise.all([
            AppService.Live2DActionConfig(target) as unknown as Promise<NonNullable<typeof live2dActionCfg>>,
            AppService.Live2DActions(target) as unknown as Promise<ActionSpec[]>,
        ])
            .then(([raw, specs]) => {
                if (token !== live2dPageToken) return;
                cfg = raw;
                live2dActionCfg = cfg;
                live2dIdleSpecs = specs || [];
                body.innerHTML = "";
                body.append(
                    row("间隔最小", 1, 60, Math.round(cfg.gapMin), "s", (v) => {
                        if (cfg) cfg.gapMin = v;
                        restartIdleRunner(target, token);
                    }),
                    row("间隔最大", 1, 60, Math.round(cfg.gapMax), "s", (v) => {
                        if (cfg) cfg.gapMax = v;
                        restartIdleRunner(target, token);
                    }),
                    row("普通动作", 0, 100, cfg.normalProb, "%", (v) => {
                        if (cfg) cfg.normalProb = v;
                    }),
                );
                const autoToggle = document.createElement("label");
                autoToggle.className = "l2d-view-toggle";
                autoToggle.innerHTML = `<input type="checkbox" data-auto-play ${cfg.autoPlay ? "checked" : ""}><span>自动动作（模型选动作 + 空闲随机动作）</span>`;
                autoToggle.querySelector<HTMLInputElement>("input")!.addEventListener("change", (ev) => {
                    if (!cfg) return;
                    cfg.autoPlay = (ev.target as HTMLInputElement).checked;
                    save();
                    restartIdleRunner(target, token);
                });
                body.append(autoToggle);

                const list = document.createElement("div");
                list.className = "l2d-prob-list";
                for (const item of cfg.items) {
                    if (item.id.startsWith("pose_") || !item.name) continue;
                    const line = document.createElement("div");
                    line.className = "l2d-prob-line";
                    line.title = item.desc || item.id;
                    line.innerHTML = `<span class="l2d-prob-name">${esc(item.name)}</span><input class="l2d-view-range" type="range" min="0" max="100" step="1" value="${item.prob}"><span class="l2d-view-num-text">${item.prob}%</span>`;
                    const r = line.querySelector<HTMLInputElement>("input")!;
                    const text = line.querySelector<HTMLElement>(".l2d-view-num-text")!;
                    r.addEventListener("input", () => {
                        item.prob = Number(r.value);
                        text.textContent = `${item.prob}%`;
                        save();
                    });
                    list.append(line);
                }
                const hint = document.createElement("div");
                hint.className = "l2d-prob-hint";
                hint.textContent = "语义与概率可直接改 actions.txt（数据根/live2d/<slug>/actions.txt）";
                body.append(list, hint);
                restartIdleRunner(target, token);
            })
            .catch(() => {
                if (token !== live2dPageToken) return;
                body.textContent = "读不到 actions.txt。";
            });
    };

    const stopIdleRunner = () => {
        if (live2dIdleTimer !== null) window.clearTimeout(live2dIdleTimer);
        live2dIdleTimer = null;
    };

    // 空闲自动动作：每隔 gapMin~gapMax 秒掷一次，按每动作概率加权挑一个执行。
    const restartIdleRunner = (target: string, token: number) => {
        stopIdleRunner();
        const tick = () => {
            if (token !== live2dPageToken) return;
            if (live2dActionCfg?.autoPlay === false) return;
            const cfg = live2dActionCfg;
            const gap = cfg
                ? Math.max(2, cfg.gapMin + Math.random() * Math.max(0, cfg.gapMax - cfg.gapMin))
                : 12;
            live2dIdleTimer = window.setTimeout(() => {
                runIdleAction(target, token);
                tick();
            }, gap * 1000);
        };
        tick();
    };

    const runIdleAction = (target: string, token: number) => {
        if (token !== live2dPageToken || !live2dStage || !live2dScheduler) return;
        if (document.visibilityState !== "visible") return;
        const cfg = live2dActionCfg;
        if (!cfg || cfg.autoPlay === false) return;
        const items = live2dIdleSpecs
            .filter((a) => a.class === "exec" && a.kind !== "pose")
            .map((a) => ({ action: a, prob: cfg.items.find((i) => i.id === a.id)?.prob ?? 0 }))
            .filter((x) => x.prob > 0);
        if (!items.length) return;
        const total = items.reduce((sum, x) => sum + x.prob, 0);
        let roll = Math.random() * total;
        for (const item of items) {
            roll -= item.prob;
            if (roll > 0) continue;
            void live2dScheduler.run(toSchedulerAction(item.action, "model")).catch(() => undefined);
            return;
        }
    };

    const startActionPoll = (target: string, token: number) => {
        stopActionPoll();
        live2dActionPoll = window.setInterval(() => {
            if (token !== live2dPageToken || !live2dScheduler) return;
            if (live2dActionCfg?.autoPlay === false) return;
            void AppService.TakePendingActions(target)
                .then((list) => {
                    const normalProb = live2dActionCfg ? live2dActionCfg.normalProb : 100;
                    for (const spec of (list || []) as unknown as ActionSpec[]) {
                        // 普通动作概率：模型挑的动作也按这个概率决定播不播。
                        if (normalProb < 100 && Math.random() * 100 >= normalProb) continue;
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
                    if (!live2dStage) return false;
                    return live2dStage.playAction(action as unknown as StageAction);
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
        void mountViewControls(target, token);
        mountTetherSliders(side);
        void mountBackgroundBox(side, target, stage, token);
        void attachLive2D(stage, target, info, token);
        startActionPoll(target, token);
    };

    const renderLive2DPage = async () => {
        const target = live2dSlug();
        const token = ++live2dPageToken;
        body.innerHTML = `
            <section class="live2d-page">
                <div class="l2d-stage"><p class="l2d-empty">正在读立绘…</p></div>
                <aside class="l2d-side"><div class="l2d-side-head">立绘</div></aside>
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
                    sessionStorage.setItem("bab.reopenLive2d", "1");
                    window.setTimeout(() => location.reload(), 700);
                } catch (err) {
                    toast(String(err));
                }
            });
            side.innerHTML = `
                <div class="l2d-side-head">立绘</div>
                <div class="l2d-info"><p class="l2d-info-empty">导入后这里会显示模型信息、体积与嘴型参数。</p></div>
                <p class="l2d-tip">模型版权归作者所有。启动器不内置任何立绘，也不重新分发模型文件。</p>
                <div class="l2d-actions"><button class="btn" data-l2d-import2>导入模型包</button></div>`;
            side.querySelector("[data-l2d-import2]")?.addEventListener("click", () => stage.querySelector<HTMLElement>("[data-l2d-import]")?.click());
            discardLive2D();
            return;
        }

        const rows = live2dRows(info).map(([k, v]) => `<div class="l2d-row"><span>${esc(k)}</span><b title="${esc(v)}">${esc(v)}</b></div>`).join("");
        const preview = info.preview
            ? `<img class="l2d-preview" src="${live2dPreviewSrc(target, info.preview)}" alt="立绘预览" />`
            : `<p class="l2d-stage-note">这个模型没有可预览的贴图。</p>`;
        stage.innerHTML = `${preview}<p class="l2d-stage-cap">站立 · 待机</p>`;
        side.innerHTML = `
            <div class="l2d-side-head">立绘</div>
            <div class="l2d-info">${rows}</div>
            ${info.warning ? `<p class="l2d-warn">${esc(info.warning)}</p>` : ""}
            <div class="l2d-actions">
                <div class="l2d-actions-row">
                    <button class="btn" data-l2d-wiring>手动接线</button>
                    <button class="btn" data-l2d-calib>自动探测</button>
                </div>
                <div class="l2d-actions-row">
                    <button class="btn" data-l2d-import>替换</button>
                    <button class="btn danger" data-l2d-remove>移除</button>
                    <button class="btn" data-l2d-open>打开文件夹</button>
                </div>
            </div>`;
        side.querySelector("[data-l2d-wiring]")?.addEventListener("click", () => openWiring(info));
        side.querySelector("[data-l2d-calib]")?.addEventListener("click", () => openCalib(info, { fresh: true, withAI: true }));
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

// 立绘页「提线」侧栏：21 行冻结参数 + 3 条提线层，一条线一块，拖动即写回舞台。
// 与画布上的几何框架双向同步（画布拖动 → 滑条回写）。
import type {Live2DStageHandle} from "../../../live2d-stage";
import {cs, dofByKey} from "../../../emotion-visual/tether/coordinateSystem";
import {restGeometry} from "../../../emotion-visual/tether/runtime";
import {
    eyeWorldLimits,
    eyeWorldOf,
    headLimits,
    solveEyeDrag,
    solveHeadDrag,
    type Vec2,
} from "../../../emotion-visual/tether/worldEye";
import {toast} from "../../core";
import {createBodyDebug} from "../../../emotion-visual/debug/body-debug";

export const DOF_CN: Record<string, string> = {
    x: "x", y: "y", depth: "前倾", tilt: "歪头",
    elbowL: "左肘", wristL: "左腕", handL: "左手",
    elbowR: "右肘", wristR: "右腕", handR: "右手",
    open: "张嘴", L: "左侧", R: "右侧", corner: "嘴角", red: "脸红",
};

export const mountTetherSliders = (deps: {
    side: HTMLElement;
    getStage: () => Live2DStageHandle | null;
    setDofHook: (hook: ((lineId: string, dofKey: string, value: number) => void) | null) => void;
    onPreviewChange?: (active: boolean) => void;
}) => {
    const {side, getStage, setDofHook, onPreviewChange} = deps;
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
                <div class="tether-pop-title">调试抽屉<button class="tether-drawer-x" data-tether-close title="关闭">×</button></div>
                <div class="tether-tabs">
                    <button type="button" class="tether-tab is-on" data-tether-tab="body">皮套动作</button>
                    <button type="button" class="tether-tab" data-tether-tab="params">参数直调</button>
                </div>
                <span class="tether-pop-hint" data-tether-hint>神/形/表情实时预览 · 12 情绪条为临时模拟</span></div>`;
    const list = document.createElement("div");
    list.className = "tether-pop-list";
    const bodyPane = document.createElement("div");
    bodyPane.className = "tether-body-pane";
    const paramsPane = document.createElement("div");
    paramsPane.className = "tether-params-pane";
    paramsPane.style.display = "none";
    const bodyDebug = createBodyDebug({getStage});
    bodyPane.appendChild(bodyDebug.el);
    list.appendChild(bodyPane);
    list.appendChild(paramsPane);
    pop.appendChild(list);
    // Drawer 挂到 body：侧栏在滚动容器里且有 transform，挂 box 会让 fixed 相对容器定位
    document.querySelectorAll("body > .tether-drawer").forEach((n) => n.remove());
    document.body.appendChild(pop);
    type DebugTab = "body" | "params";
    const stateNumber = (state: Record<string, number> | undefined, id: string): number => {
        const v = state?.[id];
        return typeof v === "number" && Number.isFinite(v) ? v : 0;
    };
    const currentEye = () => {
        const state = getStage()?.debugTetherState() as Record<string, number> | undefined;
        const head: Vec2 = {
            x: stateNumber(state, "HeadLine.x"),
            y: stateNumber(state, "HeadLine.y"),
        };
        const eye: Vec2 = {
            x: stateNumber(state, "EyeLine.x"),
            y: stateNumber(state, "EyeLine.y"),
        };
        return {state, head, eye, world: eyeWorldOf(head, eye)};
    };
    /** 参数直调里眼线显示的是活线世界坐标 G（不是内部相对眼位 E）。 */
    const displayRange = (lineId: string, dofKey: string): [number, number] => {
        if (lineId === "EyeLine" && (dofKey === "x" || dofKey === "y")) {
            const lim = eyeWorldLimits();
            return dofKey === "x" ? lim.x : lim.y;
        }
        const dof = dofByKey(lineId as never, dofKey);
        return dof ? dof.range : [-1, 1];
    };
    const syncAll = () => {
        const {state, head, eye} = currentEye();
        if (!state) return;
        list.querySelectorAll<HTMLInputElement>("[data-tether], [data-tether-num]").forEach((el) => {
            const id = el.dataset.tether ?? el.dataset.tetherNum;
            if (!id) return;
            const [lineId, dofKey] = id.split(".");
            const geom = stateNumber(state, id);
            const shown = lineId === "EyeLine" && (dofKey === "x" || dofKey === "y")
                ? (dofKey === "x" ? head.x + eye.x : head.y + eye.y)
                : geom;
            const [min, max] = displayRange(lineId, dofKey);
            el.min = String(min);
            el.max = String(max);
            if (document.activeElement === el) return;
            el.value = String(Math.round(shown * 1000) / 1000);
        });
    };
    const applyEyeSolution = (sol: {head: Vec2; eye: Vec2}) => {
        const stage = getStage();
        if (!stage) return;
        stage.setTetherDof("HeadLine", "x", sol.head.x);
        stage.setTetherDof("HeadLine", "y", sol.head.y);
        stage.setTetherDof("EyeLine", "x", sol.eye.x);
        stage.setTetherDof("EyeLine", "y", sol.eye.y);
        syncAll();
    };
    const setTab = (next: DebugTab) => {
        pop.querySelectorAll<HTMLElement>("[data-tether-tab]").forEach((btn) => {
            btn.classList.toggle("is-on", btn.dataset.tetherTab === next);
        });
        bodyPane.style.display = next === "body" ? "" : "none";
        paramsPane.style.display = next === "params" ? "" : "none";
        const hint = pop.querySelector<HTMLElement>("[data-tether-hint]");
        if (hint) {
            hint.textContent = next === "body"
                ? "神/形/表情实时预览 · 12 情绪条为临时模拟"
                : "拖动即生效 · 打开时画布显示几何框架";
        }
        const stage = getStage();
        if (next === "body") {
            stage?.setBodyPreview(true);
            syncFrames(false);
        } else {
            stage?.setDebugVisible(true);
            syncFrames(true);
            syncAll();
        }
    };
    pop.querySelectorAll<HTMLButtonElement>("[data-tether-tab]").forEach((btn) => {
        btn.addEventListener("click", () => setTab(btn.dataset.tetherTab === "params" ? "params" : "body"));
    });
    const closePop = () => {
        if (!pop.classList.contains("is-open")) return;
        pop.classList.remove("is-open");
        dbgBtn.classList.remove("is-on");
        bodyDebug.close();
        getStage()?.setDebugVisible(false);
        syncFrames(false);
        onPreviewChange?.(false);
    };
    pop.querySelector("[data-tether-close]")?.addEventListener("click", closePop);
    dbgBtn.addEventListener("click", () => {
        if (pop.classList.contains("is-open")) {
            closePop();
            return;
        }
        onPreviewChange?.(true);
        pop.classList.add("is-open");
        dbgBtn.classList.add("is-on");
        bodyDebug.open();
        setTab("body");
    });
    const push = (id: string, raw: number, min: number, max: number) => {
        const n = Math.max(min, Math.min(max, Number.isFinite(raw) ? raw : 0));
        const [lineId, dofKey] = id.split(".");
        const cur = currentEye();
        if (lineId === "EyeLine" && (dofKey === "x" || dofKey === "y")) {
            const world = {...cur.world};
            const lim = displayRange(lineId, dofKey);
            if (dofKey === "x") world.x = Math.max(lim[0], Math.min(lim[1], Number.isFinite(raw) ? raw : 0));
            else world.y = Math.max(lim[0], Math.min(lim[1], Number.isFinite(raw) ? raw : 0));
            applyEyeSolution(solveEyeDrag(cur.head, world));
            return;
        }
        if (lineId === "HeadLine" && (dofKey === "x" || dofKey === "y")) {
            const lim = headLimits();
            const head = {...cur.head};
            const range = dofKey === "x" ? lim.x : lim.y;
            if (dofKey === "x") head.x = Math.max(range[0], Math.min(range[1], Number.isFinite(raw) ? raw : 0));
            else head.y = Math.max(range[0], Math.min(range[1], Number.isFinite(raw) ? raw : 0));
            applyEyeSolution(solveHeadDrag(head, cur.eye));
            return;
        }
        getStage()?.setTetherDof(lineId, dofKey, n);
        list.querySelectorAll<HTMLInputElement>(`[data-tether="${id}"],[data-tether-num="${id}"]`)
            .forEach((el) => { el.value = String(Math.round(n * 1000) / 1000); });
    };
    resetBtn.addEventListener("click", () => {
        for (const line of cs.lines) {
            for (const dof of line.dofs) {
                getStage()?.setTetherDof(line.id, dof.key, restGeometry(line.id, dof.key, dof.range));
            }
        }
        syncAll();
        toast("提线参数已全部归正");
    });
    for (const line of cs.lines) {
        const block = document.createElement("div");
        block.className = "tether-line-block";
        block.innerHTML = `<div class="tether-line-name">${line.cn}</div>`;
        for (const dof of line.dofs) {
            const [min, max] = line.id === "EyeLine"
                ? displayRange(line.id, dof.key)
                : dof.range;
            const rest = line.id === "EyeLine"
                ? 0
                : restGeometry(line.id, dof.key, dof.range);
            const step = max - min <= 4 ? 0.01 : 0.5;
            const cell = document.createElement("label");
            cell.className = "tether-slider";
            cell.innerHTML = `<span class="tether-slider-name">${DOF_CN[dof.key] ?? dof.key}</span>
                    <input type="range" min="${min}" max="${max}" step="${step}" value="${rest}" data-tether="${line.id}.${dof.key}">
                    <input type="number" min="${min}" max="${max}" step="${step}" value="${rest}" data-tether-num="${line.id}.${dof.key}">
                    <span class="tether-slider-range">${min}..${max}</span>`;
            block.appendChild(cell);
        }
        paramsPane.appendChild(block);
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
    const hook = (_lineId: string, _dofKey: string, _value: number) => syncAll();
    setDofHook(hook);
    getStage()?.onTetherDof(hook);
    syncAll();
    side.insertBefore(box, side.querySelector(".l2d-actions"));
};

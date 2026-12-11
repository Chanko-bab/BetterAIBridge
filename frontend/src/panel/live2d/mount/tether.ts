// 立绘页「提线」侧栏：21 行冻结参数 + 3 条提线层，一条线一块，拖动即写回舞台。
// 与画布上的几何框架双向同步（画布拖动 → 滑条回写）。
import type {Live2DStageHandle} from "../../../live2d-stage";
import {cs} from "../../../tether/coordinateSystem";
import {toast} from "../../core";

export const DOF_CN: Record<string, string> = {
    x: "x", y: "y", depth: "前倾", tilt: "歪头",
    elbowL: "左肘", wristL: "左腕", handL: "左手",
    elbowR: "右肘", wristR: "右腕", handR: "右手",
    open: "张嘴", L: "左侧", R: "右侧", corner: "嘴角",
};

export const mountTetherSliders = (deps: {
    side: HTMLElement;
    getStage: () => Live2DStageHandle | null;
    setDofHook: (hook: ((lineId: string, dofKey: string, value: number) => void) | null) => void;
}) => {
    const {side, getStage, setDofHook} = deps;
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
        getStage()?.setDebugVisible(false);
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
        getStage()?.setDebugVisible(true);
        syncFrames(true);
    });
    const push = (id: string, raw: number, min: number, max: number) => {
        const n = Math.max(min, Math.min(max, Number.isFinite(raw) ? raw : 0));
        const [lineId, dofKey] = id.split(".");
        getStage()?.setTetherDof(lineId, dofKey, n);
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
    const hook = (lineId: string, dofKey: string, value: number) => {
        const id = `${lineId}.${dofKey}`;
        const v = String(Math.round(Number(value) * 1000) / 1000);
        list.querySelectorAll<HTMLInputElement>(`[data-tether="${id}"],[data-tether-num="${id}"]`).forEach((el) => {
            if (document.activeElement === el) return; // 正在操作滑条时不抢焦点
            el.value = v;
        });
    };
    setDofHook(hook);
    getStage()?.onTetherDof(hook);
    side.insertBefore(box, side.querySelector(".l2d-actions"));
};

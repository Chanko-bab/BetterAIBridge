// #控制面板 · #立绘
// 立绘页「提线」侧栏：手动接线 / 自动接线 / 查看标定 / 全部归正 四个正式动作。
// 旧调试入口与旧调试面板已删除；BodyRuntime.setSoloLayer、setTetherDof / onTetherDof 等底层 API 仍保留在各自模块中。
import type {Live2DStageHandle} from "../../../live2d-stage";
import {toast} from "../../shell/core";
import {resetTetherToRest} from "../tether-reset";

export const mountTetherControls = (deps: {
    side: HTMLElement;
    getStage: () => Live2DStageHandle | null;
    /** 手动接线：打开逐行接线表。 */
    onManualWiring: () => void;
    /** 自动接线：走自动对接/深提取流程。 */
    onAutoWiring: () => void;
    /** 查看标定：只读回显已有标定，不算接线（不触发“接入中”遮罩）。 */
    onViewCalib: () => void;
}) => {
    const {side, getStage, onManualWiring, onAutoWiring, onViewCalib} = deps;
    if (side.querySelector("[data-tether-box]")) return;
    const box = document.createElement("div");
    box.className = "l2d-motion-box l2d-tether-box";
    box.dataset.tetherBox = "1";
    box.innerHTML = `
        <div class="l2d-motion-head">提线</div>
        <div class="l2d-tether-actions">
            <button type="button" class="btn" data-l2d-wiring>手动接线</button>
            <button type="button" class="btn" data-l2d-calib>自动接线</button>
            <button type="button" class="btn" data-l2d-calib-view>查看标定</button>
            <button type="button" class="btn" data-tether-reset title="把提线参数写回默认静止值（不动大小/位置等显示项）">全部归正</button>
        </div>`;
    box.querySelector("[data-l2d-wiring]")?.addEventListener("click", onManualWiring);
    box.querySelector("[data-l2d-calib]")?.addEventListener("click", onAutoWiring);
    box.querySelector("[data-l2d-calib-view]")?.addEventListener("click", onViewCalib);
    box.querySelector("[data-tether-reset]")?.addEventListener("click", () => {
        // 归正直接改身体运行时（中性基线 + 静止值），不依赖旧调试的暂停/手动接管。
        if (!resetTetherToRest(getStage())) {
            toast("先等立绘加载完再归正");
            return;
        }
        toast("提线参数已全部归正");
    });
    side.insertBefore(box, side.querySelector(".l2d-actions"));
};

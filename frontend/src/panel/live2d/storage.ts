// #控制面板 · #立绘
// 立绘的本地状态：标定表的读写、标定/接线模态的互斥关闭、剪贴板兜底。
// 这些函数不需要页面闭包，搬出来给 page.ts 和两个模态共用。
import {parseProbeTable, toCalib} from "../../emotion-visual/tether/probe/index";
import type {ProbeTable} from "../../emotion-visual/tether/probe/index";
import type {DofCalib} from "../../emotion-visual/tether/core/coordinateSystem";
import type {Live2DModelInfo} from "../../../bindings/betteraibridge/models";
import type {Live2DStageHandle} from "../../live2d-stage";

export const live2dModelName = (info: Live2DModelInfo): string => (info.model3 || "").split("/").pop() || "";

// 标定表按「模型」存（model3 相对路径为键）：换智能体复用同模型，换模型自动失效。
export const calibKey = (info: Live2DModelInfo): string => `bab.l2dCalib.${info.model3}`;

export const loadCalib = (info: Live2DModelInfo): Record<string, DofCalib> => {
    try {
        const table = parseProbeTable(localStorage.getItem(calibKey(info)) || "");
        return table ? toCalib(table) : {};
    } catch {
        return {};
    }
};

/** 已存标定原始表（用于「标定」面板回显）；没有则 null。 */
export const loadSavedTable = (info: Live2DModelInfo): ProbeTable | null => {
    try {
        return parseProbeTable(localStorage.getItem(calibKey(info)) || "");
    } catch {
        return null;
    }
};

/** 手动清掉该模型的持久化标定（模型移除/替换、或用户在面板里点「清除标定」）。 */
export const clearCalib = (info: Live2DModelInfo, stage: Live2DStageHandle | null): void => {
    try {
        localStorage.removeItem(calibKey(info));
    } catch {
        // 清不掉也不影响本次运行，重载后再试。
    }
    stage?.setCalib({});
};

export const copyText = async (text: string): Promise<boolean> => {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        // 不支持剪贴板 API 时退回 textarea 选择。
        try {
            const box = document.createElement("textarea");
            box.value = text;
            box.style.position = "fixed";
            box.style.opacity = "0";
            document.body.appendChild(box);
            box.select();
            const ok = document.execCommand("copy");
            box.remove();
            return ok;
        } catch {
            return false;
        }
    }
};

/** 标定/接线都只允许一个模态：先关掉旧的，避免叠两层（脚本连点、用户手快都会叠）。 */
export const closeCalibModals = (): void => {
    document.querySelectorAll<HTMLElement>(".modal-backdrop").forEach((el) => {
        if (el.querySelector(".calib-modal")) el.remove();
    });
};

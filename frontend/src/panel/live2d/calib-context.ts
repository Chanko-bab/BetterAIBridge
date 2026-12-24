// #控制面板 · #立绘
// 标定弹窗的共享上下文：三个视图（已存 / 结果 / AI 补全）都只从这里拿舞台、模型与落盘状态。
import type {Live2DModelInfo} from "../../../bindings/betteraibridge/models";
import type {Live2DStageHandle} from "../../live2d-stage";
import type {CalibCheck, ProbeTable} from "../../emotion-visual/tether/probe/index";
import type {WiringManifest} from "../../emotion-visual/tether/wiring/manifest";

/** 打开标定弹窗时由立绘页注入的三个回调。 */
export type CalibModalDeps = {
    stage: () => Live2DStageHandle | null;
    openWiring: (info: Live2DModelInfo) => void;
    openCalib: (info: Live2DModelInfo, opts?: {fresh?: boolean; withAI?: boolean}) => void;
    /** 由“自动接线 / 重新标定”等接线流程打开时通知页面（进入“接入中”遮罩）；查看标定不传。 */
    onOpen?: () => void;
    /** 该标定模态关闭（完成 / 取消 / 失败后退出）时通知页面（约 1 秒后撤遮罩）。 */
    onClose?: () => void;
};

/** 一次标定弹窗的共享状态；`ai` 跟着弹窗走，重渲染结果页也不丢已生成的探测包。 */
export type CalibCtx = {
    backdrop: HTMLElement;
    stage: Live2DStageHandle;
    device: Live2DStageHandle["probe"];
    info: Live2DModelInfo;
    meta: {slug: string; modelHash?: string};
    withAI: boolean;
    deps: CalibModalDeps;
    close: () => void;
    renderResult: (deep: ProbeTable, checks: CalibCheck[]) => void;
    ai: {dir: string; manifest: WiringManifest | null};
};

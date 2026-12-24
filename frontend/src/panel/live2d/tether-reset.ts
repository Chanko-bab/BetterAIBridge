// #控制面板 · #立绘
/**
 * 「全部归正」：把提线参数写回默认静止值，且不依赖调试抽屉的暂停/手动接管。
 *
 * 只在舞台层逐 DOF 调 setTetherDof 会被自动运行下一帧覆盖（身体运行时每帧重写目标）。
 * 所以先让 BodyRuntime 归到中性基线并把手动覆盖基线延后到下一次策略评估；自动选神只有在
 * 情绪策略真正选出不同的神时才重新接管。随后再把 27 行 DOF 钉到静止值（动画弹簧立即归位）。
 */
import {cs} from "../../emotion-visual/tether/core/coordinateSystem";
import {restGeometry} from "../../emotion-visual/tether/runtime/runtime";
import type {Live2DStageHandle} from "../../live2d-stage";

export type TetherResetStage = Pick<Live2DStageHandle, "body" | "setTetherDof">;

/** 返回 false 表示舞台未就绪（调用方提示“先等立绘加载完”）。 */
export const resetTetherToRest = (stage: TetherResetStage | null): boolean => {
    if (!stage) return false;
    stage.body().resetToRest();
    for (const line of cs.lines) {
        for (const dof of line.dofs) {
            stage.setTetherDof(line.id, dof.key, restGeometry(line.id, dof.key, dof.range));
        }
    }
    return true;
};

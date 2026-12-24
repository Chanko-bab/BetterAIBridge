// #身体 · #目录
/**
 * DOF 键的分类规则：legacy 脸、姿态 case、表情 case 的可控范围分开。
 * 边界：只判断键归属，不读取目录也不执行动作。
 */
import { cs } from "../../tether/core/coordinateSystem";

export function splitDof(key: string): { lineId: string; dofKey: string } | null {
    const dot = key.indexOf(".");
    if (dot <= 0 || dot === key.length - 1) return null;
    return { lineId: key.slice(0, dot), dofKey: key.slice(dot + 1) };
}

export function knownDof(key: string): boolean {
    const part = splitDof(key);
    if (!part) return false;
    const line = cs.lines.find((item) => item.id === part.lineId);
    return !!line?.dofs.some((dof) => dof.key === part.dofKey);
}

export function isStageKey(key: string): boolean {
    const part = splitDof(key);
    return !!part && part.lineId === "CaptureLine" && (part.dofKey === "x" || part.dofKey === "y");
}

const FACE_LINES = new Set([
    "EyeLine",
    "LeftEyeLine",
    "RightEyeLine",
    "MouthLine",
    "BrowLine",
    "SmileEyeLine",
    "MouthCornerLine",
    "FaceRedLine",
]);

export function isFaceKey(key: string): boolean {
    const part = splitDof(key);
    return !!part && FACE_LINES.has(part.lineId) && knownDof(key);
}

const POSTURE_LINES = new Set(["ShoulderLine", "ArmLine", "BodyLine", "BreathLine"]);
const EXPRESSION_LINES = new Set(["BrowLine", "SmileEyeLine", "MouthCornerLine", "FaceRedLine"]);

/** 姿态 case 可改的体态线；头/眼必须通过 H/G 语义，不能直接列 HeadLine/EyeLine。 */
export function isPostureKey(key: string): boolean {
    const part = splitDof(key);
    if (!part || !knownDof(key)) return false;
    if (part.lineId === "CaptureLine") return part.dofKey === "x" || part.dofKey === "y";
    return POSTURE_LINES.has(part.lineId);
}

/** 表情 case 只允许表情线；不能改头/眼/体态/嘴型（嘴型归语音层）。 */
export function isExpressionKey(key: string): boolean {
    const part = splitDof(key);
    return !!part && EXPRESSION_LINES.has(part.lineId) && knownDof(key);
}

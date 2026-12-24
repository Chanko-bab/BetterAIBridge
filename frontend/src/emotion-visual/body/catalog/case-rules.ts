// #身体 · #目录
/**
 * 姿态神 cases 的目录校验。由 catalog.ts 调用；名称/别名去重通过回调交给全局 names 表。
 * 边界：纯校验，不签名也不执行 case。
 */
import { isExpressionKey, isPostureKey, knownDof } from "./dof-rules";

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
    return typeof v === "string" && v.trim() !== "";
}

function isNum(v: unknown): v is number {
    return typeof v === "number" && Number.isFinite(v);
}

function isUnit(v: unknown): v is number {
    return isNum(v) && v >= -1 && v <= 1;
}

function checkPoint(v: unknown, where: string, errors: string[]): void {
    if (!isRec(v)) {
        errors.push(`${where} 必须是 {x,y} 对象`);
        return;
    }
    if (!isUnit(v.x)) errors.push(`${where}.x 必须是 -1 到 1 之间的数`);
    if (!isUnit(v.y)) errors.push(`${where}.y 必须是 -1 到 1 之间的数`);
}

function checkLock(v: unknown, where: string, errors: string[]): void {
    if (v === undefined) return;
    if (!Array.isArray(v)) {
        errors.push(`${where} 必须是 DOF 字符串数组`);
        return;
    }
    for (const item of v) {
        if (!isNonEmptyString(item)) errors.push(`${where} 含非字符串项`);
        else if (!knownDof(item)) errors.push(`${where} 含未知 DOF：${item}`);
    }
}

export interface CaseCheckResult {
    hasCases: boolean;
    caseIds: Set<string>;
}

/**
 * 校验 spirit.cases / extremeCase。无 cases 时保持旧目录行为（extremeCase 不应出现）。
 */
export function checkCaseSpecs(
    entry: Rec,
    where: string,
    errors: string[],
    registerNames: (caseEntry: Rec, owner: string) => void,
): CaseCheckResult {
    const caseIds = new Set<string>();
    if (entry.cases === undefined) {
        if (entry.extremeCase !== undefined) {
            errors.push(`${where}.extremeCase 仅在定义 cases 时可用`);
        }
        return { hasCases: false, caseIds };
    }
    if (!Array.isArray(entry.cases) || entry.cases.length === 0) {
        errors.push(`${where}.cases 必须是非空数组`);
        return { hasCases: true, caseIds };
    }
    entry.cases.forEach((raw, i) => {
        const cw = `${where}.cases[${i}]`;
        if (!isRec(raw)) {
            errors.push(`${cw} 必须是对象`);
            return;
        }
        registerNames(raw, `${cw}(case)`);
        if (isNonEmptyString(raw.id)) caseIds.add(raw.id);
        const dim = raw.dimension;
        if (dim !== "posture" && dim !== "expression") {
            errors.push(`${cw}.dimension 必须是 posture/expression`);
        }
        if (raw.head !== undefined) checkPoint(raw.head, `${cw}.head`, errors);
        if (raw.gaze !== undefined) checkPoint(raw.gaze, `${cw}.gaze`, errors);
        if (dim === "expression" && (raw.head !== undefined || raw.gaze !== undefined)) {
            errors.push(`${cw} 表情 case 不允许 head/gaze`);
        }
        if (raw.targets !== undefined) {
            if (!isRec(raw.targets)) {
                errors.push(`${cw}.targets 必须是对象`);
            } else {
                for (const [key, value] of Object.entries(raw.targets)) {
                    const allowed = dim === "posture"
                        ? isPostureKey(key)
                        : dim === "expression" ? isExpressionKey(key) : false;
                    if (!allowed) errors.push(`${cw}.targets 含不属于 ${String(dim)} 的 DOF：${key}`);
                    if (!isUnit(value)) errors.push(`${cw}.targets.${key} 必须是 -1 到 1 之间的数`);
                }
            }
        }
        if (raw.transitionMs !== undefined && (!isNum(raw.transitionMs) || raw.transitionMs <= 0)) {
            errors.push(`${cw}.transitionMs 必须为正数`);
        }
        checkLock(raw.residualLock, `${cw}.residualLock`, errors);
    });
    if (entry.extremeCase === undefined) {
        errors.push(`${where}.extremeCase 在定义 cases 时必填`);
    } else if (!isNonEmptyString(entry.extremeCase)) {
        errors.push(`${where}.extremeCase 必须是非空字符串`);
    } else if (!caseIds.has(entry.extremeCase)) {
        errors.push(`${where}.extremeCase 不存在：${entry.extremeCase}`);
    }
    return { hasCases: true, caseIds };
}

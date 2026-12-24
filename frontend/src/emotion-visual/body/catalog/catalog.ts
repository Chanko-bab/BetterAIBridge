// #身体 · #目录
/**
 * 身体目录：加载 tether/body-catalog.json 并校验 id 唯一、资产模式与目标范围。
 * 边界：只做数据与校验，不执行动作、不写参数。
 */

import rawCatalog from "../../../../../tether/body-catalog.json";
import { checkCaseSpecs } from "./case-rules";
import { checkDynamicForm } from "./dynamic-form-rules";
import { isFaceKey, isStageKey, knownDof } from "./dof-rules";
import { validateEmotionCatalog } from "./emotion-catalog";
import type { BodyCatalog } from "../shared/types";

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

function checkTransition(v: unknown, where: string, errors: string[]): void {
    if (!isRec(v)) {
        errors.push(`${where} 必须是对象`);
        return;
    }
    if (v.type !== "spring" && v.type !== "curve" && v.type !== "cut") {
        errors.push(`${where}.type 必须是 spring/curve/cut`);
    }
    if (v.durationMs !== undefined && (!isNum(v.durationMs) || v.durationMs <= 0)) {
        errors.push(`${where}.durationMs 必须为正数`);
    }
    if (v.ease !== undefined && !isNonEmptyString(v.ease)) {
        errors.push(`${where}.ease 必须是字符串`);
    }
}

function checkEndpoint(v: unknown, where: string, errors: string[], spiritIds: Set<string>): void {
    if (!isRec(v)) {
        errors.push(`${where} 必须是端点对象`);
        return;
    }
    if (v.kind === "formless") return;
    if (v.kind !== "spirit") {
        errors.push(`${where}.kind 必须是 spirit/formless`);
        return;
    }
    if (!isNonEmptyString(v.id)) errors.push(`${where}.id 必须是非空字符串`);
    else if (!spiritIds.has(v.id)) errors.push(`${where}.id 不存在：${v.id}`);
}

function checkPath(
    v: unknown,
    where: string,
    errors: string[],
    durationMs?: number,
    allowStage = false,
): void {
    if (!isRec(v)) {
        errors.push(`${where} 必须是对象`);
        return;
    }
    for (const [key, curve] of Object.entries(v)) {
        if (!knownDof(key) || (!allowStage && isStageKey(key))) {
            errors.push(`${where} 含未知或不允许的 DOF：${key}`);
        }
        if (!Array.isArray(curve) || curve.length === 0) {
            errors.push(`${where}.${key} 不能为空`);
            continue;
        }
        let lastAt = -1;
        curve.forEach((keyframe, j) => {
            const kWhere = `${where}.${key}[${j}]`;
            if (!isRec(keyframe)) {
                errors.push(`${kWhere} 必须是对象`);
                return;
            }
            if (!isNum(keyframe.atMs) || keyframe.atMs < 0) {
                errors.push(`${kWhere}.atMs 必须是非负数`);
            } else {
                if (keyframe.atMs <= lastAt) errors.push(`${where}.${key} 的 atMs 必须递增`);
                if (durationMs !== undefined && keyframe.atMs > durationMs) {
                    errors.push(`${kWhere}.atMs 超过 durationMs`);
                }
                lastAt = keyframe.atMs;
            }
            if (!isUnit(keyframe.value)) errors.push(`${kWhere}.value 必须是 -1 到 1 之间的数`);
            if (keyframe.ease !== undefined && !isNonEmptyString(keyframe.ease)) {
                errors.push(`${kWhere}.ease 必须是字符串`);
            }
        });
    }
}

function checkKeys(
    v: unknown,
    where: string,
    errors: string[],
    kind: "body" | "face",
): void {
    if (!isRec(v)) {
        errors.push(`${where} 必须是对象`);
        return;
    }
    for (const [key, value] of Object.entries(v)) {
        const validKey = kind === "face" ? isFaceKey(key) : knownDof(key) && !isStageKey(key);
        if (!validKey) {
            errors.push(`${where} 含未知或不允许的 DOF：${key}`);
        }
        if (!isUnit(value)) {
            errors.push(`${where}.${key} 必须是 -1 到 1 之间的数`);
        }
    }
}

function checkLock(v: unknown, where: string, errors: string[]): void {
    if (v === undefined) return;
    if (!Array.isArray(v)) {
        errors.push(`${where} 必须是 DOF 字符串数组`);
        return;
    }
    for (const item of v) {
        if (!isNonEmptyString(item)) {
            errors.push(`${where} 含非字符串项`);
        } else if (!knownDof(item)) {
            errors.push(`${where} 含未知 DOF：${item}`);
        }
    }
}

function checkAsset(
    v: unknown,
    where: string,
    errors: string[],
    owner: "face" | "form",
): void {
    if (v === undefined) return;
    if (!isRec(v)) {
        errors.push(`${where} 必须是对象`);
        return;
    }
    const kind = v.kind;
    const play = v.play;
    if (kind !== "engineExpr" && kind !== "engineMotion") {
        errors.push(`${where}.kind 必须是 engineExpr 或 engineMotion`);
    }
    if (play !== "toggle" && play !== "once") {
        errors.push(`${where}.play 必须是 toggle 或 once`);
    }
    if (!isNonEmptyString(v.id)) {
        errors.push(`${where}.id 必须是非空字符串`);
    }
    if (kind === "engineExpr" && play !== "toggle") {
        errors.push(`${where}.play：engineExpr 必须是 toggle`);
    }
    if (kind === "engineMotion" && play !== "once") {
        errors.push(`${where}.play：engineMotion 必须是 once`);
    }
    if (owner === "face" && kind !== undefined && kind !== "engineExpr") {
        errors.push(`${where}.kind：表情脸只允许 engineExpr`);
    }
}

function checkNames(
    entry: Rec,
    owner: string,
    names: Map<string, string>,
    errors: string[],
): void {
    if (!isNonEmptyString(entry.id)) {
        errors.push(`${owner}.id 必须是非空字符串`);
    } else if (names.has(entry.id)) {
        errors.push(`名称冲突：${entry.id}（${owner} 与 ${names.get(entry.id)}）`);
    } else {
        names.set(entry.id, owner);
    }
    if (!isNonEmptyString(entry.label)) {
        errors.push(`${owner}.label 必须是非空字符串`);
    } else if (names.has(entry.label)) {
        errors.push(`名称冲突：${entry.label}（${owner} 与 ${names.get(entry.label)}）`);
    } else {
        names.set(entry.label, owner);
    }
    if (entry.aliases === undefined) return;
    if (!Array.isArray(entry.aliases)) {
        errors.push(`${owner}.aliases 必须是字符串数组`);
        return;
    }
    for (const alias of entry.aliases) {
        if (!isNonEmptyString(alias)) {
            errors.push(`${owner}.aliases 含无效项`);
        } else if (names.has(alias)) {
            errors.push(`别名冲突：${alias}（${owner} 与 ${names.get(alias)}）`);
        } else {
            names.set(alias, owner);
        }
    }
}

function checkFormMotionStyle(entry: Rec, where: string, isDynamic: boolean, errors: string[]): void {
    const motion = entry.motion;
    if (motion === undefined) return;
    if (!isDynamic) {
        errors.push(`${where}.motion 只允许动态形使用`);
        return;
    }
    if (!isRec(motion)) {
        errors.push(`${where}.motion 必须是对象`);
        return;
    }
    for (const key of Object.keys(motion)) {
        if (key !== "pathScale" && key !== "chainGain") {
            errors.push(`${where}.motion.${key}: 未知字段`);
        }
    }
    if (motion.chainGain !== undefined && (!isNum(motion.chainGain) || motion.chainGain < 0 || motion.chainGain > 2)) {
        errors.push(`${where}.motion.chainGain: 需要 0..2`);
    }
    if (motion.pathScale !== undefined) {
        if (!isRec(motion.pathScale)) {
            errors.push(`${where}.motion.pathScale 必须是对象`);
        } else {
            for (const key of Object.keys(motion.pathScale)) {
                if (key !== "head" && key !== "capture" && key !== "body") {
                    errors.push(`${where}.motion.pathScale.${key}: 未知分组`);
                }
            }
            for (const key of ["head", "capture", "body"] as const) {
                const value = motion.pathScale[key];
                if (value !== undefined && (!isNum(value) || value < 0 || value > 2)) {
                    errors.push(`${where}.motion.pathScale.${key}: 需要 0..2`);
                }
            }
        }
    }
}

export function validateBodyCatalog(raw: unknown): string[] {
    const errors: string[] = [];
    if (!isRec(raw)) return ["身体目录根节点必须是对象"];
    if (raw.version !== 1) errors.push("version 必须是 1");
    if (!Array.isArray(raw.spirits)) errors.push("spirits 必须是数组");
    if (!Array.isArray(raw.forms)) errors.push("forms 必须是数组");
    if (!Array.isArray(raw.faces)) errors.push("faces 必须是数组");
    if (!Array.isArray(raw.spirits) || !Array.isArray(raw.forms) || !Array.isArray(raw.faces)) {
        return errors;
    }
    if (raw.spirits.length === 0) errors.push("至少需要一个神");

    const names = new Map<string, string>();
    const spiritIds = new Set<string>();
    const formsById = new Map<string, string>();
    const formSpecs = new Map<string, Rec>();
    const spiritForms: Array<{ id: string; forms: string[] }> = [];

    raw.spirits.forEach((entry, i) => {
        const where = `spirits[${i}]`;
        if (!isRec(entry)) {
            errors.push(`${where} 必须是对象`);
            return;
        }
        checkNames(entry, `${where}(spirit)`, names, errors);
        if (isNonEmptyString(entry.id)) spiritIds.add(entry.id);
        if (entry.expressionLabel !== undefined && !isNonEmptyString(entry.expressionLabel)) {
            errors.push(`${where}.expressionLabel 必须是非空字符串`);
        }
        const cases = checkCaseSpecs(entry, where, errors, (caseEntry, owner) => {
            checkNames(caseEntry, owner, names, errors);
        });
        if (entry.targets === undefined && !cases.hasCases) {
            errors.push(`${where}.targets 必须是对象`);
        } else if (entry.targets !== undefined) {
            if (!isRec(entry.targets)) errors.push(`${where}.targets 必须是对象`);
            else checkKeys(entry.targets, `${where}.targets`, errors, "body");
        }
        if (entry.face !== undefined) checkKeys(entry.face, `${where}.face`, errors, "face");
        if (entry.expressionAsset !== undefined && entry.expressionAsset !== null && !isNonEmptyString(entry.expressionAsset)) {
            errors.push(`${where}.expressionAsset 必须是字符串或 null`);
        }
        if (entry.emotion !== undefined && (!Array.isArray(entry.emotion) || entry.emotion.some((e) => !isNonEmptyString(e)))) {
            errors.push(`${where}.emotion 必须是字符串数组`);
        }
        checkLock(entry.residualLock, `${where}.residualLock`, errors);
        if (entry.forms !== undefined) {
            if (!Array.isArray(entry.forms)) {
                errors.push(`${where}.forms 必须是字符串数组`);
            } else {
                const list: string[] = [];
                for (const f of entry.forms) {
                    if (!isNonEmptyString(f)) errors.push(`${where}.forms 含无效项`);
                    else list.push(f);
                }
                if (isNonEmptyString(entry.id)) spiritForms.push({ id: entry.id, forms: list });
            }
        }
    });

    raw.forms.forEach((entry, i) => {
        const where = `forms[${i}]`;
        if (!isRec(entry)) {
            errors.push(`${where} 必须是对象`);
            return;
        }
        checkNames(entry, `${where}(form)`, names, errors);
        if (isNonEmptyString(entry.id)) {
            const from = isRec(entry.enter) ? entry.enter.from : undefined;
            const fromSpirit = isRec(entry.enter) && isNonEmptyString(entry.enter.fromSpirit) ? entry.enter.fromSpirit : "";
            formsById.set(entry.id, fromSpirit || (isRec(from) && from.kind === "spirit" ? String(from.id ?? "") : ""));
            formSpecs.set(entry.id, entry);
        }
        if (entry.kind !== undefined && entry.kind !== "action" && entry.kind !== "dynamic" && entry.kind !== "speech") {
            errors.push(`${where}.kind 必须是 action/dynamic/speech`);
        }
        if (entry.layer !== undefined && entry.layer !== "base" && entry.layer !== "overlay") {
            errors.push(`${where}.layer 必须是 base/overlay`);
        }
        if (entry.default !== undefined && typeof entry.default !== "boolean") {
            errors.push(`${where}.default 必须是布尔值`);
        }
        const isDynamic = entry.kind === "dynamic";
        if (entry.mode !== undefined && entry.mode !== "offset" && entry.mode !== "absolute") {
            errors.push(`${where}.mode 必须是 offset/absolute`);
        }
        if (entry.basis !== undefined && entry.basis !== "delta" && entry.basis !== "transition") {
            errors.push(`${where}.basis 必须是 delta/transition`);
        }
        const hasStay = entry.stay !== undefined;
        const enterFrom = isRec(entry.enter) ? entry.enter.from : undefined;
        const exitTo = isRec(entry.exit) ? entry.exit.to : undefined;
        const threePhase = hasStay || enterFrom !== undefined || exitTo !== undefined;
        if (threePhase) {
            if (entry.durationMs !== undefined && (!isNum(entry.durationMs) || entry.durationMs <= 0)) {
                errors.push(`${where}.durationMs 必须为正数`);
            }
        } else if (!isNum(entry.durationMs) || entry.durationMs <= 0) {
            errors.push(`${where}.durationMs 必须为正数`);
        }
        if (entry.loop !== undefined && typeof entry.loop !== "boolean") {
            errors.push(`${where}.loop 必须是布尔值`);
        }
        checkLock(entry.residualLock, `${where}.residualLock`, errors);
        checkAsset(entry.asset, `${where}.asset`, errors, "form");
        if (!isRec(entry.enter)) {
            errors.push(`${where}.enter 必须是对象`);
        } else {
            if (threePhase) {
                if (entry.enter.from !== undefined) checkEndpoint(entry.enter.from, `${where}.enter.from`, errors, spiritIds);
                else if (!isNonEmptyString(entry.enter.fromSpirit)) errors.push(`${where}.enter.from 或 fromSpirit 必须提供`);
                if (entry.enter.path !== undefined) checkPath(entry.enter.path, `${where}.enter.path`, errors, undefined, isDynamic);
            } else {
                if (!isNonEmptyString(entry.enter.fromSpirit)) errors.push(`${where}.enter.fromSpirit 必须是非空字符串`);
                else if (!spiritIds.has(entry.enter.fromSpirit)) errors.push(`${where}.enter.fromSpirit 不存在：${entry.enter.fromSpirit}`);
            }
            checkTransition(entry.enter.how, `${where}.enter.how`, errors);
        }
        if (!isRec(entry.exit)) {
            errors.push(`${where}.exit 必须是对象`);
        } else {
            if (threePhase) {
                if (entry.exit.to !== undefined) checkEndpoint(entry.exit.to, `${where}.exit.to`, errors, spiritIds);
                else if (!isNonEmptyString(entry.exit.toSpirit)) errors.push(`${where}.exit.to 或 toSpirit 必须提供`);
                if (entry.exit.path !== undefined) checkPath(entry.exit.path, `${where}.exit.path`, errors, undefined, isDynamic);
            } else {
                if (!isNonEmptyString(entry.exit.toSpirit)) errors.push(`${where}.exit.toSpirit 必须是非空字符串`);
                else if (!spiritIds.has(entry.exit.toSpirit)) errors.push(`${where}.exit.toSpirit 不存在：${entry.exit.toSpirit}`);
            }
            checkTransition(entry.exit.how, `${where}.exit.how`, errors);
        }
        if (threePhase) {
            if (entry.curves !== undefined) checkPath(entry.curves, `${where}.curves`, errors, undefined, isDynamic);
            if (entry.stay !== undefined) {
                if (!isRec(entry.stay)) errors.push(`${where}.stay 必须是对象`);
                else {
                    if (entry.stay.durationMs !== undefined && (!isNum(entry.stay.durationMs) || entry.stay.durationMs < 0)) {
                        errors.push(`${where}.stay.durationMs 必须是非负数`);
                    }
                    if (entry.stay.loop !== undefined && typeof entry.stay.loop !== "boolean") {
                        errors.push(`${where}.stay.loop 必须是布尔值`);
                    }
                    if (entry.stay.path !== undefined) {
                        checkPath(
                            entry.stay.path,
                            `${where}.stay.path`,
                            errors,
                            isNum(entry.stay.durationMs) ? entry.stay.durationMs : undefined,
                            isDynamic,
                        );
                    }
                }
            }
        } else if (!isRec(entry.curves)) {
            errors.push(`${where}.curves 必须是对象`);
        } else {
            checkPath(entry.curves, `${where}.curves`, errors, isNum(entry.durationMs) ? entry.durationMs : undefined);
        }
        checkFormMotionStyle(entry, where, isDynamic, errors);
        checkDynamicForm(entry, where, errors);
    });

    spiritForms.forEach(({ id, forms }) => {
        let defaults = 0;
        for (const formId of forms) {
            if (!formsById.has(formId)) {
                errors.push(`神 ${id} 的 forms 含未知形：${formId}`);
                continue;
            }
            if (formsById.get(formId) !== id) {
                errors.push(`神 ${id} 的 forms 索引与 ${formId}.enter.fromSpirit 不一致`);
            }
            const spec = formSpecs.get(formId);
            if (spec?.kind === "dynamic" && spec.default === true) defaults += 1;
        }
        if (defaults > 1) {
            errors.push(`神 ${id} 存在多个默认动态形`);
        }
    });

    raw.faces.forEach((entry, i) => {
        const where = `faces[${i}]`;
        if (!isRec(entry)) {
            errors.push(`${where} 必须是对象`);
            return;
        }
        checkNames(entry, `${where}(face)`, names, errors);
        if (entry.targets === undefined && entry.asset === undefined) {
            errors.push(`${where}.targets 必须是对象`);
        } else if (entry.targets !== undefined) {
            checkKeys(entry.targets, `${where}.targets`, errors, "face");
        }
        checkAsset(entry.asset, `${where}.asset`, errors, "face");
    });

    validateEmotionCatalog(raw, names, errors);

    return errors;
}

export function loadBodyCatalog(raw: unknown = rawCatalog): BodyCatalog {
    const errors = validateBodyCatalog(raw);
    if (errors.length > 0) {
        throw new Error(`body-catalog.json 校验失败：\n${errors.join("\n")}`);
    }
    return raw as BodyCatalog;
}

export const bodyCatalog: BodyCatalog = loadBodyCatalog();

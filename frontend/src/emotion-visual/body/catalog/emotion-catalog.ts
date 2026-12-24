// #身体 · #目录
/**
 * 情绪神/下位神视图的目录校验。
 * 只检查引用与结构，不复制参数、不执行动作。
 */
import { DEBUG_EMOTION_KEYS } from "../shared/debug-emotion";

type Rec = Record<string, unknown>;

const EXPECTED_EMOTIONS = [...DEBUG_EMOTION_KEYS, "calm"] as const;
const DIMENSIONS = new Set(["posture", "expression"]);

function isRec(v: unknown): v is Rec {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
    return typeof v === "string" && v.trim() !== "";
}

function registerName(names: Map<string, string>, value: unknown, owner: string, errors: string[]): void {
    if (!isNonEmptyString(value)) {
        errors.push(`${owner} 必须是非空字符串`);
    } else if (names.has(value)) {
        errors.push(`名称冲突：${value}（${owner} 与 ${names.get(value)}）`);
    } else {
        names.set(value, owner);
    }
}

function readFromSpirit(entry: Rec): string {
    const from = isRec(entry.enter) ? entry.enter.from : undefined;
    return isRec(from) && isNonEmptyString(from.id) ? from.id : "";
}

interface StyleInfo {
    cases: Map<string, Rec>;
}

interface FormInfo {
    kind?: string;
    default?: boolean;
    fromSpirit: string;
}

export function validateEmotionCatalog(
    raw: Rec,
    names: Map<string, string>,
    errors: string[],
): void {
    const rawEmotions = raw.emotionSpirits;
    const rawLower = raw.lowerSpirits;
    if (rawEmotions === undefined && rawLower === undefined) return;
    if (!Array.isArray(rawEmotions)) errors.push("emotionSpirits 必须是数组");
    if (!Array.isArray(rawLower)) errors.push("lowerSpirits 必须是数组");
    if (!Array.isArray(rawEmotions) || !Array.isArray(rawLower)) return;
    if (raw.spirits === undefined || raw.forms === undefined) return;

    const styles = new Map<string, StyleInfo>();
    const forms = new Map<string, FormInfo>();
    if (Array.isArray(raw.spirits)) {
        for (const spirit of raw.spirits) {
            if (!isRec(spirit) || !isNonEmptyString(spirit.id)) continue;
            const cases = new Map<string, Rec>();
            if (Array.isArray(spirit.cases)) {
                for (const c of spirit.cases) {
                    if (isRec(c) && isNonEmptyString(c.id)) cases.set(c.id, c);
                }
            }
            styles.set(spirit.id, { cases });
        }
    }
    if (Array.isArray(raw.forms)) {
        for (const form of raw.forms) {
            if (!isRec(form) || !isNonEmptyString(form.id)) continue;
            forms.set(form.id, {
                kind: typeof form.kind === "string" ? form.kind : undefined,
                default: form.default === true,
                fromSpirit: readFromSpirit(form),
            });
        }
    }

    const lowerById = new Map<string, { rec: Rec; emotionId: string; styleId: string; caseId: string }>();
    const emotionById = new Map<string, Rec>();
    const perEmotionLabels = new Map<string, Set<string>>();

    rawLower.forEach((entry, i) => {
        const where = `lowerSpirits[${i}]`;
        if (!isRec(entry)) {
            errors.push(`${where} 必须是对象`);
            return;
        }
        registerName(names, entry.id, `${where}.id`, errors);
        if (entry.aliases !== undefined) {
            if (!Array.isArray(entry.aliases) || entry.aliases.some((a) => !isNonEmptyString(a))) {
                errors.push(`${where}.aliases 必须是字符串数组`);
            } else {
                for (const alias of entry.aliases) registerName(names, alias, `${where}.aliases`, errors);
            }
        }
        if (!isNonEmptyString(entry.label)) errors.push(`${where}.label 必须是非空字符串`);
        const emotionId = isNonEmptyString(entry.emotionId) ? entry.emotionId : "";
        const styleId = isNonEmptyString(entry.styleId) ? entry.styleId : "";
        const caseId = isNonEmptyString(entry.caseId) ? entry.caseId : "";
        if (!emotionId || !EXPECTED_EMOTIONS.includes(emotionId as (typeof EXPECTED_EMOTIONS)[number])) {
            errors.push(`${where}.emotionId 不存在：${String(entry.emotionId)}`);
        }
        const style = styles.get(styleId);
        if (!style) {
            errors.push(`${where}.styleId 不存在：${styleId}`);
        } else if (!style.cases.has(caseId)) {
            errors.push(`${where}.caseId 不存在于风格 ${styleId}：${caseId}`);
        }
        if (!isNonEmptyString(entry.visualDimension) || !DIMENSIONS.has(entry.visualDimension)) {
            errors.push(`${where}.visualDimension 必须是 posture/expression`);
        }
        if (!isNonEmptyString(entry.technicalDimension) || !DIMENSIONS.has(entry.technicalDimension)) {
            errors.push(`${where}.technicalDimension 必须是 posture/expression`);
        }
        if (isNonEmptyString(entry.visualDimension) && isNonEmptyString(entry.technicalDimension) &&
            entry.visualDimension !== entry.technicalDimension) {
            errors.push(`${where}.visualDimension 必须等于 technicalDimension（不再允许视觉/参数维度分离）`);
        }
        const caseRec = style?.cases.get(caseId);
        if (caseRec && isNonEmptyString(caseRec.dimension) && caseRec.dimension !== entry.technicalDimension) {
            errors.push(`${where}.technicalDimension 与源 case.dimension 不一致`);
        }
        if (entry.provenance !== "directory" && entry.provenance !== "authored") {
            errors.push(`${where}.provenance 必须是 directory/authored`);
        }
        for (const key of ["sourceDir", "sourceFile"] as const) {
            if (entry[key] !== undefined && !isNonEmptyString(entry[key])) {
                errors.push(`${where}.${key} 必须是非空字符串`);
            }
        }
        if (entry.dynamicId !== undefined) {
            if (!isNonEmptyString(entry.dynamicId)) {
                errors.push(`${where}.dynamicId 必须是非空字符串`);
            } else {
                const dynamic = forms.get(entry.dynamicId);
                if (!dynamic || dynamic.kind !== "dynamic") {
                    errors.push(`${where}.dynamicId 不是动态形：${entry.dynamicId}`);
                } else if (dynamic.fromSpirit !== styleId) {
                    errors.push(`${where}.dynamicId 不属于基座风格 ${styleId}：${entry.dynamicId}`);
                }
            }
        }
        if (isNonEmptyString(entry.id)) {
            if (lowerById.has(entry.id)) {
                errors.push(`名称冲突：${entry.id}（lowerSpirits 重复）`);
            } else {
                lowerById.set(entry.id, { rec: entry, emotionId, styleId, caseId });
            }
        }
        if (isNonEmptyString(entry.label) && isNonEmptyString(emotionId)) {
            const labels = perEmotionLabels.get(emotionId) ?? new Set<string>();
            if (labels.has(entry.label)) errors.push(`情绪神 ${emotionId} 的下位神 label 重复：${entry.label}`);
            labels.add(entry.label);
            perEmotionLabels.set(emotionId, labels);
        }
    });

    if (raw.stackSpirits !== undefined) {
        if (!Array.isArray(raw.stackSpirits)) {
            errors.push("stackSpirits 必须是数组");
        } else {
            raw.stackSpirits.forEach((entry, i) => {
                const where = `stackSpirits[${i}]`;
                if (!isRec(entry)) {
                    errors.push(`${where} 必须是对象`);
                    return;
                }
                registerName(names, entry.id, `${where}.id`, errors);
                registerName(names, entry.label, `${where}.label`, errors);
                if (entry.aliases !== undefined) {
                    if (!Array.isArray(entry.aliases) || entry.aliases.some((a) => !isNonEmptyString(a))) {
                        errors.push(`${where}.aliases 必须是字符串数组`);
                    } else {
                        for (const alias of entry.aliases) registerName(names, alias, `${where}.aliases`, errors);
                    }
                }
                if (entry.emotionId !== undefined &&
                    (!isNonEmptyString(entry.emotionId) ||
                        !EXPECTED_EMOTIONS.includes(entry.emotionId as (typeof EXPECTED_EMOTIONS)[number]))) {
                    errors.push(`${where}.emotionId 不存在：${String(entry.emotionId)}`);
                }
                const posture = isNonEmptyString(entry.postureId) ? lowerById.get(entry.postureId) : undefined;
                if (!posture) errors.push(`${where}.postureId 引用未知 lowerSpirit：${String(entry.postureId)}`);
                else if (posture.rec.technicalDimension !== "posture") errors.push(`${where}.postureId 必须是 posture 下位神`);
                const expression = isNonEmptyString(entry.expressionId) ? lowerById.get(entry.expressionId) : undefined;
                if (!expression) errors.push(`${where}.expressionId 引用未知 lowerSpirit：${String(entry.expressionId)}`);
                else if (expression.rec.technicalDimension !== "expression") errors.push(`${where}.expressionId 必须是 expression 下位神`);
                if (posture && expression && posture.emotionId !== expression.emotionId) {
                    errors.push(`${where} 的姿态与表情必须属于同一情绪神`);
                }
                if (isNonEmptyString(entry.emotionId) && posture && posture.emotionId !== entry.emotionId) {
                    errors.push(`${where}.emotionId 与姿态下位神不一致`);
                }
                if (isNonEmptyString(entry.emotionId) && expression && expression.emotionId !== entry.emotionId) {
                    errors.push(`${where}.emotionId 与表情下位神不一致`);
                }
                if (entry.baseStyle !== undefined) {
                    if (!isNonEmptyString(entry.baseStyle) || !styles.has(entry.baseStyle)) {
                        errors.push(`${where}.baseStyle 不存在：${String(entry.baseStyle)}`);
                    }
                }
                if (entry.dynamicId !== undefined) {
                    if (!isNonEmptyString(entry.dynamicId)) {
                        errors.push(`${where}.dynamicId 必须是非空字符串`);
                    } else {
                        const dynamic = forms.get(entry.dynamicId);
                        if (!dynamic || dynamic.kind !== "dynamic") {
                            errors.push(`${where}.dynamicId 不是动态形：${entry.dynamicId}`);
                        } else if (!isNonEmptyString(entry.baseStyle)) {
                            errors.push(`${where}.dynamicId 需要显式 baseStyle`);
                        } else if (dynamic.fromSpirit !== entry.baseStyle) {
                            errors.push(`${where}.dynamicId 不属于 baseStyle ${entry.baseStyle}：${entry.dynamicId}`);
                        }
                    }
                }
                if (entry.tags !== undefined &&
                    (!Array.isArray(entry.tags) || entry.tags.some((tag) => !isNonEmptyString(tag)))) {
                    errors.push(`${where}.tags 必须是字符串数组`);
                }
            });
        }
    }

    const seenEmotions = new Set<string>();
    rawEmotions.forEach((entry, i) => {
        const where = `emotionSpirits[${i}]`;
        if (!isRec(entry)) {
            errors.push(`${where} 必须是对象`);
            return;
        }
        const id = isNonEmptyString(entry.id) ? entry.id : "";
        if (!id || !EXPECTED_EMOTIONS.includes(id as (typeof EXPECTED_EMOTIONS)[number])) {
            errors.push(`${where}.id 必须是 12 情绪或 calm：${String(entry.id)}`);
        } else if (seenEmotions.has(id)) {
            errors.push(`${where}.id 重复：${id}`);
        } else {
            seenEmotions.add(id);
        }
        registerName(names, entry.id, `${where}.id`, errors);
        registerName(names, entry.label, `${where}.label`, errors);
        if (entry.aliases !== undefined && (!Array.isArray(entry.aliases) || entry.aliases.some((a) => !isNonEmptyString(a)))) {
            errors.push(`${where}.aliases 必须是字符串数组`);
        }
        if (entry.aliases !== undefined && Array.isArray(entry.aliases)) {
            for (const alias of entry.aliases) registerName(names, alias, `${where}.aliases`, errors);
        }
        if (entry.kind !== "emotion" && entry.kind !== "calm") {
            errors.push(`${where}.kind 必须是 emotion/calm`);
        } else if (entry.kind === "calm" && id !== "calm") {
            errors.push(`${where}.kind：只有 calm 使用 calm`);
        } else if (entry.kind === "emotion" && id === "calm") {
            errors.push(`${where}.kind：calm 必须使用 calm`);
        }
        const baseStyle = isNonEmptyString(entry.baseStyle) ? entry.baseStyle : "";
        if (!styles.has(baseStyle)) errors.push(`${where}.baseStyle 不存在：${baseStyle}`);
        if (!isNonEmptyString(entry.defaultDynamic)) {
            errors.push(`${where}.defaultDynamic 必须是非空字符串`);
        } else {
            const form = forms.get(entry.defaultDynamic);
            if (!form || form.kind !== "dynamic") errors.push(`${where}.defaultDynamic 不是动态形：${entry.defaultDynamic}`);
            else {
                if (form.fromSpirit !== baseStyle) errors.push(`${where}.defaultDynamic 不属于基座风格 ${baseStyle}`);
                if (!form.default) errors.push(`${where}.defaultDynamic 不是基座风格的默认动态形`);
            }
        }
        if (!isNonEmptyString(entry.defaultExpression)) {
            errors.push(`${where}.defaultExpression 必须是非空字符串`);
        }
        if (!isNonEmptyString(entry.defaultPosture)) {
            errors.push(`${where}.defaultPosture 必须是非空字符串`);
        }
        if (!Array.isArray(entry.lowerSpirits) || entry.lowerSpirits.some((x) => !isNonEmptyString(x))) {
            errors.push(`${where}.lowerSpirits 必须是字符串数组`);
            return;
        }
        if (entry.lowerSpirits.length === 0) errors.push(`${where}.lowerSpirits 不能为空`);
        const listed = new Set<string>();
        for (const lowerId of entry.lowerSpirits) {
            if (listed.has(lowerId)) errors.push(`${where}.lowerSpirits 重复：${lowerId}`);
            listed.add(lowerId);
            const lower = lowerById.get(lowerId);
            if (!lower) {
                errors.push(`${where}.lowerSpirits 引用未知 lowerSpirit：${lowerId}`);
                continue;
            }
            if (lower.emotionId !== id) errors.push(`${where}.lowerSpirits 的 ${lowerId} 属于 ${lower.emotionId}`);
        }
        if (isNonEmptyString(entry.defaultExpression)) {
            const def = lowerById.get(entry.defaultExpression);
            if (!def) errors.push(`${where}.defaultExpression 引用未知 lowerSpirit：${entry.defaultExpression}`);
            else {
                if (def.emotionId !== id) errors.push(`${where}.defaultExpression 不属于本情绪神`);
                if (def.styleId !== baseStyle) errors.push(`${where}.defaultExpression 的 styleId 必须是 baseStyle`);
            }
        }
        if (isNonEmptyString(entry.defaultPosture)) {
            const def = lowerById.get(entry.defaultPosture);
            if (!def) errors.push(`${where}.defaultPosture 引用未知 lowerSpirit：${entry.defaultPosture}`);
            else {
                if (def.emotionId !== id) errors.push(`${where}.defaultPosture 不属于本情绪神`);
                if (def.styleId !== baseStyle) errors.push(`${where}.defaultPosture 的 styleId 必须是 baseStyle`);
                if (def.rec.technicalDimension !== "posture") errors.push(`${where}.defaultPosture 必须是 posture 下位神`);
            }
        }
        if (id) emotionById.set(id, entry);
    });

    for (const expected of EXPECTED_EMOTIONS) {
        if (!seenEmotions.has(expected)) errors.push(`emotionSpirits 缺少 ${expected}`);
    }
    for (const [lowerId, lower] of lowerById) {
        const emotion = emotionById.get(lower.emotionId);
        if (!emotion) continue;
        const list = Array.isArray(emotion.lowerSpirits) ? emotion.lowerSpirits : [];
        if (!list.includes(lowerId)) errors.push(`lowerSpirit ${lowerId} 未被情绪神 ${lower.emotionId}.lowerSpirits 收录`);
    }
}

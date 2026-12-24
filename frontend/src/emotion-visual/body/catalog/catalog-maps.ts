// #身体 · #目录
/**
 * 身体目录索引表：把目录里的神/形/脸及其别名装入查找 Map。
 * 供 BodyRuntime 构造与调试目录切换复用。
 */
import type { BodyCatalog, EmotionSpiritSpec, FaceSpec, FormSpec, SpiritSpec, LowerSpiritSpec, StackSpiritSpec } from "../shared/types";

export function fillCatalogMaps(
    spirits: Map<string, SpiritSpec>,
    forms: Map<string, FormSpec>,
    faces: Map<string, FaceSpec>,
    catalog: BodyCatalog,
): void {
    spirits.clear();
    forms.clear();
    faces.clear();
    for (const spirit of catalog.spirits) {
        spirits.set(spirit.id, spirit);
        for (const alias of spirit.aliases ?? []) spirits.set(alias, spirit);
    }
    for (const form of catalog.forms) {
        forms.set(form.id, form);
        for (const alias of form.aliases ?? []) forms.set(alias, form);
    }
    for (const face of catalog.faces) {
        faces.set(face.id, face);
        for (const alias of face.aliases ?? []) faces.set(alias, face);
    }
}

export function fillEmotionMaps(
    emotions: Map<string, EmotionSpiritSpec>,
    lowers: Map<string, LowerSpiritSpec>,
    stacks: Map<string, StackSpiritSpec>,
    catalog: BodyCatalog,
): void {
    emotions.clear();
    lowers.clear();
    stacks.clear();
    for (const emotion of catalog.emotionSpirits ?? []) {
        emotions.set(emotion.id, emotion);
        for (const alias of emotion.aliases ?? []) emotions.set(alias, emotion);
    }
    for (const lower of catalog.lowerSpirits ?? []) {
        lowers.set(lower.id, lower);
        for (const alias of lower.aliases ?? []) lowers.set(alias, lower);
    }
    for (const stack of catalog.stackSpirits ?? []) {
        stacks.set(stack.id, stack);
        for (const alias of stack.aliases ?? []) stacks.set(alias, stack);
    }
}

/**
 * 身体目录索引表：把目录里的神/形/脸及其别名装入查找 Map。
 * 供 BodyRuntime 构造与调试目录切换复用。
 */
import type { BodyCatalog, EmotionGodSpec, FaceSpec, FormSpec, GodSpec, LowerGodSpec, StackGodSpec } from "./types";

export function fillCatalogMaps(
    gods: Map<string, GodSpec>,
    forms: Map<string, FormSpec>,
    faces: Map<string, FaceSpec>,
    catalog: BodyCatalog,
): void {
    gods.clear();
    forms.clear();
    faces.clear();
    for (const god of catalog.gods) {
        gods.set(god.id, god);
        for (const alias of god.aliases ?? []) gods.set(alias, god);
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
    emotions: Map<string, EmotionGodSpec>,
    lowers: Map<string, LowerGodSpec>,
    stacks: Map<string, StackGodSpec>,
    catalog: BodyCatalog,
): void {
    emotions.clear();
    lowers.clear();
    stacks.clear();
    for (const emotion of catalog.emotionGods ?? []) {
        emotions.set(emotion.id, emotion);
        for (const alias of emotion.aliases ?? []) emotions.set(alias, emotion);
    }
    for (const lower of catalog.lowerGods ?? []) {
        lowers.set(lower.id, lower);
        for (const alias of lower.aliases ?? []) lowers.set(alias, lower);
    }
    for (const stack of catalog.stackGods ?? []) {
        stacks.set(stack.id, stack);
        for (const alias of stack.aliases ?? []) stacks.set(alias, stack);
    }
}

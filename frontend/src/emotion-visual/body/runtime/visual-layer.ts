// #身体 · #运行时
/**
 * 视觉层辅助：按子代理补充的“眼线为主、头线位置为辅”组织姿态下位神，
 * 并给表情下位神提取参与的提线（供调试抽屉展示）。只读目录，不改数据。
 */
import type { BodyCatalog, LowerSpiritSpec } from "../shared/types";

export type PoseDirection = "C" | "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW";

/** 眼线方向的展示顺序：与视觉层补充文档一致；右眼线在补充中暂未归类，放最后。 */
export const EYE_ORDER: ReadonlyArray<PoseDirection> = ["C", "NE", "SE", "W", "NW", "SW", "N", "S", "E"];

/** 3×3 头线位置布局：上排 NW/N/NE，中排 W/C/E，下排 SW/S/SE。 */
export const HEAD_LAYOUT: ReadonlyArray<PoseDirection> = ["NW", "N", "NE", "W", "C", "E", "SW", "S", "SE"];

export const EYE_LABELS: Record<PoseDirection, string> = {
    C: "中",
    N: "上",
    NE: "右上",
    E: "右",
    SE: "右下",
    S: "下",
    SW: "左下",
    W: "左",
    NW: "左上",
};

export const HEAD_LABELS: Record<PoseDirection, string> = {
    C: "头中",
    N: "头上",
    NE: "头右上",
    E: "头右",
    SE: "头右下",
    S: "头下",
    SW: "头左下",
    W: "头左",
    NW: "头左上",
};

const DIRECTIONS = new Set<string>(EYE_ORDER);

export function parsePoseCase(caseId: string): { head: PoseDirection; eye: PoseDirection } | null {
    const match = /^pose_([A-Z]+)_([A-Z]+)$/.exec(caseId);
    if (!match) return null;
    const head = match[1];
    const eye = match[2];
    if (!DIRECTIONS.has(head) || !DIRECTIONS.has(eye)) return null;
    return { head: head as PoseDirection, eye: eye as PoseDirection };
}

export interface VisualPoseCell {
    head: PoseDirection;
    lower: LowerSpiritSpec | null;
}

export interface VisualEyeGroup {
    eye: PoseDirection;
    label: string;
    count: number;
    /** 始终包含 9 个头线位置（无下位神的格子 lower=null）。 */
    cells: VisualPoseCell[];
}

/**
 * 把参数维度为 posture 且 caseId 可解析为 pose_头_眼 的下位神放进
 * “眼线方向 → 3×3 头线位置”矩阵；维度字段必须一致，不再按视觉字段另分组。
 */
export function buildPostureVisualGroups(lowers: ReadonlyArray<LowerSpiritSpec>): VisualEyeGroup[] {
    const cellsByEye = new Map<PoseDirection, Map<PoseDirection, LowerSpiritSpec>>();
    for (const eye of EYE_ORDER) cellsByEye.set(eye, new Map());
    for (const lower of lowers) {
        if (lower.technicalDimension !== "posture") continue;
        const parsed = parsePoseCase(lower.caseId);
        if (!parsed) continue;
        cellsByEye.get(parsed.eye)?.set(parsed.head, lower);
    }
    return EYE_ORDER.map((eye) => {
        const cells = HEAD_LAYOUT.map((head) => ({
            head,
            lower: cellsByEye.get(eye)?.get(head) ?? null,
        }));
        return {
            eye,
            label: EYE_LABELS[eye],
            count: cells.filter((cell) => cell.lower).length,
            cells,
        };
    });
}

export function postureVisualCount(lowers: ReadonlyArray<LowerSpiritSpec>): number {
    return lowers.filter((lower) => lower.technicalDimension === "posture" && parsePoseCase(lower.caseId)).length;
}

const LINE_PREFIXES: ReadonlyArray<readonly [string, string]> = [
    ["EyeLine", "双眼线"],
    ["BrowLine", "双眉线"],
    ["SmileEyeLine", "笑眼线"],
    ["MouthCornerLine", "嘴型线"],
    ["MouthLine", "嘴型线"],
    ["FaceRedLine", "脸红"],
];

/**
 * 从下位神引用的 case 目标中提取参与的提线（视觉层补充里的“单提线/多提线”）。
 * 返回展示顺序：双眼线、双眉线、笑眼线、嘴型线、脸红；无目标和时返回空数组。
 */
export function expressionLineLabels(lower: LowerSpiritSpec, catalog: BodyCatalog): string[] {
    const spirit = catalog.spirits.find((g) => g.id === lower.styleId);
    const spec = spirit?.cases?.find((item) => item.id === lower.caseId);
    const keys = Object.keys(spec?.targets ?? {});
    const labels: string[] = [];
    for (const [prefix, label] of LINE_PREFIXES) {
        if (keys.some((key) => key.startsWith(prefix)) && !labels.includes(label)) labels.push(label);
    }
    return labels;
}

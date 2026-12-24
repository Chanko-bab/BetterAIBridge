// #身体 · #神形
import type { BodyAssetLayer } from "../runtime/asset-layer";
import type { ResolvedCase } from "./case-plan";
import type { FaceSpec, SpiritSpec } from "../shared/types";

export function syncExpressionCandidates(
    assets: BodyAssetLayer,
    expressionAsset: string | null,
    formAssetId: string | null,
    faceAssetId: string | null,
): void {
    assets.syncExpression(assets.expressionCandidates(expressionAsset, formAssetId, faceAssetId));
}

export function caseExpressionAsset(
    spirits: Map<string, SpiritSpec>,
    cases: ResolvedCase[],
    face: FaceSpec | undefined,
    faceId: string | null,
): { ownerAsset: string | null; faceAssetId: string | null } {
    const posture = cases.find((c) => c.dimension === "posture");
    const expression = cases.find((c) => c.dimension === "expression");
    const owner = spirits.get((expression ?? posture)?.spiritId ?? "");
    const fallback = posture ? spirits.get(posture.spiritId)?.expressionAsset : null;
    const faceAssetId = !expression && faceId && face?.asset?.kind === "engineExpr" ? face.asset.id : null;
    return { ownerAsset: owner?.expressionAsset ?? fallback ?? null, faceAssetId };
}

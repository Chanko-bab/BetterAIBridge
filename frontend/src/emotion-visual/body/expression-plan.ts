import type { BodyAssetLayer } from "./asset-layer";
import type { ResolvedCase } from "./case-plan";
import type { FaceSpec, GodSpec } from "./types";

export function syncExpressionCandidates(
    assets: BodyAssetLayer,
    expressionAsset: string | null,
    formAssetId: string | null,
    faceAssetId: string | null,
): void {
    assets.syncExpression(assets.expressionCandidates(expressionAsset, formAssetId, faceAssetId));
}

export function caseExpressionAsset(
    gods: Map<string, GodSpec>,
    cases: ResolvedCase[],
    face: FaceSpec | undefined,
    faceId: string | null,
): { ownerAsset: string | null; faceAssetId: string | null } {
    const posture = cases.find((c) => c.dimension === "posture");
    const expression = cases.find((c) => c.dimension === "expression");
    const owner = gods.get((expression ?? posture)?.godId ?? "");
    const fallback = posture ? gods.get(posture.godId)?.expressionAsset : null;
    const faceAssetId = !expression && faceId && face?.asset?.kind === "engineExpr" ? face.asset.id : null;
    return { ownerAsset: owner?.expressionAsset ?? fallback ?? null, faceAssetId };
}

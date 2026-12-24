// #提线 · #坐标系
/**
 * 提线 DOF 参数能力查询：把几何 DOF 绑定到当前模型真实可写的参数名。
 * 纯查询（显式标定 → std → 冻结别名表），不写模型、不持有状态；写入由 runtime 负责。
 */
import type { DofCalib } from "./coordinateSystem";
import { STD_ALIASES } from "../probe/facts";

export type DofCapabilitySource = "direct" | "alias" | "missing" | "stage";

export interface DofCapability {
  key: string;
  lineId: string;
  dofKey: string;
  std: string;
  paramId: string;
  available: boolean;
  source: DofCapabilitySource;
}

export interface MappedAlias {
  key: string;
  std: string;
  param: string;
}

export function resolveDofCapability(
  lineId: string,
  dofKey: string,
  target: "stage" | "param",
  std: string,
  calib: Record<string, DofCalib>,
  hasParam: (id: string) => boolean,
): DofCapability {
  const key = `${lineId}.${dofKey}`;
  if (target === "stage") {
    return { key, lineId, dofKey, std, paramId: std, available: true, source: "stage" };
  }
  const explicit = calib[key]?.param;
  const candidates: string[] = [];
  if (explicit) candidates.push(explicit);
  if (!candidates.includes(std)) candidates.push(std);
  for (const alias of STD_ALIASES[std] ?? []) {
    if (!candidates.includes(alias)) candidates.push(alias);
  }
  for (const name of candidates) {
    if (!hasParam(name)) continue;
    return {
      key,
      lineId,
      dofKey,
      std,
      paramId: name,
      available: true,
      source: name === std ? "direct" : "alias",
    };
  }
  return { key, lineId, dofKey, std, paramId: std, available: false, source: "missing" };
}

/** 给身体快照/调试状态用的诊断摘要（缺参 + 改绑别名）。 */
export function capabilityDiagnostics(runtime: {
  missingDofs(): string[];
  mappedAliases(): MappedAlias[];
}): { missingDofs: string[]; mappedAliases: MappedAlias[] } {
  return { missingDofs: runtime.missingDofs(), mappedAliases: runtime.mappedAliases() };
}

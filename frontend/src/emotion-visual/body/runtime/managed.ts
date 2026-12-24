// #身体 · #运行时
import { cs } from "../../tether/core/coordinateSystem";
import { restGeometry } from "../../tether/runtime/runtime";
import { clamp } from "../shared/curve";

export interface ManagedDof {
    lineId: string;
    dofKey: string;
    key: string;
    lo: number;
    hi: number;
    mid: number;
    half: number;
    restNorm: number;
}

export interface ManagedSet {
    list: ManagedDof[];
    byKey: Map<string, ManagedDof>;
}

export function buildManagedDofs(): ManagedSet {
    const list: ManagedDof[] = [];
    const byKey = new Map<string, ManagedDof>();
    for (const line of cs.lines) {
        for (const dof of line.dofs) {
            const [lo, hi] = dof.range;
            const mid = (lo + hi) / 2;
            const half = (hi - lo) / 2;
            const rest = restGeometry(line.id, dof.key, dof.range);
            const restNorm = half === 0 ? 0 : clamp((rest - mid) / half, -1, 1);
            const item: ManagedDof = {
                lineId: line.id,
                dofKey: dof.key,
                key: `${line.id}.${dof.key}`,
                lo,
                hi,
                mid,
                half,
                restNorm,
            };
            list.push(item);
            byKey.set(item.key, item);
        }
    }
    return { list, byKey };
}

export function normFromValue(m: ManagedDof, value: number): number {
    return m.half === 0 ? 0 : clamp((value - m.mid) / m.half, -1, 1);
}

export function writeNormTargets(
    managed: ManagedDof[],
    norms: Map<string, number>,
    isDofAvailable?: (dofKey: string) => boolean,
): Record<string, Record<string, number>> {
    const targets: Record<string, Record<string, number>> = {};
    for (const m of managed) {
        if (isDofAvailable && !isDofAvailable(m.key)) continue;
        const norm = clamp(norms.get(m.key) ?? m.restNorm, -1, 1);
        const geom = clamp(m.mid + m.half * norm, m.lo, m.hi);
        const line = (targets[m.lineId] ??= {});
        line[m.dofKey] = geom;
    }
    return targets;
}

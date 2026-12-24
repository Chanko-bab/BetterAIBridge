// #提线 · #坐标系
/**
 * 逐 DOF 直接输出层：姿态 case 的线性过渡结果覆盖动态层输出，
 * 绕过弹簧与残差，但只覆盖列出的 DOF；未列出的 DOF 继续走原动态层。
 */
import { cs, type CoordState } from "./coordinateSystem";
import type { LineId } from "./types";

export interface DirectLayerDeps {
    /** 返回该 DOF 当前语义目标的归一化值（释放直写时钉住动态弹簧用）。 */
    targetNorm: (lineId: LineId, dofKey: string, range: readonly [number, number]) => number;
    /** 直写键被移除时钉弹簧，避免下一帧从旧状态弹回。 */
    snap: (key: string, norm: number) => void;
}

interface DirectTarget {
    lineId: LineId;
    dofKey: string;
    range: readonly [number, number];
}

function findDof(key: string): DirectTarget | null {
    const dot = key.indexOf(".");
    if (dot <= 0) return null;
    const lineId = key.slice(0, dot);
    const dofKey = key.slice(dot + 1);
    const line = cs.lines.find((l) => l.id === lineId);
    const dof = line?.dofs.find((d) => d.key === dofKey);
    if (!dof) return null;
    return { lineId: lineId as LineId, dofKey, range: dof.range };
}

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}

export class DirectOutputLayer {
    private values: Record<string, number> = {};
    private blendResiduals = false;

    constructor(private readonly deps: DirectLayerDeps) {}

    /** 用完整的新直写映射替换旧映射；从映射中消失的键触发弹回语义目标。 */
    set(next: Record<string, number>, blendResiduals = false): void {
        this.blendResiduals = blendResiduals;
        const clean: Record<string, number> = {};
        for (const [key, value] of Object.entries(next)) {
            if (!Number.isFinite(value) || !findDof(key)) continue;
            clean[key] = clamp(value, -1, 1);
        }
        for (const key of Object.keys(this.values)) {
            if (!(key in clean)) this.release(key);
        }
        this.values = clean;
    }

    /** 移除单个直写键。 */
    remove(key: string): void {
        if (!(key in this.values)) return;
        delete this.values[key];
        this.release(key);
    }

    clear(): void {
        for (const key of Object.keys(this.values)) this.release(key);
        this.values = {};
    }

    entries(): Record<string, number> {
        return { ...this.values };
    }

    /**
     * 在动态层写入 coordState 后写直写 DOF（几何值）。
     * 传入动态层的自主残差时叠加在直写中心上，避免姿态 case 把常驻摆动整段覆盖。
     */
    apply(coordState: CoordState, residuals: Record<string, number> = {}): void {
        for (const [key, norm] of Object.entries(this.values)) {
            const target = findDof(key);
            if (!target) continue;
            const [lo, hi] = target.range;
            const mid = (lo + hi) / 2;
            const half = (hi - lo) / 2;
            const overlay = clamp(norm + (this.blendResiduals ? residuals[key] ?? 0 : 0), -1, 1);
            (coordState[target.lineId] ??= {})[target.dofKey] = clamp(mid + half * overlay, lo, hi);
        }
    }

    private release(key: string): void {
        const target = findDof(key);
        if (!target) return;
        this.deps.snap(key, this.deps.targetNorm(target.lineId, target.dofKey, target.range));
    }
}

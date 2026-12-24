// #身体 · #运行时
/**
 * 身体自带资产层：管理表情候选、动作播放与缺资源降级。
 * 边界：不碰坐标与优先级；缺省资产端口视为模型没有可执行资产。
 */

import type { BodyAssetPort, BodyAssetSpec } from "../shared/types";

export class BodyAssetLayer {
    manualExpression: string | null = null;
    private readonly assets?: BodyAssetPort;
    private appliedExpression: string | null = null;
    private degradedExpr: string[] = [];
    private degradedMotion: string | null = null;
    private formMotionToken: number | null = null;
    private manualMotionToken: number | null = null;
    private manualMotionId: string | null = null;
    private motionSeq = 0;

    constructor(assets?: BodyAssetPort) {
        this.assets = assets;
    }

    get applied(): string | null {
        return this.appliedExpression;
    }

    get manualMotion(): string | null {
        return this.manualMotionId;
    }

    hasExpression(id: string): boolean {
        return !!this.assets?.hasExpression(id);
    }

    expressionCandidates(spiritAssetId: string | null, formAssetId: string | null, faceAssetId: string | null): string[] {
        const out: string[] = [];
        const add = (id: string | null) => {
            if (id && !out.includes(id)) out.push(id);
        };
        add(this.manualExpression);
        add(formAssetId);
        add(faceAssetId);
        add(spiritAssetId);
        return out;
    }

    syncExpression(candidates: string[]): void {
        const degraded: string[] = [];
        let chosen: string | null = null;
        for (const id of candidates) {
            if (this.assets?.hasExpression(id)) {
                chosen = id;
                break;
            }
            degraded.push(`expr:${id}`);
        }
        this.degradedExpr = degraded;
        if (chosen !== this.appliedExpression) {
            this.appliedExpression = chosen;
            this.assets?.showExpression(chosen);
        }
    }

    stopFormMotion(): void {
        if (this.formMotionToken === null) return;
        this.formMotionToken = null;
        this.assets?.stopMotion();
    }

    stopManualMotion(): void {
        if (this.manualMotionId === null) return;
        this.manualMotionId = null;
        this.manualMotionToken = null;
        this.assets?.stopMotion();
    }

    clearDegradedMotion(): void {
        this.degradedMotion = null;
    }

    beginFormMotion(asset: BodyAssetSpec | undefined, onComplete: () => void): void {
        if (!asset || asset.kind !== "engineMotion" || asset.play !== "once") return;
        if (!this.assets || !this.assets.hasMotion(asset.id)) {
            this.degradedMotion = `motion:${asset.id}`;
            return;
        }
        const token = ++this.motionSeq;
        this.formMotionToken = token;
        void this.assets.playMotion(asset.id).then((completed) => {
            if (this.formMotionToken !== token) return;
            this.formMotionToken = null;
            if (completed) onComplete();
        }).catch(() => {
            if (this.formMotionToken === token) this.formMotionToken = null;
        });
    }

    /** 播一次自带动作（不改变神/形）；缺资产时记降级并返回 false。 */
    playManualMotion(id: string): boolean {
        if (!this.assets || !this.assets.hasMotion(id)) {
            this.degradedMotion = `motion:${id}`;
            return false;
        }
        this.stopFormMotion();
        this.stopManualMotion();
        this.degradedMotion = null;
        const token = ++this.motionSeq;
        this.manualMotionToken = token;
        this.manualMotionId = id;
        void this.assets.playMotion(id).then(() => {
            if (this.manualMotionToken !== token) return;
            this.manualMotionToken = null;
            this.manualMotionId = null;
        }).catch(() => {
            if (this.manualMotionToken !== token) return;
            this.manualMotionToken = null;
            this.manualMotionId = null;
        });
        return true;
    }

    degradedAssets(): string[] {
        const out = [...this.degradedExpr];
        if (this.degradedMotion) out.push(this.degradedMotion);
        return out;
    }
}

// #身体 · #运行时
/**
 * 皮套自带资产端口：把 BodyRuntime 的语义请求接到舞台现有的
 * expression / motion 通道。能力检查在调用方；这里只做转发与复位。
 */

import { parseMotionId, type MotionCapability } from "../../../live2d/stage/motion";
import type { BodyAssetPort } from "../shared/types";

export interface BodyAssetAdapterDeps {
    expressions(): Array<{ id: string; utility?: boolean }>;
    motions(): MotionCapability[];
    setExpression(id: string, weight: number, ms: number): void;
    /** 皮套自带表情走 engine 层（不覆盖语义表情）；缺省回退到 setExpression。 */
    setEngineExpression?(id: string, weight: number, ms: number): void;
    playMotion(group: string, index: number): Promise<boolean>;
    stopMotion(): void;
}

export function createBodyAssetPort(deps: BodyAssetAdapterDeps): BodyAssetPort {
    let shown: string | null = null;

    const hasExpression = (id: string): boolean =>
        deps.expressions().some((item) => !item.utility && item.id === id);

    const hasMotion = (id: string): boolean => {
        const parsed = parseMotionId(id);
        if (!parsed) return false;
        return deps.motions().some((item) => item.group === parsed.group && item.index === parsed.index);
    };

    return {
        hasExpression,
        hasMotion,
        showExpression(id) {
            if (id === shown) return;
            const previous = shown;
            shown = id;
            const write = deps.setEngineExpression ?? deps.setExpression;
            if (previous) write(previous, 0, 180);
            if (id) write(id, 1, 220);
        },
        playMotion(id) {
            const parsed = parseMotionId(id);
            if (!parsed || !hasMotion(id)) return Promise.resolve(false);
            return deps.playMotion(parsed.group, parsed.index);
        },
        stopMotion() {
            deps.stopMotion();
        },
    };
}

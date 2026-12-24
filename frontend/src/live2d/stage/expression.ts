// #舞台 · #舞台
/**
 * Live2D 表情：语义 id → 标准参数 / exp3 参数，互斥、带缓动，按帧混合写入。
 *
 * 只做"表情怎么叠到参数上"。参数读写的通道由外面提供（外壳要跟探测/提线共用掩码），
 * 表情文件怎么加载、UI 怎么列由调用方决定。
 *
 * 注意：这是显式功能（表情/动作/不确定性）在当前界面里没有入口，属"可复现的死代码"，
 * 行为必须与拆分前逐行一致，不允许顺手改语义。
 */

import type { ExpressionBlend, ExpressionParam, ExpressionSpec } from "./types";

// 表情只写面部。脸红由 FaceRedLine 独占；头/身/肢体/呼吸是神基线与动态层的地盘。
const FORBIDDEN_EXPRESSION_PARAMS = new Set([
    "ParamCheek",
    "ParamAngleX",
    "ParamAngleY",
    "ParamAngleZ",
    "ParamBodyAngleX",
    "ParamBodyAngleY",
    "ParamBodyAngleZ",
    "ParamShoulderY",
    "ParamArmLA",
    "ParamArmLB",
    "ParamHandL",
    "ParamArmRA",
    "ParamArmRB",
    "ParamHandR",
    "ParamBreath",
]);

export function isExpressionParamForbidden(id: string): boolean {
    return FORBIDDEN_EXPRESSION_PARAMS.has(id);
}

export interface ExprState {
    ops: ExpressionParam[] | null;
    target: number;
    current: number;
    ms: number;
    loading: boolean;
    layer: "semantic" | "engine" | "utility";
}

export type ExpressionLayer = "semantic" | "engine";

export interface ExpressionDeps {
    specs: ExpressionSpec[];
    /** 表情文件（*.exp3.json）的 URL 前缀 */
    base: string;
    paramIndex(id: string): number;
    read(idx: number): number;
    write(idx: number, value: number): void;
    /** 声明本帧占有该参数（覆盖微动/提线） */
    mask(idx: number): void;
}

export interface Expression {
    /** 设一个表情的目标权重（表情是状态，不阻塞动作） */
    set(id: string, weight?: number, ms?: number, layer?: ExpressionLayer): void;
    /** 当前最显眼的表情 id（工具表情不算） */
    active(): string;
    list(): ExpressionSpec[];
    debug(): Array<{ id: string; target: number; current: number; ops: number; loading: boolean }>;
    /** 每帧调用：推缓动 + 混合写参数 */
    tick(): void;
}

export function createExpression(deps: ExpressionDeps): Expression {
    const state = new Map<string, ExprState>();
    let lastAt = performance.now();

    const loadOps = async (id: string, spec: ExpressionSpec): Promise<void> => {
        const st = state.get(id);
        if (!st || !spec.file || st.loading) return;
        st.loading = true;
        try {
            const res = await fetch(deps.base + spec.file);
            if (!res.ok) throw new Error("HTTP " + res.status);
            const raw = (await res.json()) as { Parameters?: Array<{ Id?: string; Value?: number; Blend?: string }> };
            const ops: ExpressionParam[] = [];
            for (const item of raw.Parameters ?? []) {
                if (!item.Id || typeof item.Value !== "number") continue;
                if (isExpressionParamForbidden(item.Id)) continue;
                const blend = item.Blend === "Multiply" || item.Blend === "Overwrite" ? item.Blend : "Add";
                ops.push({ id: item.Id, value: item.Value, blend: blend as ExpressionBlend });
            }
            st.ops = ops;
        } catch (err) {
            // 表情文件坏了不该影响模型：留空并记一笔
            st.ops = [];
            console.warn("live2d: 表情读取失败", spec.id, err);
        } finally {
            st.loading = false;
        }
    };

    return {
        set(id, weight = 1, ms = 260, layer = "semantic") {
            const spec = deps.specs.find((x) => x.id === id);
            const effectiveLayer: ExprState["layer"] = spec?.utility ? "utility" : layer;
            // 互斥：非工具表情把其它表情的目标清零；工具表情（隐藏水印）常驻
            for (const [key, other] of state) {
                if (key === id) continue;
                if (deps.specs.find((x) => x.id === key)?.utility) continue;
                if (effectiveLayer === "engine" && other.layer !== "engine") continue;
                other.target = 0;
            }
            let st = state.get(id);
            if (!st) {
                st = { ops: spec?.params ?? null, target: 0, current: 0, ms, loading: false, layer: effectiveLayer };
                state.set(id, st);
            }
            st.layer = effectiveLayer;
            st.ms = Math.max(60, ms);
            // 旧「表情强度」设置已删除：全局权重固定 1（O-06），只保留表情自身的 weight。
            st.target = spec?.utility ? 1 : spec ? Math.max(0, Math.min(1, weight * (spec.weight ?? 1))) : 0;
            if (spec?.file && st.ops === null) void loadOps(id, spec);
        },
        active() {
            let best = "";
            let top = 0.02;
            let engineBest = "";
            let engineTop = 0.02;
            for (const [id, st] of state) {
                // 工具表情（隐藏水印）常驻，不作为"当前表情"
                if (deps.specs.find((x) => x.id === id)?.utility) continue;
                if (st.target > top) {
                    top = st.target;
                    best = id;
                }
                if (st.layer === "engine" && st.target > engineTop) {
                    engineTop = st.target;
                    engineBest = id;
                }
            }
            return engineBest || best;
        },
        list() {
            return deps.specs.slice();
        },
        debug() {
            return [...state].map(([id, st]) => ({ id, target: st.target, current: st.current, ops: st.ops ? st.ops.length : -1, loading: st.loading }));
        },
        tick() {
            if (state.size === 0) return;
            const now = performance.now();
            const dt = Math.min(0.1, (now - lastAt) / 1000);
            lastAt = now;
            type Acc = { add: number; mul: number; over: number | null };
            const acc = new Map<number, Acc>();
            for (const st of state.values()) {
                if (Math.abs(st.target - st.current) < 0.002) {
                    st.current = st.target;
                } else {
                    const tau = Math.max(0.05, st.ms / 3000);
                    st.current += (st.target - st.current) * (1 - Math.exp(-dt / tau));
                }
            }
            // 皮套自带表情（engine 层）与语义表情分层：engine 活跃时暂压语义表情，
            // 但不清掉语义目标；engine 收口后语义目标自动恢复写入。
            let engineActive = false;
            for (const st of state.values()) {
                if (st.layer === "engine" && (st.target > 0.02 || st.current > 0.002)) {
                    engineActive = true;
                    break;
                }
            }
            for (const st of state.values()) {
                if (st.current === 0) continue;
                if (engineActive && st.layer === "semantic") continue;
                if (!st.ops) continue;
                for (const op of st.ops) {
                    if (isExpressionParamForbidden(op.id)) continue;
                    const idx = deps.paramIndex(op.id);
                    if (idx < 0) continue;
                    const slot = acc.get(idx) ?? { add: 0, mul: 1, over: null };
                    if (op.blend === "Multiply") {
                        slot.mul *= 1 + (op.value - 1) * st.current;
                    } else if (op.blend === "Overwrite") {
                        const prev = slot.over ?? 0;
                        slot.over = prev * (1 - st.current) + op.value * st.current;
                    } else {
                        slot.add += op.value * st.current;
                    }
                    acc.set(idx, slot);
                }
            }
            for (const [idx, slot] of acc) {
                let value = deps.read(idx);
                if (slot.over !== null) value = slot.over;
                value = (value + slot.add) * slot.mul;
                deps.write(idx, value);
                deps.mask(idx);
            }
        },
    };
}

// #身体 · #目录
/**
 * 神默认动态形（kind="dynamic"）的专属校验。
 * 这部分形只允许写姿态/视线/捕线相关低幅 DOF，并且必须常驻循环。
 */
import { knownDof } from "./dof-rules";

type Rec = Record<string, unknown>;

export const DYNAMIC_AMPLITUDE_LIMIT = 0.35;

export const DYNAMIC_DOF_KEYS = [
    "BodyLine.x",
    "BodyLine.y",
    "HeadLine.x",
    "HeadLine.y",
    "CaptureLine.x",
    "CaptureLine.y",
    "CaptureLine.depth",
    "CaptureLine.tilt",
] as const;

const DYNAMIC_KEYS = new Set<string>(DYNAMIC_DOF_KEYS);

function isRec(v: unknown): v is Rec {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNum(v: unknown): v is number {
    return typeof v === "number" && Number.isFinite(v);
}

function checkDynamicPath(path: unknown, where: string, errors: string[], stay: boolean): void {
    if (!isRec(path)) {
        errors.push(`${where} 必须是对象`);
        return;
    }
    for (const [key, curve] of Object.entries(path)) {
        if (!DYNAMIC_KEYS.has(key) || !knownDof(key)) {
            errors.push(`${where} 动态形不允许 DOF：${key}`);
            continue;
        }
        if (!Array.isArray(curve) || curve.length === 0) continue;
        for (const frame of curve) {
            if (!isRec(frame)) continue;
            if (isNum(frame.value) && Math.abs(frame.value) > DYNAMIC_AMPLITUDE_LIMIT) {
                errors.push(`${where}.${key} 动态形幅值超过 ${DYNAMIC_AMPLITUDE_LIMIT}`);
            }
        }
        if (stay) {
            const first = curve[0];
            const last = curve[curve.length - 1];
            if (isRec(first) && isRec(last) && isNum(first.value) && isNum(last.value) &&
                Math.abs(first.value - last.value) > 1e-6) {
                errors.push(`${where}.${key} 动态形 stay 首尾必须闭合`);
            }
        }
    }
}

export function checkDynamicForm(entry: Rec, where: string, errors: string[]): void {
    if (entry.kind !== "dynamic") return;
    if (entry.layer !== "base") errors.push(`${where}.layer 动态形必须为 base`);
    if (entry.mode !== "offset") errors.push(`${where}.mode 动态形必须为 offset`);
    if (entry.basis !== "transition") errors.push(`${where}.basis 动态形必须为 transition`);
    if (entry.asset !== undefined) errors.push(`${where}.asset 动态形不允许带皮套资产`);
    if (Array.isArray(entry.residualLock) && entry.residualLock.length > 0) {
        errors.push(`${where}.residualLock 动态形不允许占用锁`);
    }
    if (entry.durationMs !== undefined) errors.push(`${where}.durationMs 动态形由三段决定`);
    if (entry.curves !== undefined) errors.push(`${where}.curves 动态形不允许旧曲线`);
    if (entry.loop !== undefined) errors.push(`${where}.loop 动态形由 stay.loop 决定`);

    const enter = isRec(entry.enter) ? entry.enter : undefined;
    const stay = isRec(entry.stay) ? entry.stay : undefined;
    const exit = isRec(entry.exit) ? entry.exit : undefined;
    if (!stay) {
        errors.push(`${where}.stay 动态形必须提供停留段`);
        return;
    }
    if (stay.loop !== true) errors.push(`${where}.stay.loop 动态形必须为 true`);
    if (!isNum(stay.durationMs) || stay.durationMs <= 0) {
        errors.push(`${where}.stay.durationMs 动态形必须为正数`);
    }
    const from = enter && isRec(enter.from) ? enter.from : undefined;
    const to = exit && isRec(exit.to) ? exit.to : undefined;
    if (!from || !to) {
        errors.push(`${where} 动态形必须提供 enter.from 和 exit.to 端点`);
    } else if (from.kind !== "spirit" || to.kind !== "spirit" || from.id !== to.id) {
        errors.push(`${where} 动态形 enter.from/exit.to 必须是同一个神`);
    }

    if (!isRec(stay.path) || Object.keys(stay.path).length === 0) {
        errors.push(`${where}.stay.path 动态形必须非空`);
    }
    checkDynamicPath(stay.path, `${where}.stay.path`, errors, true);
    if (enter?.path !== undefined) checkDynamicPath(enter.path, `${where}.enter.path`, errors, false);
    if (exit?.path !== undefined) checkDynamicPath(exit.path, `${where}.exit.path`, errors, false);
    if (stay.path !== undefined && isNum(stay.durationMs)) {
        for (const [key, curve] of Object.entries(isRec(stay.path) ? stay.path : {})) {
            if (!Array.isArray(curve) || curve.length === 0) continue;
            const last = curve[curve.length - 1];
            if (isRec(last) && isNum(last.atMs) && last.atMs > stay.durationMs) {
                errors.push(`${where}.stay.path.${key} 最后关键帧超过 stay.durationMs`);
            }
        }
    }
}

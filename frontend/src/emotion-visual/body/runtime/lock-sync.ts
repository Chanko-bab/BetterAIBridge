// #身体 · #运行时
import type { CoordRuntime } from "../../tether/runtime/runtime";

/** 只向动态层下发变化的锁定权限；返回新的锁定集合。 */
export function syncDynamicsLocks(
    runtime: CoordRuntime,
    prev: Set<string>,
    next: Set<string>,
): Set<string> {
    if (next.size === 0 && prev.size === 0) return prev;
    let changed = next.size !== prev.size;
    if (!changed) {
        for (const key of next) {
            if (!prev.has(key)) {
                changed = true;
                break;
            }
        }
    }
    if (!changed) return prev;
    const authority: Record<string, number> = {};
    for (const key of prev) {
        if (!next.has(key)) authority[key] = 1;
    }
    for (const key of next) authority[key] = 0;
    runtime.setDynamicsAuthority(authority);
    return new Set(next);
}

// #身体 · #神形
import type { CasePlanEntry } from "./case-plan";

interface Track {
    from: number;
    to: number;
    start: number;
    duration: number;
    releasing: boolean;
}

export interface CaseRuntimeDeps {
    /** 读取当前实际输出（归一化），用于新受控 DOF 的起跑点。 */
    readActualNorm(key: string): number;
    /** 把全部受控 DOF 的当前值写入 CoordRuntime 的直接输出层。 */
    write(values: Record<string, number>): void;
}

function clamp(v: number): number {
    return v < -1 ? -1 : v > 1 ? 1 : v;
}

/**
 * 姿态/表情情况的线性过渡器：每个受控 DOF 独立线性，无过冲；
 * 不再受控的 DOF 线性回到 0，到时交还动态层。
 */
export class CaseRuntime {
    private clock = 0;
    private readonly tracks = new Map<string, Track>();

    constructor(private readonly deps: CaseRuntimeDeps) {}

    setPlan(plan: Record<string, CasePlanEntry>): void {
        const now = this.clock;
        const next = new Set(Object.keys(plan));
        for (const [key, tr] of this.tracks) {
            if (!next.has(key) && !tr.releasing) {
                this.tracks.set(key, {
                    from: this.valueAt(tr, now),
                    to: 0,
                    start: now,
                    duration: tr.duration,
                    releasing: true,
                });
            }
        }
        for (const [key, entry] of Object.entries(plan)) {
            const tr = this.tracks.get(key);
            if (tr && !tr.releasing && tr.to === entry.value && tr.duration === entry.durationMs) continue;
            const from = tr ? this.valueAt(tr, now) : this.deps.readActualNorm(key);
            this.tracks.set(key, {
                from,
                to: clamp(entry.value),
                start: now,
                duration: entry.durationMs,
                releasing: false,
            });
        }
    }

    advance(dtMs: number): void {
        this.clock += Number.isFinite(dtMs) ? Math.max(0, dtMs) : 0;
        for (const [key, tr] of [...this.tracks]) {
            if (tr.releasing && this.clock >= tr.start + tr.duration) {
                this.tracks.delete(key);
            }
        }
    }

    /** 写入直接覆盖值；offsets 是 idle 微动偏移，不进入过渡目标。 */
    apply(offsets: Record<string, number> = {}): void {
        const out = this.values();
        for (const [key, offset] of Object.entries(offsets)) {
            if (!(key in out) || !Number.isFinite(offset)) continue;
            out[key] = clamp(out[key] + offset);
        }
        this.deps.write(out);
    }

    values(): Record<string, number> {
        const out: Record<string, number> = {};
        const now = this.clock;
        for (const [key, tr] of this.tracks) {
            out[key] = this.valueAt(tr, now);
        }
        return out;
    }

    /** 暂停/接管时立即清掉直接覆盖；恢复后从当前实际值重新开始过渡。 */
    clear(): void {
        this.tracks.clear();
        this.deps.write({});
    }

    debug(): Record<string, unknown> {
        const tracks: Record<string, { from: number; to: number; durationMs: number; releasing: boolean }> = {};
        for (const [key, tr] of this.tracks) {
            tracks[key] = {
                from: tr.from,
                to: tr.to,
                durationMs: tr.duration,
                releasing: tr.releasing,
            };
        }
        return { clock: this.clock, values: this.values(), tracks };
    }

    private valueAt(tr: Track, now: number): number {
        if (tr.duration <= 0 || now >= tr.start + tr.duration) return tr.to;
        const t = Math.max(0, (now - tr.start) / tr.duration);
        return tr.from + (tr.to - tr.from) * t;
    }
}

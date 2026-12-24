// #身体 · #运行时
/**
 * 动作形音频门控 / 每段中段槽（0.7.0 收官）。
 *
 * 用户口径（12-24）：
 *   - 一段 = 一个 TTS segment（一个气泡）；每一段都有概率在中间做一个动作形；
 *   - 主动机 = 自发动作（模型身体工具/主动命令）；自动机 = 下意识动作（body-auto）；
 *   - 同一段最多一个动作；主动机优先占槽，自动机只在槽空着时按自己的概率补位；
 *   - 动作必须落在该段音频播放期间；段间小间隔不是整轮结束；
 *   - 整轮结束/打断/失败：待播作废、音频期间的动作收掉；
 *   - 未开朗读 / TTS 失败：主动机回退随机 1–3 秒；空闲自动动作保持原样。
 * 旧 <<act>> motion 队列不经过本门控（见 live2d.ts 的外部前景与 stop 语义）。
 */
import type {MouthCue} from "../../../live2d/mouth/mouth-timeline";
import {mouthStartMsForChar} from "../../../live2d/mouth/mouth-timeline";
import {actionFormDelayMs, isDelayedActionFormCommand} from "./action-delay";

export interface CueGateCommand {
    kind: string;
    id: string;
    priority?: number;
    source?: string;
    at?: string;
}

export interface ActionCueGateDeps {
    execute: (cmd: CueGateCommand) => void | Promise<unknown>;
    /** 整轮音频结束/打断/失败时收掉当前动作形（新形库取消 + 旧 motion stop）。 */
    cancelActive: () => void;
    isSpeechExpected: () => boolean;
    isSpeechFailed: () => boolean;
    getClock: () => {playing: boolean; cue: MouthCue | null; currentTimeMs: number};
    fallbackDelayMs?: () => number;
    tickMs?: number;
    /** 本轮已播形查询（BodyRuntime 统一事实）；无此口子时用门控本地记录。 */
    isFormPlayed?: (id: string) => boolean;
    /** 一轮开始/结束通知：BodyRuntime 清空/重置本轮已播集合。 */
    beginRound?: () => void;
    endRound?: () => void;
}

type Pending = {
    cmd: CueGateCommand;
    at: string;
    source: "active" | "auto";
    assignedSegment: number | null;
    targetMs: number | null;
    fallbackTimer: ReturnType<typeof setTimeout> | null;
    fallback: boolean;
    seq: number;
};

type SegmentChoice = {p: Pending; targetMs: number};

const isClear = (cmd: CueGateCommand): boolean => {
    const kind = String(cmd.kind || "").toLowerCase().trim();
    const id = String(cmd.id || "").toLowerCase().trim();
    return (kind === "action" || kind === "form") && (id === "none" || id === "off" || id === "cancel");
};

const countChars = (text: string): number => Array.from(text).length;

/** 段中点时间：优先用正文字符中点的字位时间；时间轴不可用退回音频 50%。 */
function midMsForCue(cue: MouthCue): number {
    const n = countChars(cue.text || "");
    if (n > 0 && Number.isFinite(cue.durationMs) && cue.durationMs > 0) {
        const at = mouthStartMsForChar(cue.text, cue.durationMs, Math.floor(n / 2));
        if (at !== null && Number.isFinite(at)) return at;
    }
    return Number.isFinite(cue.durationMs) && cue.durationMs > 0 ? cue.durationMs * 0.5 : 0;
}

/** 在当前段找 at 的最优匹配：取最靠近段中点的出现；找不到返回 null。 */
function anchorMsForCue(cue: MouthCue, at: string): number | null {
    if (!at || !cue.text) return null;
    const mid = midMsForCue(cue);
    let best: number | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    let from = 0;
    for (let guard = 0; guard < 20; guard += 1) {
        const idx = cue.text.indexOf(at, from);
        if (idx < 0) break;
        const ms = mouthStartMsForChar(cue.text, cue.durationMs, countChars(cue.text.slice(0, idx)));
        if (ms !== null && Number.isFinite(ms)) {
            const dist = Math.abs(ms - mid);
            if (dist < bestDist) {
                best = ms;
                bestDist = dist;
            }
        }
        from = idx + Math.max(1, at.length);
    }
    return best;
}

export class ActionCueGate {
    private readonly deps: ActionCueGateDeps;
    private readonly fallbackDelay: () => number;
    private readonly timer: ReturnType<typeof setInterval>;
    private readonly tickMs: number;
    private pending: Pending[] = [];
    /** 本轮每段已占用的动作与已播标记（段间保持；整轮结束清空）。 */
    private choices = new Map<number, SegmentChoice>();
    private occupied = new Set<number>();
    /** 门控自己发过的形（独立测试/无运行时查询时的事实来源）。 */
    private playedIds = new Set<string>();
    private roundActive = false;
    private prevExpected: boolean;
    private lastPlaying = false;
    private seq = 0;
    private stopped = false;

    constructor(deps: ActionCueGateDeps) {
        this.deps = deps;
        this.fallbackDelay = deps.fallbackDelayMs ?? (() => actionFormDelayMs());
        this.tickMs = deps.tickMs ?? 40;
        this.prevExpected = deps.isSpeechExpected();
        if (this.prevExpected) this.startRound();
        this.timer = setInterval(() => this.tick(), this.tickMs);
    }

    stop(): void {
        this.stopped = true;
        clearInterval(this.timer);
        this.clearAllPending();
        this.endRound();
    }

    /** 旧路径/非动作指令清空时，也撤掉待播动作形。 */
    cancelPending(): void {
        this.clearAllPending();
    }

    submit(cmd: CueGateCommand): void {
        if (this.stopped) return;
        if (isClear(cmd)) {
            this.clearAllPending();
            void this.deps.execute(cmd);
            return;
        }
        if (!isDelayedActionFormCommand(cmd)) {
            void this.deps.execute(cmd);
            return;
        }
        if (this.isPlayed(this.idOf(cmd))) return;
        const at = typeof cmd.at === "string" ? cmd.at.trim() : "";
        const source: "active" | "auto" = cmd.source === "body-auto" ? "auto" : "active";
        const p: Pending = {
            cmd, at, source,
            assignedSegment: null,
            targetMs: null,
            fallbackTimer: null,
            fallback: false,
            seq: ++this.seq,
        };
        this.pending.push(p);
        const clock = this.deps.getClock();
        const expected = this.deps.isSpeechExpected() && !this.deps.isSpeechFailed();
        if (clock.playing) {
            this.tick();
            return;
        }
        if (expected) return; // 等音频起播；绝不早于音频
        const failed = this.deps.isSpeechFailed();
        if (source === "auto" && !failed) {
            // 空闲自动动作：保持原样，即时执行（它是下意识动作，不属于某段朗读）。
            this.fire(p, false);
            return;
        }
        this.scheduleFallback(p);
    }

    private idOf(cmd: CueGateCommand): string {
        return String(cmd.id || "").trim();
    }

    private startRound(): void {
        this.roundActive = true;
        this.playedIds.clear();
        this.deps.beginRound?.();
    }

    private endRound(): void {
        this.roundActive = false;
        this.playedIds.clear();
        this.deps.endRound?.();
    }

    /** 本轮是否已播过该形：门控本地记录 + BodyRuntime 统一记录（跨过门控来源）。 */
    private isPlayed(id: string): boolean {
        if (!this.roundActive || !id) return false;
        if (this.playedIds.has(id)) return true;
        try {
            return !!this.deps.isFormPlayed?.(id);
        } catch {
            return false;
        }
    }

    /** 同形首个已播出后，同 ID 的其余待播/已选目标全部作废。 */
    private dropPendingId(id: string, keep?: Pending): void {
        if (!id) return;
        for (const p of [...this.pending]) {
            if (p !== keep && this.idOf(p.cmd) === id) this.removePending(p);
        }
        for (const [seg, choice] of [...this.choices]) {
            if (choice.p !== keep && this.idOf(choice.p.cmd) === id) this.choices.delete(seg);
        }
    }

    private tick(): void {
        if (this.stopped) return;
        const clock = this.deps.getClock();
        const playing = clock.playing;
        const expected = this.deps.isSpeechExpected() && !this.deps.isSpeechFailed();
        const failed = this.deps.isSpeechFailed();

        // 新一轮开始：清空上一轮（或空闲期）记录，开启整轮同形去重。
        if (!this.prevExpected && expected) {
            this.startRound();
        }
        // 整轮结束 / 用户打断 / TTS 失败：此前 expected=true，现在 false。
        if (this.prevExpected && !expected) {
            this.cancelActiveAndReset(failed);
            this.endRound();
        }
        // 没有预期朗读但音频意外停了（兜底）：同样不留动作形。
        if (!expected && this.lastPlaying && !playing) {
            this.deps.cancelActive();
        }
        this.prevExpected = expected;
        this.lastPlaying = playing;

        if (playing && clock.cue) {
            this.processPlaying(clock.cue, clock.currentTimeMs);
        }
        if (failed && !playing) {
            // TTS 失败：仍在等音频、还没播过的动作改走随机回退。
            for (const p of this.pending) {
                if (p.assignedSegment === null && !p.fallback) this.scheduleFallback(p);
            }
        }
    }

    private processPlaying(cue: MouthCue, nowMs: number): void {
        const seg = Number.isFinite(cue.segmentIndex) ? Number(cue.segmentIndex) : 0;
        const count = Number.isFinite(cue.segmentCount) && (cue.segmentCount ?? 0) > 0 ? Number(cue.segmentCount) : 1;
        const midMs = midMsForCue(cue);
        // 其它来源（空闲自动/意识机等）已在本轮播过的同形：从待播与已选中一起撤掉。
        for (const p of [...this.pending]) {
            if (this.isPlayed(this.idOf(p.cmd))) this.removePending(p);
        }
        for (const [segNo, ch] of [...this.choices]) {
            if (this.isPlayed(this.idOf(ch.p.cmd))) this.choices.delete(segNo);
        }

        // 给未分配的动作找归属段：at 命中本段才分配；无 at 的主动机放中段，auto 放当前段。
        for (const p of this.pending) {
            if (p.assignedSegment !== null || p.fallback) continue;
            if (p.at) {
                const anchor = anchorMsForCue(cue, p.at);
                if (anchor !== null) {
                    p.assignedSegment = seg;
                    p.targetMs = anchor;
                }
                continue;
            }
            if (p.source === "auto") {
                p.assignedSegment = seg;
                p.targetMs = midMs;
                continue;
            }
            const midSeg = Math.floor((count - 1) / 2);
            // 主动机没给 at：落在整轮中段那一段；若已经播过中段，落当前段。
            if (seg >= midSeg) {
                p.assignedSegment = seg;
                p.targetMs = midMs;
            }
        }

        // 当前段选一个动作：主动机优先；同一类里选最靠近中点的；每段最多一个。
        let chosen = this.choices.get(seg);
        if (!this.occupied.has(seg)) {
            const candidates = this.pending.filter((p) =>
                p.assignedSegment === seg && p.targetMs !== null && !p.fallback && !this.isPlayed(this.idOf(p.cmd)),
            );
            const active = candidates.filter((p) => p.source === "active");
            // 还没到点时，主动机可以顶掉同段已选中的自动机（自动机只补空槽）。
            if (!chosen || (chosen.p.source === "auto" && active.length > 0)) {
                const pool = active.length > 0 ? active : candidates;
                if (pool.length > 0) {
                pool.sort((a, b) => {
                    if (a.source !== b.source) return a.source === "active" ? -1 : 1;
                    return Math.abs((a.targetMs ?? 0) - midMs) - Math.abs((b.targetMs ?? 0) - midMs) || a.seq - b.seq;
                });
                const winner = pool[0];
                    const previous = chosen?.p;
                    if (previous && previous !== winner) this.removePending(previous);
                chosen = {p: winner, targetMs: winner.targetMs ?? midMs};
                this.choices.set(seg, chosen);
                // 同段其余候选（含 auto）让位：它们这轮不再播。
                for (const other of candidates) {
                    if (other !== winner) this.removePending(other);
                }
                }
            }
        }
        if (!chosen || this.occupied.has(seg)) return;
        if (nowMs >= chosen.targetMs) {
            this.choices.delete(seg);
            this.fire(chosen.p, true);
        }
    }

    private cancelActiveAndReset(failed: boolean): void {
        this.deps.cancelActive();
        this.choices.clear();
        this.occupied.clear();
        const leftover = this.pending.slice();
        this.pending = [];
        this.choices.clear();
        for (const p of leftover) {
            if (p.fallbackTimer) clearTimeout(p.fallbackTimer);
            p.fallbackTimer = null;
            if (failed && p.assignedSegment === null) {
                // TTS 失败：还没锁定到某一音频段、也没播过的动作走随机回退。
                this.pending.push(p);
                this.scheduleFallback(p);
            }
        }
    }

    private scheduleFallback(p: Pending): void {
        if (p.fallbackTimer) return;
        p.fallback = true;
        p.fallbackTimer = setTimeout(() => {
            p.fallbackTimer = null;
            p.fallback = false;
            if (!this.pending.includes(p)) return;
            this.fire(p, false);
        }, this.fallbackDelay());
    }

    private fire(p: Pending, fromAudio: boolean): void {
        const id = this.idOf(p.cmd);
        this.removePending(p);
        if (this.isPlayed(id)) return;
        void this.deps.execute(p.cmd);
        // 无运行时查询时（单测）按已执行处理；生产由 BodyRuntime 在实际开始后标记。
        const started = !this.deps.isFormPlayed || this.isPlayed(id);
        if (!started) return;
        if (this.roundActive && id) this.playedIds.add(id);
        if (fromAudio && p.assignedSegment !== null) this.occupied.add(p.assignedSegment);
        this.dropPendingId(id, p);
    }

    private removePending(p: Pending): void {
        if (p.fallbackTimer) clearTimeout(p.fallbackTimer);
        p.fallbackTimer = null;
        const i = this.pending.indexOf(p);
        if (i >= 0) this.pending.splice(i, 1);
    }

    private clearAllPending(): void {
        for (const p of this.pending) {
            if (p.fallbackTimer) clearTimeout(p.fallbackTimer);
            p.fallbackTimer = null;
        }
        this.pending = [];
        this.choices.clear();
        this.occupied.clear();
    }
}

export const _cueGateTest = {isClear, midMsForCue, anchorMsForCue};

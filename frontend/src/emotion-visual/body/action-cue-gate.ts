/**
 * 动作形音频门控 / 字位触发（0.7.0 收官）。
 *
 * 规则：有朗读时动作形只能发生在 TTS 音频播放期间，并尽量按“说到哪个字/词”触发：
 *   - 命令早到：挂起，绝不早于音频起播；
 *   - 音频中：到锚点时间才执行；不进音频窗口的命令作废（不补播到无声期）；
 *   - 音频结束/打断：待播作废，并取消音频期间触发的动作形（不留到无声期）；
 *   - 未开朗读 / TTS 失效：才回退随机 1–3 秒（auto 空闲动作不延迟，保持原样）。
 * 旧 <<act>> motion 队列不经过这里；它的新 stop 语义与外部前景见 live2d.ts。
 */
import type {MouthCue} from "../../live2d/mouth-timeline";
import {mouthStartMsForChar} from "../../live2d/mouth-timeline";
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
    /** 音频结束/打断时收掉当前动作形（新形库取消 + 旧 motion stop）。 */
    cancelActive: () => void;
    isSpeechExpected: () => boolean;
    isSpeechFailed: () => boolean;
    getClock: () => {playing: boolean; cue: MouthCue | null; currentTimeMs: number};
    fallbackDelayMs?: () => number;
    tickMs?: number;
}

type Pending = {
    cmd: CueGateCommand;
    at: string;
    receivedAt: number;
    audioStarted: boolean;
    targetMs: number | null;
    fallbackTimer: ReturnType<typeof setTimeout> | null;
    fallback: boolean;
};

const isClear = (cmd: CueGateCommand): boolean => {
    const kind = String(cmd.kind || "").toLowerCase().trim();
    const id = String(cmd.id || "").toLowerCase().trim();
    return (kind === "action" || kind === "form") && (id === "none" || id === "off" || id === "cancel");
};

export class ActionCueGate {
    private readonly deps: ActionCueGateDeps;
    private readonly fallbackDelay: () => number;
    private readonly timer: ReturnType<typeof setInterval>;
    private readonly tickMs: number;
    private pending: Pending | null = null;
    private lastPlaying = false;
    private stopped = false;

    constructor(deps: ActionCueGateDeps) {
        this.deps = deps;
        this.fallbackDelay = deps.fallbackDelayMs ?? (() => actionFormDelayMs());
        this.tickMs = deps.tickMs ?? 40;
        this.lastPlaying = deps.getClock().playing;
        this.timer = setInterval(() => this.tick(), this.tickMs);
    }

    stop(): void {
        this.stopped = true;
        clearInterval(this.timer);
        this.clearPending();
    }

    /** 旧路径/非动作指令清空时，也撤掉待播动作形。 */
    cancelPending(): void {
        this.clearPending();
    }

    submit(cmd: CueGateCommand): void {
        if (this.stopped) return;
        if (isClear(cmd)) {
            this.clearPending();
            void this.deps.execute(cmd);
            return;
        }
        if (!isDelayedActionFormCommand(cmd)) {
            void this.deps.execute(cmd);
            return;
        }
        const at = typeof cmd.at === "string" ? cmd.at.trim() : "";
        this.clearPending();
        const pending: Pending = {
            cmd,
            at,
            receivedAt: Date.now(),
            audioStarted: false,
            targetMs: null,
            fallbackTimer: null,
            fallback: false,
        };
        this.pending = pending;
        const clock = this.deps.getClock();
        const expected = this.deps.isSpeechExpected() && !this.deps.isSpeechFailed();
        if (clock.playing) {
            pending.audioStarted = true;
            this.tick();
            return;
        }
        if (expected) return; // 等音频起播；绝不提前执行
        if (cmd.source === "body-auto" || this.deps.isSpeechFailed()) {
            // 空闲自动动作保持原样；朗读失败时按用户口径回退随机秒数（auto 仍即时/按原逻辑）。
            if (cmd.source === "body-auto" && !this.deps.isSpeechFailed()) this.fire(pending);
            else this.scheduleFallback(pending);
            return;
        }
        this.scheduleFallback(pending);
    }

    private tick(): void {
        if (this.stopped) return;
        const clock = this.deps.getClock();
        const playing = clock.playing;
        // 音频结束或被打断：任何仍在播放的动作形都不留在无声期。
        if (this.lastPlaying && !playing) {
            this.deps.cancelActive();
        }
        this.lastPlaying = playing;
        const p = this.pending;
        if (!p) return;
        if (p.fallback) {
            // 回退计时器自行到点；若音频意外起播，则切回音频门控。
            if (!playing) return;
            if (p.fallbackTimer) clearTimeout(p.fallbackTimer);
            p.fallbackTimer = null;
            p.fallback = false;
        }
        if (playing) {
            p.audioStarted = true;
            if (p.fallbackTimer) {
                clearTimeout(p.fallbackTimer);
                p.fallbackTimer = null;
            }
            this.resolveTarget(p, clock.cue);
            if (p.targetMs !== null && clock.currentTimeMs >= p.targetMs) {
                this.fire(p);
            }
            return;
        }
        // 音频没在播：等待期内 TTS 失败 → 遵守“未开朗读/失效才随机 1–3 秒”。
        if (!p.audioStarted && this.deps.isSpeechFailed() && this.deps.isSpeechExpected() === false) {
            this.scheduleFallback(p);
            return;
        }
        // 已经起播过又停了（结束/打断）：待播作废，不补到无声期。
        if (p.audioStarted) {
            this.clearPending();
            return;
        }
        // 预期有朗读但还没起播：继续等。若预期已取消（整轮被丢弃），作废。
        if (!this.deps.isSpeechExpected()) {
            this.clearPending();
        }
    }

    private resolveTarget(p: Pending, cue: MouthCue | null): void {
        if (!p.at) {
            p.targetMs = 0;
            return;
        }
        if (!cue || !cue.text) {
            p.targetMs = null;
            return;
        }
        const idx = cue.text.indexOf(p.at);
        if (idx < 0) {
            p.targetMs = null; // 当前段没有锚点：等下一段 cue
            return;
        }
        const charIndex = Array.from(cue.text.slice(0, idx)).length;
        const atMs = mouthStartMsForChar(cue.text, cue.durationMs, charIndex);
        // 时长非法/时间轴失败时仍不早于音频：退到当前音频起点（已经 playing）。
        p.targetMs = atMs ?? 0;
    }

    private scheduleFallback(p: Pending): void {
        if (this.pending !== p || p.fallbackTimer) return;
        p.fallback = true;
        p.fallbackTimer = setTimeout(() => {
            p.fallbackTimer = null;
            p.fallback = false;
            if (this.pending !== p) return;
            this.fire(p);
        }, this.fallbackDelay());
    }

    private fire(p: Pending): void {
        if (this.pending !== p) return;
        this.clearPending();
        void this.deps.execute(p.cmd);
    }

    private clearPending(): void {
        if (this.pending) {
            if (this.pending.fallbackTimer) clearTimeout(this.pending.fallbackTimer);
            this.pending = null;
        }
    }
}

export const _cueGateTest = {isClear};

/**
 * #意识机 · #说话门控
 * 只负责说话段条件与到点请求；不执行神/形。
 */
import type {MouthCue} from "../../../live2d/mouth/mouth-timeline";

export interface ConsciousSpeechClock {
    playing: boolean;
    cue: MouthCue | null;
    currentTimeMs: number;
}

export interface ConsciousSpeechGateDeps {
    getClock: () => ConsciousSpeechClock;
    /** 当前是否有前景动作形（自发/主动/自然/意识等）。 */
    isForeground: () => boolean;
    /** 到点才调用；windowMs 是距离“剩余 3 秒”还有多久。返回是否派发了指令及是否选了形。 */
    request: (windowMs: number) => Promise<{triggered: boolean; hasForm: boolean}>;
    tickMs?: number;
}

/**
 * 说话段门控：
 * - 有自发形时等它结束；没有就等到第 1 秒；
 * - 该段已过第 1 秒且剩余 >3 秒才请求一次；
 * - 抽不中/分支不做/超时：本段不再试，下一段继续；
 * - 选中神（仅神、无有形的形）：本段不再试；
 * - 选中形：等形播完后，若本段仍满足条件可再按同一规则试；
 * - 不采用 0–2 秒固定接续计时。
 */
export class ConsciousSpeechGate {
    private readonly deps: ConsciousSpeechGateDeps;
    private readonly tickMs: number;
    private timer: number | null = null;
    private lastKey = "";
    private attempted = false;
    private requestInFlight = false;
    private waitingForForm = false;
    private sawForm = false;
    private waitStartedAt = 0;
    private stopped = false;

    constructor(deps: ConsciousSpeechGateDeps) {
        this.deps = deps;
        this.tickMs = deps.tickMs ?? 50;
    }

    start(): void {
        if (this.stopped && this.timer !== null) return;
        this.stopped = false;
        if (this.timer !== null) return;
        this.timer = window.setInterval(() => void this.tick(), this.tickMs);
    }

    stop(): void {
        this.stopped = true;
        if (this.timer !== null) {
            window.clearInterval(this.timer);
            this.timer = null;
        }
        this.resetSegment();
    }

    private resetSegment(): void {
        this.lastKey = "";
        this.attempted = false;
        this.requestInFlight = false;
        this.waitingForForm = false;
        this.sawForm = false;
        this.waitStartedAt = 0;
    }

    private async tick(): Promise<void> {
        if (this.stopped || this.requestInFlight) return;
        const clock = this.deps.getClock();
        const cue = clock.playing ? clock.cue : null;
        if (!cue) {
            // End of audio / interruption: nothing stays pending in this gate.
            this.resetSegment();
            return;
        }
        const key = `${cue.id}:${cue.segmentIndex ?? 0}:${cue.segmentCount ?? 1}`;
        if (key !== this.lastKey) {
            this.resetSegment();
            this.lastKey = key;
        }
        const foreground = this.deps.isForeground();
        if (this.waitingForForm) {
            if (foreground) {
                this.sawForm = true;
                return;
            }
            if (this.sawForm) {
                // 形播完：同一段仍按原规则（过第1秒且剩余>3秒）可再试。
                this.waitingForForm = false;
                this.sawForm = false;
                this.attempted = false;
                return;
            }
            // 指令还在排队或被执行层拒绝；不要无限占住本段。
            if (Date.now() - this.waitStartedAt > 8000) {
                this.waitingForForm = false;
                return;
            }
            return;
        }
        if (this.attempted || foreground) return;
        const duration = Number(cue.durationMs || 0);
        const elapsed = Number(clock.currentTimeMs || 0);
        const remaining = duration - elapsed;
        if (elapsed < 1000 || remaining <= 3000) return;
        this.attempted = true;
        this.requestInFlight = true;
        try {
            const windowMs = Math.max(1, Math.floor(remaining - 3000));
            const result = await this.deps.request(windowMs);
            // 音频段/播放状态在等待期间变了：丢弃迟到结果对门控的影响。
            if (this.stopped || this.lastKey !== key) return;
            if (result?.triggered && result.hasForm) {
                this.waitingForForm = true;
                this.sawForm = false;
                this.waitStartedAt = Date.now();
            }
        } catch (err) {
            console.debug("[live2d][conscious-gate]", err);
        } finally {
            this.requestInFlight = false;
        }
    }
}

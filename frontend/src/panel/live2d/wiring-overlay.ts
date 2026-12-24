// #控制面板 · #立绘
/**
 * 立绘页「接线中」遮罩状态机（不碰 DOM，隐藏/恢复由调用方注入的 onChange 负责）。
 *
 * 口径（总账 §六 / 2026-12-22 用户确认）：
 * - 点击「手动接线 / 自动接线」进入接线中：隐藏立绘，居中显示「接入中...」；
 * - 接线结束（成功 / 失败 / 取消）：字幕与隐藏状态再保留约 1 秒，然后撤字幕、恢复立绘；
 * - 「查看标定」不算接线（不调用 begin）；
 * - 离开页面 / 重新渲染：dispose() 立即清掉定时器与遮挡，不能把立绘永远藏着。
 */

/** 接线结束后遮罩保留时长（毫秒）。 */
export const WIRING_HOLD_MS = 1000;
/** 接线中居中的字幕文案。 */
export const WIRING_TEXT = "接入中...";

export type WiringOverlayPhase = "idle" | "wiring" | "lingering";

export type WiringOverlayOptions = {
    /** 结束后的保留时长，默认 WIRING_HOLD_MS；便于测试注入。 */
    holdMs?: number;
    /** 遮罩显隐变化（true = 隐藏立绘并显示字幕；false = 撤字幕并恢复立绘）。 */
    onChange?: (active: boolean) => void;
    /** 定时器注入；默认全局 setTimeout / clearTimeout。 */
    schedule?: (fn: () => void, ms: number) => unknown;
    cancel?: (token: unknown) => void;
};

export type WiringOverlayHandle = {
    /** 进入接线中；在 1 秒保留期内再次进入会取消恢复并继续遮挡。 */
    begin(): void;
    /** 接线结束（成功 / 失败 / 取消）；只有处于接线中才生效，之后约 1 秒恢复。 */
    end(): void;
    /** 离开页面 / 重绘：立即清理定时器并恢复（幂等）。 */
    dispose(): void;
    readonly phase: WiringOverlayPhase;
    readonly active: boolean;
};

export function createWiringOverlay(options: WiringOverlayOptions = {}): WiringOverlayHandle {
    const hold = options.holdMs;
    const holdMs = typeof hold === "number" && Number.isFinite(hold) ? Math.max(0, hold) : WIRING_HOLD_MS;
    const schedule = options.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    const cancel = options.cancel ?? ((token: unknown) => clearTimeout(token as ReturnType<typeof setTimeout>));
    let phase: WiringOverlayPhase = "idle";
    let timer: unknown = null;

    const clearTimer = () => {
        if (timer === null) return;
        cancel(timer);
        timer = null;
    };
    const setPhase = (next: WiringOverlayPhase) => {
        const wasActive = phase !== "idle";
        phase = next;
        const isActive = phase !== "idle";
        if (wasActive !== isActive) options.onChange?.(isActive);
    };

    return {
        get phase() {
            return phase;
        },
        get active() {
            return phase !== "idle";
        },
        begin() {
            clearTimer();
            setPhase("wiring");
        },
        end() {
            if (phase !== "wiring") return;
            setPhase("lingering");
            timer = schedule(() => {
                timer = null;
                if (phase === "lingering") setPhase("idle");
            }, holdMs);
        },
        dispose() {
            clearTimer();
            setPhase("idle");
        },
    };
}

// #控制面板 · #立绘
/**
 * 立绘页「机体」切换（自动机 / 主动机）的纯逻辑。
 *
 * 后端（AppService.BodyMode / SetBodyMode）是模式的唯一事实来源：
 * - 进入/重绘/重开立绘页都先 load() 读回；读不到只保留当前显示（首次为默认 auto）并报错；
 * - 点击后必须等 SetBodyMode 成功，再读 BodyMode 刷新；写失败保持旧状态并显示错误，不假装成功；
 * - 这里不依赖 Wails/DOM：读/写由调用方注入，方便单测；真实绑定在 mount/body-mode.ts。
 */
import {errText, esc} from "../shell/core";

/** Wails/浏览器可能把错误包成 Error("RuntimeError: …")；两层面皮都剥掉，界面只留人话。 */
const cleanError = (err: unknown): string => errText(err).replace(/^RuntimeError:\s*/i, "").trim();

export const BODY_MODES = ["auto", "active"] as const;
export type BodyMode = (typeof BODY_MODES)[number];

export type BodyModeOption = {id: BodyMode; label: string; title: string};

export const BODY_MODE_OPTIONS: readonly BodyModeOption[] = [
    {id: "auto", label: "自动机", title: "自动机：动作模型独立判断，自己选动作"},
    {id: "active", label: "主动机", title: "主动机：由主模型在 [身体] 窗口行动"},
];

/** 一句中性说明（条件提示/自述禁令由后端 prompt 负责，这里不写）。 */
export const BODY_MODE_HINT = "自动机：动作模型独立选动作；主动机：主模型在 [身体] 窗口行动。";

export function isBodyMode(value: unknown): value is BodyMode {
    return value === "auto" || value === "active";
}

/** 后端返回 "auto" / "active"；大小写/空格容错，其他值退回 fallback（默认 auto）。 */
export function normalizeBodyMode(value: unknown, fallback: BodyMode = "auto"): BodyMode {
    if (typeof value !== "string") return fallback;
    const v = value.trim().toLowerCase();
    return v === "auto" || v === "active" ? v : fallback;
}

export function bodyModeLabel(value: unknown): string {
    const mode = normalizeBodyMode(value, "auto");
    return BODY_MODE_OPTIONS.find((o) => o.id === mode)?.label ?? "自动机";
}

export type BodyModeSnapshot = {mode: BodyMode; pending: boolean; error: string};

/**
 * 两按钮 + 当前状态 + 小说明 + 错误行的静态 HTML（首次挂载用；切状态时由 mount 局部更新，
 * 避免整块重绘丢焦点/事件）。所有文案都过 esc。
 */
export function bodyModeMarkup(snapshot: Partial<BodyModeSnapshot> = {}): string {
    const mode = normalizeBodyMode(snapshot.mode, "auto");
    const pending = snapshot.pending === true;
    const error = typeof snapshot.error === "string" ? snapshot.error : "";
    const buttons = BODY_MODE_OPTIONS.map((opt) => {
        const on = opt.id === mode;
        return `<button type="button" class="l2d-profile-btn l2d-body-mode-btn${on ? " is-active" : ""}" data-l2d-body-mode="${opt.id}" aria-pressed="${on ? "true" : "false"}" title="${esc(opt.title)}"${pending ? " disabled" : ""}>${esc(opt.label)}</button>`;
    }).join("");
    return `
        <div class="l2d-motion-head l2d-body-mode-head">
            <span>机体</span>
            <span class="l2d-body-mode-current" data-l2d-body-mode-current aria-live="polite">当前：${esc(bodyModeLabel(mode))}</span>
        </div>
        <div class="l2d-body-mode-row" role="group" aria-label="机体：自动机 / 主动机"${pending ? ' aria-busy="true"' : ""}>${buttons}</div>
        <p class="l2d-tip l2d-body-mode-note">${esc(BODY_MODE_HINT)}</p>
        <p class="l2d-tip l2d-body-mode-error" data-l2d-body-mode-error role="alert"${error ? "" : " hidden"}>${esc(error)}</p>`;
}

export type BodyModeDeps = {
    read: () => Promise<unknown>;
    write: (mode: BodyMode) => Promise<unknown>;
    /** 读/写失败时回调（用于 toast）；状态本身也已由 snapshot.error 暴露。 */
    onError?: (message: string, err: unknown) => void;
};

export type BodyModeController = {
    snapshot(): BodyModeSnapshot;
    subscribe(listener: (snapshot: BodyModeSnapshot) => void): () => void;
    /** 读后端当前模式（进入页面/重绘时）；不会把读失败伪装成某个模式。 */
    load(): Promise<void>;
    /** 切到 next：成功后读回确认；失败保持旧模式并写 error。返回是否成功。 */
    select(next: unknown): Promise<boolean>;
};

export function createBodyModeController(deps: BodyModeDeps): BodyModeController {
    let mode: BodyMode = "auto";
    let pending = false;
    let error = "";
    let revision = 0;
    const listeners = new Set<(snapshot: BodyModeSnapshot) => void>();
    const snapshot = (): BodyModeSnapshot => ({mode, pending, error});
    const emit = () => {
        const snap = snapshot();
        for (const listener of [...listeners]) listener(snap);
    };

    return {
        snapshot,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        async load() {
            const ticket = ++revision;
            try {
                const raw = await deps.read();
                if (ticket !== revision) return; // 已被更新的读取/切换覆盖，别用旧结果回滚新状态
                pending = false;
                mode = normalizeBodyMode(raw, mode);
                error = "";
                emit();
            } catch (err) {
                if (ticket !== revision) return;
                pending = false;
                error = `读取机体失败：${cleanError(err)}`;
                emit();
                deps.onError?.(error, err);
            }
        },
        async select(next) {
            const wanted = typeof next === "string" ? next.trim().toLowerCase() : "";
            if (!isBodyMode(wanted)) return false;
            if (pending) return false;
            if (wanted === mode) {
                if (error) {
                    error = "";
                    emit();
                }
                return true;
            }
            const target: BodyMode = wanted;
            const previous = mode;
            const ticket = ++revision;
            pending = true;
            error = "";
            emit();
            try {
                await deps.write(target);
                // SetBodyMode 已成功：再读 BodyMode 刷新显示；读回失败时按刚确认成功的模式显示。
                let confirmed: BodyMode = target;
                try {
                    confirmed = normalizeBodyMode(await deps.read(), target);
                } catch {
                    confirmed = target;
                }
                if (ticket !== revision) return true;
                mode = confirmed;
                pending = false;
                emit();
                return true;
            } catch (err) {
                if (ticket !== revision) return false;
                pending = false;
                mode = previous; // 写失败：绝不假装切换成功
                error = `切换机体失败：${cleanError(err)}`;
                emit();
                deps.onError?.(error, err);
                return false;
            }
        },
    };
}

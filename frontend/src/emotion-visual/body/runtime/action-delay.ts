// #身体 · #运行时
/**
 * 动作形延迟：模型/自动机发出「动作形」指令后，不立刻抢在说话形前面播放，
 * 而是随机等 1–3 秒，让说话形（身体表演 + 嘴型）先起势，再让动作形与说话叠加/衔接。
 *
 * 只延迟 `kind=action` 的形；说话、换神、表情、动态形、清空/取消等仍立即执行。
 * 随机源可注入，测试用范围 1..3000ms。
 */
export const ACTION_FORM_DELAY_MIN_MS = 1000;
export const ACTION_FORM_DELAY_MAX_MS = 3000;

export function actionFormDelayMs(rng: () => number = Math.random): number {
    let r = rng();
    if (!Number.isFinite(r)) r = 0;
    r = Math.min(0.999999, Math.max(0, r));
    return ACTION_FORM_DELAY_MIN_MS + Math.floor(r * (ACTION_FORM_DELAY_MAX_MS - ACTION_FORM_DELAY_MIN_MS + 1));
}

/** 是否是会触发前景动作形的 `kind=action` 指令（取消类立即处理，不延迟）。 */
export function isDelayedActionFormCommand(cmd: {kind?: string; id?: string} | null | undefined): boolean {
    const kind = String(cmd?.kind || "").toLowerCase().trim();
    const id = String(cmd?.id || "").trim();
    if (kind !== "action") return false;
    return id !== "none" && id !== "off" && id !== "cancel";
}

// #控制面板 · #聊天
// 在线 / 忙碌按钮：用户手动切换状态（source=panel）。状态自设（设置→状态）
// 为权威：强制在线/离线时这里禁用，切换不会覆盖用户选定的强制状态；只有
// 成功的手动切换才可能由 Go 侧写入信息统筹的客观事实句。
import {AppService} from "../../../bindings/betteraibridge";
import {toast} from "../shell/core";

export type PresenceBadgeView = {
    ok: boolean;
    state?: string;
    label?: string;
    mode?: string;
    mode_label?: string;
    forced?: boolean;
};

// 强制模式下聊天页的水平按钮不能改状态；与 Go 的拒绝规则保持一致。
export const presenceButtonPolicy = (view?: Pick<PresenceBadgeView, "mode"> | null): {disabled: boolean; title: string} => {
    if (view?.mode === "force_online") {
        return {disabled: true, title: "当前为强制在线，请到「设置 → 状态」修改"};
    }
    if (view?.mode === "force_offline") {
        return {disabled: true, title: "当前为强制离线，请到「设置 → 状态」修改"};
    }
    return {disabled: false, title: ""};
};

export const bindPresence = (buttons: HTMLButtonElement[]): void => {
    // 强制模式时在按钮后显示一个简短提示（只用现有 muted 样式，不改 style.css）。
    let hint: HTMLElement | null = null;
    const last = buttons[buttons.length - 1];
    if (last) {
        hint = last.parentElement?.querySelector<HTMLElement>("[data-presence-hint]") ?? null;
        if (!hint) {
            hint = document.createElement("span");
            hint.dataset.presenceHint = "1";
            hint.className = "muted";
            hint.hidden = true;
            last.insertAdjacentElement("afterend", hint);
        }
    }

    const paint = (view: PresenceBadgeView): void => {
        const state = view.state || "online";
        const policy = presenceButtonPolicy(view);
        buttons.forEach((b) => {
            b.classList.toggle("active", b.dataset.presence === state);
            b.disabled = policy.disabled;
            b.title = policy.title;
            b.setAttribute("aria-disabled", policy.disabled ? "true" : "false");
        });
        if (hint) {
            const forcedLabel = view.mode === "force_offline" ? "强制离线" : view.mode === "force_online" ? "强制在线" : "";
            hint.textContent = forcedLabel ? `当前：${forcedLabel}` : "";
            hint.hidden = !forcedLabel;
        }
    };

    void (async () => {
        try {
            const p = await AppService.Presence() as unknown as PresenceBadgeView;
            if (p && p.ok) paint(p);
        } catch { /* 内核还没起来时保持默认 */ }
    })();

    buttons.forEach((b) => b.addEventListener("click", async () => {
        if (b.disabled) return;
        const state = b.dataset.presence || "online";
        try {
            await AppService.SetPresence(state);
            let view: PresenceBadgeView = {ok: true, state};
            try {
                const p = await AppService.Presence() as unknown as PresenceBadgeView;
                if (p && p.ok) view = p;
            } catch { /* 保存成功但回读失败：至少回显刚点的状态 */ }
            paint(view);
            toast(view.state === "busy" ? "已切换为忙碌" : view.state === "away" ? "已切换为离线" : "已切换为在线");
        } catch (err) { toast(String(err)); }
    }));
};

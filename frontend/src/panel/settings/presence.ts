// #控制面板 · #设置
// 设置 · 状态：每个智能体自己的状态自设（跟随自动 / 强制在线 / 强制离线 +
// 进入/离开/切换不提示）。只有用户手动切换状态（聊天页按钮、托盘单选，或
// 这里切换强制模式）才会写信息统筹的客观事实句；启动/退出/最小化/恢复等
// 自动生命周期变化不冒充用户。状态只做软提示，不参与行为门控。
import {AppService} from "../../../bindings/betteraibridge";
import {toast} from "../shell/core";
import type {SettingsCtx} from "./context";

export type PresenceView = {
    ok: boolean;
    error?: string;
    state?: string;
    label?: string;
    at?: string;
    source?: string;
    base_state?: string;
    mode?: string;
    mode_label?: string;
    forced?: boolean;
    quiet_enter?: boolean;
    quiet_leave?: boolean;
    quiet_switch?: boolean;
};

export type PresenceForm = {
    mode: "follow" | "force_online" | "force_offline";
    quietEnter: boolean;
    quietLeave: boolean;
    quietSwitch: boolean;
    state: string;
    label: string;
};

export const presenceStateLabel = (state?: string): string =>
    state === "busy" ? "忙碌" : state === "away" ? "离线" : "在线";

export const presenceModeText = (mode?: string): string =>
    mode === "force_online" ? "强制在线" : mode === "force_offline" ? "强制离线" : "跟随自动";

export const presenceForm = (view?: Partial<PresenceView> | null): PresenceForm => {
    const mode = view?.mode === "force_online" || view?.mode === "force_offline" ? view.mode : "follow";
    const state = view?.state || "online";
    return {
        mode,
        quietEnter: !!view?.quiet_enter,
        quietLeave: !!view?.quiet_leave,
        quietSwitch: !!view?.quiet_switch,
        state,
        label: view?.label || presenceStateLabel(state),
    };
};

const modeHint = (mode: PresenceForm["mode"]): string => {
    if (mode === "force_online") {
        return "自动生命周期不会改写在线；退出程序时仍会落为离线，下次运行继续强制在线。";
    }
    if (mode === "force_offline") {
        return "自动生命周期不会改写离线；退出程序仍落实际离线，下次运行继续强制离线。";
    }
    return "启动/恢复/显示时自动在线，隐藏/最小化时自动忙碌（沿用现有自动行为）。";
};

export const presenceSettingsForm = (form: PresenceForm): string => {
    const radio = (value: PresenceForm["mode"], label: string): string =>
        `<label><input type="radio" name="presence-mode" value="${value}"${form.mode === value ? " checked" : ""}/> ${label}</label>`;
    const check = (id: string, label: string, on: boolean): string =>
        `<label><input type="checkbox" id="${id}"${on ? " checked" : ""}/> ${label}</label>`;
    return `
        <dl class="profile-facts">
            <div><dt>当前状态</dt><dd><b id="presence-current-state">${form.label}</b><span class="muted">（${presenceModeText(form.mode)}）</span></dd></div>
            <div><dt>当前生效</dt><dd id="presence-current-hint">${modeHint(form.mode)}</dd></div>
        </dl>
        <div class="settings-row">
            <div>
                <div class="settings-label">状态方式</div>
                <div class="settings-hint">强制在线/离线时，聊天页与托盘的在线/忙碌按钮不会再覆盖选定的状态；请在这里修改。</div>
            </div>
            <div class="check-row" id="presence-mode-row">
                ${radio("follow", "跟随自动")}
                ${radio("force_online", "强制在线")}
                ${radio("force_offline", "强制离线")}
            </div>
        </div>
        <div class="settings-row">
            <div>
                <div class="settings-label">不提示</div>
                <div class="settings-hint">只抑制写入信息统筹的「状态事实句」；状态本身仍会变化、界面照常显示。进入=变为在线，离开=变为离线，切换=其余（如忙碌）。自动生命周期本来就不写事实句。</div>
            </div>
            <div class="check-row" id="presence-quiet-row">
                ${check("presence-quiet-enter", "进入时不提示", form.quietEnter)}
                ${check("presence-quiet-leave", "离开时不提示", form.quietLeave)}
                ${check("presence-quiet-switch", "切换时不提示", form.quietSwitch)}
            </div>
        </div>
        <div class="form-actions">
            <button class="btn primary" id="presence-settings-save">保存</button>
        </div>`;
};

export const presenceSection = (_ctx: SettingsCtx): string => `
    <div class="card" id="presence-settings-card">
        <h2 class="card-title">状态</h2>
        <p class="muted">这里只决定你的状态如何变化、哪些手动切换写进信息统筹。状态只做软提示，不参与禁言、主动发言门槛、驱动或反思；只有你手动切换（聊天页按钮、托盘单选，或这里的强制模式）才写客观事实句，启动/退出/最小化/恢复等自动变化不会冒充你。</p>
        <div id="presence-settings-body">${presenceSettingsForm(presenceForm(null))}</div>
        <p class="muted" id="presence-settings-status" aria-live="polite"></p>
    </div>`;

export const bindPresenceSettings = (_ctx: SettingsCtx): void => {
    const card = document.getElementById("presence-settings-card");
    const host = document.getElementById("presence-settings-body");
    const status = document.getElementById("presence-settings-status");
    if (!card || !host || !status) return;

    function paint(view?: Partial<PresenceView> | null): void {
        host!.innerHTML = presenceSettingsForm(presenceForm(view));
        attach();
    }

    function attach(): void {
        const btn = document.getElementById("presence-settings-save") as HTMLButtonElement | null;
        if (!btn) return;
        btn.addEventListener("click", async () => {
            if (btn.disabled) return;
            const mode = (host!.querySelector<HTMLInputElement>('input[name="presence-mode"]:checked')?.value || "follow") as PresenceForm["mode"];
            const quietEnter = !!host!.querySelector<HTMLInputElement>("#presence-quiet-enter")?.checked;
            const quietLeave = !!host!.querySelector<HTMLInputElement>("#presence-quiet-leave")?.checked;
            const quietSwitch = !!host!.querySelector<HTMLInputElement>("#presence-quiet-switch")?.checked;
            btn.disabled = true;
            status!.textContent = "保存中…";
            try {
                await AppService.SetPresenceRules(mode, quietEnter, quietLeave, quietSwitch);
                const view = await AppService.Presence() as unknown as PresenceView;
                if (!view || !view.ok) throw new Error(view?.error || "读取状态失败");
                paint(view);
                status!.textContent = "已保存。";
                toast("状态设置已保存");
            } catch (err) {
                btn.disabled = false;
                status!.textContent = `保存失败：${String(err)}`;
                toast(`保存状态设置失败：${String(err)}`);
            }
        });
    }

    const load = async (): Promise<void> => {
        try {
            const view = await AppService.Presence() as unknown as PresenceView;
            if (!view || !view.ok) throw new Error(view?.error || "读取状态失败");
            paint(view);
        } catch (err) {
            status.textContent = `读取状态设置失败：${String(err)}`;
            paint(null);
        }
    };
    void load();
};

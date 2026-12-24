// #BAB主页 · #主页
/** BAB主页：BAB 整系统设置（白底内容页；第一版只有「开机自启 BAB」）。 */
import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../../panel/shell/core";
import {bindWindowButtons, titlebarMarkup} from "../../panel/shell/chrome";

export type BabStartupStatus = {
    supported: boolean;
    enabled: boolean;
    stale?: boolean;
    command?: string;
    expected?: string;
    executable?: string;
    valueName?: string;
    detail?: string;
};

export type BabStartupLine = {text: string; code?: boolean};

export type BabStartupAction = {
    button: string;
    primary: boolean;
    disabled: boolean;
    lines: BabStartupLine[];
};

/** 只根据后端状态决定按钮文案/样式与说明行，便于单测。 */
export function babStartupAction(st: BabStartupStatus, busy = false): BabStartupAction {
    if (!st.supported) {
        return {
            button: "不可用",
            primary: false,
            disabled: true,
            lines: [{text: st.detail || "当前系统不支持开机自启设置。"}],
        };
    }
    const button = busy ? "处理中…" : st.enabled ? "关闭开机自启" : st.stale ? "改为当前程序" : "开启开机自启";
    const lines: BabStartupLine[] = [{text: st.detail || (st.enabled ? "已开启。" : "未开启。")}];
    if (st.stale && st.command) lines.push({text: `现有启动项：${st.command}`, code: true});
    if (st.executable) lines.push({text: `当前程序：${st.executable}`, code: true});
    return {button, primary: !st.enabled && !busy, disabled: busy, lines};
}

const settingsInnerMarkup = `
    <div class="selector-settings-pane">
        <header class="selector-settings-head">
            <h2 class="selector-settings-title">BAB 设置</h2>
        </header>
        <div class="selector-settings-row">
            <div class="selector-settings-copy">
                <div class="selector-settings-label">开机自启 BAB</div>
                <div class="selector-settings-hint">登录 Windows 后自动打开 BAB主页。只写入当前用户的启动项，不需要管理员权限，也不影响这台电脑上的其他用户。</div>
            </div>
            <button type="button" class="ui-switch" id="bab-autostart-btn" role="switch" aria-checked="false" aria-label="开机自启 BAB" disabled><span class="ui-switch-knob"></span></button>
        </div>
        <p class="selector-settings-status" id="bab-autostart-status">读取中…</p>
        <div class="selector-settings-divider"></div>
        <p class="selector-settings-note">这里是 BAB 整机设置；每个智能体自己的设置仍在它控制面板的「设置」里，例如「自启」。</p>
    </div>
`;

async function bindStartupSettings(root: ParentNode): Promise<void> {
    const btn = root.querySelector<HTMLButtonElement>("#bab-autostart-btn")!;
    const status = root.querySelector<HTMLElement>("#bab-autostart-status")!;
    let current: BabStartupStatus | null = null;
    let busy = false;

    const paint = (st: BabStartupStatus | null, note = ""): void => {
        current = st;
        if (!st) {
            btn.disabled = true;
            btn.classList.remove("on");
            btn.setAttribute("aria-checked", "false");
            btn.setAttribute("aria-label", "开机自启状态读取失败");
            status.innerHTML = esc(note || "读取开机自启状态失败。");
            return;
        }
        if (!st.supported) {
            btn.disabled = true;
            btn.classList.remove("on");
            btn.setAttribute("aria-checked", "false");
            btn.setAttribute("aria-label", "当前系统不支持开机自启");
            status.textContent = st.detail || "当前系统不支持开机自启设置。";
            return;
        }
        const action = babStartupAction(st, busy);
        btn.disabled = action.disabled;
        btn.classList.toggle("on", !!st.enabled);
        btn.setAttribute("aria-checked", String(!!st.enabled));
        btn.setAttribute("aria-label", action.button);
        const lines = action.lines.map((line) => line.code ? `<code>${esc(line.text)}</code>` : esc(line.text));
        if (note) lines.push(esc(note));
        if (st.stale && !busy) lines.push(`<button type="button" class="text-btn selector-settings-fix" id="bab-autostart-fix">改为当前程序</button>`);
        status.innerHTML = lines.join("<br/>");
    };

    const load = async (note = ""): Promise<void> => {
        try {
            paint(await AppService.GetBabStartup() as unknown as BabStartupStatus, note);
        } catch (err) {
            paint(null, `读取失败：${String(err)}`);
        }
    };

    const toggle = async (nextEnabled: boolean): Promise<void> => {
        if (busy || !current || !current.supported) return;
        busy = true;
        paint(current);
        try {
            const next = await AppService.SetBabStartup(nextEnabled) as unknown as BabStartupStatus;
            busy = false;
            paint(next, next.enabled ? "已开启。" : "已关闭。");
            toast(next.enabled ? "已开启开机自启 BAB" : "已关闭开机自启 BAB");
        } catch (err) {
            busy = false;
            toast(`设置开机自启失败：${String(err)}`);
            // 操作失败后重新查询：页面只反映系统里的实际状态。
            await load("刚才的操作没有成功，下面仍是系统里的实际状态。");
        }
    };

    btn.addEventListener("click", () => {
        if (busy || !current || !current.supported) return;
        void toggle(!current.enabled);
    });
    status.addEventListener("click", (ev) => {
        if ((ev.target as HTMLElement | null)?.closest("#bab-autostart-fix")) {
            void toggle(true);
        }
    });

    await load();
}

/** 把设置详情铺进BAB主页的白色内容区；不再打开独立窗口。 */
export async function mountInlineSystemSettings(host: HTMLElement): Promise<void> {
    host.innerHTML = settingsInnerMarkup;
    await bindStartupSettings(host);
}

/** 旧的独立设置窗口路由仍保留兼容；BAB主页现在走 mountInlineSystemSettings。 */
export async function renderSystemSettings(): Promise<void> {
    const app = document.getElementById("app")!;
    app.innerHTML = `
        <div class="dlg-shell">
            ${titlebarMarkup("BAB 设置")}
            <div class="dlg-body">${settingsInnerMarkup}</div>
        </div>
    `;
    bindWindowButtons();
    await bindStartupSettings(app);
}

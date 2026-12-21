/** 选择器：BAB 整系统设置小窗（第一版只有「开机自启 BAB」）。 */
import {AppService} from "../../bindings/betteraibridge";
import {esc, toast} from "../panel/core";
import {bindWindowButtons, titlebarMarkup} from "../panel/chrome";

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

/**
 * 选择器底部的「设置」入口。
 * cards.ts 由另一项改动负责，所以这里在 renderSelector() 之后把按钮注入到
 * 「导入存档」前；卡片刷新只重建卡片网格、不动页脚，按钮不会随刷新消失。
 */
export function addSystemSettingsEntry(): void {
    const actions = document.querySelector<HTMLElement>(".selector-foot-actions");
    const importBtn = document.getElementById("import-btn");
    if (!actions || !importBtn || document.getElementById("system-settings-btn")) return;
    const btn = document.createElement("button");
    btn.className = "text-btn";
    btn.id = "system-settings-btn";
    btn.textContent = "设置";
    btn.title = "BAB 系统设置";
    actions.insertBefore(btn, importBtn);
    btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
            await AppService.OpenSystemSettingsWindow();
        } catch (err) {
            toast(`打不开 BAB 设置：${String(err)}`);
        } finally {
            btn.disabled = false;
        }
    });
}

export async function renderSystemSettings(): Promise<void> {
    const app = document.getElementById("app")!;
    app.innerHTML = `
        <div class="dlg-shell">
            ${titlebarMarkup("BAB 设置")}
            <div class="dlg-body">
                <div class="card">
                    <h2 class="card-title">启动</h2>
                    <div class="settings-row">
                        <div>
                            <div class="settings-label">开机自启 BAB</div>
                            <div class="settings-hint">登录 Windows 后自动打开 BAB 选择器。只写入当前用户的启动项，不需要管理员权限，也不影响这台电脑上的其他用户。</div>
                        </div>
                        <button class="btn" id="bab-autostart-btn" style="flex:0 0 auto;white-space:nowrap" disabled>读取中…</button>
                    </div>
                    <p class="card-text" id="bab-autostart-status">读取中…</p>
                </div>
                <p class="muted dlg-foot">这里是 BAB 整机设置，其它系统设置以后会放在这里；每个智能体自己的设置仍在它控制面板的「设置」里，例如「自启」。</p>
            </div>
        </div>
    `;
    bindWindowButtons();

    const btn = document.getElementById("bab-autostart-btn") as HTMLButtonElement;
    const status = document.getElementById("bab-autostart-status")!;
    let current: BabStartupStatus | null = null;
    let busy = false;

    const paint = (st: BabStartupStatus | null, note = ""): void => {
        current = st;
        if (!st) {
            btn.disabled = true;
            btn.textContent = "读取失败";
            btn.classList.remove("primary");
            status.innerHTML = esc(note || "读取开机自启状态失败。");
            return;
        }
        if (!st.supported) {
            btn.disabled = true;
            btn.textContent = "不可用";
            btn.classList.remove("primary");
            status.textContent = st.detail || "当前系统不支持开机自启设置。";
            return;
        }
        const action = babStartupAction(st, busy);
        btn.disabled = action.disabled;
        btn.textContent = action.button;
        btn.classList.toggle("primary", action.primary);
        const lines = action.lines.map((line) => line.code ? `<code>${esc(line.text)}</code>` : esc(line.text));
        if (note) lines.push(esc(note));
        status.innerHTML = lines.join("<br/>");
    };

    const load = async (note = ""): Promise<void> => {
        try {
            paint(await AppService.GetBabStartup() as unknown as BabStartupStatus, note);
        } catch (err) {
            paint(null, `读取失败：${String(err)}`);
        }
    };

    btn.addEventListener("click", async () => {
        if (busy || !current || !current.supported) return;
        busy = true;
        paint(current);
        try {
            const next = await AppService.SetBabStartup(!current.enabled) as unknown as BabStartupStatus;
            busy = false;
            paint(next, next.enabled ? "已开启。" : "已关闭。");
            toast(next.enabled ? "已开启开机自启 BAB" : "已关闭开机自启 BAB");
        } catch (err) {
            busy = false;
            toast(`设置开机自启失败：${String(err)}`);
            // 操作失败后重新查询：页面只反映系统里的实际状态。
            await load("刚才的操作没有成功，下面仍是系统里的实际状态。");
        }
    });

    await load();
}

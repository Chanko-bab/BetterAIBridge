// 「设置」浮层：门模组没有模组页，设置以 Popover 挂在 PBAB 行上。
// 字段来自模组自己的 settings.schema.json，复用模组页那套字段渲染与校验；
// 保存走 AppService.SaveModuleSettings，写进该模组的 config.json。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import {collectPayload, rowsHtml} from "../module/settings";
import type {ModuleView} from "../types";

type SettingsView = {
    title?: string;
    fields?: Array<Record<string, any>>;
    values?: Record<string, any>;
    hasSchema?: boolean;
    secretSet?: Record<string, boolean>;
    note?: string;
    fieldErrors?: Record<string, string>;
    running?: boolean;
    restartRequired?: boolean;
};

let closeCurrent: (() => void) | null = null;

const place = (pop: HTMLElement, anchor: HTMLElement): void => {
    const r = anchor.getBoundingClientRect();
    const width = 360;
    const left = Math.min(window.innerWidth - width - 12, Math.max(12, r.right - width));
    pop.style.width = `${width}px`;
    pop.style.left = `${left}px`;
    const below = r.bottom + 8;
    const estHeight = 420;
    pop.style.top = `${below + estHeight > window.innerHeight - 12 ? Math.max(12, r.top - estHeight - 8) : below}px`;
};

export const openGateSettings = async (anchor: HTMLElement, m: ModuleView, onDone: () => void): Promise<void> => {
    closeCurrent?.();
    let view: SettingsView;
    try {
        view = await AppService.ModuleSettings(m.id) as unknown as SettingsView;
    } catch (err) {
        toast(String(err));
        return;
    }
    if (!view.hasSchema) {
        toast(view.note || "这个模组没有声明设置");
        return;
    }

    const pop = document.createElement("div");
    pop.className = "sel-pop";
    pop.setAttribute("data-testid", "gate-settings-popover");
    document.body.appendChild(pop);
    place(pop, anchor);

    const close = (): void => {
        pop.remove();
        document.removeEventListener("mousedown", outside, true);
        document.removeEventListener("keydown", onKey, true);
        closeCurrent = null;
    };
    const outside = (ev: MouseEvent): void => {
        if (!pop.contains(ev.target as Node) && !anchor.contains(ev.target as Node)) close();
    };
    const onKey = (ev: KeyboardEvent): void => {
        if (ev.key === "Escape") close();
    };
    closeCurrent = close;
    document.addEventListener("mousedown", outside, true);
    document.addEventListener("keydown", onKey, true);

    const render = (v: SettingsView): void => {
        pop.innerHTML = `
            <div class="sel-head">
                <b>设置「${esc(m.name || m.id)}」</b>
                <span class="sel-close" title="关闭">×</span>
            </div>
            <p class="sel-hint">字段来自模组自己的 settings.schema.json，保存进该模组的 config.json。</p>
            <div class="ms-body">${rowsHtml(v)}</div>
            ${v.restartRequired ? `<div class="ms-restart" data-testid="gate-settings-restart">
                <span>改动要重启这个 PBAB 才生效。</span>
                <button class="btn ghost" id="gate-settings-restart-btn" data-testid="gate-settings-restart-btn">重启 PBAB</button>
            </div>` : ""}
            <div class="sel-foot">
                <span class="ms-note">含 * 的为必填；保存后按提示生效。</span>
                <span class="sel-spacer"></span>
                <button class="btn ghost" data-cancel="1">关闭</button>
                <button class="btn" data-save="1" data-testid="gate-settings-save">保存</button>
            </div>`;
        pop.querySelector(".sel-close")?.addEventListener("click", close);
        pop.querySelector("[data-cancel]")?.addEventListener("click", close);
        pop.querySelector("#gate-settings-restart-btn")?.addEventListener("click", async (ev) => {
            const btn = ev.currentTarget as HTMLButtonElement;
            btn.disabled = true;
            try {
                await AppService.RestartModule(m.id);
                toast("已重启");
                close();
                onDone();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
        pop.querySelector("[data-save]")?.addEventListener("click", async (ev) => {
            const btn = ev.currentTarget as HTMLButtonElement;
            btn.disabled = true;
            const payload = collectPayload(pop);
            try {
                const res = await AppService.SaveModuleSettings(m.id, payload) as unknown as SettingsView;
                if (res && res.fieldErrors && Object.keys(res.fieldErrors).length > 0) {
                    // 保留用户输入：用 payload 覆盖 values，再只做标红。
                    render({...v, values: {...(v.values || {}), ...payload}, fieldErrors: res.fieldErrors});
                    pop.querySelector<HTMLElement>(".ms-invalid")?.scrollIntoView({block: "center"});
                    toast("有几项没填对，已标红");
                    return;
                }
                if (res && res.restartRequired) {
                    render({...res, values: {...(v.values || {}), ...payload}});
                    toast("配置已保存，重启 PBAB 后生效");
                    onDone();
                    return;
                }
                toast("配置已保存");
                close();
                onDone();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
    };
    render(view);
};

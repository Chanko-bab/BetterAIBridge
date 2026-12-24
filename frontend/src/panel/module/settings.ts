// #控制面板 · #模组页
// 模组页的「配置」区：字段来自模组自己的 settings.schema.json，BAB不猜字段名。
// 密码类字段留空表示不修改（secretSet 只用于占位提示）；保存失败按字段标红，不丢输入。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";

type SettingsView = {
    title?: string;
    fields?: Array<Record<string, any>>;
    values?: Record<string, any>;
    hasSchema?: boolean;
    secretSet?: Record<string, boolean>;
    note?: string;
    error?: string;
    fieldErrors?: Record<string, string>;
    running?: boolean;
    restartRequired?: boolean;
};

export const rowsHtml = (view: SettingsView): string => {
    const fields = view.fields || [];
    const values = view.values || {};
    const secrets = view.secretSet || {};
    const errors = view.fieldErrors || {};
    return fields.map((f) => {
        const key = String(f.key || "");
        const label = esc(String(f.label || key));
        const type = String(f.type || "string");
        const help = f.help ? `<span class="ms-help">${esc(String(f.help))}</span>` : "";
        const req = f.required ? `<span class="ms-req">*</span>` : "";
        const err = errors[key] ? `<span class="ms-err">${esc(errors[key])}</span>` : "";
        const cls = errors[key] ? " ms-invalid" : "";
        const field = `data-testid="settings-field-${esc(key)}"`;
        if (type === "boolean") {
            const checked = values[key] ? " checked" : "";
            return `<label class="ms-row ms-check${cls}" ${field}><input type="checkbox" data-key="${esc(key)}" data-type="boolean"${checked}><span class="ms-label">${label}${req}</span>${help}${err}</label>`;
        }
        if (type === "select") {
            const options = (f.options as Array<Record<string, any>>) || [];
            const current = String(values[key] ?? "");
            const opts = options.map((o) => {
                const v = esc(String(o.value ?? ""));
                const selected = String(o.value ?? "") === current ? " selected" : "";
                return `<option value="${v}"${selected}>${esc(String(o.label || o.value || ""))}</option>`;
            }).join("");
            const blank = !f.required && current === "" ? `<option value="" selected>（未选择）</option>` : "";
            return `<label class="ms-row${cls}" ${field}><span class="ms-label">${label}${req}</span><select class="ms-input" data-key="${esc(key)}" data-type="select">${blank}${opts}</select>${help}${err}</label>`;
        }
        if (type === "text") {
            const text = esc(String(values[key] ?? ""));
            return `<label class="ms-row${cls}" ${field}><span class="ms-label">${label}${req}</span><textarea class="ms-input ms-textarea" data-key="${esc(key)}" data-type="text" rows="3">${text}</textarea>${help}${err}</label>`;
        }
        if (type === "password") {
            const set = secrets[key] ? " placeholder=\"已保存，留空则不修改\"" : "";
            return `<label class="ms-row${cls}" ${field}><span class="ms-label">${label}${req}</span><input class="ms-input" type="password" data-key="${esc(key)}" data-type="password" value=""${set} autocomplete="new-password">${help}${err}</label>`;
        }
        const inputType = type === "number" ? "number" : "text";
        const step = type === "number" ? " step=\"any\"" : "";
        const raw = values[key];
        const text = raw === undefined || raw === null ? "" : esc(String(raw));
        return `<label class="ms-row${cls}" ${field}><span class="ms-label">${label}${req}</span><input class="ms-input" type="${inputType}" data-key="${esc(key)}" data-type="${inputType}" value="${text}"${step}>${help}${err}</label>`;
    }).join("");
};

export const collectPayload = (root: HTMLElement): Record<string, any> => {
    const payload: Record<string, any> = {};
    root.querySelectorAll<HTMLElement>("[data-key]").forEach((el) => {
        const key = el.dataset.key || "";
        const type = el.dataset.type || "string";
        if (type === "boolean") {
            payload[key] = (el as unknown as HTMLInputElement).checked;
            return;
        }
        const value = (el as unknown as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value;
        if (type === "number") {
            if (value.trim() === "") return;
            payload[key] = Number(value);
            return;
        }
        if (type === "password" && value === "") return;
        payload[key] = value;
    });
    return payload;
};

export const restartBar = (view: SettingsView): string => {
    if (!view.restartRequired) return "";
    return `<div class="ms-restart" id="ms-restart" data-testid="ms-restart">
        <span>改动要重启这个 PBAB 才生效。</span>
        <button class="btn ghost" id="ms-restart-btn">重启 PBAB</button>
    </div>`;
};

const bindRestart = (root: HTMLElement, id: string, reload: () => Promise<void>): void => {
    root.querySelector<HTMLButtonElement>("#ms-restart-btn")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        try {
            await AppService.RestartModule(id);
            toast("已重启");
            await reload();
        } catch (err) {
            btn.disabled = false;
            toast(String(err));
        }
    });
};

export const mountModuleSettings = async (
    root: HTMLElement, id: string, reload: () => Promise<void>,
): Promise<void> => {
    let view: SettingsView = {};
    try {
        view = await AppService.ModuleSettings(id) as unknown as SettingsView;
    } catch (err) {
        root.innerHTML = `<div class="card mod-section"><h3 class="card-title">配置</h3>
            <p class="mod-note">读取失败：${esc(String(err))}</p></div>`;
        return;
    }
    if (!view.hasSchema) {
        root.innerHTML = `<div class="card mod-section"><h3 class="card-title">配置</h3>
            <p class="mod-note">${esc(view.note || "这个模组没有声明设置。")}</p></div>`;
        return;
    }
    const render = (v: SettingsView): void => {
        root.innerHTML = `
            <div class="card mod-section">
                <h3 class="card-title">配置</h3>
                <p class="mod-note">字段来自模组自己的 settings.schema.json，保存进该模组的 config.json。</p>
                <div class="ms-body">${rowsHtml(v)}</div>
                <div class="ms-foot">
                    <span class="ms-note">含 * 的为必填；密码类字段留空表示不修改。</span>
                    <button class="btn" id="mod-save-config">保存</button>
                </div>
            </div>
            ${restartBar(v)}`;
        bindSave(v);
        bindRestart(root, id, reload);
    };
    const bindSave = (v: SettingsView): void => {
        const save = root.querySelector<HTMLButtonElement>("#mod-save-config");
        save?.addEventListener("click", async () => {
            save.disabled = true;
            const payload = collectPayload(root);
            try {
                const res = await AppService.SaveModuleSettings(id, payload) as unknown as SettingsView;
                if (res && res.fieldErrors && Object.keys(res.fieldErrors).length > 0) {
                    // 保留用户输入：用 payload 覆盖 values，再只做标红。
                    render({...v, values: {...(v.values || {}), ...payload}, fieldErrors: res.fieldErrors});
                    root.querySelector<HTMLElement>(".ms-invalid")?.scrollIntoView({block: "center"});
                    toast("有几项没填对，已标红");
                    return;
                }
                toast("配置已保存");
                await reload();
            } catch (err) {
                save.disabled = false;
                toast(String(err));
            }
        });
    };
    render(view);
};

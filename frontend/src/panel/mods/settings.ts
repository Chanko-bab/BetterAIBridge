// 模组设置明细：字段来自模组自己的 settings.schema.json，启动器不猜字段名。
// 密码类字段留空表示不修改（secretSet 只用于占位提示）。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import {openSheet} from "./sheet";

type SettingsView = {
    title?: string;
    fields?: Array<Record<string, any>>;
    values?: Record<string, any>;
    hasSchema?: boolean;
    secretSet?: Record<string, boolean>;
    note?: string;
    error?: string;
};

export const showModuleSettings = async (id: string, name: string, reload: () => Promise<void>): Promise<void> => {
    let view: SettingsView = {};
    try {
        view = await AppService.ModuleSettings(id) as unknown as SettingsView;
    } catch (err) {
        toast(String(err));
        return;
    }
    const fields = view.fields || [];
    const values = view.values || {};
    const secrets = view.secretSet || {};
    const rows = fields.map((f) => {
        const key = String(f.key || "");
        const label = esc(String(f.label || key));
        const type = String(f.type || "string");
        const help = f.help ? `<span class="ms-help">${esc(String(f.help))}</span>` : "";
        const req = f.required ? `<span class="ms-req">*</span>` : "";
        if (type === "boolean") {
            const checked = values[key] ? " checked" : "";
            return `<label class="ms-row ms-check"><input type="checkbox" data-key="${esc(key)}" data-type="boolean"${checked}><span class="ms-label">${label}${req}</span>${help}</label>`;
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
            return `<label class="ms-row"><span class="ms-label">${label}${req}</span><select class="ms-input" data-key="${esc(key)}" data-type="select">${blank}${opts}</select>${help}</label>`;
        }
        if (type === "text") {
            const text = esc(String(values[key] ?? ""));
            return `<label class="ms-row"><span class="ms-label">${label}${req}</span><textarea class="ms-input ms-textarea" data-key="${esc(key)}" data-type="text" rows="3">${text}</textarea>${help}</label>`;
        }
        if (type === "password") {
            const set = secrets[key] ? " placeholder=\"已保存，留空则不修改\"" : "";
            return `<label class="ms-row"><span class="ms-label">${label}${req}</span><input class="ms-input" type="password" data-key="${esc(key)}" data-type="password" value=""${set} autocomplete="new-password">${help}</label>`;
        }
        const inputType = type === "number" ? "number" : "text";
        const step = type === "number" ? " step=\"any\"" : "";
        const raw = values[key];
        const text = raw === undefined || raw === null ? "" : esc(String(raw));
        return `<label class="ms-row"><span class="ms-label">${label}${req}</span><input class="ms-input" type="${inputType}" data-key="${esc(key)}" data-type="${inputType}" value="${text}"${step}>${help}</label>`;
    }).join("");

    const {overlay, close} = openSheet(`
        <div class="detail-sheet ms-sheet">
            <div class="detail-sheet-head">
                <div>
                    <h2>设置 · ${esc(name)}</h2>
                    <p class="detail-sub">${view.hasSchema ? "字段来自模组自己的 settings.schema.json，保存进该模组的 config.json。" : esc(view.note || "这个模组没有声明设置。")}</p>
                </div>
                <button class="btn ghost" id="ms-close">关闭</button>
            </div>
            ${view.hasSchema ? `<div class="ms-body">${rows}</div>
            <div class="ms-foot">
                <span class="ms-note">含 * 的为必填；密码类字段留空表示不修改。</span>
                <button class="btn" id="ms-save">保存</button>
            </div>` : `<p class="detail-sub">${esc(view.note || "")}</p>`}
        </div>`);

    document.getElementById("ms-close")!.addEventListener("click", close);
    const saveBtn = document.getElementById("ms-save") as HTMLButtonElement | null;
    if (saveBtn) {
        saveBtn.addEventListener("click", async () => {
            const payload: Record<string, any> = {};
            overlay.querySelectorAll<HTMLElement>("[data-key]").forEach((el) => {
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
            saveBtn.disabled = true;
            try {
                await AppService.SaveModuleSettings(id, payload);
                toast("设置已保存");
                close();
                await reload();
            } catch (err) {
                saveBtn.disabled = false;
                toast(String(err));
            }
        });
    }
};

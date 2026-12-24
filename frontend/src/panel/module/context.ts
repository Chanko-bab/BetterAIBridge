// #控制面板 · #模组页
// 模组页「信息统筹 · 上下文」卡：与日志页内置功能的上下文设置同一套行/校验/保存逻辑，
// 只列当前模组已注册的功能窗口。真正规则存在当前智能体的 InfoStore，键是 模组名|窗口名。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";
import {normalizeMaxInput, renderContextRowsHtml} from "../logs/info-log";
import type {InfoContextSettingView} from "../logs/info-log";

export const mountModuleContext = async (el: HTMLElement, moduleID: string): Promise<void> => {
    el.innerHTML = `
        <div class="card mod-section" data-testid="slot-context">
            <div class="mod-head">
                <div>
                    <h3 class="card-title">信息统筹 · 上下文</h3>
                    <p class="card-desc">本模组每个功能窗口是否进入智能体上下文、最多几条；与日志页内置功能同一套规则。功能栏的「进入上下文」权限是写入闸门，这里管进入后的窗口。</p>
                </div>
                <button class="btn ghost" data-ctx-refresh>刷新</button>
            </div>
            <div class="info-context-list" data-ctx-list><p class="muted">读取中…</p></div>
            <div class="form-actions">
                <button class="btn primary" data-ctx-save>保存上下文设置</button>
                <span class="muted" data-ctx-status aria-live="polite"></span>
            </div>
            <p class="muted info-note">关闭或调低上限后，超出新上限的条目按既有规则进入灰态；再调大或重开不会让旧灰条复活。最多 0 条等同于该功能不保留上下文条目。</p>
        </div>`;
    const host = el.querySelector<HTMLElement>("[data-ctx-list]")!;
    const status = el.querySelector<HTMLElement>("[data-ctx-status]")!;
    const saveBtn = el.querySelector<HTMLButtonElement>("[data-ctx-save]")!;
    const refreshBtn = el.querySelector<HTMLButtonElement>("[data-ctx-refresh]")!;

    const load = async (announce = false): Promise<void> => {
        try {
            const raw = await AppService.ModuleInfoContextSettings(moduleID) as unknown as InfoContextSettingView[] | null;
            host.innerHTML = renderContextRowsHtml(Array.isArray(raw) ? raw : [], "这个模组还没有注册功能窗口；功能注册后再回来设置上下文。");
            if (announce) toast("上下文设置已刷新");
        } catch (err) {
            host.innerHTML = `<p class="muted">读取上下文设置失败：${esc(String(err))}</p>`;
        }
    };
    const markEdited = (): void => {
        for (const row of Array.from(host.querySelectorAll<HTMLElement>(".info-context-row"))) {
            const checked = row.querySelector<HTMLInputElement>(".info-include")?.checked ?? false;
            const raw = row.querySelector<HTMLInputElement>(".info-max")?.value ?? "0";
            const state = row.querySelector<HTMLElement>(".info-context-state");
            if (state) state.textContent = checked ? `进入上下文 · 最多 ${raw.trim() || "0"} 条` : "不进入上下文";
        }
        status.textContent = "有未保存的改动";
    };
    host.addEventListener("input", markEdited);
    host.addEventListener("change", markEdited);
    refreshBtn.addEventListener("click", () => void load(true));
    saveBtn.addEventListener("click", () => void (async () => {
        const updates: InfoContextSettingView[] = [];
        for (const row of Array.from(host.querySelectorAll<HTMLElement>(".info-context-row"))) {
            const fn = row.dataset.infoFunction || "";
            const name = row.querySelector<HTMLElement>(".info-context-name b")?.textContent || fn;
            const parsed = normalizeMaxInput(row.querySelector<HTMLInputElement>(".info-max")?.value ?? "");
            if (!parsed.ok) {
                status.textContent = `${name}：${parsed.error}`;
                toast(`${name}：${parsed.error}`);
                return;
            }
            updates.push({function: fn, displayName: name, include: !!row.querySelector<HTMLInputElement>(".info-include")?.checked, max: parsed.max});
        }
        if (!updates.length) {
            status.textContent = "没有可保存的功能上下文";
            return;
        }
        saveBtn.disabled = true;
        refreshBtn.disabled = true;
        status.textContent = "保存中…";
        try {
            for (const u of updates) {
                await AppService.SetModuleInfoContext(moduleID, u.function, u.include, u.max);
            }
            status.textContent = "已保存并立即生效";
            toast("上下文设置已保存");
            await load();
        } catch (err) {
            status.textContent = `保存失败：${String(err)}`;
            toast(String(err));
        } finally {
            saveBtn.disabled = false;
            refreshBtn.disabled = false;
        }
    })());
    await load();
};

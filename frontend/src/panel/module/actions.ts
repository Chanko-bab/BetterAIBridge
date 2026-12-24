// #控制面板 · #模组页
// P3：主动动作卡。
// 非回复时机的一次 run（面板手动触发），走 RunProactiveAction——与智能体正文里的
// <<act:…>>、计划任务（entity/config/action_schedule.json）同一个出口：按「实例|动作」
// 限流 60/分钟，失败只回一句话给调用方，不写 hub 正文，指标照常记 actionCalls/actionFails。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";
import type {ModuleFunctionsView, ModuleFunctionRow, ProactiveActionResult} from "../shell/types";

const parseParams = (raw: string): Record<string, unknown> | null => {
    const text = raw.trim();
    if (!text) return {};
    try {
        const v = JSON.parse(text) as unknown;
        if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch {
        /* 落到下面报错 */
    }
    toast("参数要是一个 JSON 对象");
    return null;
};

export const mountModuleActions = async (root: HTMLElement, id: string): Promise<void> => {
    root.innerHTML = `
        <div class="card mod-section act-card">
            <div class="fn-head">
                <h3 class="card-title">动作</h3>
                <span class="fn-hint" id="act-hint">非回复时机的主动 run（与智能体 &lt;&lt;act:…&gt;&gt; 同一出口：60 次/分钟，失败只回一句话）</span>
            </div>
            <div class="act-form">
                <label class="act-field">
                    <span>实例</span>
                    <select id="act-instance"></select>
                </label>
                <label class="act-field">
                    <span>动作</span>
                    <input id="act-action" value="run" placeholder="动作名（模组自己解释）" />
                </label>
                <label class="act-field act-params">
                    <span>参数</span>
                    <textarea id="act-params" rows="3" placeholder='{"key": "value"}'>{}</textarea>
                </label>
                <button class="btn primary" id="act-run">执行</button>
            </div>
            <p class="mod-note" id="act-result"></p>
        </div>`;

    const select = root.querySelector<HTMLSelectElement>("#act-instance")!;
    const actionInput = root.querySelector<HTMLInputElement>("#act-action")!;
    const paramsInput = root.querySelector<HTMLTextAreaElement>("#act-params")!;
    const runBtn = root.querySelector<HTMLButtonElement>("#act-run")!;
    const result = root.querySelector<HTMLElement>("#act-result")!;

    let rows: ModuleFunctionRow[] = [];
    try {
        const view = (await AppService.ModuleFunctions(id)) as unknown as ModuleFunctionsView;
        rows = (view.instances || []).filter((r) => r.status === "active");
    } catch (err) {
        result.textContent = String(err);
    }
    if (!rows.length) {
        select.innerHTML = `<option value="">（没有已批准的功能实例）</option>`;
        runBtn.disabled = true;
        return;
    }
    select.innerHTML = rows.map((r) => `
        <option value="${esc(r.id)}">${esc(r.name || r.id)} · ${esc(r.id)}</option>`).join("");

    const doRun = async (): Promise<void> => {
        const instance = select.value;
        const action = actionInput.value.trim();
        if (!instance) {
            toast("先选一个实例");
            return;
        }
        if (!action) {
            toast("动作名不能空");
            return;
        }
        const params = parseParams(paramsInput.value);
        if (params === null) return;
        runBtn.disabled = true;
        result.textContent = "执行中…";
        try {
            const res = (await AppService.RunProactiveAction(id, instance, action, params)) as unknown as ProactiveActionResult;
            if (res.ok) {
                result.textContent = `已执行「${res.action}」（${instance}）`;
                const body = res.result && Object.keys(res.result).length ? JSON.stringify(res.result, null, 2) : "";
                if (body) result.textContent += "\n" + body;
            } else {
                result.textContent = res.message || `动作「${res.action}」没成功`;
            }
            window.dispatchEvent(new CustomEvent("bab:modules-changed"));
        } catch (err) {
            result.textContent = String(err);
        } finally {
            runBtn.disabled = false;
        }
    };
    runBtn.addEventListener("click", () => void doRun());
};

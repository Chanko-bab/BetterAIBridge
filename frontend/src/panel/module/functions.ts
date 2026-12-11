// 功能栏：一个实例一行 + 三个权力开关 + 待审批的批准/拒绝 + 每行说明。
// 只负责“把 Go 给的实例摆出来并回写”；不判断协议，不猜数据。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import type {ModuleFunctionRow, ModuleFunctionsView, ModuleView} from "../types";

const statusText = (s: string): string => {
    switch (s) {
        case "active": return "已生效";
        case "pending": return "待审批";
        case "rejected": return "已拒绝";
        case "removed": return "已注销";
        default: return s || "未知";
    }
};

const statusDot = (s: string): string => {
    const cls = s === "active" ? "is-active" : s === "pending" ? "is-pending" : s === "rejected" ? "is-bad" : "";
    return `<span class="fn-dot ${cls}" title="${esc(statusText(s))}"></span>`;
};

const perm = (row: ModuleFunctionRow, key: "context" | "memory" | "emotion", label: string): string => {
    const on = row.permissions ? !!row.permissions[key] : false;
    const off = row.status === "removed";
    return `<label class="fn-perm" title="允许这个功能${label}">
        <input type="checkbox" data-instance="${esc(row.id)}" data-perm="${key}" ${on ? "checked" : ""} ${off ? "disabled" : ""}>
        <span>${label}</span></label>`;
};

const rowHtml = (row: ModuleFunctionRow): string => {
    const declared = row.declared || ({key: row.kind, name: row.kind} as ModuleFunctionRow["declared"]);
    const caps = (declared.capabilities || []).join("、");
    const pending = row.status === "pending";
    return `<div class="fn-row" data-row="${esc(row.id)}">
        <div class="fn-main">
            ${statusDot(row.status)}
            <div>
                <div class="fn-name">${esc(row.name || declared.name || row.local)}
                    <span class="fn-local">${esc(row.local)}</span></div>
                <div class="fn-meta">${esc(statusText(row.status))}${caps ? ` · ${esc(caps)}` : ""}</div>
            </div>
        </div>
        <div class="fn-perms">
            ${perm(row, "context", "进入上下文")}
            ${perm(row, "memory", "写入记忆")}
            ${perm(row, "emotion", "影响情绪")}
        </div>
        <div class="fn-tools">
            ${pending ? `<button class="btn" data-approve="1" data-instance="${esc(row.id)}">批准</button>
                         <button class="btn ghost" data-approve="0" data-instance="${esc(row.id)}">拒绝</button>` : ""}
            <details class="fn-pop">
                <summary>说明</summary>
                <div class="fn-pop-body">
                    <p>${esc(declared.description || "作者没有写用户向说明。")}</p>
                    ${declared.agentPrompt ? `<p class="fn-prompt"><b>给智能体：</b>${esc(declared.agentPrompt)}</p>` : `<p class="fn-prompt">没有给智能体的提示词。</p>`}
                    ${row.reason ? `<p class="fn-reason">理由：${esc(row.reason)}</p>` : ""}
                    ${row.status !== "removed" ? `<button class="btn ghost" data-unregister="${esc(row.id)}">注销这个实例</button>` : ""}
                </div>
            </details>
        </div>
    </div>`;
};

export async function mountFunctionArea(host: HTMLElement, moduleId: string, m: ModuleView, reload: () => Promise<void>): Promise<void> {
    let view: ModuleFunctionsView;
    try {
        view = (await AppService.ModuleFunctions(moduleId)) as unknown as ModuleFunctionsView;
    } catch (err) {
        toast(String(err));
        view = {enabled: false, instances: []};
    }
    const rows = view.instances || [];
    host.innerHTML = `<div class="card mod-section fn-card">
        <div class="fn-head">
            <h3 class="card-title">功能</h3>
            <span class="fn-hint">${esc(m.registration === "auto" ? "注册即生效" : "注册后等你批准")}</span>
        </div>
        <div class="fn-list">${rows.length
            ? rows.map(rowHtml).join("")
            : `<p class="mod-note">还没有实例。PBAB 运行后，它注册的群、私聊或通知会出现在这里。</p>`}</div>
    </div>`;

    host.querySelectorAll<HTMLInputElement>("input[data-perm]").forEach((box) => {
        box.addEventListener("change", async () => {
            const instance = box.dataset.instance || "";
            const key = box.dataset.perm || "";
            try {
                await AppService.SetModuleFunctionPermission(moduleId, instance, key, box.checked);
            } catch (err) {
                box.checked = !box.checked;
                toast(String(err));
            }
        });
    });

    host.querySelectorAll<HTMLButtonElement>("button[data-approve]").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const instance = btn.dataset.instance || "";
            const approve = btn.dataset.approve === "1";
            btn.disabled = true;
            try {
                await AppService.ApproveModuleFunction(moduleId, instance, approve, "");
                toast(approve ? "已批准" : "已拒绝");
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
    });

    host.querySelectorAll<HTMLButtonElement>("button[data-unregister]").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const instance = btn.dataset.unregister || "";
            btn.disabled = true;
            try {
                await AppService.UnregisterModuleFunction(moduleId, instance, "用户注销");
                toast("实例已注销");
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
    });
}

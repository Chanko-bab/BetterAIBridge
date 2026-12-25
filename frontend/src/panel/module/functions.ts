// #控制面板 · #模组页
// 功能与对象区的装配与实时刷新：固定功能安装即有，来源新增条目以待批准出现，
// 用户批准后生效；对象变化通过短轮询刷新，离开页面后停止。纯渲染在 function_row.ts。
import {AppService} from "../../../bindings/betteraibridge";
import {toast} from "../shell/core";
import {functionRowHtml, identitiesHtml, memberBlock} from "./function_row";
import type {ModuleFunctionsView, ModuleView} from "../shell/types";

const POLL_MS = 1200;

export async function mountFunctionArea(host: HTMLElement, moduleId: string, m: ModuleView, _reload: () => Promise<void>): Promise<void> {
    let view: ModuleFunctionsView = {enabled: false, instances: []};
    try {
        view = (await AppService.ModuleFunctions(moduleId)) as unknown as ModuleFunctionsView;
    } catch (err) {
        toast(String(err));
    }
    host.innerHTML = `<div class="card mod-section fn-card" data-testid="bridge-functions">
        <div class="fn-head">
            <h3 class="card-title">功能与对象</h3>
            <span class="fn-hint">固定功能安装即存在；新来源条目等你批准</span>
        </div>
        ${memberBlock(m)}
        <div class="fn-identity-slot"></div>
        <div class="fn-list"></div>
    </div>`;
    const listEl = host.querySelector<HTMLElement>(".fn-list")!;
    const identityEl = host.querySelector<HTMLElement>(".fn-identity-slot")!;
    let signature = "";

    const bind = (): void => {
        listEl.querySelectorAll<HTMLInputElement>("input[data-perm]").forEach((box) => {
            box.addEventListener("change", async () => {
                try {
                    await AppService.SetModuleFunctionPermission(moduleId, box.dataset.instance || "", box.dataset.perm || "", box.checked);
                    await refresh(true);
                } catch (err) {
                    box.checked = !box.checked;
                    toast(String(err));
                }
            });
        });
        listEl.querySelectorAll<HTMLButtonElement>("button[data-approve]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const approve = btn.dataset.approve === "1";
                btn.disabled = true;
                try {
                    await AppService.ApproveModuleFunction(moduleId, btn.dataset.instance || "", approve, "");
                    toast(approve ? "已批准，功能已生效" : "已拒绝");
                    await refresh(true);
                } catch (err) {
                    btn.disabled = false;
                    toast(String(err));
                }
            });
        });
        listEl.querySelectorAll<HTMLButtonElement>("button[data-reset]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                btn.disabled = true;
                try {
                    await AppService.ResetModuleFunction(moduleId, btn.dataset.reset || "");
                    await refresh(true);
                } catch (err) {
                    btn.disabled = false;
                    toast(String(err));
                }
            });
        });
        listEl.querySelectorAll<HTMLButtonElement>("button[data-unregister]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                btn.disabled = true;
                try {
                    await AppService.UnregisterModuleFunction(moduleId, btn.dataset.unregister || "", "用户注销");
                    await refresh(true);
                } catch (err) {
                    btn.disabled = false;
                    toast(String(err));
                }
            });
        });
    };

    const render = (next: ModuleFunctionsView): void => {
        const rows = (next.instances || []).filter((r) => r.status !== "removed");
        const sig = JSON.stringify({rows, ids: next.identities || []});
        if (sig === signature) return;
        signature = sig;
        identityEl.innerHTML = identitiesHtml(next.identities);
        listEl.innerHTML = rows.length
            ? rows.map((r) => functionRowHtml(r, m)).join("")
            : `<p class="mod-note">这个模组还没有功能。固定功能会随安装出现，动态功能由来源条目产生。</p>`;
        bind();
    };

    const refresh = async (force = false): Promise<void> => {
        if (!host.isConnected) return;
        try {
            const next = (await AppService.ModuleFunctions(moduleId)) as unknown as ModuleFunctionsView;
            if (force) signature = "";
            render(next);
        } catch {
            // 进程退出或页面切换时保留上一屏，不反复弹 toast。
        }
    };

    render(view);
    if ((m.class || "").startsWith("shared-")) {
        void (async () => {
            const chips = host.querySelectorAll<HTMLElement>(".mem-chip[data-slug]");
            if (!chips.length) return;
            try {
                const agents = (await AppService.ListAgents()) as unknown as Array<{slug: string; name?: string}>;
                const by = new Map(agents.map((a) => [a.slug, a.name || a.slug]));
                chips.forEach((el) => {
                    el.textContent = by.get(el.dataset.slug || "") || el.dataset.slug || "";
                });
            } catch {
                // 取不到名字就保留 slug。
            }
        })();
    }
    const tick = async (): Promise<void> => {
        if (!host.isConnected) return;
        await refresh();
        window.setTimeout(() => void tick(), POLL_MS);
    };
    window.setTimeout(() => void tick(), POLL_MS);
}

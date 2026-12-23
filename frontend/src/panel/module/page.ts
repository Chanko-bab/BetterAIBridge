// 模组页（动态页）：某个「已绑定」PBAB 自己的信息、配置与日志。
// 装卸与绑定只发生在 PBAB 页；这一页只服务这个模组本身。
// 功能区界面待定，先留占位说明，不擅自排版。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import {mountModuleAudit} from "./audit";
import {mountModuleActions} from "./actions";
import {mountModuleConversations} from "./conversations";
import {mountModuleLog} from "./log";
import {mountModuleSettings} from "./settings";
import {mountFunctionArea} from "./functions";
import {mountModuleContext} from "./context";
import {buildModulePageHtml} from "./page_layout";
import type {PanelCtx} from "../shell";
import type {ModuleCallResult, ModuleSlotView, ModuleView} from "../types";

const modeText = (view: ModuleView): string => {
    if (view.isGate) return "门模组（采用者/全员按门路由）";
    switch ((view.class || "").toLowerCase()) {
        case "bound": return "主人绑定";
        case "shared-common": return "成员共用（各看各的）";
        case "shared-coexist": return "成员共处（含在场）";
        case "unbound": return "非绑定";
    }
    const mode = (view.mode || "exclusive").toLowerCase();
    if (mode === "shared") return "全绑定（共享）";
    if (mode === "service") return "服务（无绑定）";
    return mode === "exclusive" ? "独占绑定" : mode;
};

export const renderModulePage = async (ctx: PanelCtx, moduleId: string): Promise<void> => {
    let modules: ModuleView[] = [];
    try {
        modules = await AppService.ListModules() as unknown as ModuleView[];
    } catch (err) {
        toast(String(err));
    }
    const m = modules.find((x) => x.id === moduleId);
    // 中菜单栏是模组页入口：绑定给我的、共享类选中勾了我的、或我使用其门的门模组都能进。
    const memberOfTheirs = !!m && (m.members || []).includes(ctx.slug);
    const usable = !!m && (!!m.boundToMe || memberOfTheirs || !!m.gateUse);
    if (!m || !usable) {
        toast("当前智能体还不能进入这个模组页：绑定/选中/使用该门后，中菜单才会出现入口");
        ctx.navigate("mods");
        return;
    }

    ctx.title.textContent = m.name || m.id;
    const runText = !m.enabled ? "未启用" : m.running ? "已启用 · 运行中" : "已启用 · 未启动";
    ctx.desc.textContent = `v${m.version || "?"} · ${modeText(m)} · ${runText}`;

    const reload = (): Promise<void> => renderModulePage(ctx, moduleId);
    // 「启用」只管是否接入体系，不拉起进程；进程用单独的「启动」/「停止」。
    ctx.pageActions.innerHTML = `
        <button class="btn ${m.enabled ? "ghost" : "primary"}" id="mod-enable">${m.enabled ? "停用" : "启用"}</button>
        ${m.enabled
            ? (m.running
                ? `<button class="btn ghost" id="mod-stop">停止</button>`
                : `<button class="btn ghost" id="mod-start">启动</button>`)
            : ""}
        <button class="btn ghost" id="mod-test" title="按 P2 验收脚本调用 health / detail / run">测试调用</button>`;
    ctx.pageActions.querySelector<HTMLButtonElement>("#mod-enable")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        try {
            await AppService.SetModuleEnabled(m.id, !m.enabled);
            toast(!m.enabled ? "已启用；需要运行请再点“启动”" : "已停用（进程已停）");
            window.dispatchEvent(new CustomEvent("bab:modules-changed"));
            await reload();
        } catch (err) {
            btn.disabled = false;
            toast(String(err));
        }
    });
    ctx.pageActions.querySelector<HTMLButtonElement>("#mod-start")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        try {
            await AppService.StartModule(m.id);
            toast("已启动");
            window.dispatchEvent(new CustomEvent("bab:modules-changed"));
            await reload();
        } catch (err) {
            btn.disabled = false;
            toast(String(err));
        }
    });
    ctx.pageActions.querySelector<HTMLButtonElement>("#mod-stop")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        try {
            await AppService.StopModule(m.id);
            toast("已停止；仍保持启用");
            window.dispatchEvent(new CustomEvent("bab:modules-changed"));
            await reload();
        } catch (err) {
            btn.disabled = false;
            toast(String(err));
        }
    });

    ctx.pageActions.querySelector<HTMLButtonElement>("#mod-test")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        const box = ctx.body.querySelector<HTMLElement>("#mod-rpc");
        if (box) box.innerHTML = `<div class="card mod-section"><p class="card-desc">正在调用 health / detail / run…</p></div>`;
        try {
            const results = await AppService.ModuleTest(m.id) as unknown as ModuleCallResult[];
            if (box) {
                box.innerHTML = `
                    <div class="card mod-section">
                        <h3 class="card-title">测试调用</h3>
                        <p class="card-desc">P2 验收脚本：health → detail → run；失败项后面会写清原因。</p>
                        ${results.map((r) => `
                            <div class="rpc-line ${r.ok ? "ok" : "bad"}">
                                <span class="rpc-verb">${esc(r.verb)}</span>
                                <span class="rpc-state">${r.ok ? "ok" : "失败"}</span>
                                <span class="rpc-ms">${r.latencyMs} ms</span>
                            </div>
                            ${r.ok
                                ? (r.result && Object.keys(r.result).length ? `<pre class="rpc-body">${esc(JSON.stringify(r.result, null, 2))}</pre>` : "")
                                : `<p class="rpc-err">${esc(r.error || "")}</p>`}`).join("")}
                    </div>`;
            }
            window.dispatchEvent(new CustomEvent("bab:modules-changed"));
        } catch (err) {
            if (box) box.innerHTML = `<div class="card mod-section"><p class="rpc-err">${esc(String(err))}</p></div>`;
        } finally {
            btn.disabled = false;
        }
    });

    // 栏顺序由清单 page 声明；没声明的按默认顺序补齐，运行时加的栏接在最后。
    const runtime = await AppService.ModulePageSlots(m.id) as unknown as ModuleSlotView[];
    const viewHtml: Record<string, string> = {};
    for (const v of m.views || []) {
        if ((v.kind || "html").toLowerCase() !== "html") continue;
        try {
            viewHtml[v.key] = await AppService.ModuleViewHTML(m.id, v.key);
        } catch {
            viewHtml[v.key] = "";
        }
    }
    const layout = buildModulePageHtml(m, runtime, viewHtml);
    ctx.body.innerHTML = `
        ${layout.identity}
        ${layout.sections.map((s) => s.html).join("")}`;

    const mount = async (id: string, fn: (el: HTMLElement) => Promise<void>): Promise<void> => {
        const el = ctx.body.querySelector<HTMLElement>(`#${id}`);
        if (!el) return;
        try {
            await fn(el);
        } catch (err) {
            // 一栏挂载失败不能拖死后面所有栏（尤其是按钮绑定）。
            console.error(`mount ${id} failed`, err);
            el.innerHTML = `<div class="card mod-section"><p class="rpc-err">这一栏加载失败：${esc(String(err))}</p></div>`;
        }
    };
    // 先绑页面级按钮，再挂各栏：任一栏挂载慢或抛错都不能拖死「移除」。
    // 运行时加栏（AddModulePageSlot）只在作者用 API/脚本时出现，用户页面不放「加一栏」。
    ctx.body.querySelectorAll<HTMLButtonElement>("[data-remove-slot]").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const slot = btn.dataset.removeSlot || "";
            btn.disabled = true;
            try {
                await AppService.RemoveModulePageSlot(m.id, slot);
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
    });
    await mount("mod-functions", (el) => mountFunctionArea(el, m.id, m, reload));
    await mount("mod-context", (el) => mountModuleContext(el, m.id));
    await mount("mod-config", (el) => mountModuleSettings(el, m.id, reload));
    await mount("mod-log", (el) => mountModuleLog(el, m.id));
    await mount("mod-conversations", (el) => mountModuleConversations(el, m.id));
    await mount("mod-actions", (el) => mountModuleActions(el, m.id));
    await mount("mod-audit", (el) => mountModuleAudit(el, m.id));
};

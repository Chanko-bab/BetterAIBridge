// #控制面板 · #模组页
// 模组页（动态页）：第一栏永远是宿主渲染的固定信息；之后默认展示
// 功能/对象与配置，日志/调试等按需展开。作者声明 page 时按精确清单排列其余栏。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";
import {mountModuleAudit} from "./audit";
import {mountModuleActions} from "./actions";
import {mountModuleConversations} from "./conversations";
import {mountModuleLog} from "./log";
import {mountModuleSettings} from "./settings";
import {mountFunctionArea} from "./functions";
import {mountModuleContext} from "./context";
import {mountModuleViews} from "./views";
import {buildModulePageHtml, compactAdvancedSlots, modeText} from "./page_layout";
import type {PanelCtx} from "../shell/shell";
import type {ModuleCallResult, ModuleSlotView, ModuleView} from "../shell/types";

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
    const runText = m.running ? "运行中" : "未运行";
    ctx.desc.textContent = `v${m.version || "?"} · ${modeText(m)} · ${runText}`;

    const reload = (): Promise<void> => renderModulePage(ctx, moduleId);
    // 页头只有一个主开关：启用 = 开启并拉起，后端等 health 成功才落盘；失败整次回滚。
    ctx.pageActions.innerHTML = `
        <button class="btn ${m.running ? "ghost" : "primary"}" id="mod-enable">${m.running ? "停用" : "启用"}</button>`;
    ctx.pageActions.querySelector<HTMLButtonElement>("#mod-enable")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        try {
            if (m.running) {
                await AppService.DisableModule(m.id);
                toast("已停用");
            } else {
                await AppService.EnableModule(m.id);
                toast("已启用并启动");
            }
            window.dispatchEvent(new CustomEvent("bab:modules-changed"));
            await reload();
        } catch (err) {
            btn.disabled = false;
            toast(String(err));
        }
    });

    const runtime = await AppService.ModulePageSlots(m.id) as unknown as ModuleSlotView[];
    const viewHtml: Record<string, string> = {};
    for (const v of m.views || []) {
        if ((v.kind || "html").toLowerCase() !== "html") continue;
        try {
            viewHtml[v.key] = await AppService.ModuleViewHTML(m.id, v.key);
        } catch (err) {
            viewHtml[v.key] = `<!doctype html><meta charset="utf-8"><p style="font:13px sans-serif;color:#b3261e;padding:12px">视图读取失败：${esc(String(err))}</p>`;
        }
    }
    const layout = buildModulePageHtml(m, runtime, viewHtml);
    const compact = !Array.isArray(m.page) || m.page.length === 0;
    const core: typeof layout.sections = [];
    const advanced: typeof layout.sections = [];
    for (const s of layout.sections) {
        if (compact && compactAdvancedSlots.has(s.id)) advanced.push(s);
        else core.push(s);
    }
    const devFold = `<details class="mod-fold mod-dev" data-testid="module-dev-fold">
        <summary>开发与诊断</summary>
        <div class="card mod-section">
            <div class="mod-dev-head"><span class="mod-note">调用健康检查与功能接口，仅用于开发排查。</span>
            <button class="btn ghost" id="mod-test" title="按 health / detail / run 调用一次">测试调用</button></div>
            <div id="mod-rpc-results"></div>
        </div>
    </details>`;
    const moreFold = advanced.length
        ? `<details class="mod-fold mod-more" data-testid="module-more-fold">
            <summary>更多</summary>
            <div class="mod-fold-body">${advanced.map((s) => s.html).join("")}</div>
          </details>`
        : "";
    ctx.body.innerHTML = `
        ${layout.identity}
        ${core.map((s) => s.html).join("")}
        ${moreFold}
        ${devFold}`;

    let mounted = false;
    const mount = async (id: string, fn: (el: HTMLElement) => Promise<void>): Promise<void> => {
        const el = ctx.body.querySelector<HTMLElement>(`#${id}`);
        if (!el || el.dataset.bound === "1") return;
        el.dataset.bound = "1";
        try {
            await fn(el);
        } catch (err) {
            // 一栏挂载失败不能拖死后面所有栏（尤其是按钮绑定）。
            console.error(`mount ${id} failed`, err);
            el.innerHTML = `<div class="card mod-section"><p class="rpc-err">这一栏加载失败：${esc(String(err))}</p></div>`;
        }
    };

    const mountCore = async (): Promise<void> => {
        await mount("mod-functions", (el) => mountFunctionArea(el, m.id, m, reload));
        await mount("mod-config", (el) => mountModuleSettings(el, m.id, reload));
    };
    const mountAdvanced = async (): Promise<void> => {
        if (mounted) return;
        mounted = true;
        await mount("mod-context", (el) => mountModuleContext(el, m.id));
        await mount("mod-log", (el) => mountModuleLog(el, m.id));
        await mount("mod-conversations", (el) => mountModuleConversations(el, m.id));
        await mount("mod-actions", (el) => mountModuleActions(el, m.id));
        await mount("mod-audit", (el) => mountModuleAudit(el, m.id));
    };

    // 先绑测试按钮，再挂各栏：任一栏慢都不影响主按钮。
    ctx.body.querySelector<HTMLButtonElement>("#mod-test")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        const box = ctx.body.querySelector<HTMLElement>("#mod-rpc-results");
        if (box) box.innerHTML = `<p class="card-desc">正在调用 health / detail / run…</p>`;
        try {
            const results = await AppService.ModuleTest(m.id) as unknown as ModuleCallResult[];
            if (box) {
                box.innerHTML = results.map((r) => `
                    <div class="rpc-line ${r.ok ? "ok" : "bad"}">
                        <span class="rpc-verb">${esc(r.verb)}</span>
                        <span class="rpc-state">${r.ok ? "ok" : "失败"}</span>
                        <span class="rpc-ms">${r.latencyMs} ms</span>
                    </div>
                    ${r.ok
                        ? (r.result && Object.keys(r.result).length ? `<pre class="rpc-body">${esc(JSON.stringify(r.result, null, 2))}</pre>` : "")
                        : `<p class="rpc-err">${esc(r.error || "")}</p>`}`).join("");
            }
            window.dispatchEvent(new CustomEvent("bab:modules-changed"));
        } catch (err) {
            if (box) box.innerHTML = `<p class="rpc-err">${esc(String(err))}</p>`;
        } finally {
            btn.disabled = false;
        }
    });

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

    if (!compact) {
        // 作者精确声明的 page：全部直接可见，并按原顺序挂载。
        await mountCore();
        await mountAdvanced();
    } else {
        await mountCore();
        const folds = ctx.body.querySelectorAll<HTMLDetailsElement>("details.mod-fold");
        folds.forEach((fold) => {
            fold.addEventListener("toggle", () => {
                if (fold.open) void mountAdvanced();
            });
        });
    }

    // 视图加载器统一处理懒加载、两帧延迟赋值、加载/超时/重试和刷新。
    mountModuleViews(ctx.body);
};

// 模组页（动态页）：某个「已绑定」PBAB 自己的信息、配置与日志。
// 装卸与绑定只发生在 PBAB 页；这一页只服务这个模组本身。
// 功能区界面待定，先留占位说明，不擅自排版。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import {mountModuleLog} from "./log";
import {mountModuleSettings} from "./settings";
import {mountFunctionArea} from "./functions";
import type {PanelCtx} from "../shell";
import type {ModuleView} from "../types";

const modeText = (view: ModuleView): string => {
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
    const usable = !!m && (!!m.boundToMe || (m.mode || "").toLowerCase() === "shared");
    if (!m || !usable) {
        toast("未绑定的 PBAB 没有自己的页，先去 PBAB 页绑定");
        ctx.navigate("mods");
        return;
    }

    ctx.title.textContent = m.name || m.id;
    ctx.desc.textContent = `v${m.version || "?"} · ${modeText(m)} · ${m.running ? "运行中" : "未运行"}`;

    const reload = (): Promise<void> => renderModulePage(ctx, moduleId);
    // 右上角单开关：启用 = 参与体系（未运行会顺手拉起）；停止只留给调试。
    ctx.pageActions.innerHTML = `
        <button class="btn ${m.enabled ? "ghost" : "primary"}" id="mod-enable">${m.enabled ? "停用" : "启用"}</button>
        ${m.running
            ? `<button class="btn ghost" id="mod-stop">停止进程</button>`
            : `<button class="btn ghost" id="mod-start">启动进程</button>`}`;
    ctx.pageActions.querySelector<HTMLButtonElement>("#mod-enable")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        try {
            await AppService.SetModuleEnabled(m.id, !m.enabled);
            toast(!m.enabled ? "已启用" : "已停用");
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
            toast("PBAB 已启动");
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
            toast("PBAB 已停止");
            window.dispatchEvent(new CustomEvent("bab:modules-changed"));
            await reload();
        } catch (err) {
            btn.disabled = false;
            toast(String(err));
        }
    });

    const rows: Array<[string, string]> = [
        ["作者", m.author?.name || "未知"],
        ["版本", `v${m.version || "?"}`],
        ["绑定方式", modeText(m)],
        ["注册策略", m.registration === "auto" ? "自动生效" : "等用户批准"],
        ["安装目录", m.dir || ""],
    ];
    if (m.appRequired) rows.push(["要求启动器版本", `${m.appRequired}${m.appOk ? "" : "（不匹配）"}`]);
    if (m.port) rows.push(["端口", String(m.port)]);
    if (m.running && m.pid) rows.push(["进程", `PID ${m.pid}`]);

    // 栏型顺序交给作者；没写就按默认顺序。空 section 由挂载函数自己渲染“空态”。
    const slots = (m.page || []).filter((p) => ["functions", "config", "log"].includes(p.slot));
    const order = slots.length ? slots.map((p) => p.slot) : ["functions", "config", "log"];
    const sections: Record<string, string> = {
        functions: `<section id="mod-functions"></section>`,
        config: `<section id="mod-config"></section>`,
        log: `<section id="mod-log"></section>`,
    };

    ctx.body.innerHTML = `
        <div class="card mod-section">
            <h3 class="card-title">信息</h3>
            ${m.description ? `<p class="mod-desc">${esc(m.description)}</p>` : ""}
            <dl class="mod-info">
                ${rows.map(([k, v]) => `<div class="mod-info-row"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}
            </dl>
        </div>
        ${order.map((slot) => sections[slot]).join("")}`;

    await mountFunctionArea(ctx.body.querySelector<HTMLElement>("#mod-functions")!, m.id, m, reload);
    await mountModuleSettings(ctx.body.querySelector<HTMLElement>("#mod-config")!, m.id, reload);
    await mountModuleLog(ctx.body.querySelector<HTMLElement>("#mod-log")!, m.id);
};

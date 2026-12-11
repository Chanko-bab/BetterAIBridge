// 模组页（动态页）：某个「已绑定」PBAB 自己的信息、配置与日志。
// 装卸与绑定只发生在 PBAB 页；这一页只服务这个模组本身。
// 功能区界面待定，先留占位说明，不擅自排版。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import {mountModuleLog} from "./log";
import {mountModuleSettings} from "./settings";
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
    ctx.pageActions.innerHTML = m.running
        ? `<button class="btn ghost" id="mod-stop">停止</button>`
        : `<button class="btn" id="mod-start">启动</button>`;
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
        ["版本", `v${m.version || "?"}`],
        ["绑定方式", modeText(m)],
        ["安装目录", m.dir || ""],
    ];
    if (m.appRequired) rows.push(["要求启动器版本", `${m.appRequired}${m.appOk ? "" : "（不匹配）"}`]);
    if (m.port) rows.push(["端口", String(m.port)]);
    if (m.running && m.pid) rows.push(["进程", `PID ${m.pid}`]);

    ctx.body.innerHTML = `
        <div class="card mod-section">
            <h3 class="card-title">信息</h3>
            ${m.description ? `<p class="mod-desc">${esc(m.description)}</p>` : ""}
            <dl class="mod-info">
                ${rows.map(([k, v]) => `<div class="mod-info-row"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}
            </dl>
        </div>
        <section id="mod-config"></section>
        <section id="mod-log"></section>
        <div class="card mod-section">
            <h3 class="card-title">功能</h3>
            <p class="mod-note">这个 PBAB 声明了 ${(m.functions || []).length} 个功能。功能区的界面待定，先不在这里展开。</p>
        </div>`;

    await mountModuleSettings(ctx.body.querySelector<HTMLElement>("#mod-config")!, m.id, reload);
    await mountModuleLog(ctx.body.querySelector<HTMLElement>("#mod-log")!, m.id);
};

// #控制面板 · #设置
// 设置页的上下文：PanelCtx 之外只多两件事——
// agent 需要可写（换头像后替换），以及一个 reload 用来整页重渲染。
import type {PanelCtx} from "../shell/shell";
import type {AgentView} from "../shell/types";

export type SettingsCtx = {
    body: HTMLElement;
    pageActions: HTMLElement;
    runtime: PanelCtx["runtime"];
    name: string;
    slug: string;
    get agent(): AgentView | null | undefined;
    set agent(v: AgentView | null | undefined);
    reload(): void;
};

export const makeSettingsCtx = (ctx: PanelCtx, reload: () => void): SettingsCtx => ({
    body: ctx.body,
    pageActions: ctx.pageActions,
    runtime: ctx.runtime,
    name: ctx.name,
    slug: ctx.slug,
    get agent() {
        return ctx.agent;
    },
    set agent(v) {
        ctx.agent = v;
    },
    reload,
});

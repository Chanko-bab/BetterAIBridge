// #控制面板 · #模组
// 「换选」浮层：门模组专用——选哪些智能体改走这扇门的新实现。
// 没被选中的智能体继续走BAB 的默认槽位（系统门 / 占位门未开放）。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";
import {selectionConfirmText, type CurrentAgent} from "./confirm";
import type {AgentView, GateView, ModuleView} from "../shell/types";

let closeCurrent: (() => void) | null = null;

const place = (pop: HTMLElement, anchor: HTMLElement): void => {
    const r = anchor.getBoundingClientRect();
    const width = 320;
    const left = Math.min(window.innerWidth - width - 12, Math.max(12, r.right - width));
    pop.style.width = `${width}px`;
    pop.style.left = `${left}px`;
    const below = r.bottom + 8;
    const estHeight = 340;
    pop.style.top = `${below + estHeight > window.innerHeight - 12 ? Math.max(12, r.top - estHeight - 8) : below}px`;
};

export const openGateSelect = async (anchor: HTMLElement, m: ModuleView, onDone: () => void, currentAgent?: CurrentAgent): Promise<void> => {
    closeCurrent?.();
    let gates: GateView[] = [];
    let agents: AgentView[] = [];
    try {
        gates = (await AppService.ModuleGates(m.id)) as unknown as GateView[];
        agents = (await AppService.ListAgents()) as unknown as AgentView[];
    } catch (err) {
        toast(String(err));
        return;
    }
    if (!gates.length) {
        toast("这个模组没有声明门");
        return;
    }
    // 一个门模组可能声明多扇门；换选的是“这个门模组的使用者”，统一应用到它声明的所有门。
    const current = new Set(gates.flatMap((g) => g.adopted || []));
    const slotText = gates.map((g) => `${g.name}（${g.slot === "system" ? "系统门" : "占位门"}）`).join("、");
    const boxes = agents.length
        ? agents.map((a) => `<label class="sel-agent"><input type="checkbox" value="${esc(a.slug)}" ${current.has(a.slug) ? "checked" : ""}><span>${esc(a.name || a.slug)}</span><span class="sel-slug">${esc(a.slug)}</span></label>`).join("")
        : `<p class="mod-note">BAB 里还没有智能体。先去创建或导入一个，再回来换选。</p>`;
    const occupiedByOther = gates.some((g) => g.occupied && g.owner !== m.id);
    const occupied = gates.some((g) => g.occupied)
        ? (gates.filter((g) => g.occupied).map((g) => `${g.name} 由「${g.owner || ""}」提供`).join("；"))
        : "当前没有占有者";
    const conflictNote = occupiedByOther
        ? `<p class="mod-note">其中一扇门已被别的门模组占用。启动本模组会被拦下——先停止那边的门模组，再来换选。</p>`
        : "";
    const foot = `<button class="btn ghost" data-all="1">全选</button>
            <button class="btn ghost" data-none="1">清空</button>
            <span class="sel-spacer"></span>
            <button class="btn ghost" data-cancel="1">取消</button>
            <button class="btn" data-save="1" data-testid="gate-adopt-save">保存换选</button>`;

    const pop = document.createElement("div");
    pop.className = "sel-pop";
    pop.setAttribute("data-testid", "gate-adopt-popover");
    pop.innerHTML = `
        <div class="sel-head">
            <b>换选：谁走「${esc(m.name || m.id)}」</b>
            <span class="sel-close" title="关闭">×</span>
        </div>
        <p class="sel-hint">${esc(slotText)} · ${esc(occupied)}。勾选的智能体改走「${esc(m.name || m.id)}」；没勾的走默认槽位（占位门没有默认实现，会不可用）。</p>
        ${conflictNote}
        <div class="sel-list">${boxes}</div>
        <div class="sel-foot">${foot}</div>`;
    document.body.appendChild(pop);
    place(pop, anchor);

    const close = (): void => {
        pop.remove();
        document.removeEventListener("mousedown", outside, true);
        document.removeEventListener("keydown", onKey, true);
        closeCurrent = null;
    };
    const outside = (ev: MouseEvent): void => {
        if (!pop.contains(ev.target as Node) && !anchor.contains(ev.target as Node)) close();
    };
    const onKey = (ev: KeyboardEvent): void => {
        if (ev.key === "Escape") close();
    };
    closeCurrent = close;
    document.addEventListener("mousedown", outside, true);
    document.addEventListener("keydown", onKey, true);

    pop.querySelector(".sel-close")?.addEventListener("click", close);
    pop.querySelector("[data-cancel]")?.addEventListener("click", close);
    pop.querySelector("[data-all]")?.addEventListener("click", () => {
        pop.querySelectorAll<HTMLInputElement>(".sel-list input[type=checkbox]").forEach((i) => (i.checked = true));
    });
    pop.querySelector("[data-none]")?.addEventListener("click", () => {
        pop.querySelectorAll<HTMLInputElement>(".sel-list input[type=checkbox]").forEach((i) => (i.checked = false));
    });
    pop.querySelector("[data-save]")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        const slugs = Array.from(pop.querySelectorAll<HTMLInputElement>(".sel-list input[type=checkbox]:checked")).map((i) => i.value);
        const agent = currentAgent || {slug: "", name: "当前智能体"};
        const wasUsing = gates.some((g) => (g.adopted || []).includes(agent.slug));
        const stillUsing = slugs.includes(agent.slug);
        if (!window.confirm(selectionConfirmText(m.name || m.id, agent, wasUsing, stillUsing, true))) return;
        btn.disabled = true;
        try {
            for (const g of gates) {
                await AppService.SetGateAdopters(g.name, slugs);
            }
            toast(slugs.length ? `已换选 ${slugs.length} 个智能体` : "已清空：未选使用者走默认槽位");
            close();
            onDone();
        } catch (err) {
            btn.disabled = false;
            toast(String(err));
        }
    });
};

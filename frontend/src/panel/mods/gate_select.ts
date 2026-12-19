// 「换选」浮层：门模组专用——选哪些智能体改走这扇门的新实现。
// 没被选中的智能体继续走启动器的默认槽位（系统门 / 占位门未开放）。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import type {AgentView, GateView, ModuleView} from "../types";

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

export const openGateSelect = async (anchor: HTMLElement, m: ModuleView, onDone: () => void): Promise<void> => {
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
    const gate = gates[0];
    const selectable = gate.slot === "system";
    const current = new Set(gate.adopted || []);
    const slotText = gate.slot === "system" ? "系统门（启动器自带实现）" : "占位门（还没有实现）";
    const boxes = !selectable
        ? `<p class="mod-note">占位门不能换选：现在没有系统实现；装上一扇声明同名门的门模组后，它自动对全员生效。</p>`
        : agents.length
            ? agents.map((a) => `<label class="sel-agent"><input type="checkbox" value="${esc(a.slug)}" ${current.has(a.slug) ? "checked" : ""}><span>${esc(a.name || a.slug)}</span><span class="sel-slug">${esc(a.slug)}</span></label>`).join("")
            : `<p class="mod-note">启动器里还没有智能体。先去创建或导入一个，再回来换选。</p>`;
    const occupiedByOther = gate.occupied && gate.owner !== m.id;
    const occupied = gate.occupied
        ? occupiedByOther ? `目前由「${esc(gate.owner || "")}」提供` : "本模组正在提供"
        : "当前没有占有者";
    const conflictNote = occupiedByOther
        ? `<p class="mod-note">这扇门现在由「${esc(gate.owner || "")}」占用。启用本模组会被拦下——先停用那边的门模组，再来换选。</p>`
        : "";
    const foot = selectable
        ? `<button class="btn ghost" data-all="1">全选</button>
            <button class="btn ghost" data-none="1">清空</button>
            <span class="sel-spacer"></span>
            <button class="btn ghost" data-cancel="1">取消</button>
            <button class="btn" data-save="1" data-testid="gate-adopt-save">保存换选</button>`
        : `<span class="sel-spacer"></span><button class="btn ghost" data-cancel="1">关闭</button>`;

    const pop = document.createElement("div");
    pop.className = "sel-pop";
    pop.setAttribute("data-testid", "gate-adopt-popover");
    pop.innerHTML = `
        <div class="sel-head">
            <b>${selectable ? "换选：谁走门" : "门说明"}「${esc(gate.name)}」</b>
            <span class="sel-close" title="关闭">×</span>
        </div>
        <p class="sel-hint">${esc(slotText)} · ${esc(occupied)}。${selectable ? `勾选的智能体改走「${esc(m.name || m.id)}」；没勾的继续走默认槽位。` : ""}</p>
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
        btn.disabled = true;
        try {
            await AppService.SetGateAdopters(gate.name, slugs);
            toast(slugs.length ? `已换选 ${slugs.length} 个智能体` : "已清空：全员走默认槽位");
            close();
            onDone();
        } catch (err) {
            btn.disabled = false;
            toast(String(err));
        }
    });
};

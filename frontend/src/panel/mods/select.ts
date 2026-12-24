// #控制面板 · #模组
// 「选中」浮层：共享类模组的成员多选，锚在 PBAB 行旁边。
// 只负责勾选与回写；选中后谁能在中菜单栏看到该模组，由 Go 的 members + 菜单过滤决定。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";
import {selectionConfirmText, type CurrentAgent} from "./confirm";
import type {AgentView, ModuleView} from "../shell/types";

let closeCurrent: (() => void) | null = null;

const place = (pop: HTMLElement, anchor: HTMLElement): void => {
    const r = anchor.getBoundingClientRect();
    const width = 300;
    const left = Math.min(window.innerWidth - width - 12, Math.max(12, r.right - width));
    pop.style.width = `${width}px`;
    pop.style.left = `${left}px`;
    const below = r.bottom + 8;
    const estHeight = 320;
    pop.style.top = `${below + estHeight > window.innerHeight - 12 ? Math.max(12, r.top - estHeight - 8) : below}px`;
};

export const openSelectPopover = async (anchor: HTMLElement, m: ModuleView, onDone: () => void, currentAgent?: CurrentAgent): Promise<void> => {
    closeCurrent?.();
    const pop = document.createElement("div");
    pop.className = "sel-pop";
    const current = new Set(m.members || []);
    let agents: AgentView[] = [];
    try {
        agents = (await AppService.ListAgents()) as unknown as AgentView[];
    } catch (err) {
        toast(String(err));
        return;
    }
    const boxes = agents.length
        ? agents.map((a) => `<label class="sel-agent"><input type="checkbox" value="${esc(a.slug)}" ${current.has(a.slug) ? "checked" : ""}><span>${esc(a.name || a.slug)}</span><span class="sel-slug">${esc(a.slug)}</span></label>`).join("")
        : `<p class="mod-note">BAB 里还没有智能体。先去创建或导入一个，再回来选中。</p>`;
    pop.innerHTML = `
        <div class="sel-head">
            <b>选中「${esc(m.name || m.id)}」</b>
            <span class="sel-close" title="关闭">×</span>
        </div>
        <p class="sel-hint">勾选的智能体会在它的中菜单栏看到这个模组页；共用/共处只差运行时，选中动作一样。</p>
        <div class="sel-list">${boxes}</div>
        <div class="sel-foot">
            <button class="btn ghost" data-all="1">全选</button>
            <button class="btn ghost" data-none="1">清空</button>
            <span class="sel-spacer"></span>
            <button class="btn ghost" data-cancel="1">取消</button>
            <button class="btn" data-save="1">保存选中</button>
        </div>`;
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
        const wasUsing = current.has(agent.slug);
        const stillUsing = slugs.includes(agent.slug);
        if (!window.confirm(selectionConfirmText(m.name || m.id, agent, wasUsing, stillUsing))) return;
        btn.disabled = true;
        try {
            await AppService.SetModuleMembers(m.id, slugs);
            toast(slugs.length ? `已选中 ${slugs.length} 个智能体` : "已清空选中");
            close();
            onDone();
        } catch (err) {
            btn.disabled = false;
            toast(String(err));
        }
    });
};

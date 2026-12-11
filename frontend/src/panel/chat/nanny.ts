// 保姆栏：只放「要你动手」和「出问题」的事，空栏就是正常。
// 数据由后端推 nanny:facts，不再每 5 秒问一遍。

import {AppService} from "../../../bindings/betteraibridge";
import {Events} from "@wailsio/runtime";
import {esc, toast} from "../core";
import type {NannyFact} from "../types";

export const mountNanny = (stage: HTMLElement, logEl: HTMLElement, openBtn: HTMLButtonElement): void => {
    let facts: NannyFact[] = [];

    const paint = () => {
        if (facts.length === 0) {
            logEl.innerHTML = "";
            return;
        }
        logEl.innerHTML = facts.map((f) => `
            <div class="nanny-item level-${esc(f.level)}">
                <span class="nanny-dot"></span>
                <div class="nanny-text">
                    <strong>${esc(f.title)}</strong>
                    ${f.note ? `<span>${esc(f.note)}</span>` : ""}
                </div>
            </div>`).join("");
    };

    const load = async () => {
        try {
            const list = await AppService.NannyFacts() as unknown as NannyFact[];
            facts = Array.isArray(list) ? list : [];
            paint();
        } catch { /* 内核还没起来时静默，等推送 */ }
    };
    void load();

    Events.On("nanny:facts", (ev: { data?: unknown }) => {
        const list = ev?.data as NannyFact[];
        facts = Array.isArray(list) ? list : [];
        paint();
    });

    const toggle = () => {
        const collapsed = stage.classList.toggle("nanny-collapsed");
        openBtn.textContent = collapsed ? "保" : "收起";
        openBtn.title = collapsed ? "展开保姆栏" : "收起保姆栏";
        openBtn.classList.toggle("active", !collapsed);
    };
    openBtn.addEventListener("click", toggle);

    document.getElementById("nanny-clear")!.addEventListener("click", async () => {
        try {
            await AppService.DismissNannyFacts();
        } catch { /* 清不掉也别弹错，下一轮状态变了还会再来 */ }
        facts = [];
        paint();
        toast("保姆栏已清空");
    });
};

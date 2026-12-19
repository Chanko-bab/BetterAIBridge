import {AppService} from "../../bindings/betteraibridge";
import {esc, pageErrorCard} from "./core";
import type {PanelCtx} from "./shell";
import type {RelationCardView} from "./types";

// 「关系网」页：按对象记的印象，只读。
// 红线：这是智能体本机记忆，模组没有入口；页面也不提供编辑。
export async function renderRelationsPage(ctx: PanelCtx): Promise<void> {
    const body = ctx.body;
    body.innerHTML = `<div class="card"><div id="rel-body" class="mod-note">读取中…</div></div>`;
    const relBody = body.querySelector<HTMLElement>("#rel-body")!;

    try {
        const cards = (await AppService.RelationCards()) as unknown as RelationCardView[];
        if (!cards || cards.length === 0) {
            relBody.textContent = "还没有对象印象。";
        } else {
            relBody.innerHTML = `<div class="rel-list">${cards.map((c) => relRow(c)).join("")}</div>`;
        }
    } catch (err) {
        relBody.innerHTML = pageErrorCard("关系网", err);
    }
}

function relRow(card: RelationCardView): string {
    const facts = (card.facts || []).slice(0, 4).map((f) =>
        `${esc(f.k)}${f.v ? "：" + esc(f.v) : ""}`).join("、");
    const seen = (card.lastSeenAt || "").slice(0, 10);
    const bits = [card.relation && `关系：${esc(card.relation)}`, card.feel && `感觉：${esc(card.feel)}`, facts && `知道：${facts}`, seen && `最近：${esc(seen)}`]
        .filter(Boolean).join(" · ");
    return `<div class="rel-row"><span class="rel-name">${esc(card.display || card.id)}</span><span class="rel-kind">${esc(card.kind || "")}</span><span class="rel-bits">${bits || ""}</span></div>`;
}

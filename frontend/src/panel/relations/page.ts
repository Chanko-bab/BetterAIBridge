// #控制面板 · #关系网
import {AppService} from "../../../bindings/betteraibridge";
import {esc, pageErrorCard} from "../shell/core";
import type {PanelCtx} from "../shell/shell";

// 「关系网」页：内容就是智能体回复对象时的“功能对象提示词”。
// 后端用唯一 relationObjectContent 生成 content；这里只原样渲染，不再合并/重拼字段，
// 也不显示类型徽章、位置数量、位置胶囊或“最近见到”。
// 只读：无编辑/锁定/删除/新建；用户不是关系网对象。

export type RelationCardView = {
    id: string;
    display: string;
    kind?: string;
    /** 后端唯一生成器给的整段关系内容（= 功能对象提示词）。 */
    content?: string;
};

const RELATIONS_STYLE_ID = "relations-v2-css";
const RELATIONS_STYLE_HREF = "/relations-v2.css";

/** 页面专用样式：不改 index.html/style.css，进入关系网时按需挂一次。 */
export function ensureRelationsStyles(): void {
    if (typeof document === "undefined") return;
    if (document.getElementById(RELATIONS_STYLE_ID)) return;
    if (document.querySelector(`link[href="${RELATIONS_STYLE_HREF}"]`)) return;
    const link = document.createElement("link");
    link.id = RELATIONS_STYLE_ID;
    link.rel = "stylesheet";
    link.href = RELATIONS_STYLE_HREF;
    document.head.appendChild(link);
}

/** 关系网只展示非用户对象（用户身份/关系在创建时的人格与关系提示词里）。 */
export function relationVisibleCards(cards: RelationCardView[]): RelationCardView[] {
    return (cards || []).filter((c) => {
        const id = String(c.id || "").trim();
        const kind = String(c.kind || "").trim();
        return !(id.startsWith("user:") || kind === "user");
    });
}

/** 一条对象块：对象内容由后端 content 原样给出；前端不再拼第二份。 */
export function relationBarHtml(card: RelationCardView): string {
    const name = (card.display || card.id || "").trim() || "对象";
    const content = (card.content || "").trim() || `对象：${name}`;
    return `<section class="rel2-bar" data-object-id="${esc(card.id || "")}" aria-label="${esc(name)}">
<div class="rel2-content">${esc(content)}</div>
</section>`;
}

export function relationBarsHtml(cards: RelationCardView[]): string {
    return relationVisibleCards(cards).map((c) => relationBarHtml(c)).join("\n");
}

/** 空态：一条全宽空态通栏（不摆多条空白假栏；不出现「新建」）。 */
export function relationEmptyHtml(): string {
    return `<section class="rel2-bar rel2-bar--empty" aria-label="空">
<p class="rel2-empty-title">还没有认识的人。</p>
<p class="rel2-empty-text">和 TA 聊过之后，会自动记在这里。</p>
</section>`;
}

export async function renderRelationsPage(ctx: PanelCtx): Promise<void> {
    ensureRelationsStyles();
    const body = ctx.body;
    // #rel2-body 本身是 .rel2-page：对象块直接成为它的子元素，24px 栏距才真正生效。
    body.innerHTML = `<div id="rel2-body" class="rel2-page rel2-note">读取中…</div>`;
    const relBody = body.querySelector<HTMLElement>("#rel2-body")!;

    try {
        const rawCards = (await AppService.RelationCards()) as unknown as RelationCardView[];
        const cards = relationVisibleCards(rawCards || []);
        relBody.className = "rel2-page";
        relBody.innerHTML = cards.length > 0 ? relationBarsHtml(cards) : relationEmptyHtml();
    } catch (err) {
        relBody.className = "rel2-page";
        relBody.innerHTML = pageErrorCard("关系网", err);
    }
}

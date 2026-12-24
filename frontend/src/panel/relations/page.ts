// #控制面板 · #关系网
import {AppService} from "../../../bindings/betteraibridge";
import {esc, pageErrorCard} from "../shell/core";
import type {PanelCtx} from "../shell/shell";

// 「关系网」页（R1）：按对象分栏，一个对象一条全宽横向通栏、上下堆叠；栏内是该对象
// 在各 [模组][功能] 位置的位置片卡片横排（同主页智能体卡片排法：safe center）。
// 只读：无编辑/锁定/删除/新建；用户修改先不做。红线：这是智能体本机记忆，模组没有入口。

export type RelationFactView = {k: string; v?: string; at?: string; source?: string; hubId?: string};
export type RelationSliceView = {
    module?: string;
    instance?: string;
    function?: string;
    relation?: string;
    feel?: string;
    facts?: RelationFactView[];
    lastSeenAt?: string;
    updatedAt?: string;
    revision?: number;
};
export type RelationCardView = {
    id: string;
    display: string;
    kind: string;
    origin?: {module?: string; instance?: string}[];
    slices?: RelationSliceView[];
    relation?: string;
    feel?: string;
    facts?: RelationFactView[];
    lastSeenAt?: string;
    updatedAt?: string;
    locked?: boolean;
    revision?: number;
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

export function relationKindLabel(kind: string): string {
    switch ((kind || "").trim()) {
        case "user":
            return "用户";
        case "agent":
            return "其他智能体";
        case "third":
            return "第三方";
        case "group":
            return "群";
        default:
            return (kind || "").trim();
    }
}

export function relationPositionLabel(slice: RelationSliceView): string {
    const module = (slice.module || "").trim();
    const fn = (slice.function || "").trim();
    const instance = (slice.instance || "").trim();
    if (module && fn) return `[${module}][${fn}]`;
    if (module && instance) return `[${module}][${instance}]`;
    if (fn) return `[旧数据][${fn}]`;
    if (module) return `[${module}]`;
    return "[旧数据]";
}

/** 取对象的位置片；旧数据（无 slices）按 origin 派生，没 origin 就归「旧数据」一片。 */
export function relationSlicesOf(card: RelationCardView): RelationSliceView[] {
    if (Array.isArray(card.slices) && card.slices.length > 0) return card.slices;
    const base: RelationSliceView = {
        relation: card.relation,
        feel: card.feel,
        facts: card.facts || [],
        lastSeenAt: card.lastSeenAt,
        updatedAt: card.updatedAt,
        revision: card.revision,
    };
    const out: RelationSliceView[] = [];
    const seen = new Set<string>();
    for (const o of card.origin || []) {
        const module = (o.module || "").trim();
        const instance = (o.instance || "").trim();
        if (!module && !instance) continue;
        const key = `${module}|${instance}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({...base, module, instance});
    }
    if (out.length === 0) out.push(base);
    return out;
}

function factText(f: RelationFactView): string {
    const k = (f.k || "").trim();
    const v = (f.v || "").trim();
    if (!k) return v;
    return v ? `${k}：${v}` : k;
}

function relationSliceCardHtml(slice: RelationSliceView): string {
    const label = relationPositionLabel(slice);
    const legacy = label.startsWith("[旧数据]");
    const facts = (slice.facts || []).filter((f) => (f.k || "").trim() || (f.v || "").trim());
    const shown = facts.slice(0, 3);
    const more = facts.length - shown.length;
    const seen = (slice.lastSeenAt || "").trim().slice(0, 10);
    const rows: string[] = [];
    if ((slice.relation || "").trim()) {
        rows.push(`<div class="rel2-line"><span class="rel2-key">关系</span><span>${esc(slice.relation || "")}</span></div>`);
    }
    if ((slice.feel || "").trim()) {
        rows.push(`<div class="rel2-line"><span class="rel2-key">感觉</span><span>${esc(slice.feel || "")}</span></div>`);
    }
    let factsHtml = "";
    if (shown.length > 0) {
        const items = shown.map((f) => `<li class="rel2-fact">${esc(factText(f))}</li>`).join("");
        factsHtml = `<div class="rel2-facts-wrap"><span class="rel2-key">知道</span><div class="rel2-facts-col"><ul class="rel2-facts">${items}</ul>${more > 0 ? `<span class="rel2-more-note">另有 ${more} 条</span>` : ""}</div></div>`;
    }
    const empty = rows.length === 0 && !factsHtml && !seen;
    return `<article class="rel2-slice" role="listitem">
<span class="rel2-pos${legacy ? " rel2-pos--legacy" : ""}">${esc(label)}</span>
${rows.join("\n")}
${factsHtml}
${empty ? `<span class="rel2-muted">还没形成印象</span>` : ""}
${seen ? `<span class="rel2-seen">最近见到 ${esc(seen)}</span>` : ""}
</article>`;
}

/** 一条对象栏：栏头是对象名/类型；栏内该对象各位置的片横排。 */
export function relationBarHtml(card: RelationCardView): string {
    const name = (card.display || card.id || "").trim() || "对象";
    const kind = relationKindLabel(card.kind || "");
    const kindClass = ["user", "agent", "third", "group"].includes((card.kind || "").trim()) ? (card.kind || "").trim() : "other";
    const slices = relationSlicesOf(card);
    const head = `<header class="rel2-bar-head">
<span class="rel2-name">${esc(name)}</span>
${kind ? `<span class="rel2-kind rel2-kind--${esc(kindClass)}">${esc(kind)}</span>` : ""}
<span class="rel2-count">${slices.length} 个位置</span>
</header>`;
    const cards = slices.map((sl) => relationSliceCardHtml(sl)).join("\n");
    return `<section class="rel2-bar" data-object-id="${esc(card.id || "")}" aria-label="${esc(name)}">
${head}
<div class="rel2-cards" role="list">
${cards}
</div>
</section>`;
}

export function relationBarsHtml(cards: RelationCardView[]): string {
    return cards.map((c) => relationBarHtml(c)).join("\n");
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
    body.innerHTML = `<div class="rel2-page"><div id="rel2-body" class="rel2-note">读取中…</div></div>`;
    const relBody = body.querySelector<HTMLElement>("#rel2-body")!;

    try {
        const cards = (await AppService.RelationCards()) as unknown as RelationCardView[];
        relBody.className = "";
        relBody.innerHTML = cards && cards.length > 0 ? relationBarsHtml(cards) : relationEmptyHtml();
    } catch (err) {
        relBody.innerHTML = pageErrorCard("关系网", err);
    }
}

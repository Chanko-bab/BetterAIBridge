// 模组页的「栏」布局：纯函数，输入清单 + 运行时加栏，输出可直接落 DOM 的片段。
// 与 Go 侧 resolvedPageSlots/validateModulePage 保持同一套顺序与过滤规则。
import {esc} from "../core";
import type {ModuleSlotView, ModuleView} from "../types";

export const defaultPageSlots = [
    "binding", "functions", "context", "config", "log", "conversations", "actions", "audit", "rpc",
];

const legacyHidden = new Set(["identity"]);

const viewKeyOf = (slot: {slot: string; key?: string}): string => {
    if (slot.slot === "view") return (slot.key || "").trim();
    if (slot.slot.startsWith("view-")) return slot.slot.slice(5).trim();
    return "";
};

// 声明顺序去重 + 默认补后 + 去掉 identity/view 的原始写法（view 统一成 view-<key>）。
// hidden 的栏只占位、不上页，也不让默认顺序补回来。
export const resolvedPageSlots = (m: ModuleView): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const p of m.page || []) {
        if (!p || !p.slot) continue;
        const key = viewKeyOf(p);
        const slot = key ? `view-${key}` : p.slot.trim();
        if (!slot || legacyHidden.has(slot)) continue;
        if (seen.has(slot)) continue;
        seen.add(slot);
        if (p.hidden) continue;
        out.push(slot);
    }
    for (const slot of defaultPageSlots) {
        if (seen.has(slot)) continue;
        seen.add(slot);
        out.push(slot);
    }
    return out;
};

export interface PageSection {
    id: string;
    html: string;
}

const clsText = (m: ModuleView): string => {
    if (m.isGate) return "门类";
    switch ((m.class || "").toLowerCase()) {
        case "bound": return "绑定类";
        case "shared-common": return "共用类";
        case "shared-coexist": return "共处类";
        case "unbound": return "非绑定类";
        default: return "未声明";
    }
};

const modeText = (m: ModuleView): string => {
    if (m.isGate) return "门模组（采用者/全员按门路由）";
    switch ((m.class || "").toLowerCase()) {
        case "bound": return "主人绑定";
        case "shared-common": return "成员共用（各看各的）";
        case "shared-coexist": return "成员共处（含在场）";
        case "unbound": return "非绑定";
    }
    const mode = (m.mode || "exclusive").toLowerCase();
    if (mode === "shared") return "全绑定（共享）";
    if (mode === "service") return "服务（无绑定）";
    return mode === "exclusive" ? "独占绑定" : mode;
};

// 「绑定」栏 = 信息卡：一个模组是谁、怎么绑的、装在哪、跑没跑。
export const identityHtml = (m: ModuleView): string => {
    const rows: Array<[string, string]> = [
        ["作者", m.author?.name || "未知"],
        ["版本", `v${m.version || "?"}`],
        ["类", clsText(m)],
    ["绑定方式", modeText(m)],
        ["注册策略", m.registration === "auto" ? "自动生效" : "等用户批准"],
        ["安装目录", m.dir || ""],
    ];
    if (m.appRequired) rows.push(["要求启动器版本", `${m.appRequired}${m.appOk ? "" : "（不匹配）"}`]);
    if (m.port) rows.push(["端口", String(m.port)]);
    if (m.running && m.pid) rows.push(["进程", `PID ${m.pid}`]);
    for (const g of m.gateViews || []) {
        const kind = g.kind === "multi" ? "多实现（当前单占有人）" : "单人独占";
        const slot = g.slot === "placeholder" ? "占位门" : "系统门";
        const owner = g.occupied ? `${g.owner || "?"}${g.ownerRunning ? "（运行中）" : "（未运行）"}` : "未占用";
        const adopted = g.adopted && g.adopted.length ? g.adopted.join("、") : (g.slot === "placeholder" || g.kind === "multi" ? "全员（当前语义）" : "全员默认");
        rows.push([`门 ${g.name}`, `${kind} · ${slot} · 占用：${owner} · 采用者：${adopted}`]);
    }
    return `
        <div class="card mod-section" data-testid="slot-binding">
            <h3 class="card-title">信息</h3>
            ${m.description ? `<p class="mod-desc">${esc(m.description)}</p>` : ""}
            <dl class="mod-info">
                ${rows.map(([k, v]) => `<div class="mod-info-row"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}
            </dl>
        </div>`;
};

const viewSection = (m: ModuleView, key: string, viewHtml: Record<string, string>): string => {
    const view = (m.views || []).find((v) => v.key === key);
    if (!view) {
        return `<div class="card mod-section" data-testid="slot-view-${esc(key)}"><h3 class="card-title">${esc(key)}</h3><p class="card-desc">清单里没有这个视图。</p></div>`;
    }
    const kind = (view.kind || "html").toLowerCase();
    if (kind === "iframe") {
        if (!m.port) {
            return `<div class="card mod-section" data-testid="slot-view-${esc(key)}"><h3 class="card-title">${esc(view.title || key)}</h3><p class="card-desc">PBAB 还没跑起来，网页视图暂时没有端口。</p></div>`;
        }
        return `<div class="card mod-section" data-testid="slot-view-${esc(key)}"><h3 class="card-title">${esc(view.title || key)}</h3>
            <iframe class="view-frame" src="http://127.0.0.1:${m.port}/" title="${esc(view.title || key)}" loading="lazy"></iframe></div>`;
    }
    const body = viewHtml[key] || "";
    return `<div class="card mod-section" data-testid="slot-view-${esc(key)}"><h3 class="card-title">${esc(view.title || key)}</h3>
        <div class="view-html" data-view-key="${esc(key)}">${body}</div></div>`;
};

const placeholderSection = (title: string, id: string): string => `
    <div class="card mod-section mod-placeholder" data-slot="${esc(id)}" data-testid="slot-${esc(id)}">
        <h3 class="card-title">${esc(title || "新栏")}</h3>
        <p class="card-desc">这一栏还没有内容。</p>
        <button class="btn ghost" data-remove-slot="${esc(id)}">移除这栏</button>
    </div>`;

export interface ModulePageHtml {
    identity: string;
    sections: PageSection[];
}

// 按 resolved 顺序拼栏；binding 栏承载信息卡，声明了 binding 时 identity 置空避免重复。
export const buildModulePageHtml = (
    m: ModuleView,
    runtime: ModuleSlotView[],
    viewHtml: Record<string, string> = {},
): ModulePageHtml => {
    const runtimeMap = new Map<string, string>();
    for (const r of runtime || []) if (r?.id) runtimeMap.set(r.id, r.title || "新栏");
    const slots = resolvedPageSlots(m);
    const sections: PageSection[] = [];
    let identity = "";
    for (const slot of slots) {
        if (slot === "binding") {
            sections.push({id: "binding", html: identityHtml(m)});
            continue;
        }
        if (slot === "functions" || slot === "context" || slot === "config" || slot === "log"
            || slot === "conversations" || slot === "actions" || slot === "audit") {
            if ((slot === "functions" || slot === "context") && m.isGate) continue; // 门模组不注册功能/对象，也没有功能上下文
            sections.push({id: slot, html: `<section id="mod-${slot}" data-testid="slot-${slot}"></section>`});
            continue;
        }
        if (slot === "rpc") {
            sections.push({id: "rpc", html: `<div id="mod-rpc" data-testid="slot-rpc"></div>`});
            continue;
        }
        if (slot.startsWith("view-")) {
            sections.push({id: slot, html: viewSection(m, slot.slice(5), viewHtml)});
            continue;
        }
        sections.push({id: slot, html: placeholderSection(runtimeMap.get(slot) || "", slot)});
    }
    // 运行时加减出来的栏不在 page 里：按创建顺序接在后面（不吞）。
    for (const r of runtime || []) {
        if (!r?.id || slots.includes(r.id)) continue;
        sections.push({id: r.id, html: placeholderSection(r.title || "新栏", r.id)});
    }
    // 极老清单既没声明也没默认时，信息卡不能丢。
    if (!slots.includes("binding")) identity = identityHtml(m);
    return {identity, sections};
};

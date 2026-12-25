// #控制面板 · #模组页
// 模组页的「栏」布局：宿主固定信息栏永远第一；作者声明的 page 是精确清单；
// 没声明时使用轻量默认（固定功能与配置为核心，其余收进按需展开区）。
import {esc} from "../shell/core";
import type {ModuleSlotView, ModuleView} from "../shell/types";

export const defaultPageSlots = [
    "functions", "config", "context", "log", "conversations", "actions", "audit",
];

// 默认紧凑模式下收进「更多 / 开发」的栏；作者显式声明 page 时不受此表影响。
export const compactAdvancedSlots = new Set([
    "context", "log", "conversations", "actions", "audit",
]);

const legacyHidden = new Set(["identity", "binding"]);

const viewKeyOf = (slot: {slot: string; key?: string}): string => {
    if (slot.slot === "view") return (slot.key || "").trim();
    if (slot.slot.startsWith("view-")) return slot.slot.slice(5).trim();
    return "";
};

// 声明 page = 精确 allowlist（顺序即显示顺序，不再补默认栏）；未声明 = 紧凑默认。
// hidden 仍兼容：显式 hidden 的项不渲染，也不补回。
export const resolvedPageSlots = (m: ModuleView): string[] => {
    if (!Array.isArray(m.page) || m.page.length === 0) return [...defaultPageSlots];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const p of m.page) {
        if (!p || !p.slot) continue;
        const key = viewKeyOf(p);
        const slot = key ? `view-${key}` : p.slot.trim();
        if (!slot || legacyHidden.has(slot) || seen.has(slot)) continue;
        seen.add(slot);
        if (p.hidden) continue;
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

export const modeText = (m: ModuleView): string => {
    if (m.isGate) return "门模组（按选中的使用者路由）";
    switch ((m.class || "").toLowerCase()) {
        case "bound": return "绑定使用者";
        case "shared-common": return "成员共用（各看各的）";
        case "shared-coexist": return "成员共处（含在场）";
        case "unbound": return "非绑定";
    }
    const mode = (m.mode || "exclusive").toLowerCase();
    if (mode === "shared") return "全绑定（共享）";
    if (mode === "service") return "服务（无绑定）";
    return mode === "exclusive" ? "独占绑定" : mode;
};

// 宿主固定的第一栏：作者不能隐藏、替换或移到后面。这里只放可信事实，
// 不把作者提供的任意 HTML 拼进来。
export const fixedInfoHtml = (m: ModuleView): string => {
    const authorName = m.author?.name || "未知作者";
    const avatar = m.authorAvatarData
        ? `<img class="mod-info-avatar" src="${esc(m.authorAvatarData)}" alt="">`
        : `<span class="mod-info-avatar mod-info-avatar-fallback">${esc(authorName.slice(0, 1))}</span>`;
    const rows: Array<[string, string]> = [
        ["模组 ID", m.id],
        ["版本", `v${m.version || "?"}`],
        ["适用 BAB", `${m.app || m.appRequired || "未声明"}${m.appOk === false ? "（不匹配）" : ""}`],
        ["类型", clsText(m)],
        ["绑定方式", modeText(m)],
        ["注册策略", m.registration === "auto" ? "自动生效" : "新功能等你批准"],
        ["安装目录", m.dir || ""],
    ];
    if (m.running) {
        const runtime = [m.pid ? `PID ${m.pid}` : "", m.port ? `端口 ${m.port}` : ""].filter(Boolean).join(" · ");
        if (runtime) rows.push(["运行中", runtime]);
    }
    for (const g of m.gateViews || []) {
        const kind = g.kind === "multi" ? "多实现（当前单占有人）" : "单人独占";
        const slot = g.slot === "placeholder" ? "占位门" : "系统门";
        const owner = g.occupied ? `${g.owner || "?"}${g.ownerRunning ? "（运行中）" : "（未运行）"}` : "未占用";
        const adopted = g.adopted && g.adopted.length ? g.adopted.join("、") : "未选使用者";
        rows.push([`门 ${g.name}`, `${kind} · ${slot} · 占用：${owner} · 使用者：${adopted}`]);
    }
    return `
        <div class="card mod-section mod-fixed-info" data-testid="module-fixed-info">
            <div class="mod-info-head">
                ${avatar}
                <div>
                    <h3 class="card-title">${esc(m.name || m.id)}</h3>
                    <div class="mod-info-author">作者：${esc(authorName)}</div>
                    ${m.description ? `<p class="mod-desc">${esc(m.description)}</p>` : ""}
                </div>
            </div>
            <dl class="mod-info">
                ${rows.map(([k, v]) => `<div class="mod-info-row"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}
            </dl>
        </div>`;
};

// 旧导出保留给调用方；实际仍是宿主固定第一栏。
export const identityHtml = fixedInfoHtml;

const viewSection = (m: ModuleView, key: string, viewHtml: Record<string, string>): string => {
    const view = (m.views || []).find((v) => v.key === key);
    if (!view) {
        return `<div class="card mod-section" data-testid="slot-view-${esc(key)}"><h3 class="card-title">${esc(key)}</h3><p class="card-desc">清单里没有这个视图。</p></div>`;
    }
    const validHeights = new Set(["compact", "tall", "fill"]);
    const height = validHeights.has(view.height || "") ? view.height : "compact";
    const heightClass = `view-height-${height}`;
    const title = view.title || key;
    const head = `<div class="view-head"><h3 class="card-title">${esc(title)}</h3>
        <button type="button" class="btn ghost view-refresh" data-view-refresh="${esc(key)}">刷新</button></div>`;
    const kind = (view.kind || "html").toLowerCase();
    if (kind === "iframe") {
        if (!m.port) {
            return `<div class="card mod-section" data-testid="slot-view-${esc(key)}"><h3 class="card-title">${esc(view.title || key)}</h3><p class="card-desc">PBAB 还没跑起来，网页视图暂时没有端口。</p></div>`;
        }
        const src = `http://127.0.0.1:${m.port}/?view=${encodeURIComponent(key)}`;
        // 不用 loading="lazy"，也不在这里直接写 src：WebView2 在 panel 异步换 DOM
        // 时同帧创建的 loopback iframe 可能停在灰色占位。views.ts 等可视后连续两帧再赋值。
        return `<div class="card mod-section mod-view" data-testid="slot-view-${esc(key)}" data-view-key="${esc(key)}" data-view-kind="iframe">
            ${head}
            <div class="view-bed ${heightClass}">
                <iframe class="view-frame" data-src="${esc(src)}" sandbox="allow-scripts allow-same-origin allow-forms" referrerpolicy="no-referrer" title="${esc(title)}"></iframe>
                <div class="view-status" data-view-status="${esc(key)}"><span data-view-status-text>正在加载视图…</span><button type="button" class="btn ghost" data-view-retry="${esc(key)}" hidden>重试</button></div>
            </div>
        </div>`;
    }
    // html = 静态片段：放入无脚本权限的 sandboxed srcdoc iframe，CSS/ID 与宿主隔离。
    const body = viewHtml[key] || "";
    return `<div class="card mod-section mod-view" data-testid="slot-view-${esc(key)}" data-view-key="${esc(key)}" data-view-kind="html">
        ${head}
        <div class="view-bed ${heightClass}">
            <iframe class="view-frame view-frame-html" sandbox="" referrerpolicy="no-referrer" title="${esc(title)}" srcdoc="${esc(body)}"></iframe>
        </div>
    </div>`;
};

const placeholderSection = (title: string, id: string): string => `
    <div class="card mod-section mod-placeholder" data-slot="${esc(id)}" data-testid="slot-${esc(id)}">
        <h3 class="card-title">${esc(title || "新栏")}</h3>
        <p class="card-desc">这一栏还没有内容。</p>
        <button class="btn ghost" data-remove-slot="${esc(id)}">移除这栏</button>
    </div>`;

export interface ModulePageHtml {
    // 固定第一栏（始终非空，作者不能隐藏）。
    identity: string;
    sections: PageSection[];
}

export const buildModulePageHtml = (
    m: ModuleView,
    runtime: ModuleSlotView[],
    viewHtml: Record<string, string> = {},
): ModulePageHtml => {
    const runtimeMap = new Map<string, string>();
    for (const r of runtime || []) if (r?.id) runtimeMap.set(r.id, r.title || "新栏");
    const slots = resolvedPageSlots(m);
    const sections: PageSection[] = [];
    for (const slot of slots) {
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
    return {identity: fixedInfoHtml(m), sections};
};

// #控制面板 · #模组页
// 功能行纯渲染：固定/来源标记、状态、对象昵称、权限与批准按钮。只负责给 DOM 片段，不发请求。
import {esc} from "../shell/core";
import type {ModuleFunctionRow, ModuleIdentitiesView, ModuleView} from "../shell/types";

const statusText = (s: string): string => {
    switch (s) {
        case "active": return "已生效";
        case "pending": return "待你批准";
        case "rejected": return "已拒绝";
        case "removed": return "已注销";
        default: return s || "未知";
    }
};

const statusDot = (s: string): string => {
    const cls = s === "active" ? "is-active" : s === "pending" ? "is-pending" : s === "rejected" ? "is-bad" : "";
    return `<span class="fn-dot ${cls}" title="${esc(statusText(s))}"></span>`;
};

const perm = (row: ModuleFunctionRow, key: "context" | "memory" | "emotion" | "actions", label: string): string => {
    const on = row.permissions ? !!row.permissions[key] : false;
    const off = row.status === "removed";
    return `<label class="fn-perm" title="允许这个功能${label}">
        <input type="checkbox" data-instance="${esc(row.id)}" data-perm="${key}" ${on ? "checked" : ""} ${off ? "disabled" : ""}>
        <span>${label}</span></label>`;
};

const hhmm = (iso?: string): string => {
    if (!iso) return "";
    const t = new Date(iso);
    return Number.isNaN(t.getTime()) ? "" : `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
};

export const memberBlock = (m: ModuleView): string => {
    const cls = m.class || "";
    if (cls !== "shared-common" && cls !== "shared-coexist") return "";
    const chips = (list: string[], on = false): string =>
        list.length ? list.map((s) => `<span class="mem-chip${on ? " is-on" : ""}" data-slug="${esc(s)}">${esc(s)}</span>`).join("") : `<span class="mod-note">还没选中任何智能体</span>`;
    const coexist = cls === "shared-coexist";
    return `<div class="mem-box" data-mem-box>
        <div class="mem-row"><span class="mem-label">选中</span>${chips(m.members || [])}</div>
        ${coexist ? `<div class="mem-row"><span class="mem-label">在场</span>${chips(m.presence || [], true)}</div>` : ""}
        <p class="mod-note">成员在 PBAB 页「选中」里改；这里只读。</p>
    </div>`;
};

const originText = (row: ModuleFunctionRow, m: ModuleView): string => {
    if (row.origin === "fixed") return "固定功能";
    if (row.origin === "source") {
        const source = (m.sources || []).find((s) => s.key === (row.source || row.kind));
        return `来自「${source?.name || row.source || row.kind}」`;
    }
    return "";
};

export const identitiesHtml = (ids: ModuleIdentitiesView[] | null | undefined): string => {
    if (!ids || !ids.length) return "";
    return `<div class="fn-identities" data-testid="module-identities"><span class="mem-label">模组侧身份</span>${ids.map((it) =>
        `<span class="mem-chip" title="${esc(it.hostRef)}">${esc(it.hostName || it.hostDisplay || it.hostRef)} → ${esc(it.nickname)}</span>`).join("")}
        <span class="mod-note">回复本模组功能时由宿主注入这些昵称。</span></div>`;
};

const objectsHtml = (row: ModuleFunctionRow): string => {
    const objs = (row.objects || []).map((o) => esc(o.display || o.id)).filter(Boolean);
    return objs.length ? `<div class="fn-objects" data-testid="fn-objects-${esc(row.id)}"><span class="fn-objects-label">对象</span>${objs.join("、")}</div>` : "";
};

export const functionRowHtml = (row: ModuleFunctionRow, m: ModuleView): string => {
    const declared = row.declared || ({key: row.kind, name: row.kind} as ModuleFunctionRow["declared"]);
    const pending = row.status === "pending";
    const origin = originText(row, m);
    const rejectedNote = row.status === "rejected"
        ? ` · 已连续被拒 ${row.rejectCount || 0} 次${row.retryAfter ? ` · 冷却到 ${hhmm(row.retryAfter)}` : ""}`
        : "";
    return `<div class="fn-row" data-row="${esc(row.id)}" data-origin="${esc(row.origin || "runtime")}">
        <div class="fn-main">
            ${statusDot(row.status)}
            <div class="fn-main-body">
                <div class="fn-name">${esc(row.name || declared.name || row.local)}
                    ${origin ? `<span class="fn-origin">${esc(origin)}</span>` : ""}</div>
                <div class="fn-meta">${esc(statusText(row.status))}${esc(rejectedNote)}</div>
                ${objectsHtml(row)}
            </div>
        </div>
        <div class="fn-perms">
            ${perm(row, "context", "进入上下文")}
            ${perm(row, "memory", "写入记忆")}
            ${perm(row, "emotion", "影响情绪")}
            ${perm(row, "actions", "主动动作")}
        </div>
        <div class="fn-tools">
            ${pending ? `<button class="btn" data-approve="1" data-instance="${esc(row.id)}">批准</button>
                         <button class="btn ghost" data-approve="0" data-instance="${esc(row.id)}">拒绝</button>` : ""}
            ${row.status === "rejected" ? `<button class="btn ghost" data-reset="${esc(row.id)}">重置</button>` : ""}
            ${row.status !== "removed" ? `<button class="btn ghost" data-unregister="${esc(row.id)}">注销</button>` : ""}
            <details class="fn-pop">
                <summary>说明</summary>
                <div class="fn-pop-body">
                    <p>${esc(declared.description || row.description || "作者没有写用户向说明。")}</p>
                    ${declared.agentPrompt || row.agentPrompt ? `<p class="fn-prompt"><b>给智能体：</b>${esc(declared.agentPrompt || row.agentPrompt || "")}</p>` : `<p class="fn-prompt">没有给智能体的提示词。</p>`}
                    ${row.reason ? `<p class="fn-reason">理由：${esc(row.reason)}</p>` : ""}
                </div>
            </details>
        </div>
    </div>`;
};

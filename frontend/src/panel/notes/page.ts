// #控制面板 · #记事本
import {Call} from "@wailsio/runtime";
import {AppService} from "../../../bindings/betteraibridge";
import {errText, esc} from "../shell/core";
import type {PanelCtx} from "../shell/shell";

// 「记事本」页：重要记忆文件夹的只读事实展示 / 快照。
//
// 口径（2026-12-23 确认）：
// - 每条重要记忆 = 一条横向通栏块，上下堆叠；按 at 时间倒序；不按日期大分组。
// - 页面只读、没有任何用户操作：无新建/编辑/删除/标星/手记/合并/整理/搜索/筛选/刷新。
// - 数据源只读：AppService.ImportantMemories()（旧 diary 迁入/兜底合并在后端完成）。
// - 红线：这是智能体本机记忆，模组没有入口；页面也不提供任何写入口。

const IMPORTANT_MEMORIES_METHOD = "main.AppService.ImportantMemories";
const NOTES_STYLE_ID = "notes-v2-style";
const NOTES_STYLE_HREF = "/notes-v2.css";

export type ImportantMemoryItem = {
    id?: string;
    at?: string;
    title?: string;
    text?: string;
    importance?: number;
    objects?: string[];
    objectNames?: string[];
    origin?: string;
};

export type ImportantMemorySnapshot = {
    readAt?: string;
    total?: number;
    items?: ImportantMemoryItem[];
};

type StyleDocument = {
    getElementById(id: string): unknown;
    createElement(tag: string): {id: string; rel: string; href: string};
    head: {appendChild(node: unknown): void};
};

// 页面样式单独放 notes-v2.css；不改 index.html，首次进入本页时幂等挂上 <link>。
export function ensureNotesStyle(doc?: StyleDocument | null): void {
    const target = doc === undefined
        ? (typeof document !== "undefined" ? (document as unknown as StyleDocument) : null)
        : doc;
    if (!target || typeof target.getElementById !== "function" || !target.head) return;
    if (target.getElementById(NOTES_STYLE_ID)) return;
    const link = target.createElement("link");
    link.id = NOTES_STYLE_ID;
    link.rel = "stylesheet";
    link.href = NOTES_STYLE_HREF;
    target.head.appendChild(link);
}

function text(value: unknown): string {
    return typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
}

export function importanceValue(raw: unknown): number {
    let n = 3;
    if (typeof raw === "number" && Number.isFinite(raw)) {
        n = Math.round(raw);
    } else {
        const parsed = Number.parseInt(text(raw), 10);
        if (Number.isFinite(parsed)) n = parsed;
    }
    return Math.max(1, Math.min(5, n));
}

export function importanceStars(raw: unknown): string {
    const n = importanceValue(raw);
    return "★".repeat(n) + "☆".repeat(5 - n);
}

export function importanceLabel(raw: unknown): string {
    const n = importanceValue(raw);
    if (n <= 1) return "记一笔";
    if (n === 2) return "有点重要";
    if (n === 3) return "重要";
    if (n === 4) return "很重要";
    return "最重要";
}

// at 是“记为重要记忆”的时刻（不是事件时间）；页面只标“记为”，原样显示墙钟。
export function formatRecordedAt(at: unknown): string {
    const raw = text(at).trim();
    if (!raw) return "";
    const match = raw.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
    if (match) return `${match[1]} ${match[2]}`;
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
        const pad = (n: number): string => String(n).padStart(2, "0");
        return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
    }
    return raw;
}

function timeValue(at: unknown): number {
    const raw = text(at).trim();
    if (!raw) return Number.NEGATIVE_INFINITY;
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

// 后端已按 at 倒序；前端再兜一层（同时间按 id 升序），保证页面稳定。
export function sortImportantMemories(items: ImportantMemoryItem[]): ImportantMemoryItem[] {
    return items
        .map((item, index) => ({item, index}))
        .sort((a, b) => {
            const ta = timeValue(a.item.at);
            const tb = timeValue(b.item.at);
            if (ta !== tb) return tb - ta;
            const idc = text(a.item.id).localeCompare(text(b.item.id));
            if (idc !== 0) return idc;
            return a.index - b.index;
        })
        .map((entry) => entry.item);
}

export function normalizeImportantSnapshot(raw: unknown): ImportantMemorySnapshot {
    const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const rawItems = Array.isArray(source.items) ? source.items : [];
    const items: ImportantMemoryItem[] = [];
    for (const entry of rawItems) {
        if (!entry || typeof entry !== "object") continue;
        const row = entry as Record<string, unknown>;
        const body = text(row.text);
        if (!body.trim()) continue;
        const objects = Array.isArray(row.objects)
            ? row.objects.map(text).map((s) => s.trim()).filter(Boolean)
            : [];
        const names = Array.isArray(row.objectNames) ? row.objectNames.map(text) : [];
        items.push({
            id: text(row.id),
            at: text(row.at),
            title: text(row.title),
            text: body,
            importance: importanceValue(row.importance),
            objects,
            objectNames: names,
            origin: text(row.origin),
        });
    }
    const sorted = sortImportantMemories(items);
    return {
        readAt: text(source.readAt).trim(),
        total: sorted.length,
        items: sorted,
    };
}

// 对象只存关系卡 id；缺卡（name 为空）时显示“对象已不在关系网”，不隐藏记录。
export function importantObjectLabels(item: ImportantMemoryItem): string[] {
    const objects = Array.isArray(item.objects) ? item.objects : [];
    const names = Array.isArray(item.objectNames) ? item.objectNames : [];
    return objects.map((id, index) => {
        const name = text(names[index]).trim();
        return name || "对象已不在关系网";
    });
}

export function importantMemoryBlockHtml(item: ImportantMemoryItem): string {
    const n = importanceValue(item.importance);
    const label = importanceLabel(n);
    const stars = importanceStars(n);
    const recorded = formatRecordedAt(item.at);
    const origin = text(item.origin).trim();
    const title = text(item.title).trim();
    const sep = `<span class="important-sep" aria-hidden="true">·</span>`;
    const meta: string[] = [];
    if (recorded) meta.push(`<span class="important-recorded">记为 ${esc(recorded)}</span>`);
    meta.push(
        `<span class="important-imp" role="img" aria-label="重要度 ${n}，${esc(label)}">` +
        `<span class="important-stars" aria-hidden="true">${stars}</span>` +
        `<span class="important-label" aria-hidden="true">${esc(label)}</span>` +
        `</span>`,
    );
    if (origin === "legacy-diary") meta.push(`<span class="important-origin">旧日记</span>`);
    const objects = importantObjectLabels(item);
    const related = objects.length
        ? `<p class="important-objects"><span class="important-objects-label">相关：</span>${objects
            .map((name) => `<span class="important-object">${esc(name)}</span>`)
            .join(sep)}</p>`
        : "";
    return `<article class="important-block" data-origin="${esc(origin)}">` +
        `<div class="important-meta">${meta.join(sep)}</div>` +
        (title ? `<h3 class="important-title">${esc(title)}</h3>` : "") +
        `<p class="important-text">${esc(text(item.text))}</p>` +
        related +
        `</article>`;
}

// 只读快照：一条重要记忆 = 一条横向通栏块；上下堆叠；不按日期/月份大分组。
export function notesSnapshotHtml(snapshot: ImportantMemorySnapshot): string {
    const items = sortImportantMemories(snapshot.items || []);
    const readAt = text(snapshot.readAt).trim();
    const count = `共 ${items.length} 条${readAt ? ` · 读取于 ${esc(readAt)}` : ""}`;
    const head = `<header class="important-head"><h2 class="important-heading">重要记忆</h2><p class="important-count">${count}</p></header>`;
    if (!items.length) {
        return `<section class="important-snapshot" data-snapshot="empty">${head}` +
            `<div class="important-list important-list-empty"><div class="important-block important-empty" role="status">还没有重要记忆。</div></div>` +
            `</section>`;
    }
    return `<section class="important-snapshot" data-snapshot="ready">${head}` +
        `<div class="important-list">${items.map((item) => importantMemoryBlockHtml(item)).join("")}</div>` +
        `</section>`;
}

export function notesLoadingHtml(): string {
    return `<section class="important-snapshot" data-snapshot="loading">` +
        `<header class="important-head"><h2 class="important-heading">重要记忆</h2></header>` +
        `<div class="important-list"><div class="important-block important-loading" role="status">读取中…</div></div>` +
        `</section>`;
}

// 错误态同样没有按钮/刷新：只显示只读错误块；用户重新进入本页即重新读取快照。
export function notesErrorHtml(err: unknown): string {
    const message = errText(err) || "未知错误";
    return `<section class="important-snapshot" data-snapshot="error">` +
        `<header class="important-head"><h2 class="important-heading">重要记忆</h2></header>` +
        `<div class="important-list"><div class="important-block important-error" role="alert">` +
        `<p class="important-error-title">记事本读取失败</p>` +
        `<p class="important-error-text">${esc(message)}</p>` +
        `<p class="important-error-hint">重新进入本页可再读一次快照。</p>` +
        `</div></div></section>`;
}

async function callImportantMemories(): Promise<unknown> {
    // 绑定尚未重生成时用 Wails ByName 兜底；生成后会优先走 AppService.ImportantMemories。
    const generated = (AppService as unknown as Record<string, unknown>)["ImportantMemories"];
    if (typeof generated === "function") {
        return await (generated as () => Promise<unknown>)();
    }
    return await Call.ByName(IMPORTANT_MEMORIES_METHOD);
}

export async function loadImportantSnapshot(): Promise<ImportantMemorySnapshot> {
    return normalizeImportantSnapshot(await callImportantMemories());
}

// 只读渲染：一次读取即快照；不轮询、不监听、没有任何可点击的数据操作。
export async function renderNotesPage(ctx: PanelCtx): Promise<void> {
    const body = ctx.body;
    ensureNotesStyle();
    body.innerHTML = notesLoadingHtml();
    try {
        const snapshot = await loadImportantSnapshot();
        body.innerHTML = notesSnapshotHtml(snapshot);
    } catch (err) {
        body.innerHTML = notesErrorHtml(err);
    }
}

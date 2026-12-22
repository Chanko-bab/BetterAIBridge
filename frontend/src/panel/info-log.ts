// 信息统筹（日志页）的纯视图逻辑：上下文设置行、灰态日志树过滤与渲染。
// 不直接调 AppService，便于单测；实际接线在 logs.ts。
import {esc} from "./core";

export type InfoContextSettingView = {
    function: string;
    displayName: string;
    include: boolean;
    max: number;
};

export type InfoGrayEventView = {
    seq?: number;
    id?: string;
    at?: string;
    project?: string;
    function?: string;
    actor?: string;
    text?: string;
    visibility?: string;
    memory?: string;
    queryKind?: string;
    queryTarget?: string;
    queryPending?: boolean;
    contextState?: string;
    grayReason?: string;
    graySeq?: number;
};

export type InfoGrayEntryView = {
    line?: string;
    bucket: string;
    module: string;
    function: string;
    object: string;
    graySeq: number;
    grayReason: string;
    grayAt: string;
    event?: InfoGrayEventView;
};

export type InfoGrayFunctionView = {
    function: string;
    display?: string;
    count: number;
    entries: InfoGrayEntryView[];
};

export type InfoGrayModuleView = {
    module: string;
    count: number;
    functions: InfoGrayFunctionView[];
};

export type InfoGrayBucketView = {
    bucket: string;
    label: string;
    count: number;
    modules: InfoGrayModuleView[];
};

export type InfoGrayTreeView = {
    buckets: InfoGrayBucketView[];
};

const BUCKET_ORDER: {bucket: string; label: string}[] = [
    {bucket: "write", label: "写入记忆"},
    {bucket: "none", label: "不写记忆"},
];

const GRAY_REASON_LABELS: Record<string, string> = {
    overflow: "超出上限",
    config: "关闭/超出新上限",
    agent_dismiss: "手动停用",
    query_refreshed: "同对象重查结束旧结果",
    command_consumed: "停用命令（已消费）",
};

export const grayReasonLabel = (reason: string): string =>
    GRAY_REASON_LABELS[reason] || reason || "灰态";

export const normalizeMaxInput = (raw: string): {ok: true; max: number} | {ok: false; error: string} => {
    const text = String(raw ?? "").trim();
    if (!/^\d+$/.test(text)) {
        return {ok: false, error: "最多几条需为 0 或正整数"};
    }
    const max = Number(text);
    if (!Number.isSafeInteger(max)) {
        return {ok: false, error: "最多几条数值过大"};
    }
    return {ok: true, max};
};

// 保证两个桶始终按「写入记忆 → 不写记忆」出现（即使为空），并补上 API 零值。
export const normalizeGrayTree = (raw: InfoGrayTreeView | null | undefined): InfoGrayTreeView => {
    const incoming = Array.isArray(raw?.buckets) ? raw!.buckets : [];
    return {
        buckets: BUCKET_ORDER.map((def) => {
            const found = incoming.find((b) => b && b.bucket === def.bucket);
            return {
                bucket: def.bucket,
                label: found?.label || def.label,
                count: found?.count || 0,
                modules: Array.isArray(found?.modules) ? found!.modules : [],
            };
        }),
    };
};

export const countGrayEntries = (tree: InfoGrayTreeView): number =>
    normalizeGrayTree(tree).buckets.reduce((sum, b) => sum + (b.modules || []).reduce(
        (ms, m) => ms + (m.functions || []).reduce((fs, f) => fs + (f.entries?.length || 0), 0), 0), 0);

const entryText = (entry: InfoGrayEntryView): string => {
    if (entry.line && entry.line.trim()) return entry.line;
    const ev = entry.event || {};
    const fallback = (ev.text || "").trim();
    if (!fallback) return "";
    return `[${entry.module || "本地"}][${entry.function || ""}][${entry.object || ""}]：${fallback}`;
};

const entryMatches = (entry: InfoGrayEntryView, moduleName: string, fn: InfoGrayFunctionView, bucket: InfoGrayBucketView, terms: string[]): boolean => {
    const hay = [
        entryText(entry), entry.object, entry.function, fn.display || "", moduleName, bucket.label, bucket.bucket,
        grayReasonLabel(entry.grayReason), entry.grayAt || "", entry.event?.id || "", String(entry.event?.seq || ""),
    ].join(" ").toLowerCase();
    return terms.every((term) => hay.includes(term));
};

// 搜索只过滤灰态树内的条目（不改数据、不出时间窗/条数上限）；无查询词时返回原树。
export const filterGrayTree = (tree: InfoGrayTreeView, query: string): InfoGrayTreeView => {
    const base = normalizeGrayTree(tree);
    const terms = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return base;
    return {
        buckets: base.buckets.map((bucket) => {
            const modules = bucket.modules.map((mod) => {
                const functions = (mod.functions || []).map((fn) => {
                    const entries = (fn.entries || []).filter((entry) => entryMatches(entry, mod.module || "", fn, bucket, terms));
                    return {...fn, entries, count: entries.length};
                }).filter((fn) => fn.entries.length > 0);
                return {...mod, functions, count: functions.reduce((n, fn) => n + fn.entries.length, 0)};
            }).filter((mod) => mod.functions.length > 0);
            return {...bucket, modules, count: modules.reduce((n, mod) => n + mod.count, 0)};
        }),
    };
};

export const renderContextRowsHtml = (settings: InfoContextSettingView[]): string => {
    const rows = Array.isArray(settings) ? settings : [];
    if (!rows.length) {
        return `<p class="muted">没有可设置的内置功能（内核可能尚未启动）。</p>`;
    }
    return rows.map((s, i) => {
        const name = s.displayName || s.function || "";
        const max = Number.isFinite(s.max) ? Math.max(0, Math.trunc(s.max)) : 0;
        const state = s.include ? `进入上下文 · 最多 ${max} 条` : "不进入上下文";
        return `
            <div class="info-context-row" data-info-function="${esc(s.function || "")}">
                <div class="info-context-name">
                    <b>${esc(name)}</b>
                    <span class="muted info-context-state">${esc(state)}</span>
                </div>
                <label class="info-context-check">
                    <input type="checkbox" class="info-include" id="info-include-${i}"${s.include ? " checked" : ""}/> 进入上下文
                </label>
                <label class="info-context-max">
                    <span>最多</span>
                    <input type="number" min="0" step="1" inputmode="numeric" class="info-max" id="info-max-${i}" value="${max}"/>
                    <span>条</span>
                </label>
            </div>`;
    }).join("");
};

const entryMeta = (entry: InfoGrayEntryView): string => JSON.stringify({
    seq: entry.event?.seq, id: entry.event?.id, at: entry.event?.at,
    graySeq: entry.graySeq, grayReason: entry.grayReason, grayAt: entry.grayAt,
    bucket: entry.bucket, module: entry.module, function: entry.function, object: entry.object,
    queryKind: entry.event?.queryKind, queryTarget: entry.event?.queryTarget, queryPending: entry.event?.queryPending,
    visibility: entry.event?.visibility, memory: entry.event?.memory,
});

const renderEntry = (entry: InfoGrayEntryView): string => {
    const reason = entry.grayReason || "";
    const debug = entry.event?.visibility === "debug";
    const reasonClass = reason.replace(/[^a-z_]/gi, "") || "gray";
    const tags = [
        `<span class="info-gray-reason" data-reason="${esc(reasonClass)}">灰 · ${esc(grayReasonLabel(reason))}</span>`,
        entry.object ? `<span>对象：${esc(entry.object)}</span>` : "",
        entry.grayAt ? `<span>灰于 ${esc(entry.grayAt)}</span>` : "",
        debug ? `<span>调试事件</span>` : "",
    ].filter(Boolean).join("");
    return `
        <div class="info-gray-entry${debug ? " is-debug" : ""}" title="${esc(entryMeta(entry))}">
            <div class="info-gray-line">${esc(entryText(entry))}</div>
            <div class="info-gray-meta">${tags}</div>
        </div>`;
};

// 灰态日志树：写入记忆/不写记忆 → 模组 → 功能 → 条目。灰条目始终可读；
// 不使用旧的 debug 压暗样式来冒充灰态，也不截断到旧时间窗/1000 条。
export const renderGrayTreeHtml = (tree: InfoGrayTreeView, query = ""): string => {
    const filtered = filterGrayTree(tree, query);
    const total = countGrayEntries(filtered);
    const hasQuery = Boolean(String(query || "").trim());
    if (total === 0) {
        return hasQuery
            ? `<p class="muted info-gray-empty">没有匹配的灰态事件。</p>`
            : `<p class="muted info-gray-empty">还没有灰态事件。事件超出功能上限、功能被关闭/调低上限，或在查询窗口停用后，会在这里按桶归档；灰只遮智能体上下文，用户仍可读。</p>`;
    }
    return filtered.buckets.map((bucket) => {
        const buckets = bucket.modules.length
            ? bucket.modules.map((mod) => {
                const functions = mod.functions.map((fn) => `
                    <div class="info-gray-function" data-info-function="${esc(fn.function || "")}">
                        <div class="info-gray-fn-head">
                            <b>${esc(fn.display || fn.function || "")}</b>
                            <span class="hub-group-count">${fn.entries.length} 条</span>
                        </div>
                        ${fn.entries.map(renderEntry).join("")}
                    </div>`).join("");
                return `
                    <details class="info-gray-module" data-info-module="${esc(mod.module || "")}" open>
                        <summary class="info-gray-module-head">
                            <span class="info-gray-module-name">${esc(mod.module || "本地")}</span>
                            <span class="hub-group-count">${mod.count} 条</span>
                        </summary>
                        ${functions}
                    </details>`;
            }).join("")
            : `<p class="muted info-gray-empty info-gray-bucket-empty">这个桶还没有灰态条目。</p>`;
        return `
            <details class="info-gray-bucket" data-info-bucket="${esc(bucket.bucket || "")}" open>
                <summary class="info-gray-bucket-head">
                    <span class="info-gray-bucket-name">${esc(bucket.label || bucket.bucket || "")}</span>
                    <span class="hub-group-count">${bucket.count} 条</span>
                </summary>
                <div class="info-gray-bucket-body">${buckets}</div>
            </details>`;
    }).join("");
};

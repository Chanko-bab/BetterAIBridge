// #控制面板 · #文件夹
import {Call} from "@wailsio/runtime";
import {AppService} from "../../../bindings/betteraibridge";
import {errText, esc, fmtBytes, toast} from "../shell/core";
import type {PanelCtx} from "../shell/shell";

// 文件夹页（Phase 1）：程序内本地文件管理。
//
// 页面是本地文件列表式的横向行：文件夹项上下排；点击文件夹 = 进入下一级（内容区
// 整体替换 + 面包屑/返回/上一级），不做 accordion，也不在列表里展开子树。右侧
// 内容区是常驻的文件列表区（不是弹窗/不是 Explorer）；只有预览/操作确认是覆盖层。
//
// 后端接口在 agent_folder_v2.go（FolderV2*）。bindings 还没重新生成时用 Wails 的
// Call.ByName 兜底，与 chat/files.ts 同一套路，便于前端先行编译。

const FOLDER_SERVICE_PREFIX = "main.AppService.";

export const FOLDER_V2_FIXED_DIRS = ["收件箱", "图片", "视频", "音乐", "文档", "压缩包", "安装包", "其他"] as const;

export type FolderV2Entry = {
    name: string;
    path: string;
    dir: boolean;
    size: number;
    updatedAt: string;
    kind: string;
    childCount?: number;
};

export type FolderV2Listing = {path: string; entries: FolderV2Entry[]; trashCount: number};
export type FolderV2Reject = {name: string; reason: string};
export type FolderV2ImportResult = {added: FolderV2Entry[]; rejected: FolderV2Reject[]};
export type FolderV2SearchResult = {hits: FolderV2Entry[]; truncated: boolean};
export type FolderV2TrashEntry = {
    id: string;
    name: string;
    originalPath: string;
    isDir: boolean;
    size: number;
    fileCount: number;
    deletedAt: string;
};
export type FolderV2Preview = {
    path: string;
    name: string;
    size: number;
    updatedAt: string;
    mode: "image" | "text" | "none" | string;
    dataUrl?: string;
    text?: string;
    truncated?: boolean;
    note?: string;
};

// 弹层挂在 document.body 上（不能留在页面节点里：.page-in 的 transform/animation
// 会把 position:fixed 的包含块缩成内容区，导致遮罩只盖住列表那一块）。
let activeFolderPortal: HTMLElement | null = null;
let disposeFolderActive: (() => void) | null = null;

export function disposeFolderPage(): void {
    disposeFolderActive?.();
}

// ---------------------------------------------------------------------------
// 后端调用（接口名供 Wails 绑定；未生成时走 Call.ByName 兜底）
// ---------------------------------------------------------------------------

async function callFolder<T>(name: string, ...args: unknown[]): Promise<T> {
    const generated = (AppService as unknown as Record<string, unknown>)[name];
    if (typeof generated === "function") {
        return (generated as (...a: unknown[]) => Promise<T>)(...args);
    }
    return await Call.ByName(`${FOLDER_SERVICE_PREFIX}${name}`, ...args) as T;
}

export async function fvList(dir: string): Promise<FolderV2Listing> {
    const res = await callFolder<Partial<FolderV2Listing>>("FolderV2List", dir);
    return {
        path: typeof res?.path === "string" ? res.path : dir,
        entries: Array.isArray(res?.entries) ? res.entries : [],
        trashCount: typeof res?.trashCount === "number" ? res.trashCount : 0,
    };
}

export async function fvCreate(dir: string, name: string): Promise<void> {
    await callFolder<void>("FolderV2Create", dir, name);
}

export async function fvImport(dir: string): Promise<FolderV2ImportResult> {
    const res = await callFolder<Partial<FolderV2ImportResult>>("FolderV2Import", dir);
    return {
        added: Array.isArray(res?.added) ? res.added : [],
        rejected: Array.isArray(res?.rejected) ? res.rejected : [],
    };
}

export async function fvRename(path: string, newName: string): Promise<void> {
    await callFolder<void>("FolderV2Rename", path, newName);
}

export async function fvMove(from: string, toDir: string): Promise<void> {
    await callFolder<void>("FolderV2Move", from, toDir);
}

export async function fvDelete(path: string): Promise<void> {
    await callFolder<void>("FolderV2Delete", path);
}

export async function fvTrashList(): Promise<FolderV2TrashEntry[]> {
    const res = await callFolder<FolderV2TrashEntry[] | null>("FolderV2TrashList");
    return Array.isArray(res) ? res : [];
}

export async function fvRestore(id: string): Promise<string> {
    const res = await callFolder<string>("FolderV2TrashRestore", id);
    return typeof res === "string" ? res : "";
}

export async function fvEmptyTrash(): Promise<void> {
    await callFolder<void>("FolderV2TrashEmpty");
}

export async function fvSearch(dir: string, query: string): Promise<FolderV2SearchResult> {
    const res = await callFolder<Partial<FolderV2SearchResult>>("FolderV2Search", dir, query);
    return {
        hits: Array.isArray(res?.hits) ? res.hits : [],
        truncated: !!res?.truncated,
    };
}

export async function fvPreview(path: string): Promise<FolderV2Preview> {
    const res = await callFolder<Partial<FolderV2Preview>>("FolderV2Preview", path);
    return {
        path: typeof res?.path === "string" ? res.path : path,
        name: typeof res?.name === "string" ? res.name : path.split("/").pop() || path,
        size: typeof res?.size === "number" ? res.size : 0,
        updatedAt: typeof res?.updatedAt === "string" ? res.updatedAt : "",
        mode: typeof res?.mode === "string" ? res.mode : "none",
        dataUrl: typeof res?.dataUrl === "string" ? res.dataUrl : undefined,
        text: typeof res?.text === "string" ? res.text : undefined,
        truncated: !!res?.truncated,
        note: typeof res?.note === "string" ? res.note : undefined,
    };
}

// ---------------------------------------------------------------------------
// 纯函数（导航 / 渲染；供测试）
// ---------------------------------------------------------------------------

export function fvParentPath(path: string): string {
    const clean = path.replace(/\/+$/, "");
    const i = clean.lastIndexOf("/");
    return i < 0 ? "" : clean.slice(0, i);
}

export function fvJoinPath(dir: string, name: string): string {
    return dir ? `${dir}/${name}` : name;
}

export type FolderCrumb = {label: string; path: string; current: boolean};

/** 面包屑：全部文件 / 文档 / 2026；最后一项是当前位置。 */
export function fvBreadcrumb(path: string): FolderCrumb[] {
    const clean = path.replace(/^\/+|\/+$/g, "");
    const out: FolderCrumb[] = [{label: "全部文件", path: "", current: clean === ""}];
    if (!clean) return out;
    const parts = clean.split("/").filter(Boolean);
    let acc = "";
    parts.forEach((p, i) => {
        acc = acc ? `${acc}/${p}` : p;
        out.push({label: p, path: acc, current: i === parts.length - 1});
    });
    return out;
}

/** 导航状态：当前目录 + 本次会话的返回历史；没有被展开/折叠的子树状态。 */
export type FolderNav = {path: string; history: string[]};

export function fvNewNav(path = ""): FolderNav {
    return {path, history: []};
}

/** 进入下一级（push）；重复进入同一目录不产生历史。 */
export function fvNavEnter(nav: FolderNav, path: string): FolderNav {
    if (path === nav.path) return nav;
    return {path, history: [...nav.history, nav.path]};
}

/** 返回上一处访问的目录（pop）；没有历史则原地不动。 */
export function fvNavBack(nav: FolderNav): FolderNav {
    if (nav.history.length === 0) return nav;
    const prev = nav.history[nav.history.length - 1];
    return {path: prev, history: nav.history.slice(0, -1)};
}

/** 上一级：到父目录，并把原目录压入返回历史。 */
export function fvNavUp(nav: FolderNav): FolderNav {
    if (nav.path === "") return nav;
    return fvNavEnter(nav, fvParentPath(nav.path));
}

/** 固定分类根 / 根目录不可改名、移动、删除；条目本身可进入。 */
export function fvProtectedPath(path: string): boolean {
    if (path === "") return true;
    return !path.includes("/") && (FOLDER_V2_FIXED_DIRS as readonly string[]).includes(path);
}

export function fvKindLabel(kind: string, dir = false): string {
    if (dir) return "文件夹";
    switch (kind) {
        case "image": return "图片";
        case "video": return "视频";
        case "audio": return "音乐";
        case "archive": return "压缩包";
        case "installer": return "安装包";
        case "document": return "文档";
        default: return "文件";
    }
}

export function fvKindIcon(kind: string): string {
    switch (kind) {
        case "folder": return "📁";
        case "image": return "🖼";
        case "video": return "🎬";
        case "audio": return "🎵";
        case "archive": return "🗜";
        case "installer": return "⚙";
        case "document": return "📄";
        default: return "📎";
    }
}

/** 点击行的唯一语义：文件夹进入下一级；文件打开预览。不做行内展开。 */
export function fvRowIntent(entry: Pick<FolderV2Entry, "dir">): "enter" | "preview" {
    return entry.dir ? "enter" : "preview";
}

export function fvTime(iso: string): string {
    if (!iso) return "";
    const t = new Date(iso);
    if (Number.isNaN(t.getTime())) return iso;
    const p = (n: number): string => String(n).padStart(2, "0");
    return `${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
}

export function fvEmptyText(path: string, query = ""): string {
    if (query) return `没有名字包含「${query}」的文件或文件夹。`;
    if (path === "收件箱") return "收件箱空着；上传的文件会先放在这里。";
    if (path === "") return "这里还是空的。点右上角「上传文件」，或进入「收件箱」「图片」等分类。";
    return "这个文件夹是空的。可以点右上角「新建文件夹」或「上传文件」。";
}

export function fvSafeImageSrc(url: string | undefined): string {
    if (!url) return "";
    return /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,[A-Za-z0-9+/=]+$/.test(url) ? url : "";
}

export type FolderRowsOpts = {
    selecting?: boolean;
    selected?: ReadonlySet<string>;
    showPath?: boolean;
};

/** 横向行列表：每个文件夹/文件一条行；文件夹在前（由后端排序）；行内不嵌套子树。 */
export function fvRowsHtml(entries: FolderV2Entry[], opts: FolderRowsOpts = {}): string {
    const selected = opts.selected ?? new Set<string>();
    return entries.map((e) => {
        const locked = fvProtectedPath(e.path);
        const isSelected = !locked && selected.has(e.path);
        const meta = e.dir
            ? (e.childCount && e.childCount > 0 ? `${e.childCount} 项` : "空文件夹")
            : `${fvKindLabel(e.kind)} · ${fmtBytes(e.size)} · ${fvTime(e.updatedAt)}`;
        const check = locked
            ? `<span class="fv2-check fv2-check-place" aria-hidden="true"></span>`
            : `<label class="fv2-check" title="选择"><input type="checkbox" data-fv-select="${esc(e.path)}" aria-label="选择 ${esc(e.name)}"${isSelected ? " checked" : ""}/></label>`;
        const actions = locked
            ? ""
            : `<span class="fv2-row-actions">
                <button type="button" class="fv2-mini" data-fv-act="rename" data-path="${esc(e.path)}" title="重命名">重命名</button>
                <button type="button" class="fv2-mini" data-fv-act="move" data-path="${esc(e.path)}" title="移动到…">移动</button>
                <button type="button" class="fv2-mini danger" data-fv-act="delete" data-path="${esc(e.path)}" title="删除到回收站">删除</button>
            </span>`;
        return `<div class="fv2-row${e.dir ? " is-folder" : " is-file"}${isSelected ? " is-selected" : ""}${locked ? " is-locked" : ""}" role="listitem" tabindex="0" data-path="${esc(e.path)}" data-dir="${e.dir ? "1" : "0"}" data-kind="${esc(e.kind)}">
            ${check}
            <span class="fv2-row-icon" aria-hidden="true">${esc(e.dir ? "📁" : fvKindIcon(e.kind))}</span>
            <span class="fv2-row-main"><span class="fv2-row-name">${esc(e.name)}</span>${opts.showPath ? `<span class="fv2-row-path">${esc(e.path)}</span>` : ""}</span>
            <span class="fv2-row-meta">${esc(meta)}</span>
            ${actions}
            <span class="fv2-chev" aria-hidden="true">${e.dir ? "›" : ""}</span>
        </div>`;
    }).join("");
}

/** 移动目标选择器里的一行（只列目录；点击进入下一级）。 */
export function fvMoveRowsHtml(entries: FolderV2Entry[]): string {
    const dirs = entries.filter((e) => e.dir);
    if (dirs.length === 0) return `<div class="fv2-move-empty">这个目录下没有子文件夹；可直接「移动到这里」。</div>`;
    return dirs.map((e) => `<button type="button" class="fv2-dirpick" data-fv-move-enter="${esc(e.path)}">
        <span class="fv2-row-icon" aria-hidden="true">📁</span>
        <span class="fv2-row-name">${esc(e.name)}</span>
        <span class="fv2-chev" aria-hidden="true">›</span>
    </button>`).join("");
}

/** 回收站列表。 */
export function fvTrashRowsHtml(entries: FolderV2TrashEntry[]): string {
    if (entries.length === 0) return `<div class="fv2-trash-empty">回收站是空的。</div>`;
    return entries.map((e) => `<div class="fv2-trash-row" data-trash-id="${esc(e.id)}">
        <span class="fv2-row-icon" aria-hidden="true">${e.isDir ? "📁" : "📄"}</span>
        <span class="fv2-trash-main">
            <span class="fv2-row-name">${esc(e.name)}</span>
            <span class="fv2-row-path">原位置：${esc(e.originalPath)}${e.isDir ? ` · ${e.fileCount} 个文件` : ""} · ${fmtBytes(e.size)} · ${esc(fvTime(e.deletedAt))}</span>
        </span>
        <button type="button" class="fv2-mini" data-fv-restore="${esc(e.id)}" title="还原到原位置">还原</button>
    </div>`).join("");
}

/** 预览内容（图片 / 纯文本 / 仅信息）。所有内容都转义；图片只接受后端生成的 data URL。 */
export function fvPreviewHtml(preview: FolderV2Preview): string {
    if (preview.mode === "image") {
        const src = fvSafeImageSrc(preview.dataUrl);
        if (src) {
            return `<div class="fv2-preview-stage"><img class="fv2-preview-img" src="${esc(src)}" alt="${esc(preview.name)}"/></div>${preview.note ? `<p class="fv2-preview-note">${esc(preview.note)}</p>` : ""}`;
        }
        return `<div class="fv2-preview-none"><p>${esc(preview.note || "图片预览不可用。")}</p></div>`;
    }
    if (preview.mode === "text" && typeof preview.text === "string") {
        return `<pre class="fv2-preview-text" tabindex="0">${esc(preview.text)}</pre>${preview.note ? `<p class="fv2-preview-note">${esc(preview.note)}</p>` : ""}`;
    }
    return `<div class="fv2-preview-none"><span class="fv2-preview-bigicon" aria-hidden="true">${esc(fvKindIcon("other"))}</span><p>${esc(preview.note || "当前版本不支持预览这个文件。")}</p></div>`;
}

/** 只在文件夹页里插入样式表（index.html 不改；public 文件由 Vite 拷到站点根）。 */
function ensureFolderCss(): void {
    if (typeof document === "undefined" || document.getElementById("fv2-stylesheet")) return;
    const link = document.createElement("link");
    link.id = "fv2-stylesheet";
    link.rel = "stylesheet";
    link.href = "/folder-v2.css";
    document.head.appendChild(link);
}

// ---------------------------------------------------------------------------
// 页面
// ---------------------------------------------------------------------------

export const renderFolderPage = (ctx: PanelCtx): void => {
    disposeFolderActive?.();
    const {body, pageActions} = ctx;
    ensureFolderCss();

    const storageKey = `bab.folder.v2.path.${ctx.slug || "agent"}`;
    let savedPath = "";
    try {
        savedPath = localStorage.getItem(storageKey) || "";
    } catch {
        savedPath = "";
    }

    // ---- 页面状态 ----
    let nav: FolderNav = fvNewNav(savedPath);
    let entries: FolderV2Entry[] = [];
    let viewEntries: FolderV2Entry[] = [];
    let searchHits: FolderV2Entry[] = [];
    let searchTruncated = false;
    let query = "";
    let searching = false;
    let loading = false;
    let loadError = "";
    let selecting = false;
    let selected = new Set<string>();
    let trashCount = 0;
    let loadSeq = 0;
    let searchTimer = 0;
    let closeModalFn: (() => void) | null = null;

    pageActions.innerHTML = `
        <button class="btn" id="fv-upload" type="button">上传文件</button>
        <button class="btn ghost" id="fv-new-folder" type="button">新建文件夹</button>`;

    body.innerHTML = `
        <div class="fv2-shell" id="fv-shell">
            <aside class="fv2-side" aria-label="文件夹快捷入口">
                <div class="fv2-side-title">快捷入口</div>
                <button type="button" class="fv2-nav-item" data-fv-dir="">全部文件</button>
                ${FOLDER_V2_FIXED_DIRS.map((d) => `<button type="button" class="fv2-nav-item" data-fv-dir="${esc(d)}">${esc(d)}</button>`).join("")}
                <div class="fv2-side-sep"></div>
                <button type="button" class="fv2-nav-item fv2-trash-link" id="fv-trash-open">
                    <span>回收站</span><span class="fv2-trash-badge" id="fv-trash-count">0</span>
                </button>
                <p class="fv2-side-tip">点击文件夹进入下一级；返回 / 面包屑在列表上方。删除先进回收站。</p>
            </aside>
            <section class="fv2-main" aria-label="文件列表区">
                <div class="fv2-toolbar">
                    <div class="fv2-navbtns">
                        <button type="button" class="fv2-iconbtn" id="fv-back" title="返回上一处访问的目录">← 返回</button>
                        <button type="button" class="fv2-iconbtn" id="fv-up" title="到上一级目录">↑ 上一级</button>
                    </div>
                    <nav class="fv2-breadcrumb" id="fv-breadcrumb" aria-label="当前位置"></nav>
                    <div class="fv2-tools">
                        <div class="fv2-searchbox">
                            <span aria-hidden="true">🔍</span>
                            <input id="fv-search" type="search" placeholder="搜索当前目录（含子文件夹）" autocomplete="off" spellcheck="false" aria-label="搜索文件名"/>
                        </div>
                        <button type="button" class="fv2-iconbtn" id="fv-select-toggle" aria-pressed="false">多选</button>
                    </div>
                </div>
                <div class="fv2-subbar">
                    <span class="fv2-count" id="fv-count"></span>
                    <span class="fv2-hint" id="fv-hint"></span>
                    <div class="fv2-selbar" id="fv-selbar" hidden>
                        <span id="fv-selinfo"></span>
                        <button type="button" class="fv2-mini" id="fv-sel-all">全选</button>
                        <button type="button" class="fv2-mini" id="fv-sel-move">移动到…</button>
                        <button type="button" class="fv2-mini danger" id="fv-sel-delete">删除</button>
                        <button type="button" class="fv2-mini" id="fv-sel-clear">取消选择</button>
                    </div>
                </div>
                <div class="fv2-list" id="fv-list" role="list" aria-label="文件列表"></div>
                <div class="fv2-empty" id="fv-empty" hidden></div>
                <div class="fv2-error" id="fv-error" hidden></div>
            </section>
        </div>`;

    const q = <T extends HTMLElement>(selector: string): T => {
        const el = body.querySelector<T>(selector);
        if (!el) throw new Error(`文件夹页元素缺失：${selector}`);
        return el;
    };
    const shell = q<HTMLDivElement>("#fv-shell");
    const sideEl = q<HTMLElement>(".fv2-side");
    const listEl = q<HTMLDivElement>("#fv-list");
    const emptyEl = q<HTMLDivElement>("#fv-empty");
    const errorEl = q<HTMLDivElement>("#fv-error");
    const breadcrumbEl = q<HTMLElement>("#fv-breadcrumb");
    const backBtn = q<HTMLButtonElement>("#fv-back");
    const upBtn = q<HTMLButtonElement>("#fv-up");
    const selectToggle = q<HTMLButtonElement>("#fv-select-toggle");
    const searchInput = q<HTMLInputElement>("#fv-search");
    const countEl = q<HTMLSpanElement>("#fv-count");
    const hintEl = q<HTMLSpanElement>("#fv-hint");
    const selbarEl = q<HTMLDivElement>("#fv-selbar");
    const selinfoEl = q<HTMLSpanElement>("#fv-selinfo");
    const trashCountEl = q<HTMLSpanElement>("#fv-trash-count");
    const modalRoot = document.createElement("div");
    modalRoot.className = "fv2-modal-root";
    modalRoot.id = "fv-modal-root";
    document.body.appendChild(modalRoot);
    activeFolderPortal = modalRoot;

    const refresh = async (): Promise<void> => {
        await load({fallbackOnError: false});
    };

    const clearSearchState = (): void => {
        query = "";
        searching = false;
        searchInput.value = "";
        window.clearTimeout(searchTimer);
    };

    // ---- 渲染 ----
    const paint = (): void => {
        viewEntries = searching ? searchHits : entries;
        const crumbs = fvBreadcrumb(nav.path);
        breadcrumbEl.innerHTML = crumbs.map((c) => c.current
            ? `<span class="fv2-crumb is-current" aria-current="page">${esc(c.label)}</span>`
            : `<button type="button" class="fv2-crumb" data-fv-crumb="${esc(c.path)}">${esc(c.label)}</button>`)
            .join(`<span class="fv2-crumb-sep" aria-hidden="true">/</span>`);
        backBtn.disabled = nav.history.length === 0;
        upBtn.disabled = nav.path === "";
        sideEl.querySelectorAll<HTMLElement>("[data-fv-dir]").forEach((el) => {
            el.classList.toggle("is-active", (el.dataset.fvDir || "") === nav.path);
        });
        shell.classList.toggle("is-selecting", selecting);
        selectToggle.classList.toggle("is-on", selecting);
        selectToggle.setAttribute("aria-pressed", selecting ? "true" : "false");
        selectToggle.textContent = selecting ? "退出多选" : "多选";
        trashCountEl.textContent = String(trashCount);
        trashCountEl.classList.toggle("is-zero", trashCount === 0);

        if (loading) {
            listEl.innerHTML = `<div class="fv2-loading" role="status">正在读取…</div>`;
            emptyEl.hidden = true;
            errorEl.hidden = true;
        } else if (loadError) {
            listEl.innerHTML = "";
            emptyEl.hidden = true;
            errorEl.hidden = false;
            errorEl.innerHTML = `<div class="fv2-error-inner"><p>${esc(loadError)}</p><button type="button" class="btn ghost sm" id="fv-retry">重试</button></div>`;
            errorEl.querySelector<HTMLButtonElement>("#fv-retry")?.addEventListener("click", () => void load({fallbackOnError: false}));
        } else if (viewEntries.length === 0) {
            listEl.innerHTML = "";
            emptyEl.hidden = false;
            errorEl.hidden = true;
            const title = searching ? fvEmptyText(nav.path, query.trim()) : fvEmptyText(nav.path);
            emptyEl.innerHTML = `<div class="fv2-empty-icon" aria-hidden="true">🗂</div><p class="fv2-empty-title">${esc(title)}</p><p class="fv2-empty-sub">${searching ? "试试缩短关键词，或清空搜索框。" : "列表里只显示当前这一层；点击文件夹进入下一级。"}</p>`;
        } else {
            listEl.innerHTML = fvRowsHtml(viewEntries, {selecting, selected, showPath: searching});
            emptyEl.hidden = true;
            errorEl.hidden = true;
        }

        const liveSelected = Array.from(selected).filter((p) => viewEntries.some((e) => e.path === p));
        if (liveSelected.length !== selected.size) {
            selected = new Set(liveSelected);
        }
        countEl.textContent = searching
            ? `搜索到 ${viewEntries.length} 项${searchTruncated ? "（只显示前 200 项）" : ""}`
            : `共 ${viewEntries.length} 项`;
        hintEl.textContent = searching ? `范围：${nav.path || "全部文件"}（含子文件夹）` : "";
        selbarEl.hidden = !selecting || selected.size === 0 || loading;
        selinfoEl.textContent = `已选 ${selected.size} 项`;
    };

    // ---- 加载 ----
    const load = async (opts: {fallbackOnError?: boolean} = {}): Promise<void> => {
        if (!shell.isConnected) return;
        const seq = ++loadSeq;
        const qtext = query.trim();
        searching = qtext !== "";
        loading = true;
        loadError = "";
        paint();
        try {
            if (searching) {
                const res = await fvSearch(nav.path, qtext);
                if (seq !== loadSeq || !shell.isConnected) return;
                searchHits = res.hits;
                searchTruncated = res.truncated;
            } else {
                const res = await fvList(nav.path);
                if (seq !== loadSeq || !shell.isConnected) return;
                entries = res.entries;
                trashCount = res.trashCount;
            }
            loading = false;
            loadError = "";
            try {
                localStorage.setItem(storageKey, nav.path);
            } catch {
                /* 无 localStorage 也不影响页面 */
            }
            paint();
        } catch (err) {
            if (seq !== loadSeq || !shell.isConnected) return;
            // 启动时恢复的旧路径可能已被删：退回根目录再读一次。
            if (opts.fallbackOnError && nav.path !== "") {
                nav = fvNewNav("");
                clearSearchState();
                await load();
                return;
            }
            loading = false;
            loadError = errText(err) || "读取文件夹失败";
            paint();
        }
    };

    // ---- 导航 ----
    const resetForNav = (): void => {
        clearSearchState();
        selected = new Set();
        selecting = false;
    };

    const navigateTo = async (target: string): Promise<void> => {
        if (target === nav.path) {
            if (searching || query) {
                clearSearchState();
                await load();
            }
            return;
        }
        resetForNav();
        nav = fvNavEnter(nav, target);
        await load({fallbackOnError: true});
    };

    const goBack = async (): Promise<void> => {
        if (nav.history.length === 0) return;
        resetForNav();
        nav = fvNavBack(nav);
        await load({fallbackOnError: true});
    };

    const goUp = async (): Promise<void> => {
        if (nav.path === "") return;
        resetForNav();
        nav = fvNavUp(nav);
        await load({fallbackOnError: true});
    };

    // ---- 选择 ----
    const toggleSelect = (path: string, checked?: boolean): void => {
        if (fvProtectedPath(path)) return;
        if (checked === undefined) {
            if (selected.has(path)) selected.delete(path);
            else selected.add(path);
        } else if (checked) {
            selected.add(path);
        } else {
            selected.delete(path);
        }
        selecting = true;
        paint();
    };

    const clearSelection = (): void => {
        selected = new Set();
        selecting = false;
        paint();
    };

    // ---- 弹层基础 ----
    type ModalHandle = {root: HTMLElement; close: () => void};
    const showModal = (inner: string, onClose?: () => void): ModalHandle => {
        modalRoot.innerHTML = `<div class="fv2-overlay" data-fv-overlay><div class="fv2-modal" role="dialog" aria-modal="true">${inner}</div></div>`;
        const overlay = modalRoot.querySelector<HTMLElement>(".fv2-overlay")!;
        const root = modalRoot.querySelector<HTMLElement>(".fv2-modal")!;
        const close = (): void => {
            if (overlay.isConnected) overlay.remove();
            if (closeModalFn === close) closeModalFn = null;
            onClose?.();
        };
        overlay.addEventListener("mousedown", (ev) => {
            if (ev.target === overlay) close();
        });
        closeModalFn = close;
        return {root, close};
    };

    const openNotice = (title: string, lines: string[]): void => {
        const m = showModal(`<div class="fv2-modal-head"><div class="fv2-modal-title">${esc(title)}</div><button type="button" class="fv2-modal-close" data-fv-close aria-label="关闭">×</button></div>
            <div class="fv2-modal-body"><ul class="fv2-notice-list">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>
            <div class="fv2-modal-foot"><button type="button" class="btn ghost" data-fv-close>知道了</button></div>`);
        m.root.querySelectorAll<HTMLElement>("[data-fv-close]").forEach((el) => el.addEventListener("click", () => m.close()));
    };

    // ---- 预览 ----
    const openPreview = async (entry: FolderV2Entry): Promise<void> => {
        const m = showModal(`<div class="fv2-modal-head"><div class="fv2-modal-title">${esc(entry.name)}</div><button type="button" class="fv2-modal-close" data-fv-close aria-label="关闭">×</button></div>
            <div class="fv2-modal-body" id="fv-preview-body"><div class="fv2-loading" role="status">正在读取预览…</div></div>
            <div class="fv2-modal-foot fv2-preview-foot"><span class="fv2-preview-meta">${esc(fvKindLabel(entry.kind))} · ${esc(fmtBytes(entry.size))} · ${esc(fvTime(entry.updatedAt))}</span><span class="fv2-preview-path" title="${esc(entry.path)}">${esc(entry.path)}</span></div>`);
        m.root.querySelector<HTMLElement>("[data-fv-close]")?.addEventListener("click", () => m.close());
        const box = m.root.querySelector<HTMLElement>("#fv-preview-body");
        if (!box) return;
        try {
            const pv = await fvPreview(entry.path);
            if (!m.root.isConnected || !box.isConnected) return;
            box.innerHTML = fvPreviewHtml(pv);
        } catch (err) {
            if (!m.root.isConnected || !box.isConnected) return;
            box.innerHTML = `<div class="fv2-preview-none"><p>${esc(errText(err) || "读取预览失败")}</p></div>`;
        }
    };

    // ---- 重命名 ----
    const openRename = (entry: FolderV2Entry): void => {
        const m = showModal(`<div class="fv2-modal-head"><div class="fv2-modal-title">重命名</div><button type="button" class="fv2-modal-close" data-fv-close aria-label="关闭">×</button></div>
            <div class="fv2-modal-body">
                <label class="fv2-field-label" for="fv-rename-input">新名字（最多 60 字）</label>
                <input id="fv-rename-input" class="fv2-text-input" type="text" maxlength="60" value="${esc(entry.name)}" autocomplete="off" spellcheck="false"/>
                <p class="fv2-form-error" id="fv-rename-error" role="alert" hidden></p>
            </div>
            <div class="fv2-modal-foot"><button type="button" class="btn ghost" data-fv-close>取消</button><button type="button" class="btn" id="fv-rename-ok">确定</button></div>`);
        const input = m.root.querySelector<HTMLInputElement>("#fv-rename-input")!;
        const errorEl2 = m.root.querySelector<HTMLElement>("#fv-rename-error")!;
        const okBtn = m.root.querySelector<HTMLButtonElement>("#fv-rename-ok")!;
        m.root.querySelectorAll<HTMLElement>("[data-fv-close]").forEach((el) => el.addEventListener("click", () => m.close()));
        const selectStem = (): void => {
            const dot = entry.name.lastIndexOf(".");
            if (!entry.dir && dot > 0) input.setSelectionRange(0, dot);
            else input.select();
        };
        window.setTimeout(() => {
            input.focus();
            selectStem();
        }, 0);
        let busy = false;
        const submit = async (): Promise<void> => {
            if (busy) return;
            const next = input.value.trim();
            errorEl2.hidden = true;
            if (!next) {
                errorEl2.textContent = "先写个名字";
                errorEl2.hidden = false;
                return;
            }
            if (next === entry.name) {
                m.close();
                return;
            }
            busy = true;
            okBtn.disabled = true;
            try {
                await fvRename(entry.path, next);
                m.close();
                toast(`已重命名为「${next}」`);
                await refresh();
            } catch (err) {
                errorEl2.textContent = errText(err) || "重命名失败";
                errorEl2.hidden = false;
            } finally {
                busy = false;
                okBtn.disabled = false;
            }
        };
        okBtn.addEventListener("click", () => void submit());
        input.addEventListener("keydown", (ev) => {
            if (ev.key === "Enter") {
                ev.preventDefault();
                void submit();
            }
        });
    };

    // ---- 删除（进回收站）----
    const openDelete = (items: FolderV2Entry[]): void => {
        if (items.length === 0) return;
        const one = items.length === 1 ? items[0] : null;
        let message = `将把选中的 ${items.length} 项移入回收站，可在回收站还原。`;
        if (one) {
            if (one.dir) {
                const n = one.childCount ?? 0;
                message = n > 0
                    ? `将把文件夹「${one.name}」及其中 ${n} 项一起移入回收站，可在回收站还原。`
                    : `将把空文件夹「${one.name}」移入回收站，可在回收站还原。`;
            } else {
                message = `将把「${one.name}」移入回收站，可在回收站还原。`;
            }
        }
        const m = showModal(`<div class="fv2-modal-head"><div class="fv2-modal-title">删除到回收站</div><button type="button" class="fv2-modal-close" data-fv-close aria-label="关闭">×</button></div>
            <div class="fv2-modal-body"><p class="fv2-confirm-text">${esc(message)}</p><p class="fv2-confirm-sub">不会立刻永久删除；可稍后在「回收站」还原。</p></div>
            <div class="fv2-modal-foot"><button type="button" class="btn ghost" data-fv-close>取消</button><button type="button" class="btn fv2-danger-btn" id="fv-delete-ok">移入回收站</button></div>`);
        const okBtn = m.root.querySelector<HTMLButtonElement>("#fv-delete-ok")!;
        m.root.querySelectorAll<HTMLElement>("[data-fv-close]").forEach((el) => el.addEventListener("click", () => m.close()));
        let busy = false;
        okBtn.addEventListener("click", () => {
            if (busy) return;
            busy = true;
            okBtn.disabled = true;
            void (async () => {
                const failed: string[] = [];
                for (const it of items) {
                    try {
                        await fvDelete(it.path);
                    } catch (err) {
                        failed.push(`${it.name}：${errText(err)}`);
                    }
                }
                m.close();
                selected = new Set();
                selecting = false;
                await refresh();
                if (failed.length) {
                    toast(`有 ${failed.length} 项没能删除`);
                    openNotice("部分项目未能删除", failed);
                } else {
                    toast(items.length === 1 ? "已移入回收站" : `已把 ${items.length} 项移入回收站`);
                }
            })();
        });
    };

    // ---- 移动到…（同款行列表导航，不展开树）----
    const openMove = (items: FolderV2Entry[]): void => {
        if (items.length === 0) return;
        const movingFolders = items.filter((it) => it.dir);
        const isBlocked = (path: string): boolean => movingFolders.some((it) => path === it.path || path.startsWith(`${it.path}/`));
        const m = showModal(`<div class="fv2-modal-head"><div class="fv2-modal-title">移动到…</div><button type="button" class="fv2-modal-close" data-fv-close aria-label="关闭">×</button></div>
            <div class="fv2-move-nav">
                <button type="button" class="fv2-iconbtn" data-fv-move-back>← 返回</button>
                <button type="button" class="fv2-iconbtn" data-fv-move-up>↑ 上一级</button>
                <nav class="fv2-breadcrumb" id="fv-move-crumb" aria-label="目标位置"></nav>
            </div>
            <div class="fv2-modal-body fv2-move-body" id="fv-move-list"></div>
            <div class="fv2-modal-foot fv2-move-foot">
                <span class="fv2-move-target" id="fv-move-target"></span>
                <span class="fv2-move-btns"><button type="button" class="btn ghost" data-fv-close>取消</button><button type="button" class="btn" id="fv-move-ok">移动到这里</button></span>
            </div>`);
        let mnav: FolderNav = fvNewNav(nav.path);
        let mentries: FolderV2Entry[] = [];
        let mloading = false;
        let mbusy = false;
        const listBox = m.root.querySelector<HTMLElement>("#fv-move-list")!;
        const crumbBox = m.root.querySelector<HTMLElement>("#fv-move-crumb")!;
        const targetEl = m.root.querySelector<HTMLElement>("#fv-move-target")!;
        const backEl = m.root.querySelector<HTMLButtonElement>("[data-fv-move-back]")!;
        const upEl = m.root.querySelector<HTMLButtonElement>("[data-fv-move-up]")!;
        const okEl = m.root.querySelector<HTMLButtonElement>("#fv-move-ok")!;
        const paintMove = (): void => {
            crumbBox.innerHTML = fvBreadcrumb(mnav.path).map((c) => c.current
                ? `<span class="fv2-crumb is-current" aria-current="page">${esc(c.label)}</span>`
                : `<button type="button" class="fv2-crumb" data-fv-move-crumb="${esc(c.path)}">${esc(c.label)}</button>`)
                .join(`<span class="fv2-crumb-sep" aria-hidden="true">/</span>`);
            backEl.disabled = mnav.history.length === 0;
            upEl.disabled = mnav.path === "";
            targetEl.textContent = `目标：${mnav.path || "全部文件（根目录）"}`;
            listBox.innerHTML = mloading
                ? `<div class="fv2-loading" role="status">正在读取…</div>`
                : fvMoveRowsHtml(mentries);
            okEl.disabled = mbusy || mloading;
        };
        const loadMoveDir = async (): Promise<void> => {
            mloading = true;
            paintMove();
            try {
                const res = await fvList(mnav.path);
                if (!m.root.isConnected) return;
                mentries = res.entries.filter((e) => e.dir && !isBlocked(e.path));
                mloading = false;
                paintMove();
            } catch (err) {
                if (!m.root.isConnected) return;
                mloading = false;
                mentries = [];
                paintMove();
                listBox.innerHTML = `<div class="fv2-move-empty">${esc(errText(err) || "读取目录失败")}</div>`;
            }
        };
        m.root.querySelectorAll<HTMLElement>("[data-fv-close]").forEach((el) => el.addEventListener("click", () => m.close()));
        m.root.addEventListener("click", (ev) => {
            const t = ev.target as HTMLElement | null;
            if (!t) return;
            const enter = t.closest<HTMLElement>("[data-fv-move-enter]");
            if (enter) {
                const next = enter.dataset.fvMoveEnter || "";
                if (next === mnav.path) return;
                mnav = fvNavEnter(mnav, next);
                void loadMoveDir();
                return;
            }
            const crumb = t.closest<HTMLElement>("[data-fv-move-crumb]");
            if (crumb) {
                const next = crumb.dataset.fvMoveCrumb || "";
                if (next === mnav.path) return;
                mnav = fvNavEnter(mnav, next);
                void loadMoveDir();
            }
        });
        backEl.addEventListener("click", () => {
            if (mnav.history.length === 0) return;
            mnav = fvNavBack(mnav);
            void loadMoveDir();
        });
        upEl.addEventListener("click", () => {
            if (mnav.path === "") return;
            mnav = fvNavUp(mnav);
            void loadMoveDir();
        });
        okEl.addEventListener("click", () => {
            if (mbusy || mloading) return;
            mbusy = true;
            okEl.disabled = true;
            void (async () => {
                const target = mnav.path;
                const failed: string[] = [];
                for (const it of items) {
                    try {
                        await fvMove(it.path, target);
                    } catch (err) {
                        failed.push(`${it.name}：${errText(err)}`);
                    }
                }
                m.close();
                selected = new Set();
                selecting = false;
                await refresh();
                if (failed.length) {
                    toast(`有 ${failed.length} 项没能移动`);
                    openNotice("部分项目未能移动", failed);
                } else {
                    toast(`已移动到「${target || "全部文件"}」`);
                }
            })();
        });
        void loadMoveDir();
    };

    // ---- 回收站 ----
    const openTrash = (): void => {
        const m = showModal(`<div class="fv2-modal-head"><div class="fv2-modal-title">回收站</div><button type="button" class="fv2-modal-close" data-fv-close aria-label="关闭">×</button></div>
            <div class="fv2-modal-body" id="fv-trash-body"><div class="fv2-loading" role="status">正在读取回收站…</div></div>
            <div class="fv2-modal-foot fv2-trash-foot">
                <span class="fv2-trash-note">删除的文件会先到这里；还原后可回到原位置。</span>
                <span class="fv2-move-btns"><button type="button" class="btn ghost" data-fv-close>关闭</button><button type="button" class="btn fv2-danger-btn" id="fv-trash-empty" disabled>清空回收站</button></span>
            </div>`);
        const bodyEl = m.root.querySelector<HTMLElement>("#fv-trash-body")!;
        const emptyBtn = m.root.querySelector<HTMLButtonElement>("#fv-trash-empty")!;
        m.root.querySelectorAll<HTMLElement>("[data-fv-close]").forEach((el) => el.addEventListener("click", () => m.close()));
        let armed = false;
        const loadTrashInto = async (): Promise<void> => {
            try {
                const list = await fvTrashList();
                if (!m.root.isConnected) return;
                bodyEl.innerHTML = fvTrashRowsHtml(list);
                emptyBtn.disabled = list.length === 0;
                if (list.length === 0) {
                    armed = false;
                    emptyBtn.textContent = "清空回收站";
                }
            } catch (err) {
                if (!m.root.isConnected) return;
                bodyEl.innerHTML = `<div class="fv2-trash-empty">${esc(errText(err) || "读取回收站失败")}</div>`;
                emptyBtn.disabled = true;
            }
        };
        bodyEl.addEventListener("click", (ev) => {
            const t = ev.target as HTMLElement | null;
            const btn = t?.closest<HTMLButtonElement>("[data-fv-restore]");
            if (!btn || btn.disabled) return;
            const id = btn.dataset.fvRestore || "";
            btn.disabled = true;
            void (async () => {
                try {
                    const to = await fvRestore(id);
                    if (!m.root.isConnected) return;
                    toast(to ? `已还原到「${to}」` : "已还原");
                    await loadTrashInto();
                    await refresh();
                } catch (err) {
                    if (!m.root.isConnected) return;
                    btn.disabled = false;
                    toast(errText(err) || "还原失败");
                }
            })();
        });
        emptyBtn.addEventListener("click", () => {
            if (emptyBtn.disabled) return;
            if (!armed) {
                armed = true;
                emptyBtn.textContent = "再点一次：清空且不可恢复";
                return;
            }
            emptyBtn.disabled = true;
            void (async () => {
                try {
                    await fvEmptyTrash();
                    if (!m.root.isConnected) return;
                    toast("回收站已清空");
                    armed = false;
                    emptyBtn.textContent = "清空回收站";
                    await loadTrashInto();
                    await refresh();
                } catch (err) {
                    if (!m.root.isConnected) return;
                    emptyBtn.disabled = false;
                    toast(errText(err) || "清空回收站失败");
                }
            })();
        });
        void loadTrashInto();
    };

    // ---- 新建文件夹 ----
    const openNewFolder = (): void => {
        const m = showModal(`<div class="fv2-modal-head"><div class="fv2-modal-title">新建文件夹</div><button type="button" class="fv2-modal-close" data-fv-close aria-label="关闭">×</button></div>
            <div class="fv2-modal-body">
                <p class="fv2-confirm-sub">位置：${esc(nav.path || "全部文件（根目录）")}</p>
                <label class="fv2-field-label" for="fv-new-name">文件夹名字（最多 60 字）</label>
                <input id="fv-new-name" class="fv2-text-input" type="text" maxlength="60" placeholder="例如：新文件夹" autocomplete="off" spellcheck="false"/>
                <p class="fv2-form-error" id="fv-new-error" role="alert" hidden></p>
            </div>
            <div class="fv2-modal-foot"><button type="button" class="btn ghost" data-fv-close>取消</button><button type="button" class="btn" id="fv-new-ok">新建</button></div>`);
        const input = m.root.querySelector<HTMLInputElement>("#fv-new-name")!;
        const errorEl2 = m.root.querySelector<HTMLElement>("#fv-new-error")!;
        const okBtn = m.root.querySelector<HTMLButtonElement>("#fv-new-ok")!;
        m.root.querySelectorAll<HTMLElement>("[data-fv-close]").forEach((el) => el.addEventListener("click", () => m.close()));
        window.setTimeout(() => input.focus(), 0);
        let busy = false;
        const submit = async (): Promise<void> => {
            if (busy) return;
            const name = input.value.trim();
            errorEl2.hidden = true;
            if (!name) {
                errorEl2.textContent = "先写个名字";
                errorEl2.hidden = false;
                return;
            }
            busy = true;
            okBtn.disabled = true;
            try {
                await fvCreate(nav.path, name);
                m.close();
                toast(`已新建文件夹「${name}」`);
                if (searching || query) clearSearchState();
                await refresh();
            } catch (err) {
                errorEl2.textContent = errText(err) || "新建失败";
                errorEl2.hidden = false;
            } finally {
                busy = false;
                okBtn.disabled = false;
            }
        };
        okBtn.addEventListener("click", () => void submit());
        input.addEventListener("keydown", (ev) => {
            if (ev.key === "Enter") {
                ev.preventDefault();
                void submit();
            }
        });
    };

    // ---- 上传 ----
    const onUpload = async (): Promise<void> => {
        const uploadBtn = pageActions.querySelector<HTMLButtonElement>("#fv-upload");
        if (uploadBtn?.disabled) return;
        if (uploadBtn) uploadBtn.disabled = true;
        try {
            const res = await fvImport(nav.path);
            if (!shell.isConnected) return;
            if (res.added.length === 0 && res.rejected.length === 0) return; // 取消选择
            if (res.added.length > 0) {
                if (searching || query) clearSearchState();
                await refresh();
            }
            if (res.rejected.length === 0) {
                toast(res.added.length === 1 ? "已上传 1 个文件" : `已上传 ${res.added.length} 个文件`);
            } else {
                toast(`已上传 ${res.added.length} 个；${res.rejected.length} 个未加入`);
                openNotice("部分文件没有加入", res.rejected.map((r) => `${r.name}：${r.reason}`));
            }
        } catch (err) {
            if (shell.isConnected) toast(errText(err) || "上传失败");
        } finally {
            if (uploadBtn) uploadBtn.disabled = false;
        }
    };

    // ---- 事件 ----
    pageActions.querySelector<HTMLButtonElement>("#fv-upload")?.addEventListener("click", () => void onUpload());
    pageActions.querySelector<HTMLButtonElement>("#fv-new-folder")?.addEventListener("click", () => openNewFolder());
    backBtn.addEventListener("click", () => void goBack());
    upBtn.addEventListener("click", () => void goUp());
    selectToggle.addEventListener("click", () => {
        selecting = !selecting;
        if (!selecting) selected = new Set();
        paint();
    });
    breadcrumbEl.addEventListener("click", (ev) => {
        const t = ev.target as HTMLElement | null;
        const crumb = t?.closest<HTMLElement>("[data-fv-crumb]");
        if (crumb) void navigateTo(crumb.dataset.fvCrumb || "");
    });
    sideEl.addEventListener("click", (ev) => {
        const t = ev.target as HTMLElement | null;
        if (!t) return;
        if (t.closest("#fv-trash-open")) {
            openTrash();
            return;
        }
        const dir = t.closest<HTMLElement>("[data-fv-dir]");
        if (dir) void navigateTo(dir.dataset.fvDir || "");
    });
    searchInput.addEventListener("input", () => {
        query = searchInput.value;
        window.clearTimeout(searchTimer);
        if (!query.trim()) {
            searching = false;
            selected = new Set();
            void load();
            return;
        }
        searchTimer = window.setTimeout(() => {
            selected = new Set();
            void load();
        }, 280);
    });
    searchInput.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
            ev.preventDefault();
            window.clearTimeout(searchTimer);
            void load();
        }
    });

    listEl.addEventListener("change", (ev) => {
        const cb = ev.target as HTMLInputElement | null;
        if (!cb || !cb.matches("input[data-fv-select]")) return;
        toggleSelect(cb.dataset.fvSelect || "", cb.checked);
    });
    listEl.addEventListener("click", (ev) => {
        const t = ev.target as HTMLElement | null;
        if (!t) return;
        if (t.closest("[data-fv-act]")) return; // 由下方统一处理
        if (t.closest(".fv2-check") || t.closest("input")) return; // 点复选框只选择
        const row = t.closest<HTMLElement>(".fv2-row");
        if (!row) return;
        const entry = viewEntries.find((e) => e.path === (row.dataset.path || ""));
        if (!entry) return;
        if (ev.ctrlKey || ev.metaKey) {
            toggleSelect(entry.path);
            return;
        }
        if (fvRowIntent(entry) === "enter") {
            if (searching || query) clearSearchState();
            void navigateTo(entry.path);
            return;
        }
        void openPreview(entry);
    });
    listEl.addEventListener("click", (ev) => {
        const t = ev.target as HTMLElement | null;
        const btn = t?.closest<HTMLButtonElement>("[data-fv-act]");
        if (!btn) return;
        ev.stopPropagation();
        const entry = viewEntries.find((e) => e.path === (btn.dataset.path || ""));
        if (!entry) return;
        const act = btn.dataset.fvAct || "";
        if (act === "rename") openRename(entry);
        else if (act === "move") openMove([entry]);
        else if (act === "delete") openDelete([entry]);
    });

    q<HTMLButtonElement>("#fv-sel-all").addEventListener("click", () => {
        selected = new Set(viewEntries.filter((e) => !fvProtectedPath(e.path)).map((e) => e.path));
        selecting = true;
        paint();
    });
    q<HTMLButtonElement>("#fv-sel-move").addEventListener("click", () => {
        const items = viewEntries.filter((e) => selected.has(e.path));
        if (items.length) openMove(items);
    });
    q<HTMLButtonElement>("#fv-sel-delete").addEventListener("click", () => {
        const items = viewEntries.filter((e) => selected.has(e.path));
        if (items.length) openDelete(items);
    });
    q<HTMLButtonElement>("#fv-sel-clear").addEventListener("click", () => clearSelection());

    const onDocumentKey = (ev: KeyboardEvent): void => {
        if (!shell.isConnected) {
            document.removeEventListener("keydown", onDocumentKey);
            return;
        }
        if (ev.key !== "Escape") return;
        if (closeModalFn) {
            closeModalFn();
            ev.preventDefault();
            return;
        }
        if (selecting) {
            clearSelection();
            ev.preventDefault();
            return;
        }
        if (searching || query || searchInput.value) {
            clearSearchState();
            void load();
        }
    };
    document.addEventListener("keydown", onDocumentKey);

    disposeFolderActive = () => {
        if (closeModalFn) closeModalFn();
        document.removeEventListener("keydown", onDocumentKey);
        window.clearTimeout(searchTimer);
        if (modalRoot.isConnected) modalRoot.remove();
        if (activeFolderPortal === modalRoot) activeFolderPortal = null;
        disposeFolderActive = null;
    };

    // 首次进入：根目录（或上次位置，失效则自动回退到根）。
    void load({fallbackOnError: true});
};

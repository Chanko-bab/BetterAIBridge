import {AppService} from "../../bindings/betteraibridge";
import {errText, esc, toast} from "./core";
import type {PanelCtx} from "./shell";
import type {FolderEntry} from "./types";

// 文件夹页：智能体自己的一个普通目录（<agent>/files）。
// 只做客官级操作：列出/新建子文件夹/导入/删除/在资源管理器里打开。
export const renderFolderPage = (ctx: PanelCtx): void => {
    const {body, pageActions} = ctx;

    const fmtSize = (bytes: number): string => {
        if (!bytes) return "—";
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    };

    pageActions.innerHTML = `
        <button class="btn ghost" id="folder-open">打开目录</button>
        <button class="btn ghost" id="folder-new">新建文件夹</button>
        <button class="btn" id="folder-import">导入文件</button>
    `;
    body.innerHTML = `
        <div class="card folder-card">
            <div class="folder-new" id="folder-new-row" hidden>
                <input id="folder-new-name" maxlength="60" placeholder="文件夹名字（最多 60 字）"/>
                <button class="btn" id="folder-new-ok">确定</button>
                <button class="btn ghost" id="folder-new-cancel">取消</button>
            </div>
            <div class="folder-list" id="folder-list">
                <div class="empty-state">正在读…</div>
            </div>
        </div>
    `;

    const listEl = document.getElementById("folder-list")!;
    const rowEl = document.getElementById("folder-new-row") as HTMLDivElement;
    const nameEl = document.getElementById("folder-new-name") as HTMLInputElement;

    const paint = (items: FolderEntry[]) => {
        if (!items.length) {
            listEl.innerHTML = `<div class="empty-state">文件夹是空的。</div>`;
            return;
        }
        listEl.innerHTML = items.map((it) => `
            <div class="folder-row" data-name="${esc(it.name)}" data-dir="${it.dir ? "1" : "0"}">
                <span class="folder-icon">${it.dir ? "📁" : "📄"}</span>
                <span class="folder-name">${esc(it.name)}</span>
                <span class="folder-size">${it.dir ? "" : fmtSize(it.size)}</span>
                <span class="folder-actions">
                    <button class="btn ghost sm" data-reveal>打开</button>
                    <button class="btn ghost sm danger" data-del>删除</button>
                </span>
            </div>
        `).join("");
    };

    const load = async () => {
        try {
            paint(await AppService.FolderList() as unknown as FolderEntry[]);
        } catch (err) {
            listEl.innerHTML = `<div class="empty-state">${esc(errText(err))}</div>`;
        }
    };

    document.getElementById("folder-open")!.addEventListener("click", async () => {
        try {
            await AppService.FolderOpen();
        } catch (err) {
            toast(errText(err));
        }
    });
    document.getElementById("folder-import")!.addEventListener("click", async () => {
        try {
            const items = await AppService.FolderImport() as unknown as FolderEntry[];
            paint(items);
            toast("已导入");
        } catch (err) {
            toast(errText(err));
        }
    });
    document.getElementById("folder-new")!.addEventListener("click", () => {
        rowEl.hidden = false;
        nameEl.value = "";
        nameEl.focus();
    });
    document.getElementById("folder-new-cancel")!.addEventListener("click", () => {
        rowEl.hidden = true;
    });
    const create = async () => {
        const name = nameEl.value.trim();
        if (!name) {
            toast("先写个名字");
            return;
        }
        try {
            await AppService.FolderCreate(name);
            rowEl.hidden = true;
            nameEl.value = "";
            await load();
            toast(`已建文件夹「${name}」`);
        } catch (err) {
            toast(errText(err));
        }
    };
    document.getElementById("folder-new-ok")!.addEventListener("click", () => void create());
    nameEl.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") void create();
        if (ev.key === "Escape") rowEl.hidden = true;
    });
    listEl.addEventListener("click", async (ev) => {
        const target = ev.target as HTMLElement;
        const row = target.closest<HTMLElement>(".folder-row");
        if (!row) return;
        const name = row.dataset.name || "";
        if (target.closest("[data-reveal]")) {
            try {
                await AppService.FolderReveal(name);
            } catch (err) {
                toast(errText(err));
            }
            return;
        }
        if (target.closest("[data-del]")) {
            if (!window.confirm(`删除「${name}」？`)) return;
            try {
                await AppService.FolderDelete(name);
                await load();
                toast("已删除");
            } catch (err) {
                toast(errText(err));
            }
        }
    });
    void load();
};

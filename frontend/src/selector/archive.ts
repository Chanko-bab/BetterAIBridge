/** 选择器：智能体存档的导出/导入/进度（.bab 包）。 */
import {AppService} from "../../bindings/betteraibridge";
import type {AgentView, ArchiveInfo, ArchiveProgress} from "../panel/types";
import {esc, toast} from "../panel/core";


export function archiveSize(n: number): string {
    if (!Number.isFinite(n) || n <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let v = n;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
        v /= 1024;
        i++;
    }
    return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

// 导出前问一句要不要带 Key：默认不带。
export function showArchiveExport(agent: AgentView): Promise<boolean | null> {
    return new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.className = "detail-overlay";
        document.body.appendChild(overlay);
        let settled = false;
        const finish = (value: boolean | null) => {
            if (settled) return;
            settled = true;
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), 180);
            resolve(value);
        };
        overlay.innerHTML = `
            <div class="detail-sheet ax-sheet">
                <div class="detail-sheet-head">
                    <div>
                        <h2>导出存档 · ${esc(agent.name)}</h2>
                        <p class="detail-sub">把人格、记忆、情绪、聊天记录和模组打成一个 .babpak。</p>
                    </div>
                    <button class="btn ghost" id="ax-close">关闭</button>
                </div>
                <label class="ax-check">
                    <input type="checkbox" id="ax-key">
                    <span>包含 API Key</span>
                </label>
                <p class="detail-sub ax-warn">默认不带。带上后换电脑不用重填，但拿到存档的人也能用这份额度。</p>
                <div class="ms-foot">
                    <span class="ms-note">聊天记录只带最近 14 天（至少 200 条、最多 2000 条）。</span>
                    <button class="btn" id="ax-ok">导出</button>
                </div>
            </div>`;
        requestAnimationFrame(() => overlay.classList.add("show"));
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) finish(null);
        });
        overlay.querySelector("#ax-close")!.addEventListener("click", () => finish(null));
        overlay.querySelector("#ax-ok")!.addEventListener("click", () => {
            const key = (overlay.querySelector("#ax-key") as HTMLInputElement).checked;
            finish(key);
        });
    });
}

export function showArchiveImport(info: ArchiveInfo): Promise<boolean> {
    return new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.className = "detail-overlay";
        document.body.appendChild(overlay);
        let settled = false;
        const finish = (value: boolean) => {
            if (settled) return;
            settled = true;
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), 180);
            resolve(value);
        };
        const chat = info.chat?.lines ? `最近 ${info.chat.lines} 条` : "没有聊天记录";
        const mem = info.memory
            ? `${info.memory.lines} 行 / ${info.memory.days} 个文件${info.memory.digests ? ` / ${info.memory.digests} 份摘要` : ""}`
            : "没有记忆";
        const rows = [
            ["格式", info.legacy ? "旧版存档（bab-archive/1）" : "新版存档（bab-archive/2）"],
            ["名字", info.name || "（未写名字）"],
            ["大小", `${archiveSize(info.bytes)}（解压后约 ${archiveSize(info.unpacked)}）`],
            ["文件", `${info.files} 个`],
            ["记忆", mem],
            ["聊天", chat],
            ["API Key", info.hasKey ? "带 Key（旧档导入会丢弃）" : "不带 Key"],
        ].map(([k, v]) => `<div class="ax-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("");
        overlay.innerHTML = `
            <div class="detail-sheet ax-sheet">
                <div class="detail-sheet-head">
                    <div>
                        <h2>导入存档</h2>
                        <p class="detail-sub">导入会新建一个智能体，不会覆盖现有的。</p>
                    </div>
                    <button class="btn ghost" id="ai-close">取消</button>
                </div>
                ${rows}
                ${info.legacy ? `<p class="detail-sub ax-warn">旧版存档的记忆会按门合并成单份记忆；情绪与人格会沿用旧值。</p>` : ""}
                ${info.legacy && (!info.hasAvatar || !info.memory?.digests)
                    ? `<p class="detail-sub ax-warn">旧存档没有${!info.hasAvatar ? "头像" : ""}${!info.hasAvatar && !info.memory?.digests ? "、" : ""}${!info.memory?.digests ? "摘要" : ""}，导入后可在设置里补。</p>`
                    : ""}
                ${info.warning ? `<p class="detail-sub ax-warn">${esc(info.warning)}</p>` : ""}
                <div class="ms-foot">
                    <span class="ms-note">${esc(info.path)}</span>
                    <button class="btn" id="ai-ok">导入</button>
                </div>
            </div>`;
        requestAnimationFrame(() => overlay.classList.add("show"));
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) finish(false);
        });
        overlay.querySelector("#ai-close")!.addEventListener("click", () => finish(false));
        overlay.querySelector("#ai-ok")!.addEventListener("click", () => finish(true));
    });
}

// 打包/解包可能很久，这里显示一行进度，轮询 Go 侧的状态。
export function showArchiveProgress(title: string): {done: (ok: boolean) => void} {
    const overlay = document.createElement("div");
    overlay.className = "detail-overlay show";
    document.body.appendChild(overlay);
    overlay.innerHTML = `
        <div class="detail-sheet ax-sheet">
            <h2>${esc(title)}…</h2>
            <p class="detail-sub" id="ap-text">准备中</p>
            <div class="ax-bar"><i id="ap-fill"></i></div>
        </div>`;
    const text = overlay.querySelector("#ap-text") as HTMLElement;
    const fill = overlay.querySelector("#ap-fill") as HTMLElement;
    const timer = window.setInterval(async () => {
        try {
            const p = await AppService.ArchiveProgress() as unknown as ArchiveProgress;
            if (!p || !p.phase) return;
            if (p.phase === "start") {
                text.textContent = "准备中";
                return;
            }
            if (p.phase === "error") {
                text.textContent = "失败";
                return;
            }
            const pct = p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0;
            text.textContent = `${p.phase === "extract" ? "解包" : "打包"} ${pct}%（${archiveSize(p.done)} / ${archiveSize(p.total)}）`;
            fill.style.width = `${pct}%`;
        } catch {
            // 轮询失败就安静等下一次。
        }
    }, 250);
    return {
        done: (ok: boolean) => {
            window.clearInterval(timer);
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), 180);
            if (ok) toast(`${title}完成`);
        },
    };
}


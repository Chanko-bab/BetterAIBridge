// #BAB主页 · #存档
/** BAB主页：智能体存档的导出/导入/进度（.bab 包）。 */
import {AppService} from "../../../bindings/betteraibridge";
import type {AgentView, ArchiveProgress, ImportReport} from "../../panel/shell/types";
import {esc, toast} from "../../panel/shell/core";
import {MOTION_MS} from "../../panel/shell/motion";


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

// 导出只问两件事：放在哪（固定目录，显示完整路径）和要不要带 API Key。
// 范围固定为备份口径（core+chat+assets）；模板/分组/观测等旧选项已移除。
export type ArchiveExportChoice = {includeKey: boolean};

export function showArchiveExport(agent: AgentView): Promise<ArchiveExportChoice | null> {
    return new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.className = "detail-overlay";
        document.body.appendChild(overlay);
        let dir = "C:\\BetterAIBridge 存档";
        let settled = false;
        const finish = (value: ArchiveExportChoice | null) => {
            if (settled) return;
            settled = true;
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), MOTION_MS);
            resolve(value);
        };
        overlay.innerHTML = `
            <div class="detail-sheet ax-sheet">
                <div class="detail-sheet-head">
                    <div>
                        <h2>导出存档 · ${esc(agent.name)}</h2>
                        <p class="detail-sub">存档会复制到下面这个文件夹（不存在时会自动创建）；原目录不动、不删、不移：</p>
                        <p class="ax-location"><code class="ax-location-path">${esc(dir)}</code></p>
                    </div>
                    <button class="btn ghost" id="ax-close">关闭</button>
                </div>
                <label class="ax-check">
                    <input type="checkbox" id="ax-key">
                    <span>包含 API Key</span>
                </label>
                <p class="detail-sub ax-warn">默认不带；带上后换电脑不用重填，但拿到存档的人也能用这份额度。</p>
                <div class="ms-foot">
                    <span class="ms-note">同一智能体 5 分钟内不能重复导出；完成后会显示完整文件路径。</span>
                    <button class="btn" id="ax-ok">导出</button>
                </div>
            </div>`;
        void AppService.ArchiveExportDir().then((p) => {
            const target = overlay.querySelector<HTMLElement>(".ax-location-path");
            if (target && p) target.textContent = String(p);
            if (p) dir = String(p);
        }).catch(() => undefined);
        requestAnimationFrame(() => {
            if (!settled) overlay.classList.add("show");
        });
        const keyBox = overlay.querySelector("#ax-key") as HTMLInputElement;
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) finish(null);
        });
        overlay.querySelector("#ax-close")!.addEventListener("click", () => finish(null));
        overlay.querySelector("#ax-ok")!.addEventListener("click", () => {
            finish({includeKey: keyBox.checked});
        });
    });
}

// 打包/解包可能很久，这里显示一行进度，轮询 Go 侧的状态。
export function showArchiveProgress(title: string): {done: (ok: boolean) => void} {
    const overlay = document.createElement("div");
    overlay.className = "detail-overlay";
    document.body.appendChild(overlay);
    overlay.innerHTML = `
        <div class="detail-sheet ax-sheet">
            <h2>${esc(title)}…</h2>
            <p class="detail-sub" id="ap-text">准备中</p>
            <div class="ax-bar"><i id="ap-fill"></i></div>
        </div>`;
    let progressClosed = false;
    requestAnimationFrame(() => {
        if (!progressClosed) overlay.classList.add("show");
    });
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
            progressClosed = true;
            window.clearInterval(timer);
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), MOTION_MS);
            if (ok) toast(`${title}完成`);
        },
    };
}


// 兼容修复：只有升级前已经标了 setup.json 的旧智能体才会走到这里。
// 新导入（纸面向导）不再产生「待补全」，也不会再弹这张补全卡。
export function showArchiveSetup(agent: AgentView, report: ImportReport): Promise<boolean> {
    const fields = new Set(report.setupFields ?? []);
    const mandatory = !!report.mandatory;
    const needKey = fields.has("apiKey");
    const preName = agent.name && agent.name !== "导入的智能体" ? agent.name : "";
    return new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.className = "detail-overlay";
        document.body.appendChild(overlay);
        let settled = false;
        const finish = (value: boolean) => {
            if (settled) return;
            settled = true;
            overlay.classList.remove("show");
            window.setTimeout(() => overlay.remove(), MOTION_MS);
            resolve(value);
        };
        overlay.innerHTML = `
            <div class="detail-sheet ax-sheet">
                <div class="detail-sheet-head">
                    <div>
                        <h2>补全旧版导入信息</h2>
                        <p class="detail-sub">${mandatory ? "这是旧版留下的未补全智能体：把名字、称呼和 Key 补齐，它才能开始聊天。" : "这是旧版留下的未补全智能体：现在补也行，稍后还能在设置 → 资料里改。"}</p>
                    </div>
                </div>
                <div class="wizard-fields">
                    <label class="field-label">名字 *
                        <input id="as-name" class="field-input" maxlength="40" value="${esc(preName)}" placeholder="给它取个名字"/>
                    </label>
                    <label class="field-label">你怎么称呼 TA（可选）
                        <input id="as-nick" class="field-input" maxlength="40" placeholder="例如：阿辰"/>
                    </label>
                    <label class="field-label">TA 怎么称呼你（可选）
                        <input id="as-title" class="field-input" maxlength="40" placeholder="例如：主人"/>
                    </label>
                    <label class="field-label">关系（可选）
                        <input id="as-relation" class="field-input" maxlength="40" placeholder="例如：主人 / 朋友"/>
                    </label>
                    ${needKey ? `<label class="field-label">API Key *
                        <input id="as-key" class="field-input" type="password" placeholder="sk-..."/>
                    </label>` : ""}
                </div>
                <div class="ms-foot">
                    <span class="ms-note">${mandatory ? "补齐后才能使用" : "可以稍后再补"}</span>
                    <span>
                        <button class="btn ghost" id="as-later" ${mandatory ? "disabled" : ""}>稍后</button>
                        <button class="btn primary" id="as-save">保存并完成</button>
                    </span>
                </div>
            </div>`;
        requestAnimationFrame(() => {
            if (!settled) overlay.classList.add("show");
        });
        const input = (id: string) => (overlay.querySelector(id) as HTMLInputElement | null)?.value.trim() || "";
        overlay.querySelector("#as-later")!.addEventListener("click", () => finish(false));
        const save = overlay.querySelector("#as-save") as HTMLButtonElement;
        save.addEventListener("click", async () => {
            const name = input("#as-name");
            if (!name) {
                toast("名字不能为空");
                return;
            }
            const key = needKey ? input("#as-key") : "";
            if (needKey && !key) {
                toast("请填写 API Key");
                return;
            }
            save.disabled = true;
            try {
                await AppService.CompleteArchiveSetup(agent.slug, {
                    name,
                    userNickname: input("#as-nick"),
                    userTitle: input("#as-title"),
                    relation: input("#as-relation"),
                    personality: "",
                    apiKey: key,
                    baseUrl: "",
                    model: "",
                });
                finish(true);
            } catch (err) {
                save.disabled = false;
                toast(String(err));
            }
        });
    });
}

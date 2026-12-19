/** 选择器：智能体存档的导出/导入/进度（.bab 包）。 */
import {AppService} from "../../bindings/betteraibridge";
import type {AgentView, ArchiveInfo, ArchiveProgress, ImportReport, ImportResult} from "../panel/types";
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

// 导出前问一句：要不要带 Key、要不要做成可分发模板。
export type ArchiveExportChoice = {includeKey: boolean; asTemplate: boolean; groups: string[]};

export function showArchiveExport(agent: AgentView): Promise<ArchiveExportChoice | null> {
    return new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.className = "detail-overlay";
        document.body.appendChild(overlay);
        let settled = false;
        const finish = (value: ArchiveExportChoice | null) => {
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
                        <p class="detail-sub">只打系统数据：人格、配置、记忆、关系网、记事本、情绪、立绘背景和最近聊天。</p>
                        <p class="detail-sub ax-warn">不含模组与模组数据，也不含智能体文件夹里的用户文件。</p>
                    </div>
                    <button class="btn ghost" id="ax-close">关闭</button>
                </div>
                <label class="ax-check">
                    <input type="checkbox" id="ax-key">
                    <span>包含 API Key</span>
                </label>
                <p class="detail-sub ax-warn">默认不带。带上后换电脑不用重填，但拿到存档的人也能用这份额度。</p>
                <label class="ax-check">
                    <input type="checkbox" id="ax-template">
                    <span>导出为模板（可分发）</span>
                </label>
                <p class="detail-sub ax-warn">模板会清空名字、昵称、称呼与关系，并强制剥离 Key；导入的人要先补全。人格至少 20 字。</p>
                <div class="ms-foot">
                    <span class="ms-note">聊天记录只带最近 14 天（至少 200 条、最多 2000 条）。</span>
                    <button class="btn" id="ax-ok">导出</button>
                </div>
            </div>`;
        requestAnimationFrame(() => overlay.classList.add("show"));
        const keyBox = overlay.querySelector("#ax-key") as HTMLInputElement;
        const tplBox = overlay.querySelector("#ax-template") as HTMLInputElement;
        const foot = overlay.querySelector(".ms-foot")!;
        foot.insertAdjacentHTML("beforebegin", `<label class="ax-check"><input type="checkbox" id="ax-assets" checked><span>包含头像与立绘素材</span></label><label class="ax-check"><input type="checkbox" id="ax-observation"><span>包含观测数据（聊天镜像、脑评；体积大）</span></label>`);
        const assetsBox = overlay.querySelector("#ax-assets") as HTMLInputElement;
        const obsBox = overlay.querySelector("#ax-observation") as HTMLInputElement;
        tplBox.addEventListener("change", () => {
            keyBox.disabled = tplBox.checked;
            if (tplBox.checked) keyBox.checked = false;
        });
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) finish(null);
        });
        overlay.querySelector("#ax-close")!.addEventListener("click", () => finish(null));
        overlay.querySelector("#ax-ok")!.addEventListener("click", () => {
            const groups = ["core", "chat"];
            if (obsBox.checked) groups.push("observation");
            if (assetsBox.checked) groups.push("assets");
            finish({includeKey: keyBox.checked, asTemplate: tplBox.checked, groups});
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


// 导入模板/缺字段后的补全卡：名字、称呼、关系、Key。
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
            window.setTimeout(() => overlay.remove(), 180);
            resolve(value);
        };
        overlay.innerHTML = `
            <div class="detail-sheet ax-sheet">
                <div class="detail-sheet-head">
                    <div>
                        <h2>补全导入信息</h2>
                        <p class="detail-sub">${mandatory ? "这是可分发的模板：名字和称呼填好，它才能开始聊天。" : "现在补也行，稍后还能在设置 → 资料里改。"}</p>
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
                    <span class="ms-note">${mandatory ? "模板包必须补全后使用" : "可以稍后再补"}</span>
                    <span>
                        <button class="btn ghost" id="as-later" ${mandatory ? "disabled" : ""}>稍后</button>
                        <button class="btn primary" id="as-save">保存并完成</button>
                    </span>
                </div>
            </div>`;
        requestAnimationFrame(() => overlay.classList.add("show"));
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

// 批量补全：连导多个模板/缺字段包时只弹这一张卡。
// 每包至少填名字；共享的称呼/关系/Key 只写一份。
export function showArchiveBatchSetup(items: ImportResult[]): Promise<boolean> {
    const mandatory = items.some((it) => !!it.report.mandatory);
    const needKey = items.some((it) => (it.report.setupFields ?? []).includes("apiKey"));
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
        const rows = items.map((it, i) => `
            <label class="field-label">名字 ${i + 1} *
                <input id="bs-name-${i}" class="field-input" maxlength="40" value="${esc(it.agent.name)}" placeholder="给这个智能体取个名字"/>
            </label>`).join("");
        overlay.innerHTML = `
            <div class="detail-sheet ax-sheet">
                <div class="detail-sheet-head">
                    <div>
                        <h2>补全 ${items.length} 个导入的智能体</h2>
                        <p class="detail-sub">${mandatory ? "其中包含可分发模板：名字和称呼填好，它们才能开始聊天。" : "现在补也行，稍后还能在设置 → 资料里改。"}</p>
                    </div>
                </div>
                <div class="wizard-fields">
                    ${rows}
                    <label class="field-label">你怎么称呼 TA（可选）
                        <input id="bs-nick" class="field-input" maxlength="40" placeholder="例如：阿迟"/>
                    </label>
                    <label class="field-label">TA 怎么称呼你（可选）
                        <input id="bs-title" class="field-input" maxlength="40" placeholder="例如：主人"/>
                    </label>
                    <label class="field-label">关系（可选）
                        <input id="bs-relation" class="field-input" maxlength="40" placeholder="例如：主人 / 朋友"/>
                    </label>
                    ${needKey ? `<label class="field-label">API Key ${mandatory ? "*" : "（可选）"}
                        <input id="bs-key" class="field-input" type="password" placeholder="sk-..."/>
                    </label>` : ""}
                </div>
                <div class="ms-foot">
                    <span class="ms-note">${mandatory ? "模板包必须补全后使用" : "可以稍后再补"}</span>
                    <span>
                        <button class="btn ghost" id="bs-later" ${mandatory ? "disabled" : ""}>稍后</button>
                        <button class="btn primary" id="bs-save">保存全部</button>
                    </span>
                </div>
            </div>`;
        requestAnimationFrame(() => overlay.classList.add("show"));
        const val = (id: string) => (overlay.querySelector(id) as HTMLInputElement | null)?.value.trim() || "";
        overlay.querySelector("#bs-later")!.addEventListener("click", () => finish(false));
        const save = overlay.querySelector("#bs-save") as HTMLButtonElement;
        save.addEventListener("click", async () => {
            const names = items.map((_, i) => val(`#bs-name-${i}`));
            if (names.some((n) => !n)) {
                toast("每个智能体都要有名字");
                return;
            }
            const key = needKey ? val("#bs-key") : "";
            if (needKey && mandatory && !key) {
                toast("请填 API Key");
                return;
            }
            save.disabled = true;
            try {
                for (let i = 0; i < items.length; i++) {
                    await AppService.CompleteArchiveSetup(items[i].agent.slug, {
                        name: names[i],
                        userNickname: val("#bs-nick"),
                        userTitle: val("#bs-title"),
                        relation: val("#bs-relation"),
                        personality: "",
                        apiKey: key,
                        baseUrl: "",
                        model: "",
                    });
                }
                finish(true);
            } catch (err) {
                save.disabled = false;
                toast(String(err));
            }
        });
    });
}

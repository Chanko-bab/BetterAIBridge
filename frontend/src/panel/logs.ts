import {AppService} from "../../bindings/betteraibridge";
import {errText, esc, toast} from "./core";
import {
    countGrayEntries,
    filterGrayTree,
    normalizeGrayTree,
    normalizeMaxInput,
    renderContextRowsHtml,
    renderGrayTreeHtml,
} from "./info-log";
import type {InfoContextSettingView, InfoGrayTreeView} from "./info-log";
import {mountPbabAudit} from "./pbab-audit";
import type {PanelCtx} from "./shell";

// 日志页：控制面板日志 + 信息统筹（上下文设置 / 灰态日志树 / 功能与桥）。
let hubPollTimer: number | undefined;
export function stopLogsPoll(): void {
    if (hubPollTimer) {
        window.clearInterval(hubPollTimer);
        hubPollTimer = undefined;
    }
}

export const renderLogsPage = async (ctx: PanelCtx): Promise<void> => {
    stopLogsPoll();
    const {body} = ctx;
    body.innerHTML = `
            <div class="card">
                <div class="mod-head">
                    <div>
                        <h2 class="card-title">控制面板日志</h2>
                    </div>
                    <button class="btn ghost" id="log-refresh">刷新</button>
                </div>
                <pre class="log-view" id="log-view">读取中…</pre>
            </div>
            <div class="card" id="info-context-card">
                <div class="mod-head">
                    <div>
                        <h2 class="card-title">信息统筹 · 上下文</h2>
                        <p class="muted">每个内置功能分别设置是否进入上下文、最多几条；没有全局总数上限。模组功能由开发者在模组页设置，不在这里。</p>
                    </div>
                    <button class="btn ghost" id="info-context-refresh">刷新</button>
                </div>
                <div class="info-context-list" id="info-context-list"><p class="muted">读取中…</p></div>
                <div class="form-actions">
                    <button class="btn primary" id="info-context-save">保存上下文设置</button>
                    <span class="muted" id="info-context-status" aria-live="polite"></span>
                </div>
                <p class="muted info-note">关闭或调低上限后，超出新上限的条目按既有规则进入灰态并写入下方灰态日志；再调大或重开不会让旧灰条复活。最多 0 条等同于该功能不保留上下文条目。</p>
            </div>
            <div class="card" id="info-gray-card">
                <div class="mod-head">
                    <div>
                        <h2 class="card-title">信息统筹 · 灰态日志</h2>
                        <p class="muted">已灰事件按「写入记忆 / 不写记忆」→ 模组 → 功能归档。灰只遮智能体上下文，用户仍可读；不删聊天历史，不撤销摘要或旧事召回。</p>
                    </div>
                    <div class="panel-head-actions">
                        <input class="hub-search" id="info-gray-search" placeholder="搜索灰态事件…"/>
                        <button class="btn ghost" id="info-gray-refresh">刷新</button>
                    </div>
                </div>
                <div class="info-gray-log" id="info-gray-log"><p class="muted">读取中…</p></div>
                <p class="muted hub-log-note" id="info-gray-note">灰化即写入灰态日志；调试事件的压暗不是灰态。</p>
            </div>
            <div class="card">
                <div class="mod-head">
                    <div>
                        <h2 class="card-title">功能与桥（壳）</h2>
                        <p class="muted">临时保留，后期删除。</p>
                    </div>
                    <button class="btn ghost" id="bridge-refresh">刷新</button>
                </div>
                <div class="bridge-view" id="bridge-view">读取中…</div>
            </div>
            <div id="mod-audit-all"></div>
        `;
    const pre = document.getElementById("log-view")!;
    const load = async () => {
        try {
            const lines = await AppService.ReadLog(300) as unknown as string[];
            pre.textContent = lines.length ? lines.join("\n") : "还没有日志。";
        } catch (err) {
            pre.textContent = String(err);
        }
    };
    document.getElementById("log-refresh")!.addEventListener("click", () => void load());
    await load();

    // ---- 信息统筹 · 上下文：每内置功能独立 include / max ----
    const settingsHost = document.getElementById("info-context-list")!;
    const settingsStatus = document.getElementById("info-context-status")!;
    const saveBtn = document.getElementById("info-context-save") as HTMLButtonElement;
    const contextRefresh = document.getElementById("info-context-refresh") as HTMLButtonElement;

    const loadSettings = async (announce = false) => {
        try {
            const raw = await AppService.InfoContextSettings() as unknown as InfoContextSettingView[] | null;
            const rows = Array.isArray(raw) ? raw : [];
            settingsHost.innerHTML = renderContextRowsHtml(rows);
            if (announce) toast("上下文设置已刷新");
        } catch (err) {
            settingsHost.innerHTML = `<p class="muted">读取上下文设置失败：${esc(errText(err))}</p>`;
        }
    };

    type ContextUpdates = {ok: boolean; error?: string; updates: InfoContextSettingView[]};
    const collectContextRows = (): ContextUpdates => {
        const updates: InfoContextSettingView[] = [];
        const rows = Array.from(settingsHost.querySelectorAll<HTMLElement>(".info-context-row"));
        for (const row of rows) {
            const fn = row.dataset.infoFunction || "";
            const name = row.querySelector<HTMLElement>(".info-context-name b")?.textContent || fn;
            const includeEl = row.querySelector<HTMLInputElement>(".info-include");
            const maxEl = row.querySelector<HTMLInputElement>(".info-max");
            const parsed = normalizeMaxInput(maxEl?.value ?? "");
            if (!parsed.ok) {
                return {ok: false, error: `${name}：${parsed.error}`, updates: []};
            }
            updates.push({function: fn, displayName: name, include: !!includeEl?.checked, max: parsed.max});
        }
        if (!updates.length) {
            return {ok: false, error: "没有可保存的内置功能设置", updates: []};
        }
        return {ok: true, updates};
    };

    // 改动只更新行内说明与“未保存”提示；真正生效/持久化仍由保存按钮调用后端。
    const markContextEdited = () => {
        for (const row of Array.from(settingsHost.querySelectorAll<HTMLElement>(".info-context-row"))) {
            const checked = row.querySelector<HTMLInputElement>(".info-include")?.checked ?? false;
            const raw = row.querySelector<HTMLInputElement>(".info-max")?.value ?? "0";
            const state = row.querySelector<HTMLElement>(".info-context-state");
            if (state) {
                state.textContent = checked ? `进入上下文 · 最多 ${raw.trim() || "0"} 条` : "不进入上下文";
            }
        }
        settingsStatus.textContent = "有未保存的改动";
    };
    settingsHost.addEventListener("input", markContextEdited);
    settingsHost.addEventListener("change", markContextEdited);

    saveBtn.addEventListener("click", () => void (async () => {
        const collected = collectContextRows();
        if (!collected.ok) {
            settingsStatus.textContent = collected.error || "设置不合法";
            toast(collected.error || "设置不合法");
            return;
        }
        saveBtn.disabled = true;
        contextRefresh.disabled = true;
        settingsStatus.textContent = "保存中…";
        let failed = "";
        try {
            // 逐项走既有 InfoStore.SetLocalRule：持久化、立即灰化超限条目、不复活旧灰。
            for (const u of collected.updates) {
                await AppService.SetInfoContext(u.function, u.include, u.max);
            }
            settingsStatus.textContent = "已保存并立即生效";
            toast("上下文设置已保存");
        } catch (err) {
            failed = errText(err);
            settingsStatus.textContent = `保存失败：${failed}`;
            toast(failed);
        } finally {
            saveBtn.disabled = false;
            contextRefresh.disabled = false;
            await loadSettings();
            await loadGray();
            if (failed) {
                settingsStatus.textContent = `保存失败：${failed}`;
            }
        }
    })());

    // ---- 信息统筹 · 灰态日志树：write/none → 模组 → 功能 ----
    let grayTree: InfoGrayTreeView = {buckets: []};
    let grayBusy = false;
    const grayHost = document.getElementById("info-gray-log")!;
    const graySearch = document.getElementById("info-gray-search") as HTMLInputElement;
    const grayNote = document.getElementById("info-gray-note")!;

    const paintGray = () => {
        grayHost.innerHTML = renderGrayTreeHtml(grayTree, graySearch.value);
        const all = countGrayEntries(grayTree);
        const shown = countGrayEntries(filterGrayTree(grayTree, graySearch.value));
        const q = graySearch.value.trim();
        grayNote.textContent = q
            ? `共 ${all} 条灰态事件；当前搜索命中 ${shown} 条。灰只遮智能体上下文，不删聊天历史/摘要/旧事召回。`
            : `共 ${all} 条灰态事件；按「写入记忆 / 不写记忆 → 模组 → 功能」归档，灰化即写入；用户仍可读，灰只遮智能体上下文，不删聊天历史/摘要/旧事召回。`;
    };

    const loadGray = async (silent = false) => {
        if (grayBusy) return;
        grayBusy = true;
        try {
            const raw = await AppService.InfoGrayTree() as unknown as InfoGrayTreeView | null;
            grayTree = normalizeGrayTree(raw);
            paintGray();
        } catch (err) {
            if (!silent) {
                grayHost.innerHTML = `<p class="muted">读取灰态日志失败：${esc(errText(err))}</p>`;
            }
        } finally {
            grayBusy = false;
        }
    };

    graySearch.addEventListener("input", paintGray);
    document.getElementById("info-gray-refresh")!.addEventListener("click", () => void loadGray());
    contextRefresh.addEventListener("click", () => {
        settingsStatus.textContent = "";
        void (async () => {
            await loadSettings(true);
            await loadGray();
        })();
    });

    await loadSettings();
    await loadGray();
    // 灰态日志持续追加：只轮询新灰态树（无旧 3 天/1000 条窗口），不覆盖设置输入。
    hubPollTimer = window.setInterval(() => void loadGray(true), 2000);

    type FunctionRow = {
        project: string; id: string; displayName: string;
        capabilities: string[]; defaultIntent: string; memory: string;
    };
    type BridgeCatalog = {
        builtin: FunctionRow[];
        modules: { moduleId: string; projectId: string; displayName: string; version?: string; functions?: FunctionRow[] }[];
        issues: { module: string; field: string; message: string }[];
        note: string;
    };
    const bridgeView = document.getElementById("bridge-view")!;
    const intentLabel = (i: string) => i === "reply" ? "回复" : i === "hint" ? "提示" : i === "call" ? "调用" : i || "回复";
    const memoryLabel = (m: string) => m === "write" ? "写记忆" : m === "digest" ? "只归档" : "内部";
    const capLabel = (caps: string[]) => caps.map((c) => c === "callable" ? "可调用" : c === "replyable" ? "可回复" : c === "hint_only" ? "只提示" : c).join(" / ");
    const paintBridge = (catalog: BridgeCatalog) => {
        const fnRows = (rows: FunctionRow[]) => rows.map((f) => `
            <div class="bridge-row">
                <span class="bridge-name">${esc(f.displayName || f.id)}</span>
                <span class="bridge-caps">${esc(capLabel(f.capabilities || []))}</span>
                <span class="hub-intent ${esc(f.defaultIntent)}">${intentLabel(f.defaultIntent)}</span>
                <span class="hub-badge ${esc(f.memory)}">${memoryLabel(f.memory)}</span>
            </div>
        `).join("");
        const modules = (catalog.modules || []).length
            ? catalog.modules.map((m) => `
                <div class="bridge-module">
                    <div class="bridge-module-head"><b>${esc(m.displayName || m.moduleId)}</b><span class="bridge-caps">${esc(m.projectId)}${m.version ? ` · v${esc(m.version)}` : ""}</span></div>
                    ${m.functions && m.functions.length ? fnRows(m.functions) : `<div class="empty-state">这个模块还没声明功能。</div>`}
                </div>
            `).join("")
            : `<div class="empty-state">还没有模块声明 bridge 块。模组桥本身排在后面，这里先留壳。</div>`;
        const issues = (catalog.issues || []).length
            ? `<div class="bridge-issues">${catalog.issues.map((i) => `<div class="bridge-issue">${esc(i.module)} · ${esc(i.field)}：${esc(i.message)}</div>`).join("")}</div>`
            : "";
        bridgeView.innerHTML = `
            <h3 class="bridge-sub">启动器自己的功能</h3>
            ${fnRows(catalog.builtin || [])}
            <h3 class="bridge-sub">模组声明（${(catalog.modules || []).length}）</h3>
            ${modules}
            ${issues}
        `;
    };
    const loadBridge = async () => {
        try {
            const catalog = await AppService.BridgeCatalog() as unknown as BridgeCatalog;
            paintBridge(catalog);
        } catch (err) {
            bridgeView.innerHTML = `<div class="empty-state">${esc(String(err))}</div>`;
        }
    };
    document.getElementById("bridge-refresh")!.addEventListener("click", () => void loadBridge());
    await loadBridge();
    await mountPbabAudit(document.getElementById("mod-audit-all")!);
};

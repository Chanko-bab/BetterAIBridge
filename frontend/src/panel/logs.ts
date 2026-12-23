import {AppService} from "../../bindings/betteraibridge";
import {errText, esc, toast} from "./core";
import {normalizeMaxInput, renderContextRowsHtml} from "./info-log";
import type {InfoContextSettingView} from "./info-log";
import {mountPbabAudit} from "./pbab-audit";
import type {PanelCtx} from "./shell";

// 日志页：控制面板日志 + 信息统筹日志（全部事件）+ 信息统筹上下文设置 + 功能与桥。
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
                <p class="muted info-note">关闭或调低上限后，超出新上限的条目按既有规则进入灰态；再调大或重开不会让旧灰条复活。最多 0 条等同于该功能不保留上下文条目。灰态只遮智能体上下文，这些事件仍可在下方的信息统筹日志里读到。</p>
            </div>
            <div class="card" id="info-hub-card">
                <div class="mod-head">
                    <div>
                        <h2 class="card-title">信息统筹日志</h2>
                    </div>
                    <div class="panel-head-actions">
                        <input class="hub-search" id="hub-search" placeholder="搜索事件…"/>
                        <button class="btn ghost" id="hub-refresh">刷新</button>
                    </div>
                </div>
                <div class="hub-log" id="hub-log"><p class="muted">读取中…</p></div>
                <p class="muted hub-log-note">最近 3 天，最多 1000 条；悬停一行看原始字段。</p>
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

    // ---- 信息统筹日志：用户可读的全部事件（active 与灰态都在这里，不只灰态） ----
    type HubRow = {
        id?: string; seq: number; at: string; project: string; function: string; actor: string; role?: string; text: string; summary?: string; line?: string;
        intent: string; references?: string[]; memory: string; visibility: string; importance: number; knowledge: string;
    };
    type GrayRow = {
        event?: {id?: string; seq?: number};
        grayReason?: string; grayAt?: string; graySeq?: number; bucket?: string;
    };
    const hubLog = document.getElementById("hub-log")!;
    const hubSearch = document.getElementById("hub-search") as HTMLInputElement;
    let hubRows: HubRow[] = [];
    const grayByKey = new Map<string, GrayRow>();
    const eventKey = (id: string | undefined, seq: number | undefined): string => {
        const cleanID = (id || "").trim();
        return cleanID ? `id:${cleanID}` : `seq:${seq ?? ""}`;
    };
    const rebuildGrayMap = (rows: GrayRow[]): void => {
        grayByKey.clear();
        for (const row of rows) {
            const ev = row.event || {};
            grayByKey.set(eventKey(ev.id, ev.seq), row);
            if (ev.seq != null) grayByKey.set(`seq:${ev.seq}`, row);
        }
    };
    const intentLabel = (i: string) => i === "reply" ? "回复" : i === "hint" ? "提示" : i === "call" ? "调用" : i || "回复";
    const memoryLabel = (m: string) => m === "write" ? "写记忆" : m === "digest" ? "只归档" : "内部";
    // 日志只写规范行：[日期][时间][项目][功能][对象]：事件；其余字段只进悬停。
    const hubLine = (r: HubRow): string => {
        const at = (r.at || "").trim();
        const date = at.length >= 10 ? at.slice(0, 10) : "";
        const clock = at.length >= 16 ? at.slice(11, 16) : at;
        // 旧功能名只在显示层映射到新名；数据本身不迁移。
        const legacy: Record<string, string> = {
            "聊天": "对话", "回想": "回忆", "大脑": "思考", "小脑": "直觉",
            "系统": "现场", "调试": "仪表", "工具": "查询",
        };
        const fn = legacy[r.function] || r.function;
        let text = r.text;
        if (r.function === "调试") text = text.replace(/^小脑判断：/, "");
        // 旧数据里思考的念头外面包着一层全角括号；新数据不再包，这里只剥历史行。
        if (fn === "思考" && text.length > 2 && text.startsWith("（") && text.endsWith("）")) {
            text = text.slice(1, -1);
        }
        // 情绪数值只留在 Summary（悬停 JSON），正文只有那句内心话；
        // 旧行的内心话还裹着全角括号，这里剥掉。
        const summary = (r.summary || "").trim();
        if (summary) {
            text = text.replace(/^（/, "").replace(/）$/, "");
        }
        // 不进上下文/提示词的功能（仪表等 debug 行）整行压暗，功能名单独标灰。
        const offPrompt = r.visibility === "debug" || fn === "仪表";
        const fnMark = offPrompt ? `<span class="hub-fn-off">${esc(fn)}</span>` : esc(fn);
        const head = `[${date}][${clock}][${r.project}][${fnMark}][${r.actor}]`;
        const gray = grayByKey.get(eventKey(r.id, r.seq));
        const meta = JSON.stringify({
            id: r.id || "", seq: r.seq, at: r.at, role: r.role || "", intent: r.intent, memory: r.memory,
            knowledge: r.knowledge, importance: r.importance, summary: r.summary || "",
            visibility: r.visibility, references: r.references || [],
            gray: !!gray, grayReason: gray?.grayReason || "", grayAt: gray?.grayAt || "",
            graySeq: gray?.graySeq || 0, bucket: gray?.bucket || "",
        });
        // 调试行是仪器读数：照旧显示，但压暗；退出上下文的条目也直接在这条日志上变灰。
        const cls = ["hub-line", offPrompt ? "hub-debug" : "", gray ? "is-gray" : ""].filter(Boolean).join(" ");
        const content = (r.line || "").trim() || `${head}：${text}`;
        return `<div class="${cls}" title="${esc(meta)}">${esc(content)}</div>`;
    };
    const paintHub = () => {
        const q = hubSearch.value.trim().toLowerCase();
        const shown = hubRows.filter((r) => !q
            || (`${r.at} ${r.project} ${r.function} ${r.actor} ${r.text} ${r.line || ""}`).toLowerCase().includes(q));
        const atBottom = hubLog.scrollHeight - hubLog.scrollTop - hubLog.clientHeight < 24;
        const keepTop = hubLog.scrollTop;
        if (!shown.length) {
            hubLog.innerHTML = `<p class="muted">还没有事件。</p>`;
            return;
        }
        hubLog.innerHTML = shown.map(hubLine).join("");
        // 跟日志一样：停在底部就跟着新行走，翻上去看旧的就别把人拽回来。
        hubLog.scrollTop = atBottom ? hubLog.scrollHeight : keepTop;
    };
    const loadHub = async () => {
        try {
            hubRows = await AppService.HubLog(1000, 3) as unknown as HubRow[];
            try {
                const gray = await AppService.InfoGrayLog() as unknown as GrayRow[] | null;
                rebuildGrayMap(Array.isArray(gray) ? gray : []);
            } catch {
                // BAB主页模式或内核尚未起时只显示日志本体，不把整页拖垮。
                rebuildGrayMap([]);
            }
            paintHub();
        } catch (err) {
            hubLog.innerHTML = `<p class="muted">${esc(errText(err))}</p>`;
        }
    };
    hubSearch.addEventListener("input", paintHub);
    document.getElementById("hub-refresh")!.addEventListener("click", () => void loadHub());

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
            await loadHub();
            if (failed) {
                settingsStatus.textContent = `保存失败：${failed}`;
            }
        }
    })());

    contextRefresh.addEventListener("click", () => void (async () => {
        settingsStatus.textContent = "";
        await loadSettings(true);
        await loadHub();
    })());

    await loadSettings();
    await loadHub();
    // 日志是「正在发生」的东西，停在这一页时每 2 秒自动看一次。
    hubPollTimer = window.setInterval(() => void loadHub(), 2000);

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
                    ${m.functions && m.functions.length ? fnRows(m.functions) : `<div class="empty-state">这个模组还没声明功能。</div>`}
                </div>
            `).join("")
            : `<div class="empty-state">还没有模组声明 bridge 块。模组桥本身排在后面，这里先留壳。</div>`;
        const issues = (catalog.issues || []).length
            ? `<div class="bridge-issues">${catalog.issues.map((i) => `<div class="bridge-issue">${esc(i.module)} · ${esc(i.field)}：${esc(i.message)}</div>`).join("")}</div>`
            : "";
        bridgeView.innerHTML = `
            <h3 class="bridge-sub">BAB 自己的功能</h3>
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

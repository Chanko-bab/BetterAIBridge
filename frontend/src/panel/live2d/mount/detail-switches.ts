// #控制面板 · #立绘
/**
 * 立绘页「细节开关」：信息卡里的正式开关 + 模型细节调试面板。
 *
 * 目录/开关定义/状态来自 Go（Live2DDetails / SetLive2DSwitch / ResetLive2DSwitches）；
 * 这里只做展示、同源状态和调用 stage 的细节层。调试抽屉挂在 body 上，离开立绘页即 dispose。
 */
import {Events} from "@wailsio/runtime";
import {AppService} from "../../../../bindings/betteraibridge";
import type {Live2DModelDetails, Live2DSwitch as GoSwitch} from "../../../../bindings/betteraibridge/models";
import {toast} from "../../shell/core";
import type {DetailSwitchSpec, Live2DStageHandle} from "../../../live2d-stage";

type UiState = Record<string, string>;

export interface DetailUiHandle {
    syncStage(stage: Live2DStageHandle): void;
    openDebug(): void;
    /** 自动动作模型的白名单细节：只做瞬时叠加，ms 到点恢复用户/主动机状态；不落盘。 */
    applyTransient(id: string, optionID: string, ms: number): void;
    dispose(): void;
}

function toSpecs(details: Live2DModelDetails | null): DetailSwitchSpec[] {
    if (!details || !details.available) return [];
    return (details.switches ?? [])
        .filter((s): s is GoSwitch => !!s && typeof s.id === "string" && Array.isArray(s.options))
        .map((s) => ({
            id: s.id,
            label: s.label || s.id,
            group: s.group || "细节开关",
            kind: s.kind || "toggle",
            source: s.source || "",
            defaultState: s.defaultState || "off",
            options: (s.options ?? [])
                .filter((o) => o && typeof o.id === "string")
                .map((o) => {
                    const params: Record<string, number> = {};
                    for (const [k, v] of Object.entries(o.params ?? {})) {
                        if (typeof v === "number" && Number.isFinite(v)) params[k] = v;
                    }
                    return {id: o.id, label: o.label || o.id, params};
                }),
        }));
}

function normalizeState(specs: DetailSwitchSpec[], raw: Record<string, unknown> | null | undefined): UiState {
    const out: UiState = {};
    for (const sw of specs) {
        const wanted = raw && typeof raw[sw.id] === "string" ? String(raw[sw.id]) : "";
        out[sw.id] = sw.options.some((o) => o.id === wanted) ? wanted : sw.defaultState;
    }
    return out;
}

export function mountDetailSwitches(deps: {
    side: HTMLElement;
    target: string;
    getStage: () => Live2DStageHandle | null;
}): DetailUiHandle {
    const {side, target, getStage} = deps;
    let details: Live2DModelDetails | null = null;
    let specs: DetailSwitchSpec[] = [];
    let state: UiState = {};
    const transient = new Map<string, {option: string; timer: number}>();
    const effectiveState = (): UiState => {
        const out: UiState = {...state};
        for (const [id, item] of transient) out[id] = item.option;
        return out;
    };
    const clearTransient = (id?: string): void => {
        for (const [key, item] of [...transient.entries()]) {
            if (id && key !== id) continue;
            window.clearTimeout(item.timer);
            transient.delete(key);
        }
    };
    let boundStage: Live2DStageHandle | null = null;
    let boundSpecs = false;
    let disposed = false;
    let loading = true;
    let open = false;
    let rawQuery = "";

    const infoBox = document.createElement("div");
    infoBox.className = "l2d-motion-box l2d-detail-box";
    infoBox.dataset.l2dDetailBox = "1";
    infoBox.hidden = true;

    const debugEntry = document.createElement("button");
    debugEntry.type = "button";
    debugEntry.className = "l2d-side-debug-entry";
    debugEntry.dataset.l2dDebugOpen = "1";
    debugEntry.textContent = "调试";
    debugEntry.title = "打开模型细节调试";
    debugEntry.addEventListener("click", () => openDebug());
    const sideHead = side.querySelector<HTMLElement>(".l2d-side-head");
    if (sideHead && !sideHead.querySelector("[data-l2d-debug-open]")) sideHead.appendChild(debugEntry);

    const drawer = document.createElement("div");
    drawer.className = "l2d-detail-debug";
    drawer.dataset.l2dDetailDebug = "1";
    drawer.hidden = true;
    drawer.innerHTML = `
        <div class="l2d-detail-debug-head">
            <b>模型细节调试</b>
            <button type="button" class="mini-btn" data-l2d-debug-close>关闭</button>
        </div>
        <div class="l2d-detail-debug-body">
            <p class="l2d-detail-debug-note" data-l2d-debug-note>目录来自 cdi3；开关的值来自作者 exp3 / VTube；原始参数只读。</p>
            <section class="l2d-detail-debug-section">
                <h4>细节开关</h4>
                <div data-l2d-debug-switches></div>
            </section>
            <section class="l2d-detail-debug-section">
                <h4>原始参数 <span class="l2d-detail-debug-count" data-l2d-debug-param-count></span></h4>
                <input type="search" class="l2d-detail-debug-search" data-l2d-debug-param-search placeholder="搜参数 ID / 中文名 / 组" autocomplete="off" />
                <div class="l2d-detail-debug-list" data-l2d-debug-params></div>
            </section>
            <section class="l2d-detail-debug-section">
                <h4>目录（cdi3）</h4>
                <div data-l2d-debug-catalog></div>
            </section>
            <section class="l2d-detail-debug-section">
                <h4>部件 <span class="l2d-detail-debug-count" data-l2d-debug-part-count></span></h4>
                <div class="l2d-detail-debug-list l2d-detail-debug-parts" data-l2d-debug-parts></div>
            </section>
            <section class="l2d-detail-debug-section">
                <h4>运行时状态</h4>
                <pre class="l2d-detail-debug-pre" data-l2d-debug-runtime></pre>
            </section>
        </div>`;
    document.body.appendChild(drawer);
    drawer.querySelector("[data-l2d-debug-close]")?.addEventListener("click", () => closeDebug());
    const paramSearch = drawer.querySelector<HTMLInputElement>("[data-l2d-debug-param-search]");
    paramSearch?.addEventListener("input", () => {
        rawQuery = paramSearch.value.trim().toLowerCase();
        renderRawParams();
    });

    const isCurrent = () => !disposed && side.isConnected;
    const setStateLocal = (next: Record<string, unknown> | null | undefined): void => {
        clearTransient();
        state = normalizeState(specs, next);
        applyStageState();
        renderInfo();
        if (open) {
            renderDebugSwitches();
            renderRawParams();
            renderRuntime();
        }
    };

    const applyStageState = (): void => {
        const stage = getStage();
        if (!stage) return;
        if (boundStage !== stage || !boundSpecs) {
            stage.setDetailSwitches(specs, effectiveState());
            boundStage = stage;
            boundSpecs = specs.length > 0;
        } else {
            stage.setDetailState(effectiveState());
        }
    };

    const syncStage = (stage: Live2DStageHandle): void => {
        if (disposed) return;
        if (specs.length) {
            stage.setDetailSwitches(specs, effectiveState());
            boundStage = stage;
            boundSpecs = true;
        } else if (boundStage !== stage) {
            stage.setDetailSwitches([], {});
            boundStage = stage;
            boundSpecs = false;
        }
    };

    const saveOption = async (sw: DetailSwitchSpec, optionID: string): Promise<void> => {
        if (disposed) return;
        const prev = state[sw.id] ?? sw.defaultState;
        const hadTransient = transient.has(sw.id);
        if (prev === optionID && !hadTransient) return;
        clearTransient(sw.id);
        state = {...state, [sw.id]: optionID};
        applyStageState();
        renderInfo();
        if (open) {
            renderDebugSwitches();
            renderRawParams();
            renderRuntime();
        }
        try {
            const res = await AppService.SetLive2DSwitch(target, sw.id, optionID);
            if (!isCurrent()) return;
            if (res) setStateLocal(res as Record<string, string>);
            else {
                state = {...state, [sw.id]: prev};
                applyStageState();
                renderInfo();
                if (open) renderDebugSwitches();
                toast("开关没有保存成功");
            }
        } catch (err) {
            if (!isCurrent()) return;
            state = {...state, [sw.id]: prev};
            applyStageState();
            renderInfo();
            if (open) renderDebugSwitches();
            toast(String(err));
        }
    };

    const resetAll = async (): Promise<void> => {
        clearTransient();
        try {
            const res = await AppService.ResetLive2DSwitches(target);
            if (!isCurrent()) return;
            setStateLocal((res ?? {}) as Record<string, string>);
        } catch (err) {
            if (isCurrent()) toast(String(err));
        }
    };

    const makeToggle = (sw: DetailSwitchSpec, compact = false): HTMLButtonElement => {
        const onOpt = sw.options.find((o) => o.id !== sw.defaultState);
        const current = effectiveState()[sw.id] ?? sw.defaultState;
        const on = current !== sw.defaultState;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `l2d-detail-toggle${on ? " is-on" : ""}${compact ? " is-compact" : ""}`;
        btn.setAttribute("role", "switch");
        btn.setAttribute("aria-checked", on ? "true" : "false");
        btn.dataset.l2dDetailSwitch = sw.id;
        btn.title = on ? (onOpt?.label ?? sw.label) : "默认";
        btn.textContent = on ? (onOpt?.label ?? "开") : "默认";
        btn.addEventListener("click", () => {
            void saveOption(sw, on ? sw.defaultState : (onOpt?.id ?? sw.defaultState));
        });
        return btn;
    };

    const makeSelect = (sw: DetailSwitchSpec): HTMLSelectElement => {
        const sel = document.createElement("select");
        sel.className = "l2d-detail-select";
        sel.dataset.l2dDetailSwitch = sw.id;
        sel.setAttribute("aria-label", sw.label);
        for (const opt of sw.options) {
            const o = document.createElement("option");
            o.value = opt.id;
            o.textContent = opt.label;
            if (opt.id === (effectiveState()[sw.id] ?? sw.defaultState)) o.selected = true;
            sel.appendChild(o);
        }
        sel.addEventListener("change", () => void saveOption(sw, sel.value));
        return sel;
    };

    const switchRow = (sw: DetailSwitchSpec): HTMLElement => {
        const row = document.createElement("div");
        row.className = "l2d-detail-row";
        row.dataset.l2dDetailRow = sw.id;
        const text = document.createElement("div");
        text.className = "l2d-detail-text";
        const label = document.createElement("span");
        label.className = "l2d-detail-label";
        label.textContent = sw.label;
        label.title = sw.id;
        const hint = document.createElement("span");
        hint.className = "l2d-detail-hint";
        hint.textContent = sw.kind === "choice" ? "多选一" : "开关";
        text.appendChild(label);
        text.appendChild(hint);
        row.appendChild(text);
        row.appendChild(sw.kind === "choice" ? makeSelect(sw) : makeToggle(sw));
        return row;
    };

    const openCount = (): number => {
        const eff = effectiveState();
        return specs.filter((sw) => (eff[sw.id] ?? sw.defaultState) !== sw.defaultState).length;
    };

    const renderInfo = (): void => {
        if (!specs.length) {
            infoBox.hidden = true;
            infoBox.remove();
            return;
        }
        infoBox.hidden = false;
        const keepScroll = infoBox.querySelector<HTMLElement>(".l2d-detail-list")?.scrollTop ?? 0;
        infoBox.innerHTML = "";
        const head = document.createElement("div");
        head.className = "l2d-detail-head";
        const title = document.createElement("span");
        title.textContent = "细节开关";
        const count = document.createElement("span");
        count.className = "l2d-detail-count";
        count.textContent = `已开 ${openCount()}`;
        const reset = document.createElement("button");
        reset.type = "button";
        reset.className = "mini-btn l2d-detail-reset";
        reset.textContent = "重置";
        reset.title = "全部细节回到默认";
        reset.addEventListener("click", () => void resetAll());
        head.appendChild(title);
        head.appendChild(count);
        head.appendChild(reset);
        const list = document.createElement("div");
        list.className = "l2d-detail-list";
        for (const sw of specs) list.appendChild(switchRow(sw));
        infoBox.appendChild(head);
        infoBox.appendChild(list);
        const anchor = side.querySelector("[data-profile-box]") ?? side.querySelector(".l2d-actions");
        if (!infoBox.isConnected && anchor) side.insertBefore(infoBox, anchor);
        const listNow = infoBox.querySelector<HTMLElement>(".l2d-detail-list");
        if (listNow && keepScroll > 0) listNow.scrollTop = keepScroll;
    };

    const detailParamInfo = (id: string): {id: string; name: string; group: string; pseudo: boolean} => {
        for (const g of details?.groups ?? []) {
            for (const p of g.params ?? []) {
                if (p.id === id) return {id, name: p.name || id, group: g.name || "", pseudo: !!p.pseudo};
            }
        }
        return {id, name: id, group: "", pseudo: false};
    };

    const renderDebugSwitches = (): void => {
        const host = drawer.querySelector<HTMLElement>("[data-l2d-debug-switches]");
        if (!host) return;
        host.innerHTML = "";
        if (!specs.length) {
            const p = document.createElement("p");
            p.className = "l2d-detail-debug-empty";
            p.textContent = details?.available
                ? "此模型没有校准出的细节开关（可能没有“开关”组，或缺 VTube/exp3 证据）。目录和原始参数仍可查看。"
                : `细节目录不可用：${details?.reason || "读取失败"}`;
            host.appendChild(p);
            return;
        }
        for (const sw of specs) {
            const card = document.createElement("div");
            card.className = "l2d-detail-debug-switch";
            const head = document.createElement("div");
            head.className = "l2d-detail-debug-switch-head";
            const label = document.createElement("b");
            label.textContent = sw.label;
            const id = document.createElement("code");
            id.textContent = sw.id;
            const src = document.createElement("span");
            src.textContent = `${sw.kind} · ${sw.source || "—"}`;
            head.appendChild(label);
            head.appendChild(id);
            head.appendChild(src);
            const controls = document.createElement("div");
            controls.className = "l2d-detail-debug-switch-controls";
            if (sw.kind === "choice") {
                for (const opt of sw.options) {
                    const b = document.createElement("button");
                    b.type = "button";
                    b.className = `l2d-detail-choice-btn${(effectiveState()[sw.id] ?? sw.defaultState) === opt.id ? " is-active" : ""}`;
                    b.textContent = opt.label;
                    b.title = JSON.stringify(opt.params);
                    b.addEventListener("click", () => void saveOption(sw, opt.id));
                    controls.appendChild(b);
                }
            } else {
                controls.appendChild(makeToggle(sw, true));
            }
            card.appendChild(head);
            card.appendChild(controls);
            host.appendChild(card);
        }
    };

    const renderRawParams = (): void => {
        const host = drawer.querySelector<HTMLElement>("[data-l2d-debug-params]");
        const countEl = drawer.querySelector<HTMLElement>("[data-l2d-debug-param-count]");
        if (!host) return;
        const stage = getStage();
        let ids: string[] = [];
        try { ids = stage?.probe.ids() ?? stage?.debugParams() ?? []; } catch { ids = []; }
        const q = rawQuery;
        const rows = ids.map((id) => detailParamInfo(id)).filter((p) => !q
            || p.id.toLowerCase().includes(q)
            || p.name.toLowerCase().includes(q)
            || p.group.toLowerCase().includes(q));
        if (countEl) countEl.textContent = `${rows.length}/${ids.length}`;
        host.innerHTML = "";
        if (!ids.length) {
            host.textContent = "舞台还没就绪，暂时读不到原始参数。";
            return;
        }
        const limit = 120;
        for (const p of rows.slice(0, limit)) {
            let value = NaN;
            try { value = stage?.debugParam(p.id) ?? NaN; } catch { value = NaN; }
            const info = stage?.probe.info(p.id);
            const row = document.createElement("div");
            row.className = "l2d-detail-param-row";
            const id = document.createElement("code");
            id.textContent = p.id;
            const name = document.createElement("span");
            name.className = "l2d-detail-param-name";
            name.textContent = p.name === p.id ? "" : p.name;
            const meta = document.createElement("span");
            meta.className = "l2d-detail-param-meta";
            meta.textContent = `${p.pseudo ? "分隔/伪参数 · " : ""}${p.group}${info ? ` · ${info.min}~${info.max} · 默认 ${info.def}` : ""}`;
            const val = document.createElement("b");
            val.textContent = Number.isFinite(value) ? value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "") : "—";
            row.title = p.id;
            row.appendChild(id);
            row.appendChild(name);
            row.appendChild(meta);
            row.appendChild(val);
            host.appendChild(row);
        }
        if (rows.length > limit) {
            const more = document.createElement("p");
            more.className = "l2d-detail-debug-empty";
            more.textContent = `只显示前 ${limit} 项，用搜索缩小范围。`;
            host.appendChild(more);
        }
    };

    const renderCatalog = (): void => {
        const host = drawer.querySelector<HTMLElement>("[data-l2d-debug-catalog]");
        if (!host) return;
        host.innerHTML = "";
        if (!details?.available) {
            const p = document.createElement("p");
            p.className = "l2d-detail-debug-empty";
            p.textContent = `目录不可用：${details?.reason || "读取失败"}`;
            host.appendChild(p);
            return;
        }
        for (const g of details.groups ?? []) {
            const d = document.createElement("details");
            d.className = "l2d-detail-group";
            const summary = document.createElement("summary");
            const real = (g.params ?? []).filter((p) => !p.pseudo).length;
            summary.textContent = `${g.name || g.id} · ${real} 个真实参数${real !== (g.params?.length ?? 0) ? "（含分隔）" : ""}`;
            d.appendChild(summary);
            const list = document.createElement("div");
            list.className = "l2d-detail-group-list";
            for (const p of g.params ?? []) {
                const row = document.createElement("div");
                row.className = `l2d-detail-catalog-param${p.pseudo ? " is-pseudo" : ""}`;
                const id = document.createElement("code");
                id.textContent = p.id;
                const name = document.createElement("span");
                name.textContent = p.name || p.id;
                row.appendChild(id);
                row.appendChild(name);
                list.appendChild(row);
            }
            d.appendChild(list);
            host.appendChild(d);
        }
    };

    const renderParts = (): void => {
        const host = drawer.querySelector<HTMLElement>("[data-l2d-debug-parts]");
        const countEl = drawer.querySelector<HTMLElement>("[data-l2d-debug-part-count]");
        if (!host) return;
        const parts = details?.parts ?? [];
        if (countEl) countEl.textContent = `${parts.length} 个（只读）`;
        host.innerHTML = "";
        if (!parts.length) {
            host.textContent = "模型没有 cdi Parts 数据。";
            return;
        }
        for (const p of parts) {
            const row = document.createElement("div");
            row.className = "l2d-detail-catalog-param";
            const id = document.createElement("code");
            id.textContent = p.id;
            const name = document.createElement("span");
            name.textContent = p.name || p.id;
            row.appendChild(id);
            row.appendChild(name);
            host.appendChild(row);
        }
    };

    const renderRuntime = (): void => {
        const host = drawer.querySelector<HTMLElement>("[data-l2d-debug-runtime]");
        if (!host) return;
        const stage = getStage();
        if (!stage) {
            host.textContent = "舞台还没就绪。";
            return;
        }
        const body = stage.body();
        const dbg = body.debugState();
        const src = {
            details: stage.debugDetails(),
            form: dbg.form,
            formKind: dbg.formKind,
            headBudget: dbg.headBudget,
            heldHead: dbg.heldHead,
            headBand: dbg.headBand,
            tether: stage.debugTetherState(),
        };
        host.textContent = JSON.stringify(src, null, 2);
    };

    const renderDebug = (): void => {
        const note = drawer.querySelector<HTMLElement>("[data-l2d-debug-note]");
        if (note) {
            note.textContent = details
                ? (details.available
                    ? `模型：${details.model3 || "—"} · cdi：${details.displayInfo || "—"} · ${details.switches?.length ?? 0} 个开关`
                    : `细节目录不可用：${details.reason || "读取失败"}`)
                : (loading ? "正在读取模型细节…" : "读不到模型细节。");
        }
        renderDebugSwitches();
        renderRawParams();
        renderCatalog();
        renderParts();
        renderRuntime();
    };

    const openDebug = (): void => {
        if (disposed) return;
        open = true;
        drawer.hidden = false;
        const body = drawer.querySelector<HTMLElement>(".l2d-detail-debug-body");
        if (body) body.scrollTop = 0;
        renderDebug();
    };
    const closeDebug = (): void => {
        open = false;
        drawer.hidden = true;
    };

    const offDetails = Events.On("live2d:details", (ev: {data?: unknown}) => {
        if (!isCurrent()) return;
        const data = (ev?.data ?? null) as Record<string, unknown> | null;
        if (!data) return;
        setStateLocal(data);
    });

    let loadPromise: Promise<void> | null = null;
    const load = (): Promise<void> => {
        if (loadPromise) return loadPromise;
        loadPromise = (async () => {
            loading = true;
            if (open) renderDebug();
            try {
                details = (await AppService.Live2DDetails(target)) as unknown as Live2DModelDetails;
            } catch {
                details = null;
            }
            if (disposed || !isCurrent()) return;
            loading = false;
            clearTransient();
            specs = toSpecs(details);
            state = normalizeState(specs, (details?.state ?? {}) as Record<string, unknown>);
            renderInfo();
            applyStageState();
            if (sessionStorage.getItem("bab.live2dDebug") === "1") {
                sessionStorage.removeItem("bab.live2dDebug");
                openDebug();
            } else if (open) {
                renderDebug();
            }
        })();
        return loadPromise;
    };

    void load();

    return {
        syncStage,
        openDebug: () => {
            if (!details && !loading) void load();
            openDebug();
        },
        applyTransient: (id, optionID, ms) => {
            if (disposed) return;
            const sw = specs.find((s) => s.id === id);
            if (!sw || !sw.options.some((o) => o.id === optionID)) return;
            clearTransient(id);
            const timer = window.setTimeout(() => {
                if (disposed) return;
                const cur = transient.get(id);
                if (cur && cur.timer === timer) transient.delete(id);
                applyStageState();
                renderInfo();
                if (open) {
                    renderDebugSwitches();
                    renderRawParams();
                    renderRuntime();
                }
            }, Math.max(50, Math.round(ms)));
            transient.set(id, {option: optionID, timer});
            applyStageState();
            renderInfo();
            if (open) {
                renderDebugSwitches();
                renderRawParams();
                renderRuntime();
            }
        },
        dispose: () => {
            disposed = true;
            clearTransient();
            offDetails?.();
            infoBox.remove();
            debugEntry.remove();
            drawer.remove();
        },
    };
}

// #控制面板 · #立绘
/**
 * 立绘信息卡里的「细节开关」。
 *
 * 目录/开关定义/状态来自 Go（Live2DDetails / SetLive2DSwitch / ResetLive2DSwitches）；
 * 这里只做展示、同源状态和调用 stage 的细节层。旧的独立调试抽屉与命令已移除，
 * 不再另开第二套调试 UI。
 */
import {Events} from "@wailsio/runtime";
import {AppService} from "../../../../bindings/betteraibridge";
import type {Live2DModelDetails, Live2DSwitch as GoSwitch} from "../../../../bindings/betteraibridge/models";
import {toast} from "../../shell/core";
import type {DetailSwitchSpec, Live2DStageHandle} from "../../../live2d-stage";

type UiState = Record<string, string>;

export interface DetailUiHandle {
    syncStage(stage: Live2DStageHandle): void;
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

    const infoBox = document.createElement("div");
    infoBox.className = "l2d-motion-box l2d-detail-box";
    infoBox.dataset.l2dDetailBox = "1";
    infoBox.hidden = true;

    const isCurrent = () => !disposed && side.isConnected;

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
        const eff = effectiveState();
        count.textContent = `已开 ${specs.filter((sw) => (eff[sw.id] ?? sw.defaultState) !== sw.defaultState).length}`;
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

    const setStateLocal = (next: Record<string, unknown> | null | undefined): void => {
        clearTransient();
        state = normalizeState(specs, next);
        applyStageState();
        renderInfo();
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
        try {
            const res = await AppService.SetLive2DSwitch(target, sw.id, optionID);
            if (!isCurrent()) return;
            if (res) setStateLocal(res as Record<string, string>);
            else {
                state = {...state, [sw.id]: prev};
                applyStageState();
                renderInfo();
                toast("开关没有保存成功");
            }
        } catch (err) {
            if (!isCurrent()) return;
            state = {...state, [sw.id]: prev};
            applyStageState();
            renderInfo();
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

    const makeToggle = (sw: DetailSwitchSpec): HTMLButtonElement => {
        const onOpt = sw.options.find((o) => o.id !== sw.defaultState);
        const current = effectiveState()[sw.id] ?? sw.defaultState;
        const on = current !== sw.defaultState;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `l2d-detail-toggle${on ? " is-on" : ""}`;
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
            let details: Live2DModelDetails | null = null;
            try {
                details = (await AppService.Live2DDetails(target)) as unknown as Live2DModelDetails;
            } catch {
                details = null;
            }
            if (disposed || !isCurrent()) return;
            clearTransient();
            specs = toSpecs(details);
            state = normalizeState(specs, (details?.state ?? {}) as Record<string, unknown>);
            renderInfo();
            applyStageState();
        })();
        return loadPromise;
    };

    void load();

    return {
        syncStage,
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
            }, Math.max(50, Math.round(ms)));
            transient.set(id, {option: optionID, timer});
            applyStageState();
            renderInfo();
        },
        dispose: () => {
            disposed = true;
            clearTransient();
            offDetails?.();
            infoBox.remove();
        },
    };
}

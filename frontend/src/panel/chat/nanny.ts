// #控制面板 · #聊天
// 保姆栏：只放「要你动手」和「出问题」的事，空栏就是正常。
// 数据由后端推 nanny:facts，不再每 5 秒问一遍。

import {AppService} from "../../../bindings/betteraibridge";
import {Events} from "@wailsio/runtime";
import {esc, toast} from "../shell/core";
import type {NannyFact} from "../shell/types";

export type NannyMountOptions = {
    /** 当前智能体标识；折叠状态按“智能体 + 页面”存，避免不同智能体互相串用。 */
    slug: string;
    /** 页面标识；保姆栏在聊天页，默认 chat。 */
    page?: string;
    /** 页面销毁信号；abort 时注销 nanny:facts 监听与 DOM 监听。 */
    signal?: AbortSignal;
};

const NANNY_DEFAULT_PAGE = "chat";
const NANNY_COLLAPSED_PREFIX = "bab.ui.nannyCollapsed";

/** 保姆栏折叠状态键：按“智能体 + 页面”分开保存；空 slug 用 default，不与具体智能体混用。 */
export const nannyCollapsedKey = (slug: string, page: string = NANNY_DEFAULT_PAGE): string => {
    const owner = (slug || "").trim() || "default";
    const where = (page || "").trim() || NANNY_DEFAULT_PAGE;
    return `${NANNY_COLLAPSED_PREFIX}.${encodeURIComponent(owner)}.${encodeURIComponent(where)}`;
};

/** 读取折叠状态；没存过或 localStorage 不可用时默认展开（false）。 */
export const readNannyCollapsed = (slug: string, page: string = NANNY_DEFAULT_PAGE): boolean => {
    try {
        return localStorage.getItem(nannyCollapsedKey(slug, page)) === "1";
    } catch {
        return false;
    }
};

/** 保存折叠状态：只存界面状态（展开时不写/清键），不存后端事实列表。 */
export const saveNannyCollapsed = (slug: string, collapsed: boolean, page: string = NANNY_DEFAULT_PAGE): void => {
    try {
        const key = nannyCollapsedKey(slug, page);
        if (collapsed) localStorage.setItem(key, "1");
        else localStorage.removeItem(key);
    } catch {
        // 存不下只影响下次恢复，不挡当前交互。
    }
};

export const mountNanny = (
    stage: HTMLElement,
    logEl: HTMLElement,
    openBtn: HTMLButtonElement,
    options: NannyMountOptions,
): (() => void) => {
    const {slug, page = NANNY_DEFAULT_PAGE, signal} = options;
    let facts: NannyFact[] = [];
    let collapsed = readNannyCollapsed(slug, page);
    let disposed = false;

    const paint = () => {
        if (disposed) return;
        // 打断提示只有文本，收起时完全看不见；有 interrupt:* 事实时自动展开
        // 保姆栏并清掉折叠偏好（之后用户仍可手动收起）。这是短暂提示，不是常驻。
        if (collapsed && facts.some((f) => typeof f.id === "string" && f.id.startsWith("interrupt:"))) {
            applyCollapsed(false);
            saveNannyCollapsed(slug, false, page);
        }
        if (facts.length === 0) {
            logEl.innerHTML = "";
            return;
        }
        logEl.innerHTML = facts.map((f) => `
            <div class="nanny-item level-${esc(f.level)}">
                <span class="nanny-dot"></span>
                <div class="nanny-text">
                    <strong>${esc(f.title)}</strong>
                    ${f.note ? `<span>${esc(f.note)}</span>` : ""}
                </div>
            </div>`).join("");
    };

    const load = async () => {
        try {
            const list = await AppService.NannyFacts() as unknown as NannyFact[];
            if (disposed) return;
            facts = Array.isArray(list) ? list : [];
            paint();
        } catch { /* 内核还没起来时静默，等推送 */ }
    };
    void load();

    let offFacts: (() => void) | null = Events.On("nanny:facts", (ev: { data?: unknown }) => {
        if (disposed) return;
        const list = ev?.data as NannyFact[];
        facts = Array.isArray(list) ? list : [];
        paint();
    });

    // 切页重建后先按上次状态恢复（默认展开），再显示；状态只在点击收起/展开时写。
    const applyCollapsed = (next: boolean) => {
        collapsed = next;
        stage.classList.toggle("nanny-collapsed", collapsed);
        openBtn.textContent = collapsed ? "保" : "收起";
        openBtn.title = collapsed ? "展开保姆栏" : "收起保姆栏";
        openBtn.classList.toggle("active", !collapsed);
    };
    applyCollapsed(collapsed);

    const toggle = () => {
        applyCollapsed(!collapsed);
        saveNannyCollapsed(slug, collapsed, page);
    };
    openBtn.addEventListener("click", toggle);

    const clearBtn = document.getElementById("nanny-clear") as HTMLButtonElement | null;
    const clearFacts = async () => {
        // 后端会保留不能清掉的常驻提示（如 API Key 未配置/失效），并回传
        // 剩下的列表；这里原样画回来，不能把它们一起清空。
        let left: NannyFact[] = [];
        try {
            const kept = await AppService.DismissNannyFacts() as unknown as NannyFact[];
            left = Array.isArray(kept) ? kept : [];
        } catch { /* 清不掉也别弹错，下一轮状态变了还会再来 */ }
        if (disposed) return;
        // 只清后端事实与列表内容；折叠状态是纯 UI 状态，不随清空改变。
        facts = left;
        paint();
        toast(left.length ? "已清空提醒（Key 提示会保留）" : "保姆栏已清空");
    };
    clearBtn?.addEventListener("click", clearFacts);

    const dispose = (): void => {
        if (disposed) return;
        disposed = true;
        offFacts?.();
        offFacts = null;
        openBtn.removeEventListener("click", toggle);
        clearBtn?.removeEventListener("click", clearFacts);
        signal?.removeEventListener("abort", dispose);
    };
    if (signal) {
        if (signal.aborted) dispose();
        else signal.addEventListener("abort", dispose, {once: true});
    }
    return dispose;
};

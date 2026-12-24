// #控制面板 · #日志
// 信息统筹上下文设置的纯视图逻辑。实际接线在 logs.ts。
// 「信息统筹日志」本体是全部事件的日志（见 logs.ts），不是灰态日志的替代品。
import {esc} from "../shell/core";

export type InfoContextSettingView = {
    function: string;
    displayName: string;
    include: boolean;
    max: number;
};

export const normalizeMaxInput = (raw: string): {ok: true; max: number} | {ok: false; error: string} => {
    const text = String(raw ?? "").trim();
    if (!/^\d+$/.test(text)) {
        return {ok: false, error: "最多几条需为 0 或正整数"};
    }
    const max = Number(text);
    if (!Number.isSafeInteger(max)) {
        return {ok: false, error: "最多几条数值过大"};
    }
    return {ok: true, max};
};

export const renderContextRowsHtml = (settings: InfoContextSettingView[], emptyText = "没有可设置的内置功能（内核可能尚未启动）。"): string => {
    const rows = Array.isArray(settings) ? settings : [];
    if (!rows.length) {
        return `<p class="muted">${esc(emptyText)}</p>`;
    }
    return rows.map((s, i) => {
        const name = s.displayName || s.function || "";
        const max = Number.isFinite(s.max) ? Math.max(0, Math.trunc(s.max)) : 0;
        const state = s.include ? `进入上下文 · 最多 ${max} 条` : "不进入上下文";
        return `
            <div class="info-context-row" data-info-function="${esc(s.function || "")}">
                <div class="info-context-name">
                    <b>${esc(name)}</b>
                    <span class="muted info-context-state">${esc(state)}</span>
                </div>
                <label class="info-context-check">
                    <input type="checkbox" class="info-include" id="info-include-${i}"${s.include ? " checked" : ""}/> 进入上下文
                </label>
                <label class="info-context-max">
                    <span>最多</span>
                    <input type="number" min="0" step="1" inputmode="numeric" class="info-max" id="info-max-${i}" value="${max}"/>
                    <span>条</span>
                </label>
            </div>`;
    }).join("");
};

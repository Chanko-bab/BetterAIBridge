// 立绘页「显示」侧栏：大小 / 左右 / 上下 / 表情强度 / 动作幅度五档，改动即存。
import {AppService} from "../../../../bindings/betteraibridge";
import type {Live2DStageHandle} from "../../../live2d-stage";

type NumKey = "scale" | "offsetX" | "offsetY" | "exprWeight" | "ampScale";

export const mountViewControls = async (deps: {
    side: HTMLElement;
    target: string;
    token: number;
    getStage: () => Live2DStageHandle | null;
    isCurrent: (token: number) => boolean;
}) => {
    const {side, target, token, getStage, isCurrent} = deps;
    const box = document.createElement("div");
    box.className = "l2d-motion-box l2d-view-box";
    box.innerHTML = `<div class="l2d-motion-head">显示</div>`;
    side.insertBefore(box, side.querySelector(".l2d-actions"));
    let view = { scale: 1, offsetX: 0, offsetY: 0, exprWeight: 1, ampScale: 1, idleMotion: true };
    try {
        const got = await AppService.Live2DView(target);
        if (got) view = { scale: got.scale, offsetX: got.offsetX, offsetY: got.offsetY, exprWeight: got.exprWeight, ampScale: got.ampScale, idleMotion: got.idleMotion !== false };
    } catch {
        // 读不到就用默认值。
    }
    if (!isCurrent(token) || !box.isConnected) return;
    // 大小 1.0 = 铺满视口不裁切（等比缩放基准）；0.2 起可缩得很小，最大放大到 1.6。
    const rows: [string, NumKey, number, number, number][] = [
        ["大小", "scale", 0.2, 1.6, 0.02],
        ["左右", "offsetX", -100, 100, 1],
        ["上下", "offsetY", -100, 100, 1],
        ["表情强度", "exprWeight", 0.3, 1, 0.01],
        ["动作幅度", "ampScale", 0.2, 2, 0.01],
    ];
    const fmt = (n: number) => String(Math.round(n * 100) / 100);
    for (const [label, key, min, max, step] of rows) {
        const row = document.createElement("div");
        row.className = "l2d-view-row";
        row.innerHTML = `
                <span class="l2d-view-name">${label}</span>
                <span class="l2d-view-edge">${fmt(min)}</span>
                <input class="l2d-view-input" type="range" data-view="${key}" min="${min}" max="${max}" step="${step}" value="${fmt(view[key])}">
                <span class="l2d-view-edge">${fmt(max)}</span>
                <input class="l2d-view-num" type="number" data-view-num="${key}" min="${min}" max="${max}" step="${step}" value="${fmt(view[key])}">
                <button class="l2d-view-ok" data-view-ok="${key}" title="按输入框数值设置">确定</button>`;
        box.appendChild(row);
    }
    side.insertBefore(box, side.querySelector(".l2d-actions"));

    let saveTimer = 0;
    const save = () => {
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(() => {
            void AppService.SaveLive2DView(target, view).catch(() => undefined);
        }, 400);
    };
    const rowOf = (key: string) => box.querySelector<HTMLElement>(`.l2d-view-row:has([data-view="${key}"])`);
    const syncRow = (key: NumKey) => {
        const row = rowOf(key);
        const range = row?.querySelector<HTMLInputElement>(".l2d-view-input");
        const num = row?.querySelector<HTMLInputElement>(".l2d-view-num");
        const text = fmt(view[key]);
        if (range) range.value = text;
        if (num) num.value = text;
    };
    const applyRow = (key: NumKey, raw: number, fromInput = false) => {
        const row = rowOf(key);
        const range = row?.querySelector<HTMLInputElement>(".l2d-view-input");
        const min = Number(range?.min ?? -Infinity);
        const max = Number(range?.max ?? Infinity);
        if (!Number.isFinite(raw)) return;
        const n = Math.max(min, Math.min(max, raw));
        view[key] = n;
        syncRow(key);
        if (fromInput) getStage()?.applyView(view);
        save();
        return n;
    };
    box.querySelectorAll<HTMLInputElement>("[data-view]").forEach((input) => {
        const key = input.dataset.view as NumKey;
        input.addEventListener("input", () => {
            const n = Number(input.value);
            view[key] = n;
            syncRow(key);
            getStage()?.applyView(view);
            save();
        });
    });
    box.querySelectorAll<HTMLButtonElement>("[data-view-ok]").forEach((btn) => {
        const key = btn.dataset.viewOk as NumKey;
        const commit = () => {
            const num = rowOf(key)?.querySelector<HTMLInputElement>(".l2d-view-num");
            if (!num) return;
            applyRow(key, Number(num.value), true);
        };
        btn.addEventListener("click", commit);
        rowOf(key)?.querySelector<HTMLInputElement>(".l2d-view-num")?.addEventListener("keydown", (ev) => {
            if ((ev as KeyboardEvent).key === "Enter") commit();
        });
    });
};

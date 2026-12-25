// #BAB主页 · #创建 · #托盘图标
/**
 * 职责：把托盘图标选择器的状态渲染成创建末页的纸面 HTML。
 * 边界：不读文件、不压缩、不改状态；按钮事件由 tray-icon.ts 绑定。
 * 依赖：共享的 esc、绑定生成的 TrayIconPreset 类型。
 * 被谁调用：tray-icon.ts 的 render()。
 */
import type {TrayIconPreset} from "../../../bindings/betteraibridge";
import {esc} from "../../panel/shell/core";

export const TRAY_ICON_DEFAULT_ID = "bluefish";
const TRAY_ICON_ACCEPT = "image/png,image/jpeg,image/webp";

export type TraySource = "preset" | "avatar" | "custom";

export type TrayIconViewState = {
    presets: TrayIconPreset[];
    presetsLoading: boolean;
    presetsError: string;
    source: TraySource;
    presetId: string;
    avatarOriginal: string;
    avatarPreview: string;
    avatarPending: boolean;
    avatarError: string;
    customData: string;
    customPending: boolean;
};

function presetTiles(state: TrayIconViewState): string {
    if (state.presets.length) {
        return `<div class="tray-preset-grid" role="group" aria-label="内置托盘图标">${state.presets.map((preset) => {
            const selected = state.source === "preset" && state.presetId === preset.id;
            const label = preset.id === TRAY_ICON_DEFAULT_ID ? `${preset.name}（默认）` : preset.name;
            return `<button type="button" class="tray-preset${selected ? " is-selected" : ""}" data-tray-preset="${esc(preset.id)}" aria-pressed="${selected}" title="${esc(label)}">
                <span class="tray-preset-art"><img src="${esc(preset.dataUrl)}" alt="" draggable="false"/></span>
                <span class="tray-preset-name">${esc(preset.name)}</span>
                <span class="tray-check" aria-hidden="true">✓</span>
            </button>`;
        }).join("")}</div>`;
    }
    if (state.presetsLoading) return `<div class="tray-presets-state" role="status">正在读取内置图标…</div>`;
    if (state.presetsError) {
        return `<div class="tray-presets-state is-error" role="alert">内置图标没读出来：${esc(state.presetsError)}
            <button type="button" class="paper-link small" data-tray-retry>重试</button></div>`;
    }
    return `<div class="tray-presets-state" role="status">内置图标还没有读取</div>`;
}

function sourceTiles(state: TrayIconViewState): string {
    const avatarSelected = state.source === "avatar" && Boolean(state.avatarPreview);
    const avatarHint = state.avatarOriginal
        ? (state.avatarPreview
            ? (avatarSelected ? "已选为托盘图标" : "点击使用这张头像")
            : (state.avatarPending ? "正在压缩头像…" : (state.avatarError || "这张头像无法生成托盘图")))
        : "还没有头像，先回头像页选择";
    const avatarArt = state.avatarPreview
        ? `<img src="${state.avatarPreview}" alt="" draggable="false"/>`
        : `<span class="tray-upload-glyph" aria-hidden="true">${state.avatarPending ? "…" : "头像"}</span>`;
    const customSelected = state.source === "custom" && Boolean(state.customData);
    const customTitle = state.customData ? "自定义图片" : "自定义上传";
    const customHint = state.customPending
        ? "正在压缩图片…"
        : state.customData
            ? (customSelected ? "已选为托盘图标" : "点击使用这张图")
            : "PNG / JPG / WebP · 3 MB 以内";
    const customArt = state.customData
        ? `<img src="${state.customData}" alt="" draggable="false"/>`
        : `<span class="tray-upload-glyph" aria-hidden="true">${state.customPending ? "…" : "＋"}</span>`;
    const customActions = state.customData
        ? `<div class="tray-source-actions">
                <label class="tray-source-link" for="w-tray-file">更换</label>
                <button type="button" class="tray-source-link" data-tray-custom-clear>移除</button>
            </div>`
        : `<span class="tray-source-actions" aria-hidden="true"></span>`;
    return `<div class="tray-source-grid">
        <div class="tray-source-col">
            <button type="button" class="tray-source-option${avatarSelected ? " is-selected" : ""}${state.avatarOriginal ? "" : " is-empty"}" data-tray-avatar aria-pressed="${avatarSelected}" ${state.avatarPreview ? "" : "disabled"}>
                <span class="tray-source-art">${avatarArt}</span>
                <span class="tray-source-copy"><b>用智能体头像</b><small>${esc(avatarHint)}</small></span>
                <span class="tray-check" aria-hidden="true">✓</span>
            </button>
            <span class="tray-source-actions" aria-hidden="true"></span>
        </div>
        <div class="tray-source-col">
            <button type="button" class="tray-source-option${customSelected ? " is-selected" : ""}" data-tray-custom aria-pressed="${customSelected}" ${state.customPending && !state.customData ? "disabled" : ""}>
                <span class="tray-source-art">${customArt}</span>
                <span class="tray-source-copy"><b>${customTitle}</b><small>${esc(customHint)}</small></span>
                <span class="tray-check" aria-hidden="true">✓</span>
            </button>
            ${customActions}
        </div>
        <input id="w-tray-file" type="file" accept="${TRAY_ICON_ACCEPT}" hidden/>
    </div>`;
}

/** 创建 5/5 的整块“托盘图标”区；状态变化后整块重绘由 create.ts 负责。 */
export function renderTrayIcon(state: TrayIconViewState): string {
    return `<section class="form-sec tray-sec" aria-labelledby="w-tray-heading">
        <h2 class="form-sec-title" id="w-tray-heading">托盘图标</h2>
        <p class="paper-hint tray-intro">放系统托盘里的那张小图。只在创建时选一次，不选就是默认小蓝鱼。</p>
        ${presetTiles(state)}
        ${sourceTiles(state)}
        <p class="paper-hint tray-hint">头像或上传图会居中裁成方形，压成 64×64 PNG；原头像不变。以后换头像不会改这里选好的托盘图。</p>
    </section>`;
}

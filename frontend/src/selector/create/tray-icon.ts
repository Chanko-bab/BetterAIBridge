// #BAB主页 · #创建 · #托盘图标
/**
 * 职责：创建末页托盘图标的选择状态、异步压缩、事件与提交载荷。
 * 边界：不画 HTML（tray-icon-view.ts）、不碰头像原件与后端存储；只通过 AppService 读预设。
 * 依赖：Wails 绑定、tray-icon-image.ts、tray-icon-view.ts、共享 toast/errText。
 * 被谁调用：只有 selector/create/create.ts 的 renderCreate。
 */
import {AppService} from "../../../bindings/betteraibridge";
import type {TrayIconPreset} from "../../../bindings/betteraibridge";
import {errText, toast} from "../../panel/shell/core";
import {compressTrayAvatar, compressTrayFile} from "./tray-icon-image";
import {renderTrayIcon, TRAY_ICON_DEFAULT_ID} from "./tray-icon-view";
import type {TrayIconViewState, TraySource} from "./tray-icon-view";
export type TrayIconPayload = {trayIcon: string; trayIconData: string};
export interface TrayIconController {
    /** 当前页的“托盘图标”整块 HTML。 */
    render(): string;
    /** 在刚重绘的纸面里绑定事件；每次 paint 后调用。 */
    bind(root: ParentNode): void;
    /** 拉取后端唯一一份内置预设目录；可重试。 */
    loadPresets(): Promise<void>;
    /** 同步第 2 页的上传头像，异步生成 64×64 托盘预览；不自动切选择。 */
    syncAvatar(dataUrl: string): Promise<void>;
    /** 等待所有进行中的压缩，并解析成创建草稿字段。 */
    payload(): Promise<TrayIconPayload>;
}

/**
 * 创建向导末页的托盘图标选择器。所有异步压缩完成都只通知 onChange
 * （由 create.ts 决定当前是否在末页重绘）。选择为创建当时的快照：
 * 这里压出的 PNG 随智能体保存，不复用头像原件。
 */
export function createTrayIconPicker(options: {onChange: () => void}): TrayIconController {
    const onChange = options.onChange;
    let presets: TrayIconPreset[] = [];
    let presetsLoading = false;
    let presetsError = "";
    let source: TraySource = "preset";
    let presetId = TRAY_ICON_DEFAULT_ID;
    let avatarOriginal = "";
    let avatarPreview = "";
    let avatarPending = false;
    let avatarError = "";
    let avatarSeq = 0;
    let avatarTask: Promise<void> = Promise.resolve();
    let customData = "";
    let customPending = false;
    let customTask: Promise<void> | null = null;
    let customSeq = 0;
    const notify = () => onChange();
    const viewState = (): TrayIconViewState => ({
        presets, presetsLoading, presetsError, source, presetId,
        avatarOriginal, avatarPreview, avatarPending, avatarError, customData, customPending,
    });

    // ── 预设目录 ─────────────────────────────
    const loadPresets = async (): Promise<void> => {
        if (presetsLoading) return;
        presetsLoading = true;
        presetsError = "";
        notify();
        try {
            const list = await AppService.TrayIconPresets();
            if (!Array.isArray(list) || list.length === 0) throw new Error("没有读到内置图标");
            presets = list.map((item) => ({id: String(item.id), name: String(item.name), dataUrl: String(item.dataUrl)}));
        } catch (err) {
            presets = [];
            presetsError = errText(err);
        } finally {
            presetsLoading = false;
            notify();
        }
    };

    // ── 头像（只生成预览，绝不自动切换来源） ──────
    const syncAvatar = (dataUrl: string): Promise<void> => {
        avatarOriginal = dataUrl || "";
        avatarPreview = "";
        avatarError = "";
        const seq = ++avatarSeq;
        if (!avatarOriginal) {
            avatarPending = false;
            if (source === "avatar") {
                source = "preset";
                presetId = TRAY_ICON_DEFAULT_ID;
            }
            avatarTask = Promise.resolve();
            notify();
            return avatarTask;
        }
        avatarPending = true;
        avatarTask = (async () => {
            try {
                const png = await compressTrayAvatar(avatarOriginal);
                if (seq !== avatarSeq) return;
                avatarPreview = png;
            } catch (err) {
                if (seq !== avatarSeq) return;
                avatarError = err instanceof Error ? err.message : "这张头像无法生成托盘图";
                if (source === "avatar") {
                    source = "preset";
                    presetId = TRAY_ICON_DEFAULT_ID;
                    toast(`头像无法生成托盘图，已改用小蓝鱼：${avatarError}`);
                }
            } finally {
                if (seq === avatarSeq) {
                    avatarPending = false;
                    notify();
                }
            }
        })();
        return avatarTask;
    };

    // ── 选择与自定义上传 ───────────────────────
    const selectPreset = (id: string) => {
        if (!presets.some((item) => item.id === id)) return;
        source = "preset";
        presetId = id;
        notify();
    };
    const selectAvatar = () => {
        if (!avatarOriginal || !avatarPreview) return;
        source = "avatar";
        notify();
    };
    const selectCustom = () => {
        if (!customData) return;
        source = "custom";
        notify();
    };
    const uploadCustom = (file: File): Promise<void> => {
        if (customPending) return customTask ?? Promise.resolve();
        customPending = true;
        const seq = ++customSeq;
        notify();
        customTask = (async () => {
            try {
                const png = await compressTrayFile(file);
                if (seq !== customSeq) return;
                customData = png;
                source = "custom";
            } catch (err) {
                if (seq === customSeq) toast(errText(err));
            } finally {
                if (seq === customSeq) {
                    customPending = false;
                    customTask = null;
                    notify();
                }
            }
        })();
        return customTask;
    };
    const clearCustom = () => {
        customSeq++;
        customData = "";
        customPending = false;
        customTask = null;
        if (source === "custom") {
            source = "preset";
            presetId = TRAY_ICON_DEFAULT_ID;
        }
        notify();
    };

    // ── 渲染、绑定与提交 ───────────────────────
    const render = (): string => renderTrayIcon(viewState());
    const bind = (root: ParentNode): void => {
        root.querySelectorAll<HTMLButtonElement>("[data-tray-preset]").forEach((btn) => {
            btn.addEventListener("click", () => selectPreset(btn.dataset.trayPreset || ""));
        });
        root.querySelector<HTMLButtonElement>("[data-tray-avatar]")?.addEventListener("click", selectAvatar);
        root.querySelector<HTMLButtonElement>("[data-tray-custom]")?.addEventListener("click", () => {
            if (customData) selectCustom();
            else root.querySelector<HTMLInputElement>("#w-tray-file")?.click();
        });
        const input = root.querySelector<HTMLInputElement>("#w-tray-file");
        input?.addEventListener("change", () => {
            const file = input.files?.[0];
            if (!file) return;
            input.value = "";
            void uploadCustom(file);
        });
        root.querySelector<HTMLButtonElement>("[data-tray-custom-clear]")?.addEventListener("click", clearCustom);
        root.querySelector<HTMLButtonElement>("[data-tray-retry]")?.addEventListener("click", () => void loadPresets());
    };
    const payload = async (): Promise<TrayIconPayload> => {
        if (customPending && customTask) await customTask;
        if (source === "custom" && customData) return {trayIcon: "custom", trayIconData: customData};
        if (source === "avatar") {
            await avatarTask;
            if (avatarPreview) return {trayIcon: "custom", trayIconData: avatarPreview};
            return {trayIcon: `preset:${TRAY_ICON_DEFAULT_ID}`, trayIconData: ""};
        }
        return {trayIcon: `preset:${source === "preset" ? presetId : TRAY_ICON_DEFAULT_ID}`, trayIconData: ""};
    };
    return {render, bind, loadPresets, syncAvatar, payload};
}

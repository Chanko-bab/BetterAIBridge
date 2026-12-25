import {describe, expect, it} from "vitest";
import {renderTrayIcon} from "../../src/selector/create/tray-icon-view";
import type {TrayIconViewState} from "../../src/selector/create/tray-icon-view";

const presets = [
    {id: "bluefish", name: "小蓝鱼", dataUrl: "data:image/png;base64,AAA"},
    {id: "yuemian", name: "月眠鱼", dataUrl: "data:image/png;base64,BBB"},
];

function view(overrides: Partial<TrayIconViewState> = {}): TrayIconViewState {
    return {
        presets, presetsLoading: false, presetsError: "", source: "preset", presetId: "bluefish",
        avatarOriginal: "", avatarPreview: "", avatarPending: false, avatarError: "",
        customData: "", customPending: false,
        ...overrides,
    };
}

describe("创建向导 · 托盘图标", () => {
    it("横图、竖图和方图都取居中的最大正方形", async () => {
        const {squareCrop} = await import("../../src/selector/create/tray-icon-image");
        expect(squareCrop(1200, 800)).toEqual({sx: 200, sy: 0, size: 800});
        expect(squareCrop(300, 900)).toEqual({sx: 0, sy: 300, size: 300});
        expect(squareCrop(64, 64)).toEqual({sx: 0, sy: 0, size: 64});
    });

    it("拒绝没有有效尺寸的源图", async () => {
        const {squareCrop} = await import("../../src/selector/create/tray-icon-image");
        for (const [w, h] of [[0, 10], [10, 0], [-5, 12], [Number.NaN, 12], [10, Number.POSITIVE_INFINITY]]) {
            expect(() => squareCrop(w, h)).toThrow();
        }
    });

    it("默认选中小蓝鱼；没头像时头像入口禁用", () => {
        const html = renderTrayIcon(view());
        expect(html).toContain('data-tray-preset="bluefish" aria-pressed="true"');
        expect(html).toContain('data-tray-preset="yuemian" aria-pressed="false"');
        expect(html).toContain('class="tray-preset is-selected" data-tray-preset="bluefish"');
        expect(html).toContain("还没有头像，先回头像页选择");
        expect(html).toContain('data-tray-avatar aria-pressed="false" disabled');
        expect(html).toContain("PNG / JPG / WebP · 3 MB 以内");
    });

    it("有头像预览但没点选时，选择仍留在内置预设", () => {
        const html = renderTrayIcon(view({avatarOriginal: "data:image/png;base64,ORIG", avatarPreview: "data:image/png;base64,PREVIEW"}));
        expect(html).toContain('class="tray-source-option" data-tray-avatar aria-pressed="false"');
        expect(html).toContain("点击使用这张头像");
        expect(html).toContain("data:image/png;base64,PREVIEW");
        expect(html).toContain('class="tray-preset is-selected" data-tray-preset="bluefish"');
    });

    it("头像、自定义上传被点选后有明确的选中态与更换/移除入口", () => {
        const avatar = renderTrayIcon(view({
            source: "avatar", avatarOriginal: "data:image/png;base64,ORIG", avatarPreview: "data:image/png;base64,PREVIEW",
        }));
        expect(avatar).toContain('class="tray-source-option is-selected" data-tray-avatar aria-pressed="true"');
        expect(avatar).toContain("已选为托盘图标");
        const custom = renderTrayIcon(view({source: "custom", customData: "data:image/png;base64,CUSTOM"}));
        expect(custom).toContain('class="tray-source-option is-selected" data-tray-custom aria-pressed="true"');
        expect(custom).toContain("自定义图片");
        expect(custom).toContain(">更换</label>");
        expect(custom).toContain("data-tray-custom-clear>移除</button>");
        expect(custom).toContain("data:image/png;base64,CUSTOM");
    });

    it("预设读取失败显示重试入口，不假装已加载", () => {
        const html = renderTrayIcon(view({presets: [], presetsError: "rpc unavailable"}));
        expect(html).toContain("内置图标没读出来");
        expect(html).toContain("data-tray-retry>重试</button>");
    });
});

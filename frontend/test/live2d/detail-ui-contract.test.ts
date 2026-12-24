import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("模型细节开关：信息卡（源码契约；调试抽屉与 /live2d debug 已移除）", () => {
    const page = read("../../src/panel/live2d/page.ts");
    const mount = read("../../src/panel/live2d/mount/detail-switches.ts");
    const conv = read("../../src/panel/chat/conversation.ts");
    const chatPage = read("../../src/panel/chat/page.ts");
    const css = read("../../public/style.css");
    const bridge = read("../../src/emotion-visual/body/runtime/bridge.ts");

    it("信息卡细节开关仍走 Go 目录/状态 API，并由立绘舞台细节层写参", () => {
        expect(mount).toContain("AppService.Live2DDetails(target)");
        expect(mount).toContain("AppService.SetLive2DSwitch(target");
        expect(mount).toContain("AppService.ResetLive2DSwitches(target)");
        expect(mount).toContain("l2d-detail-box");
        expect(mount).toContain("细节开关");
        expect(mount).toContain("setDetailSwitches(specs, effectiveState())");
        expect(mount).toContain("setDetailState(effectiveState())");
        expect(page).toContain("mountDetailSwitches");
        expect(page).toContain("disposeDetailUi");
        expect(page).toContain("detailUi?.syncStage(handle)");
        expect(css).toContain(".l2d-detail-toggle");
        expect(css).toContain(".l2d-detail-select");
    });

    it("新做的调试抽屉、调试入口、/live2d debug 命令和会话标志一并删除", () => {
        for (const text of [mount, page, css]) {
            expect(text).not.toContain("l2d-detail-debug");
            expect(text).not.toContain("模型细节调试");
            expect(text).not.toContain("l2d-side-debug-entry");
            expect(text).not.toContain("data-l2d-debug-open");
            expect(text).not.toContain("bab.live2dDebug");
        }
        expect(mount).not.toContain("原始参数");
        expect(mount).not.toContain("目录（cdi3）");
        expect(mount).toContain("applyTransient: (id, optionID, ms) => {");
        expect(conv).not.toContain("/live2d debug");
        expect(conv).not.toContain("onLive2DDebug");
        expect(chatPage).not.toContain("onLive2DDebug");
        expect(chatPage).not.toContain("bab.live2dDebug");
        // 聊天原有特例只剩 /wake up bab_nanny。
        expect(conv).toContain('value === "/wake up bab_nanny"');
    });

    it("自动动作模型细节仍走瞬时叠加：page 按 autoRevertMs 调 applyTransient，不落 Go 状态", () => {
        expect(bridge).toContain("autoRevertMs?: number");
        expect(page).toContain("const revert = Number(cmd.autoRevertMs ?? 0)");
        expect(page).toContain("activeDetailUi?.applyTransient(switchID, optionID, revert)");
        expect(page).toContain("AppService.SetLive2DSwitch(target, switchID, optionID)");
        expect(mount).toContain("applyTransient:");
        expect(mount).toContain("effectiveState()");
        expect(mount).toContain("clearTransient");
        const branch = page.slice(page.indexOf('if (kind === "detail")'), page.indexOf("if (!activeBodyBridge)"));
        expect(branch.indexOf("if (revert > 0)")).toBeGreaterThan(0);
        expect(branch.indexOf("AppService.SetLive2DSwitch")).toBeGreaterThan(branch.indexOf("else {"));
    });
});

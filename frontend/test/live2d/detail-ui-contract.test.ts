import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("模型细节开关：信息卡 + 调试区 + /live2d debug（源码契约）", () => {
    const page = read("../../src/panel/live2d/page.ts");
    const mount = read("../../src/panel/live2d/mount/detail-switches.ts");
    const conv = read("../../src/panel/chat/conversation.ts");
    const chatPage = read("../../src/panel/chat/page.ts");
    const css = read("../../public/style.css");

    it("信息卡/调试面板共用 Go 目录与状态 API，并由立绘舞台细节层写参", () => {
        expect(mount).toContain("AppService.Live2DDetails(target)");
        expect(mount).toContain("AppService.SetLive2DSwitch(target");
        expect(mount).toContain("AppService.ResetLive2DSwitches(target)");
        expect(mount).toContain("l2d-detail-box");
        expect(mount).toContain("l2d-detail-debug");
        expect(mount).toContain("细节开关");
        expect(mount).toContain("原始参数");
        expect(mount).toContain("目录（cdi3）");
        expect(mount).toContain("部件");
        expect(mount).toContain("setDetailSwitches(specs, effectiveState())");
        expect(mount).toContain("setDetailState(effectiveState())");
        expect(page).toContain("mountDetailSwitches");
        expect(page).toContain("disposeDetailUi");
        expect(page).toContain("detailUi?.syncStage(handle)");
        expect(css).toContain(".l2d-detail-debug");
        expect(css).toContain(".l2d-detail-toggle");
    });

    it("/live2d debug 是整行非聊天命令：切立绘页、带标志打开调试；不进发送流程", () => {
        expect(conv).toContain('value === "/live2d debug"');
        expect(conv).toContain("opts.onLive2DDebug?.()");
        expect(chatPage).toContain('sessionStorage.setItem("bab.live2dDebug", "1")');
        expect(chatPage).toContain('ctx.navigate("live2d")');
        expect(mount).toContain('sessionStorage.getItem("bab.live2dDebug")');
        // /live2d debug 分支必须在 interrupt/真正发送之前提前 return。
        const branch = conv.indexOf('value === "/live2d debug"');
        expect(conv.indexOf("await interrupt()", branch)).toBeGreaterThan(branch);
        expect(conv.slice(branch, conv.indexOf("await interrupt()", branch))).toContain("return;");
    });

    it("自动动作模型细节走瞬时叠加：page 按 autoRevertMs 调 applyTransient，不落 Go 状态", () => {
        const bridge = read("../../src/emotion-visual/body/runtime/bridge.ts");
        expect(bridge).toContain("autoRevertMs?: number");
        expect(page).toContain("const revert = Number(cmd.autoRevertMs ?? 0)");
        expect(page).toContain("activeDetailUi?.applyTransient(switchID, optionID, revert)");
        expect(page).toContain("AppService.SetLive2DSwitch(target, switchID, optionID)");
        expect(mount).toContain("applyTransient:");
        expect(mount).toContain("effectiveState()");
        expect(mount).toContain("clearTransient");
        // 自动瞬时路径在 page 里与持久 Set 分支互斥：revert>0 不得调 SetLive2DSwitch。
        const branch = page.slice(page.indexOf('if (kind === "detail")'), page.indexOf("if (!activeBodyBridge)"));
        expect(branch.indexOf("if (revert > 0)")).toBeGreaterThan(0);
        expect(branch.indexOf("AppService.SetLive2DSwitch")).toBeGreaterThan(branch.indexOf("else {"));
    });
});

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
        expect(mount).toContain("setDetailSwitches(specs, state)");
        expect(mount).toContain("setDetailState(state)");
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
});

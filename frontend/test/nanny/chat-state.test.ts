import {readFileSync} from "node:fs";
import {describe, expect, it} from "vitest";
import {
    nannyErrorEntry,
    nannyInitialEntries,
    nannyReplyEntry,
    nannyShouldSubmit,
    nannyUserEntry,
} from "../../src/nanny/chat-state";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("nanny window state", () => {
    it("没有历史时才显示开场白；有历史就不重复开场", () => {
        expect(nannyInitialEntries({messages: [], opening: "开场白"})).toEqual([
            {role: "assistant", content: "开场白", at: ""},
        ]);
        expect(nannyInitialEntries({
            messages: [{role: "user", content: "问", at: "12-26 05:00"}],
            opening: "开场白",
        })).toEqual([{role: "user", content: "问", at: "12-26 05:00"}]);
        expect(nannyInitialEntries(null)).toEqual([]);
    });

    it("历史里只认 user，其余按保姆；跳过空内容并去首尾空白", () => {
        const rows = nannyInitialEntries({
            messages: [
                {role: "user", content: "  问我  ", at: "1"},
                {role: "assistant", content: " 答你 ", at: "2"},
                {role: "something", content: "别的内容", at: "3"},
                {role: "user", content: "   ", at: "4"},
                {role: "assistant", content: "", at: "5"},
            ],
        });
        expect(rows).toEqual([
            {role: "user", content: "问我", at: "1"},
            {role: "assistant", content: "答你", at: "2"},
            {role: "assistant", content: "别的内容", at: "3"},
        ]);
    });

    it("发送守卫：空文本或忙碌时不发，有内容才发", () => {
        expect(nannyShouldSubmit("  ", false)).toBe(false);
        expect(nannyShouldSubmit("在吗", true)).toBe(false);
        expect(nannyShouldSubmit(" 在吗 ", false)).toBe(true);
        expect(nannyUserEntry("   ")).toBeNull();
        expect(nannyUserEntry("  在吗 ")).toEqual({role: "user", content: "在吗", at: ""});
    });

    it("回答与错误气泡的默认值", () => {
        expect(nannyReplyEntry(" 好的 ", "12-26 05:01")).toEqual({role: "assistant", content: "好的", at: "12-26 05:01"});
        expect(nannyErrorEntry(" 出错了 ")).toEqual({role: "error", content: "出错了", at: ""});
        expect(nannyErrorEntry("").content).not.toBe("");
    });
});

describe("nanny window wiring contract", () => {
    it("mode=nanny 走对话窗，不调用 NannyFacts 摆事实表", () => {
        const main = read("../../src/main.ts");
        expect(main).toContain('import {renderNannyWindow} from "./nanny/window";');
        expect(main).toContain("await renderNannyWindow();");
        expect(main).not.toContain("nanny-facts");
    });

    it("窗口只调 NannyChatOpen / NannyChatSend，不用 innerHTML 写用户内容", () => {
        const win = read("../../src/nanny/window.ts");
        expect(win).toContain("AppService.NannyChatOpen()");
        expect(win).toContain("AppService.NannyChatSend(userEntry.content)");
        expect(win).toContain("bubble.textContent = entry.content");
        expect(win).toContain('ev.key !== "Enter"');
        expect(win).toContain("ev.shiftKey");
    });
});

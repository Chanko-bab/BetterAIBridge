import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {replySegmentsForHistory} from "../../src/panel/chat/segments";

const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../src/panel/${rel}`, import.meta.url)), "utf8");

describe("聊天历史分段回显（刷新/重开不合并已分开的句子）", () => {
    it("正常回复：segments 与 content 完全一致时按原段拆回多个气泡", () => {
        expect(replySegmentsForHistory({content: "第一句。第二句。", segments: ["第一句。", "第二句。"]}))
            .toEqual(["第一句。", "第二句。"]);
    });

    it("旧记录 segments 只存了前两段：余下的 content 作为最后一段，不丢字", () => {
        expect(replySegmentsForHistory({content: "第一段。第二段。第三段还在。", segments: ["第一段。", "第二段。"]}))
            .toEqual(["第一段。", "第二段。", "第三段还在。"]);
    });

    it("splitReply 折叠过空白的旧消息：忽略空白差异仍按 segments 拆", () => {
        expect(replySegmentsForHistory({content: "第一段。\n第二段。", segments: ["第一段。", "第二段。"]}))
            .toEqual(["第一段。", "第二段。"]);
    });

    it("没有 segments 的老消息保持整条；segments 与 content 对不上时不乱猜切点", () => {
        expect(replySegmentsForHistory({content: "老消息整条。"})).toEqual(["老消息整条。"]);
        expect(replySegmentsForHistory({content: "原内容完全不同。", segments: ["另一句。"]}))
            .toEqual(["原内容完全不同。"]);
        expect(replySegmentsForHistory({content: "", segments: []})).toEqual([]);
    });

    it("聊天页历史加载与主动消息都走分段恢复，而不是直接塞 content", () => {
        const conversation = src("chat/conversation.ts");
        expect(conversation).toContain("replySegmentsForHistory(turn)");
        expect(conversation).toContain("replySegmentsForHistory(m)");
        expect(conversation).not.toContain("messages.push({who: \"agent\", text: turn.content})");
        const page = src("chat/page.ts");
        expect(page).toContain("proactiveQueue.push({content: m.content, segments: m.segments})");
    });

    it("打断先等 FinishReply（切点/保姆提示落盘）完成，再发新消息", () => {
        const conversation = src("chat/conversation.ts");
        expect(conversation).toMatch(/await AppService\.FinishReply\(cur\.id, cur\.sent, true\)/);
        expect(conversation).toContain("await interrupt();");
        expect(conversation).not.toContain("void AppService.FinishReply(cur.id, cur.sent, true)");
    });
});

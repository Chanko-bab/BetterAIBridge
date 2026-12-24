import {beforeEach, describe, expect, it, vi} from "vitest";

const hoisted = vi.hoisted(() => ({
    byName: vi.fn(),
    appService: {} as Record<string, unknown>,
}));
vi.mock("@wailsio/runtime", () => ({Call: {ByName: hoisted.byName}}));
vi.mock("../../bindings/betteraibridge", () => ({AppService: hoisted.appService}));

import {
    ATTACHMENT_MARKER,
    FALLBACK_CHAT_FILE_POLICY,
    attachmentChipsHtml,
    attachmentPolicyHint,
    attachmentStatusLabel,
    attachmentTrayHtml,
    attachmentWarnings,
    attachmentWarningsHtml,
    formatAttachmentSize,
    parseChatContent,
    safePreviewUrl,
} from "../../src/panel/chat/attachments";
import {loadChatFilePolicy, pickChatFiles, sendChatWithFiles} from "../../src/panel/chat/files";
import type {ChatFileDraft, ChatFileReject} from "../../src/panel/shell/types";

const meta = {
    v: 1,
    items: [
        {name: "猫.png", kind: "image", size: 2048, status: "vision"},
        {name: "长文.txt", kind: "document", size: 12000, status: "text", truncated: true},
        {
            name: "扫描件.pdf", kind: "document", size: 4096, status: "stored",
            note: "当前版本不提取该类型文档的正文，模型只收到文件名和大小。",
        },
    ],
};

function manifestContent(text: string, m: unknown = meta): string {
    return `${text ? text + "\n\n" : ""}${ATTACHMENT_MARKER}${JSON.stringify(m)}-->\n（本条消息附带清单）\n[附件 1] 图片「猫.png」 2.0 KB｜已读图｜已保存：entity/state/chat_attachments/x/01-猫.png`;
}

describe("聊天附件 · 消息清单解析", () => {
    it("从持久化内容里还原原文、附件、降级与截断提示", () => {
        const parsed = parseChatContent(manifestContent("请看看这些"));
        expect(parsed.text).toBe("请看看这些");
        expect(parsed.attachments).toHaveLength(3);
        expect(parsed.attachments[0]).toMatchObject({name: "猫.png", kind: "image", status: "vision", size: 2048});
        expect(parsed.attachments[1].truncated).toBe(true);
        expect(parsed.attachments[2].note).toContain("不提取");
        expect(parsed.warnings).toEqual([
            "文档「长文.txt」：内容较长，本轮只采用了开头部分，原文已保存。",
            "文档「扫描件.pdf」：当前版本不提取该类型文档的正文，模型只收到文件名和大小。",
        ]);
        // 标记之后的人读清单属于模型上下文，不进气泡正文。
        expect(parsed.text).not.toContain("附件 1");
    });

    it("只有附件、没有正文时原文为空串", () => {
        const parsed = parseChatContent(manifestContent(""));
        expect(parsed.text).toBe("");
        expect(parsed.attachments).toHaveLength(3);
    });

    it("普通消息原样返回", () => {
        for (const raw of ["你好", "多行\n消息", ""]) {
            expect(parseChatContent(raw)).toEqual({text: raw, attachments: [], warnings: []});
        }
    });

    it("标记/JSON 坏了就保留整段原文，不吞消息", () => {
        const broken = `前文\n\n${ATTACHMENT_MARKER}{not json-->`;
        expect(parseChatContent(broken)).toEqual({text: broken, attachments: [], warnings: []});
        const badVersion = manifestContent("前文", {v: 2, items: []});
        expect(parseChatContent(badVersion).text).toBe(badVersion);
        const notClosed = `前文 ${ATTACHMENT_MARKER}{"v":1}`;
        expect(parseChatContent(notClosed).text).toBe(notClosed);
    });

    it("附件条目缺名字/类型异常时安全兜底", () => {
        const parsed = parseChatContent(manifestContent("x", {
            v: 1,
            items: [
                null,
                {name: "", kind: "image", size: 1},
                {name: "a.bin", kind: "weird", size: "12", status: 7},
                {name: "b.mp4", kind: "video", size: -1},
            ],
        }));
        expect(parsed.attachments).toEqual([
            {name: "a.bin", kind: "document", size: 0, status: undefined, note: undefined, truncated: false},
            {name: "b.mp4", kind: "video", size: 0, status: undefined, note: undefined, truncated: false},
        ]);
    });
});

describe("聊天附件 · chip 与降级提示渲染", () => {
    it("缩略图只在合法 data:image base64 时进 img；其余用字牌", () => {
        const html = attachmentChipsHtml([
            {name: "猫.png", kind: "image", size: 2048, status: "vision", previewDataUrl: "data:image/jpeg;base64,AAAA"},
            {name: "狗.jpg", kind: "image", size: 3 * 1024 * 1024, status: "stored", previewDataUrl: "javascript:alert(1)"},
        ]);
        expect(html).toContain('src="data:image/jpeg;base64,AAAA"');
        expect(html).not.toContain("javascript:");
        expect(html).toContain('class="chat-attach-icon" data-kind="image"');
        expect(html).toContain("已读图");
        expect(html).toContain("仅保存");
        expect(html).toContain("3.0 MB");
    });

    it("附件名 / 提示文本都做 HTML 转义", () => {
        const html = attachmentChipsHtml([
            {name: `<img src=x onerror="alert(1)">.txt`, kind: "document", size: 1, status: "text", truncated: true},
        ]);
        expect(html).not.toContain("<img src=x");
        expect(html).toContain("&lt;img src=x");
        expect(html).toContain("已读正文（节选）");
        const warn = attachmentWarningsHtml([`<b>坏</b>：不支持看图`]);
        expect(warn).toContain("&lt;b&gt;坏&lt;/b&gt;");
        expect(warn).not.toContain("<b>坏</b>");
        expect(warn).toContain("chat-attach-warning");
    });

    it("没有附件/提示时不输出空容器", () => {
        expect(attachmentChipsHtml([])).toBe("");
        expect(attachmentWarningsHtml([])).toBe("");
        expect(attachmentWarningsHtml(["  "])).toBe("");
    });

    it("警告规则与后端一致：stored 用 note，truncated 单独提示", () => {
        expect(attachmentWarnings([
            {name: "图.png", kind: "image", size: 1, status: "stored", note: "当前模型不支持看图，图片没有读取内容（原图已保存）。"},
            {name: "文.txt", kind: "document", size: 1, status: "text", truncated: true},
            {name: "视频.mp4", kind: "video", size: 1, status: "stored"},
            {name: "好图.png", kind: "image", size: 1, status: "vision"},
        ])).toEqual([
            "图片「图.png」：当前模型不支持看图，图片没有读取内容（原图已保存）。",
            "文档「文.txt」：内容较长，本轮只采用了开头部分，原文已保存。",
            "视频「视频.mp4」：没有读取到内容，只保存了原文件。",
        ]);
    });
});

describe("聊天附件 · 输入区托盘", () => {
    const drafts: ChatFileDraft[] = [
        {ref: "r1", name: "猫.png", kind: "image", ext: "png", size: 2048, previewDataUrl: "data:image/jpeg;base64,AAAA"},
        {ref: "r2", name: "clip.mp4", kind: "video", ext: "mp4", size: 5 * 1024 * 1024, note: "视频只保存原文件，模型看不到画面，只收到文件名和大小。"},
    ];
    const rejects: ChatFileReject[] = [
        {name: "big.png", reason: "图片「big.png」超过单个文件上限 8.0 MB（实际 9.0 MB）"},
        {name: "tool.exe", reason: "不支持的文件类型（.exe）"},
    ];

    it("显示数量、限额、草稿、降级说明与被拒原因", () => {
        const html = attachmentTrayHtml(drafts, rejects, FALLBACK_CHAT_FILE_POLICY);
        expect(html).toContain("待发送附件 <b>2</b>/6");
        expect(html).toContain("图片 ≤8.0 MB");
        expect(html).toContain("视频 ≤100.0 MB");
        expect(html).toContain("猫.png");
        expect(html).toContain("clip.mp4");
        expect(html).toContain("看不到画面");
        expect(html).toContain("data-attach-remove=\"0\"");
        expect(html).toContain("data-attach-remove=\"1\"");
        expect(html).toContain("data-attach-clear");
        expect(html).toContain("有 2 个文件没有加入");
        expect(html).toContain("big.png");
        expect(html).toContain("tool.exe");
        expect(html).toContain("data-attach-dismiss-rejects");
    });

    it("空托盘也返回表头（由控制器隐藏），无清空/被拒块", () => {
        const html = attachmentTrayHtml([], [], FALLBACK_CHAT_FILE_POLICY);
        expect(html).toContain("待发送附件 <b>0</b>/6");
        expect(html).not.toContain("data-attach-clear");
        expect(html).not.toContain("data-attach-remove");
        expect(html).not.toContain("chat-attach-rejects");
    });

    it("被拒文件名与原因都做转义", () => {
        const html = attachmentTrayHtml([], [{name: "<script>", reason: "<b>x</b>"}], FALLBACK_CHAT_FILE_POLICY);
        expect(html).not.toContain("<script>");
        expect(html).toContain("&lt;script&gt;");
        expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    });
});

describe("聊天附件 · 展示小工具", () => {
    it("体积格式与限额提示", () => {
        expect(formatAttachmentSize(0)).toBe("0 B");
        expect(formatAttachmentSize(512)).toBe("512 B");
        expect(formatAttachmentSize(2048)).toBe("2.0 KB");
        expect(formatAttachmentSize(5 * 1024 * 1024)).toBe("5.0 MB");
        expect(attachmentPolicyHint(FALLBACK_CHAT_FILE_POLICY)).toContain("最多 6 个");
        expect(attachmentPolicyHint(FALLBACK_CHAT_FILE_POLICY)).toContain("合计 ≤160.0 MB");
    });

    it("状态标签", () => {
        expect(attachmentStatusLabel("vision")).toBe("已读图");
        expect(attachmentStatusLabel("vision", true)).toBe("已读图（节选）");
        expect(attachmentStatusLabel("text")).toBe("已读正文");
        expect(attachmentStatusLabel("text", true)).toBe("已读正文（节选）");
        expect(attachmentStatusLabel("stored")).toBe("仅保存");
        expect(attachmentStatusLabel(undefined)).toBe("");
    });

    it("预览 URL 白名单", () => {
        expect(safePreviewUrl("data:image/png;base64,AAAA")).toBe("data:image/png;base64,AAAA");
        expect(safePreviewUrl("data:image/svg+xml;base64,AAAA")).toBe("");
        expect(safePreviewUrl("http://example.com/a.png")).toBe("");
        expect(safePreviewUrl("data:text/html;base64,AAAA")).toBe("");
        expect(safePreviewUrl(undefined)).toBe("");
    });

    it("兜底限额与后端常量一致（防两端漂移）", () => {
        expect(FALLBACK_CHAT_FILE_POLICY).toMatchObject({
            maxFiles: 6,
            maxImageBytes: 8 * 1024 * 1024,
            maxVideoBytes: 100 * 1024 * 1024,
            maxDocBytes: 16 * 1024 * 1024,
            maxTotalBytes: 160 * 1024 * 1024,
            maxVisionImages: 4,
            visionMaxBytes: 5 * 1024 * 1024,
        });
        expect(FALLBACK_CHAT_FILE_POLICY.imageExtensions).toContain("png");
        expect(FALLBACK_CHAT_FILE_POLICY.documentExtensions).toContain("docx");
        expect(FALLBACK_CHAT_FILE_POLICY.videoExtensions).toContain("mp4");
    });
});

describe("聊天附件 · Wails 传输层", () => {
    beforeEach(() => {
        hoisted.byName.mockReset();
        for (const key of Object.keys(hoisted.appService)) delete hoisted.appService[key];
    });

    it("bindings 还没生成时用 main.AppService.<方法> 兜底并按协议传参", async () => {
        hoisted.byName.mockImplementation(async (method: string) => {
            if (method === "main.AppService.ChatFilePolicy") return {maxFiles: 3, maxImageBytes: 2048};
            if (method === "main.AppService.PickChatFiles") {
                return {
                    files: [{ref: "r1", name: "a.txt", kind: "document", ext: "txt", size: 5}],
                    rejected: [{name: "x.exe", reason: "不支持"}],
                };
            }
            if (method === "main.AppService.SendChatWithFiles") {
                return {
                    text: "收到",
                    mode: "llm",
                    messageId: "m1",
                    segments: ["收到"],
                    attachments: [{name: "a.txt", kind: "document", size: 5, status: "text"}],
                    warnings: ["文档「a.txt」：内容较长，本轮只采用了开头部分，原文已保存。"],
                };
            }
            throw new Error("unexpected " + method);
        });
        const policy = await loadChatFilePolicy();
        expect(hoisted.byName).toHaveBeenCalledWith("main.AppService.ChatFilePolicy");
        expect(policy.maxFiles).toBe(3);
        expect(policy.maxImageBytes).toBe(2048);
        // 后端只回了一部分字段也不炸：其余用兜底值补齐。
        expect(policy.maxDocBytes).toBe(FALLBACK_CHAT_FILE_POLICY.maxDocBytes);
        expect(policy.imageExtensions).toEqual(FALLBACK_CHAT_FILE_POLICY.imageExtensions);

        const picked = await pickChatFiles();
        expect(hoisted.byName).toHaveBeenLastCalledWith("main.AppService.PickChatFiles");
        expect(picked.files).toHaveLength(1);
        expect(picked.rejected).toEqual([{name: "x.exe", reason: "不支持"}]);

        const reply = await sendChatWithFiles("看图", ["r1", "r2"]);
        expect(hoisted.byName).toHaveBeenLastCalledWith("main.AppService.SendChatWithFiles", "看图", ["r1", "r2"]);
        expect(reply).toMatchObject({text: "收到", mode: "llm", messageId: "m1"});
        expect(reply.attachments).toHaveLength(1);
        expect(reply.warnings).toHaveLength(1);
    });

    it("bindings 重生成后优先用生成函数，不再走 ByName", async () => {
        const generated = vi.fn(async () => ({text: "来自生成绑定", mode: "llm", attachments: []}));
        hoisted.appService.SendChatWithFiles = generated;
        const reply = await sendChatWithFiles("hi", ["r1"]);
        expect(generated).toHaveBeenCalledWith("hi", ["r1"]);
        expect(hoisted.byName).not.toHaveBeenCalled();
        expect(reply.text).toBe("来自生成绑定");
    });

    it("后端返回残缺/空结果时给出安全默认值", async () => {
        hoisted.byName.mockResolvedValueOnce(null);
        await expect(sendChatWithFiles("hi", [])).resolves.toEqual({
            text: "",
            mode: "llm",
            messageId: undefined,
            segments: undefined,
            attachments: [],
            warnings: [],
        });
        hoisted.byName.mockResolvedValueOnce({});
        await expect(pickChatFiles()).resolves.toEqual({files: [], rejected: []});
    });

    it("限额读不到时退回与后端一致的兜底值", async () => {
        hoisted.byName.mockRejectedValueOnce(new Error("boom"));
        await expect(loadChatFilePolicy()).resolves.toBe(FALLBACK_CHAT_FILE_POLICY);
        hoisted.byName.mockResolvedValueOnce({maxFiles: 0});
        await expect(loadChatFilePolicy()).resolves.toBe(FALLBACK_CHAT_FILE_POLICY);
    });
});

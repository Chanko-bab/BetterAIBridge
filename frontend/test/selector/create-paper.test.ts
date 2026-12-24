import {afterEach, describe, expect, it, vi} from "vitest";
import {
    EMPTY_PERSONA_PARTS,
    parsePersonaSections,
    personaGenerationKey,
    splitPersonaFailure,
    type PersonaKeyInput,
} from "../../src/selector/create/create-paper";

describe("智能体档案 · CompilePersona 四节解析", () => {
    it("四节没拼起来时把失败详情当可用原文，其他失败不提供“仍要使用”", () => {
        const structure = "四节没拼起来：缺「我是谁」或「我的性格」。可以再试一次。\n---\n# 我是谁\n我是小满。";
        const split = splitPersonaFailure(structure);
        expect(split.head).toContain("四节没拼起来");
        expect(split.detail).toBe("# 我是谁\n我是小满。");
        expect(split.canUseAnyway).toBe(true);
        const http = splitPersonaFailure("第 2 段没写成：接口返回 500。\n---\nHTTP body");
        expect(http.canUseAnyway).toBe(false);
        expect(splitPersonaFailure("没有详情").canUseAnyway).toBe(false);
    });

    it("按 CompilePersona 的规范输出填进 人设/资料 四格", () => {
        const md = [
            "# 我是谁",
            "我是小满，一只住在旧书店楼上的猫人店员。耳朵会跟着情绪动，但我尽量不让它动。",
            "",
            "# 我的性格",
            "忙的时候话少，闲下来会问一句今天怎么样。",
            "",
            "# 我和对方的关系",
            "对方是我的搭档阿辰。我习惯先听对方说完，再决定要不要接话。",
            "",
            "# 我的资料",
            "年龄 22，身高 165cm，喜欢旧书和热牛奶。",
            "",
        ].join("\n");
        expect(parsePersonaSections(md)).toEqual({
            who: "我是小满，一只住在旧书店楼上的猫人店员。耳朵会跟着情绪动，但我尽量不让它动。",
            personality: "忙的时候话少，闲下来会问一句今天怎么样。",
            relation: "对方是我的搭档阿辰。我习惯先听对方说完，再决定要不要接话。",
            profile: "年龄 22，身高 165cm，喜欢旧书和热牛奶。",
        });
    });

    it("空节或缺失的节留空，不编造", () => {
        const md = "# 我是谁\n我是小满。\n\n# 我的性格\n话少。\n\n# 我和对方的关系\n\n";
        expect(parsePersonaSections(md)).toEqual({who: "我是小满。", personality: "话少。", relation: "", profile: ""});
        expect(parsePersonaSections("")).toEqual(EMPTY_PERSONA_PARTS);
        // 只有两节必填内容时，资料两格都空，不拿别节内容顶替。
        expect(parsePersonaSections("# 我是谁\n我是小满。\n\n# 我的性格\n话少。").profile).toBe("");
    });

    it("长内容完整保留，不截断、不裁剪", () => {
        const long = "我把今天发生的事一件一件记下来，".repeat(30) + "最后一句。";
        const md = `# 我是谁\n${long}\n\n# 我的性格\n${long}\n\n# 我和对方的关系\n${long}\n\n# 我的资料\n${long}\n`;
        const parts = parsePersonaSections(md);
        for (const value of Object.values(parts)) {
            expect(value).toBe(long);
            expect(value.length).toBe(long.length);
        }
    });

    it("容忍 ## 标题、粗体标题、CRLF 和旧别名", () => {
        const md = "\uFEFF## 我是谁\r\n我是小满。\r\n\r\n**我的性格**（90-120字）\r\n话少。\r\n\r\n# 我和您的关系\r\n搭档。\r\n\r\n# 资料\r\n年龄 22。\r\n";
        expect(parsePersonaSections(md)).toEqual({
            who: "我是小满。",
            personality: "话少。",
            relation: "搭档。",
            profile: "年龄 22。",
        });
    });

    it("没有 # 的纯文本四节也能解析", () => {
        const md = "我是谁：我是小满。\n我的性格：话少。\n我和对方的关系：搭档。\n我的资料：年龄 22。";
        expect(parsePersonaSections(md)).toEqual({
            who: "我是小满。",
            personality: "话少。",
            relation: "搭档。",
            profile: "年龄 22。",
        });
    });

    it("正文里以「我的资料：」开头的句子不切节；标题同行的内容保留", () => {
        const md = "# 我是谁\n我叫小满。\n我的资料：这句话是正文，不是标题。\n\n# 我的性格：话少。\n\n# 我和对方的关系\n搭档。\n";
        const parts = parsePersonaSections(md);
        expect(parts.who).toBe("我叫小满。\n我的资料：这句话是正文，不是标题。");
        expect(parts.personality).toBe("话少。");
        expect(parts.relation).toBe("搭档。");
        expect(parts.profile).toBe("");
    });

    it("节序打乱也按标题归位；节内换行原样保留", () => {
        const md = "# 我的资料\n年龄 22。\n喜欢旧书。\n\n# 我的性格\n话少。\n\n# 我是谁\n我是小满。\n\n# 我和对方的关系\n搭档。\n";
        expect(parsePersonaSections(md)).toEqual({
            who: "我是小满。",
            personality: "话少。",
            relation: "搭档。",
            profile: "年龄 22。\n喜欢旧书。",
        });
    });
});

describe("人格来源指纹", () => {
    const base: PersonaKeyInput = {
        name: "小满", gender: "女", race: "正常人类", identity: "店员", selfName: "我",
        relation: "搭档", userTitle: "阿辰", userNickname: "阿辰",
        personality: "温柔共情", customStyle: "", age: "", height: "", weight: "", likes: "", speechFeature: "",
    };

    it("会影响生成的字段变了才算过期；头像/场景/Key 不进指纹", () => {
        const key = personaGenerationKey(base);
        expect(personaGenerationKey({...base})).toBe(key);
        expect(personaGenerationKey({...base, name: "小满 "})).toBe(key);
        for (const patch of [
            {name: "阿岚"}, {gender: "男"}, {relation: "朋友"}, {userTitle: "主人"},
            {userNickname: "小禾"}, {personality: "清冷理智"}, {age: "22"},
            {likes: "猫"}, {speechFeature: "语速慢，尾音上扬"},
        ]) {
            expect(personaGenerationKey({...base, ...patch})).not.toBe(key);
        }
        // 头像、连接信息、场景、补充资料都不属于 CompilePersona 的输入。
        const unrelated = {...base, apiKey: "sk-other", avatarData: "data:image/png;base64,xx", scene: "家", supplement: "x"};
        expect(personaGenerationKey(unrelated as unknown as PersonaKeyInput)).toBe(key);
    });
});

describe("创建页默认草稿 · 说话特征/默认模型/声音", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    it("新增 speechFeature 默认空；保留 deepseek-flash、默认 voice 与默认关系", async () => {
        vi.stubGlobal("location", {search: ""});
        vi.stubGlobal("document", {getElementById: () => null});
        const {createDefaultDraft} = await import("../../src/selector/create/create");
        const draft = createDefaultDraft();
        expect(draft.speechFeature).toBe("");
        expect(draft.model).toBe("deepseek-flash");
        expect(draft.baseUrl).toBe("https://api.deepseek.com/v1");
        expect(draft.voice).toBe("zh-CN-XiaoxiaoNeural");
        expect(draft.style).toBe("温柔共情");
        expect(draft.relation).toBe("搭档");
        expect(draft.scene).toBe("BAB");
    });
});

// #BAB主页 · #创建
/**
 * 创建页“纸面”流程的纯函数：把 CompilePersona 产出的四节 Markdown 解析成
 * “智能体档案”的四格，以及判断已生成的人格是否落后于表单。
 * 不碰 DOM / Wails，便于直接单测。
 */

export type PersonaParts = {
    /** 我是谁 */
    who: string;
    /** 我的性格 */
    personality: string;
    /** 我和对方的关系 */
    relation: string;
    /** 我的资料 */
    profile: string;
};

export const EMPTY_PERSONA_PARTS: PersonaParts = {who: "", personality: "", relation: "", profile: ""};

type SectionKey = keyof PersonaParts;

// 长标签放前面，避免短标签先吃掉前缀（如「我的资料」与「资料」）。
const ALL_LABELS = [
    "我和对方的关系", "我和您的关系", "我和你的关系",
    "我和TA的关系", "我和ta的关系", "我和Ta的关系",
    "我是谁", "我的性格", "我的资料", "资料",
];

const LABEL_TO_KEY: Record<string, SectionKey> = {
    "我是谁": "who",
    "我的性格": "personality",
    "我和对方的关系": "relation",
    "我和您的关系": "relation",
    "我和你的关系": "relation",
    "我和TA的关系": "relation",
    "我和ta的关系": "relation",
    "我和Ta的关系": "relation",
    "我的资料": "profile",
    "资料": "profile",
};

const LABEL_PATTERN = ALL_LABELS.join("|");
// 整行是 Markdown 标题：# / ## / ### #我是谁 都收。
const MD_HEADING = /^\s{0,3}#{1,6}\s*(.*?)\s*$/;
// 整行以粗体标签开头：**我是谁**、**我的性格**：……。正文里的 **强调** 不在行首时不受影响。
const BOLD_HEADING = /^\s*(?:\*\*|__)\s*(.+?)\s*(?:\*\*|__)\s*(.*)$/;
// 只有通篇没有 Markdown 标题时，才接受「我是谁：…… / 我的性格：……」这种纯文本写法；
// 正文里偶尔出现「我的资料：……」不会被误切成新的一节。
const PLAIN_HEADING = new RegExp(
    String.raw`^\s*(${LABEL_PATTERN})\s*(?:[（(][^）)]{1,16}[）)])?\s*[：:]\s*(.*)$`,
);

const QUOTA_PREFIX = /^[（(][^）)]{1,16}[）)]\s*/;

/** 从一行文字开头认出节标签；返回标签对应的格子和紧跟其后的正文。 */
function sectionAtStart(text: string): {key: SectionKey; rest: string} | null {
    let s = text.trim();
    s = s.replace(/^[*_#\s]+/, "");
    for (const label of ALL_LABELS) {
        if (!s.startsWith(label)) continue;
        let rest = s.slice(label.length);
        rest = rest.replace(/^[*_]+\s*/, "");
        rest = rest.replace(QUOTA_PREFIX, "");
        rest = rest.replace(/^[*_]+\s*/, "");
        rest = rest.replace(/^[：:]\s*/, "");
        rest = rest.trim();
        return {key: LABEL_TO_KEY[label], rest};
    }
    return null;
}

function cleanSection(lines: string[]): string {
    // 只去掉整节首尾的空行/空白；节内换行和全部正文都原样保留，不截断、不补字。
    return lines.join("\n").replace(/^\s*\n+/, "").replace(/\n+\s*$/, "").trim();
}

/**
 * 解析当前 CompilePersona 的四节输出：
 *   # 我是谁 / # 我的性格 / # 我和对方的关系 / # 我的资料
 * 四节均可缺；缺的或空的格返回空串，不编造、不裁剪。也容忍 ## 标题、粗体
 * 标题、没写 # 的纯文本标题、旧别名（我和您的关系 / 资料）以及 CRLF。
 */
export function parsePersonaSections(markdown: string): PersonaParts {
    const text = String(markdown || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const lines = text.split("\n");
    const buckets: Record<SectionKey, string[]> = {who: [], personality: [], relation: [], profile: []};

    // 全文扫一遍：是否真的存在节标题。有标题时只认标题行，避免正文里恰好以
    // 「我的资料：……」开头的句子被当成新节。
    let hasHeadings = false;
    for (const line of lines) {
        const md = line.match(MD_HEADING);
        if (md && md[1] && sectionAtStart(md[1])) { hasHeadings = true; break; }
        const bold = line.match(BOLD_HEADING);
        if (bold && sectionAtStart(bold[1])) { hasHeadings = true; break; }
    }

    let current: SectionKey | null = null;
    for (const line of lines) {
        const md = line.match(MD_HEADING);
        if (md && md[1]) {
            const hit = sectionAtStart(md[1]);
            if (hit) {
                current = hit.key;
                if (hit.rest) buckets[current].push(hit.rest);
                continue;
            }
        }
        const bold = line.match(BOLD_HEADING);
        if (bold) {
            const hit = sectionAtStart(bold[1]);
            if (hit) {
                current = hit.key;
                const rest = (hit.rest + " " + bold[2]).trim()
                    .replace(QUOTA_PREFIX, "").replace(/^[：:]\s*/, "").trim();
                if (rest) buckets[current].push(rest);
                continue;
            }
        }
        if (!hasHeadings) {
            const plain = line.match(PLAIN_HEADING);
            if (plain) {
                current = LABEL_TO_KEY[plain[1]];
                const rest = (plain[2] || "").trim();
                if (rest) buckets[current].push(rest);
                continue;
            }
        }
        // 还没遇到第一节之前的内容（前言/空行）丢弃；进入某节后的每个字符都保留。
        if (current) buckets[current].push(line);
    }

    return {
        who: cleanSection(buckets.who),
        personality: cleanSection(buckets.personality),
        relation: cleanSection(buckets.relation),
        profile: cleanSection(buckets.profile),
    };
}

/** 影响 CompilePersona 的字段（与 personaMaterials / personaFeature 一致）。 */
export type PersonaKeyInput = {
    name: string;
    gender: string;
    race: string;
    identity: string;
    selfName: string;
    relation: string;
    userTitle: string;
    userNickname: string;
    personality: string;
    customStyle: string;
    age: string;
    height: string;
    weight: string;
    likes: string;
    speechFeature: string;
};

/**
 * 人格的“来源指纹”：只有会影响生成的字段变化时才变。头像、连接配置、场景
 * 不进指纹，所以只改头像或场景不会让人格变成“过期”。
 */
export function personaGenerationKey(d: PersonaKeyInput): string {
    return JSON.stringify([
        d.name, d.gender, d.race, d.identity, d.selfName,
        d.relation, d.userTitle, d.userNickname,
        d.personality, d.customStyle,
        d.age, d.height, d.weight, d.likes, d.speechFeature,
    ].map((v) => String(v ?? "").trim()));
}

/** 人格生成失败提示拆成一句人话与详情；只有“四节没拼起来”的详情是可复用的原文。 */
export function splitPersonaFailure(error: string): {head: string; detail: string; canUseAnyway: boolean} {
    const cut = String(error || "").indexOf("\n---\n");
    const head = cut >= 0 ? error.slice(0, cut) : error;
    const detail = cut >= 0 ? error.slice(cut + 5).trim() : "";
    return {
        head,
        detail,
        canUseAnyway: !!detail && head.startsWith("四节没拼起来"),
    };
}

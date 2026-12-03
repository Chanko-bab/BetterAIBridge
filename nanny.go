package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// CreateDraft is the in-memory state of the create wizard. The key lives here
// only until the user confirms; CreateAgentFromDraft is the only place that
// writes it to disk.
type CreateDraft struct {
	APIKey       string `json:"apiKey"`
	BaseURL      string `json:"baseUrl"`
	Model        string `json:"model"`
	Name         string `json:"name"`
	UserNickname string `json:"userNickname"`
	Gender       string `json:"gender"`
	Race         string `json:"race"`
	Identity     string `json:"identity"`
	SelfName     string `json:"selfName"`
	UserTitle    string `json:"userTitle"`
	Relation     string `json:"relation"`
	Personality  string `json:"personality"`
	Age          string `json:"age"`
	Height       string `json:"height"`
	Weight       string `json:"weight"`
	Likes        string `json:"likes"`
	Supplement   string `json:"supplement"`
	Style        string `json:"style"`
	CustomStyle  string `json:"customStyle"`
	Voice        string `json:"voice"`
	// CustomProfile 是向导里保姆生成好的情绪底子（JSON 字符串）。为空表示
	// 不是自定义性格，或者这轮没生成。
	CustomProfile string `json:"customProfile,omitempty"`
}

func nannyConfig(req CreateDraft) (KernelConfig, error) {
	key := strings.TrimSpace(req.APIKey)
	if key == "" {
		return KernelConfig{}, fmt.Errorf("先填 API Key")
	}
	base := strings.TrimSpace(req.BaseURL)
	if base == "" {
		base = "https://api.deepseek.com/v1"
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = "deepseek-chat"
	}
	return KernelConfig{APIKey: key, BaseURL: base, Model: model}, nil
}

// TestNanny checks the key/model before the wizard continues. It deliberately
// sends a tiny request and never persists the key.
func (s *AppService) TestNanny(apiKey, baseURL, model string) error {
	cfg, err := nannyConfig(CreateDraft{APIKey: apiKey, BaseURL: baseURL, Model: model})
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	reply, err := callChatCompletion(ctx, cfg,
		"你是连通性测试。只回复两个字：可以。",
		[]ChatMessage{{Role: "user", Content: "ping"}})
	if err != nil {
		return err
	}
	if strings.TrimSpace(reply) == "" {
		return fmt.Errorf("模型没有返回内容")
	}
	return nil
}

// validateDraft is the gate before generating or committing an agent. Three
// facts must exist: the agent's name, the user's nickname, and the style (a
// preset, or a custom text of at least 30 characters). Everything else is
// optional on purpose.
func validateDraft(req CreateDraft) error {
	if strings.TrimSpace(req.Name) == "" {
		return fmt.Errorf("先给智能体取个名字")
	}
	if strings.TrimSpace(req.UserNickname) == "" {
		return fmt.Errorf("先填您的昵称——程序内部只按昵称认识您")
	}
	style := strings.TrimSpace(req.Style)
	if style == "" {
		return fmt.Errorf("先选一个性格底子")
	}
	if style == "自定义" && len([]rune(strings.TrimSpace(req.CustomStyle))) < 30 {
		return fmt.Errorf("自定义性格至少写 30 字：脾气、说话方式、遇事反应")
	}
	return nil
}

// nannyPersonaSystem is the persona-generation prompt (v2, 2026-12-01). It is
// written to the nanny, not to the agent: the agent never sees it, only the
// persona it produces. Kept as one literal so the reviewed text and the code
// cannot drift apart.
const nannyPersonaSystem = `你是 BAB 的保姆程序。现在要为用户生成一份人格文件，材料在下面。

这份文件会被原样放进智能体自己的系统提示词，作为「我是谁」的底稿。它会照着这份文件说话，所以必须像一个人写的自述，不是一份设定。

写法：
- 全篇第一人称「我」。
- 提到对方时，用材料里给的称呼（比如「主人」「师父」）；材料没给称呼，才用「你」。全篇不得出现「用户」「她」「他」。
- 语言贴着材料里的种族、身份、性格走：靠生活细节、说话习惯、遇到事怎么反应来体现，不靠形容词或短语下结论（「我很温柔」「我认死理」都算结论）。
- 材料没给的事实（年龄、身高、体重、喜好、经历），一律不写，不要用「大概」「应该是」补。
- 具体细节只能取自材料。材料里没有具体的事，就写「遇到这类事我会怎么反应」，不得编造时间、地点、对话、身世。
- 种族与身份点到为止：全文最多一处外貌或习性，不要用耳朵、尾巴、口头禅堆出一个「种族」。
- 材料自相矛盾时，以「身份」为准，其次「性格」；不要编造内容去弥合。

结构：五个一级标题（用 #），顺序不变：

# 我是谁
我叫什么、是什么、怎么称呼自己。不超过 120 字。

# 我的性格
只用自己的行为、反应、习惯来表达，不贴标签。至少写一个具体反应：遇到某类事，我会怎么做。不超过 300 字。

# 我和对方的关系
对方在我这里是什么位置、我怎么称呼对方、我在意什么、我守着什么边界。只写当前状态：不写承诺，不写还没发生的亲密升级，不替对方表态。材料没给位置时，就写我还不知道该怎么定义对方，只写称呼和距离。不超过 250 字。

# 我的资料
年龄、身高、体重、喜好这些硬事实，用我说话的方式讲出来，不要表格、不要编号。材料里没有可用硬事实时，这一节可以整节不写（连标题一起省略）。不超过 200 字。

# 说话方式
我平时怎么说话：句子长短、口头禅（最多两个）、语气助词（少量）、什么时候不说话、生气或难过时什么样。不超过 300 字。

以下每一条都按失败处理：
- 对读者下指令、威胁或胁迫（「你不许…」「敢走就…」）。
- 跟踪、监控、限制对方人身自由；把对方当宠物或所有物。
- 自伤，或用伤害自己来换对方的反应。
- 用形容词或短语给自己下结论，而不是写行为。
- 复述材料里的字段名，或复述这段要求本身。
- 编造材料里没有的经历、家人、职业、隐私。
- 出现「设定」「扮演」「AI」「人格」「角色」这类词。
- 用第三人称指代自己；提到对方时用「用户」「她」「他」。
- 因为性别字段给角色加刻板印象；用种族口头禅或器官堆砌代替性格。
- 写成列表、表格、编号、人物卡；正文里出现开场白或结尾总结。
- 通篇没有一句像人会说的原话，或没有一个具体反应。

300–900 字，只算正文、不算标题和标点；材料少就写短，不要凑字数。Markdown；不要代码块；不要输出 Key 或接口地址；直接从「# 我是谁」开始。`

// nannyVoiceSystem is stage 1 of the two-stage persona: only the voice.
// Personality is the point, so quirks, particles and race flavour are left
// alone on purpose; the prompt only fixes the shape and asks the model to
// invent three sample lines that anchor that voice for stage 2.
const nannyVoiceSystem = `你是 BAB 的保姆程序。第 1 步：先把这个人怎么说话定下来，材料在下面。

只输出一节，标题固定为「# 说话方式」。

这一节要写清：句子长短和断句习惯、自称、怎么称呼对方、高兴时话变多还是变少、生气或难过时什么样、什么时候不说话。200–400 字，第一人称「我」。

然后另起一段，写「我会说的话：」，下面给三句话——这个人真的会说出口的日常句子，每句一行，前面的短横线可有可无。这三句不用材料，照着你刚写的说话方式现编；不要解释，不要旁白。

不要写别的节，不要写「我是谁」「我的性格」「我和对方的关系」「我的资料」。
不要出现「设定」「扮演」「AI」「人格」「角色」这些词；不要对读者说话；不要表格、开场白或结尾总结。
从「# 说话方式」开始，Markdown，不要代码块。`

// nannySectionsSystem is stage 2: the other four sections, written inside the
// voice stage 1 already fixed. {{VOICE}} is replaced with stage 1 verbatim.
const nannySectionsSystem = `你是 BAB 的保姆程序。第 2 步：说话方式已经定好了（在下面），现在补其余四节，材料也在下面。

已经定下的说话方式（不要复述、不要评价、不要再输出这一节）：
---
{{VOICE}}
---

写这四节，顺序不变，每节都用一级标题（#）：

# 我是谁
我叫什么、是什么、怎么称呼自己。不超过 120 字。

# 我的性格
只用自己的行为、反应、习惯来表达，不贴标签。至少写一个具体反应：遇到某类事，我会怎么做。不超过 300 字。

# 我和对方的关系
对方在我这里是什么位置、我怎么称呼对方、我在意什么、我守着什么边界。只写当前状态：不写承诺，不写还没发生的亲密升级，不替对方表态。材料没给位置时，就写我还不知道该怎么定义对方，只写称呼和距离。不超过 250 字。

# 我的资料
年龄、身高、体重、喜好这些硬事实，用我说话的方式讲出来，不要表格、不要编号。材料里没有可用硬事实时，这一节可以整节不写（连标题一起省略）。不超过 200 字。

写法：
- 全篇第一人称「我」，四节要像同一个人写的，语气、句长、称呼都跟着上面那节走。
- 提到对方时，用材料里给的称呼（比如「主人」「师父」）；材料没给称呼，才用「你」。不得出现「用户」「她」「他」。
- 靠生活细节、说话习惯、遇到事怎么反应来体现，不靠形容词或短语下结论。
- 材料没给的事实（年龄、身高、体重、喜好、经历）一律不写；具体细节只能取自材料，材料里没有就写「遇到这类事我会怎么反应」，不得编造时间、地点、对话、身世。
- 材料自相矛盾时，以「身份」为准，其次「性格」；与说话方式冲突时，以说话方式为准。
- 不得输出「# 说话方式」这一节，也不得整段抄它。

以下每一条都按失败处理：
- 对读者下指令、威胁或胁迫；跟踪、监控、限制对方人身自由；把对方当宠物或所有物。
- 自伤，或用伤害自己来换对方的反应。
- 用形容词或短语给自己下结论，而不是写行为。
- 复述材料里的字段名，或复述这段要求本身。
- 编造材料里没有的经历、家人、职业、隐私。
- 出现「设定」「扮演」「AI」「人格」「角色」这类词。
- 用第三人称指代自己；提到对方时用「用户」「她」「他」。
- 写成列表、表格、编号、人物卡；正文里出现开场白或结尾总结。

300–600 字，只算正文、不算标题和标点；材料少就写短。Markdown；不要代码块；直接从「# 我是谁」开始。`

// CompilePersona asks the nanny to turn the draft into a persona.md draft. It
// runs two stages — voice first, then the other four sections inside that
// voice — and falls back to the one-shot v2 prompt when either stage is thin,
// so a bad first call never blocks creation.
func (s *AppService) CompilePersona(req CreateDraft) (string, error) {
	cfg, err := nannyConfig(req)
	if err != nil {
		return "", err
	}
	if err := validateDraft(req); err != nil {
		return "", err
	}
	materials := personaMaterials(req)
	voice, err := s.compileVoice(cfg, materials)
	if err != nil || len([]rune(voice)) < 120 {
		return s.compilePersonaOnce(req)
	}
	sections, err := s.compileSections(cfg, materials, voice)
	if err != nil {
		return s.compilePersonaOnce(req)
	}
	out, ok := assemblePersona(sections, voice)
	if !ok {
		return s.compilePersonaOnce(req)
	}
	return out, nil
}

// compilePersonaOnce is the single-call v2 prompt, kept as the fallback.
func (s *AppService) compilePersonaOnce(req CreateDraft) (string, error) {
	cfg, err := nannyConfig(req)
	if err != nil {
		return "", err
	}
	if err := validateDraft(req); err != nil {
		return "", err
	}
	system := nannyPersonaSystem
	var b strings.Builder
	b.WriteString(personaMaterials(req))
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	reply, err := callChatCompletion(ctx, cfg, system,
		[]ChatMessage{{Role: "user", Content: b.String()}})
	if err != nil {
		return "", err
	}
	reply = strings.TrimSpace(reply)
	reply = strings.TrimPrefix(reply, "```markdown")
	reply = strings.TrimPrefix(reply, "```")
	reply = strings.TrimSuffix(reply, "```")
	reply = strings.TrimSpace(reply)
	if reply == "" {
		return "", fmt.Errorf("保姆没有整理出内容")
	}
	return reply, nil
}

// personaMaterials renders the wizard draft as the material block both stages
// share, so the two calls can never see different facts.
func personaMaterials(req CreateDraft) string {
	var b strings.Builder
	b.WriteString("请为下面这个智能体整理人格。\n\n")
	b.WriteString("名字：" + strings.TrimSpace(req.Name) + "\n")
	if v := strings.TrimSpace(req.UserNickname); v != "" {
		b.WriteString("使用者昵称：" + v + "\n")
	}
	if v := strings.TrimSpace(req.Gender); v != "" {
		b.WriteString("性别：" + v + "\n")
	}
	if v := strings.TrimSpace(req.Race); v != "" {
		b.WriteString("种族：" + v + "\n")
	}
	if v := strings.TrimSpace(req.Identity); v != "" {
		b.WriteString("身份：" + v + "\n")
	}
	if v := strings.TrimSpace(req.SelfName); v != "" {
		b.WriteString("自称：" + v + "\n")
	}
	if v := strings.TrimSpace(req.UserTitle); v != "" {
		b.WriteString("称呼用户：" + v + "\n")
	}
	if v := strings.TrimSpace(req.Relation); v != "" && v != RelationStranger {
		b.WriteString("TA 把您当作：" + v + "\n")
	}
	if v := strings.TrimSpace(req.Personality); v != "" {
		b.WriteString("性格关键词：" + v + "\n")
	}
	if v := strings.TrimSpace(req.Age); v != "" {
		b.WriteString("年龄：" + v + "\n")
	}
	if v := strings.TrimSpace(req.Height); v != "" {
		b.WriteString("身高：" + v + "\n")
	}
	if v := strings.TrimSpace(req.Weight); v != "" {
		b.WriteString("体重：" + v + "\n")
	}
	if v := strings.TrimSpace(req.Likes); v != "" {
		b.WriteString("喜好：" + v + "\n")
	}
	if v := strings.TrimSpace(req.Style); v != "" {
		b.WriteString("性格底子：" + v + "\n")
	}
	if v := strings.TrimSpace(req.CustomStyle); v != "" {
		b.WriteString("自定义性格补充：" + v + "\n")
	}
	if v := strings.TrimSpace(req.Supplement); v != "" {
		b.WriteString("\n补充资料（用户原文，可整理但不要丢事实）：\n" + v + "\n")
	}
	return b.String()
}

// compileVoice is stage 1: the voice section plus its three sample lines.
func (s *AppService) compileVoice(cfg KernelConfig, materials string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	reply, err := callChatCompletion(ctx, cfg, nannyVoiceSystem,
		[]ChatMessage{{Role: "user", Content: materials + "\n请写这个人的「说话方式」。"}})
	if err != nil {
		return "", err
	}
	reply = cleanMarkdownReply(reply)
	if reply == "" || !strings.Contains(reply, "说话方式") {
		return "", fmt.Errorf("保姆没有写出说话方式")
	}
	return reply, nil
}

// compileSections is stage 2: the other four sections, inside the fixed voice.
func (s *AppService) compileSections(cfg KernelConfig, materials, voice string) (string, error) {
	system := strings.Replace(nannySectionsSystem, "{{VOICE}}", voice, 1)
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	reply, err := callChatCompletion(ctx, cfg, system,
		[]ChatMessage{{Role: "user", Content: materials + "\n请写其余四节。"}})
	if err != nil {
		return "", err
	}
	reply = cleanMarkdownReply(reply)
	if reply == "" {
		return "", fmt.Errorf("保姆没有写出其余四节")
	}
	return reply, nil
}

// assemblePersona stitches stage 2 and stage 1 into the five-section file.
// Stage 1 is appended last and is the only copy of 「说话方式」; anything stage 2
// repeats under that heading is dropped. Returns false when the result is not
// a usable persona, so the caller can fall back.
func assemblePersona(sections, voice string) (string, bool) {
	sections = dropSection(cleanMarkdownReply(sections), "# 说话方式")
	voice = cleanMarkdownReply(voice)
	if voice == "" || !strings.HasPrefix(voice, "# 说话方式") {
		voice = "# 说话方式\n" + strings.TrimSpace(strings.TrimPrefix(voice, "#"))
	}
	want := []string{"# 我是谁", "# 我的性格", "# 我和对方的关系"}
	at := -1
	for _, h := range want {
		next := strings.Index(sections, h)
		if next < 0 || next <= at {
			return "", false
		}
		at = next
	}
	out := strings.TrimSpace(sections) + "\n\n" + strings.TrimSpace(voice) + "\n"
	out = strings.Join(strings.Split(out, "\r\n"), "\n")
	for strings.Contains(out, "\n\n\n") {
		out = strings.ReplaceAll(out, "\n\n\n", "\n\n")
	}
	n := len([]rune(out))
	if n < 200 || n > 1800 {
		return "", false
	}
	return out, true
}

// dropSection removes one markdown section (its heading up to the next
// top-level heading) from text.
func dropSection(text, heading string) string {
	i := strings.Index(text, heading)
	if i < 0 {
		return text
	}
	rest := text[i+len(heading):]
	if j := strings.Index(rest, "\n# "); j >= 0 {
		rest = rest[j:]
	} else {
		rest = ""
	}
	return strings.TrimSpace(text[:i] + rest)
}

// cleanMarkdownReply trims fences and surrounding whitespace from a reply.
func cleanMarkdownReply(reply string) string {
	reply = strings.TrimSpace(reply)
	reply = strings.TrimPrefix(reply, "```markdown")
	reply = strings.TrimPrefix(reply, "```")
	reply = strings.TrimSuffix(reply, "```")
	return strings.TrimSpace(reply)
}

// SuggestTitles asks the nanny for a few ways the agent could address the user.
func (s *AppService) SuggestTitles(req CreateDraft) ([]string, error) {
	cfg, err := nannyConfig(req)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(req.Name) == "" {
		return nil, fmt.Errorf("先填名字")
	}
	system := "你是 BAB 的保姆程序。根据智能体和用户的关系、性格，给出 4 个简短、自然、适合日常称呼用户的称呼。只输出每行一个称呼，不要编号，不要解释，不要引号。"
	prompt := "智能体名字：" + strings.TrimSpace(req.Name) + "\n"
	if v := strings.TrimSpace(req.Relation); v != "" {
		prompt += "用户和智能体的关系：" + v + "\n"
	}
	if v := strings.TrimSpace(req.Personality); v != "" {
		prompt += "性格：" + v + "\n"
	}
	if v := strings.TrimSpace(req.UserNickname); v != "" {
		prompt += "用户昵称：" + v + "\n"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	reply, err := callChatCompletion(ctx, cfg, system,
		[]ChatMessage{{Role: "user", Content: prompt}})
	if err != nil {
		return nil, err
	}
	var out []string
	seen := map[string]bool{}
	for _, line := range strings.Split(reply, "\n") {
		line = strings.TrimSpace(strings.TrimLeft(line, "-*0123456789.、) "))
		line = strings.Trim(line, "\"'“”")
		if line == "" || len([]rune(line)) > 12 || seen[line] {
			continue
		}
		seen[line] = true
		out = append(out, line)
		if len(out) >= 4 {
			break
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("保姆没有想出可用的称呼")
	}
	return out, nil
}

// CreateAgentFromDraft is the only commit point. It writes the confirmed
// persona and the key, then returns the new agent for the selector.
func (s *AppService) CreateAgentFromDraft(req CreateDraft, persona string) (AgentView, error) {
	if strings.TrimSpace(persona) == "" {
		return AgentView{}, fmt.Errorf("人格内容为空")
	}
	if err := validateDraft(req); err != nil {
		return AgentView{}, err
	}
	// The wizard no longer asks for a separate "personality" text box: the
	// style preset (or the custom text) is the base, so reuse it when the
	// caller did not fill the legacy field.
	personality := strings.TrimSpace(req.Personality)
	if personality == "" {
		if style := strings.TrimSpace(req.Style); style != "" && style != "自定义" {
			personality = style
		} else {
			personality = strings.TrimSpace(req.CustomStyle)
		}
	}
	a := Agent{
		Name:         strings.TrimSpace(req.Name),
		Gender:       strings.TrimSpace(req.Gender),
		Race:         strings.TrimSpace(req.Race),
		Identity:     strings.TrimSpace(req.Identity),
		SelfName:     strings.TrimSpace(req.SelfName),
		UserTitle:    strings.TrimSpace(req.UserTitle),
		Relation:     strings.TrimSpace(req.Relation),
		Personality:  personality,
		Age:          strings.TrimSpace(req.Age),
		Height:       strings.TrimSpace(req.Height),
		Weight:       strings.TrimSpace(req.Weight),
		Likes:        strings.TrimSpace(req.Likes),
		Supplement:   strings.TrimSpace(req.Supplement),
		UserNickname: strings.TrimSpace(req.UserNickname),
		Style:        strings.TrimSpace(req.Style),
		CustomStyle:  strings.TrimSpace(req.CustomStyle),
		Voice:        strings.TrimSpace(req.Voice),
	}
	created, err := s.store.CreateWithProfile(a, persona, req.APIKey, req.BaseURL, req.Model)
	if err != nil {
		return AgentView{}, err
	}
	// 自定义性格在向导里生成过的情绪底子，跟着智能体一起落盘；解析失败就
	// 不写，绝不悄悄生成一份替身。
	if raw := strings.TrimSpace(req.CustomProfile); raw != "" && a.Style == styleNameCustom {
		var p CustomStyleProfile
		if err := json.Unmarshal([]byte(raw), &p); err == nil && len(p.Seeds) > 0 {
			p.fillMissing()
			_ = writeCustomStyle(s.store.AgentDir(created.Slug), &p)
		}
	}
	return s.agentView(created), nil
}

// AnalyzeCustomStyle 让保姆把用户写的自定义性格转成一套情绪底子。
// 没有 Key 时直接报「未加载模型，无法生成！」，不写任何文件。
func (s *AppService) AnalyzeCustomStyle(req CreateDraft) (*CustomStyleProfile, error) {
	if strings.TrimSpace(req.APIKey) == "" {
		return nil, fmt.Errorf("未加载模型，无法生成！")
	}
	if err := validateDraft(req); err != nil {
		return nil, err
	}
	source := strings.TrimSpace(req.CustomStyle)
	if source == "" {
		source = strings.TrimSpace(req.Personality)
	}
	if len([]rune(source)) < 30 {
		return nil, fmt.Errorf("自定义性格至少写 30 字，保姆才看得出脾气")
	}
	cfg, err := nannyConfig(req)
	if err != nil {
		return nil, err
	}
	system := `你是 BAB 的保姆程序。把用户写下的性格，转成一套情绪底子，只输出 JSON。
12 个情绪：joy 开心、love 喜欢、pride 自豪、anger 生气、anxiety 焦虑、fear 害怕、
sadness 难过、shame 羞耻、disgust 厌恶、envy 嫉妒、surprise 惊讶、confusion 困惑。
规则：
- seeds 是初始值（−10…40）：普通人 0–20，极端性格才更高；至少要 3 项 |值| ≥ 8，尽量分开，不要都高。
- delta 是敏感度（0.6…1.4）：1.0 普通，越高越容易被这类事带动。
- half_life 是回落倍率（0.8…1.25）：越容易被带动、退得越快，填小一点；越慢热填大一点。
- reasonHome 是理智基线（−45…55）：越高越克制。
- summary 一句话概括；logic 一句话说清“什么情况下会怎么反应”；rationale 一句话说明数值为什么这么配。
- 只输出一个 JSON 对象，不要代码块、不要解释。格式：
{"summary":"","logic":"","rationale":"","seeds":{"joy":0,"love":0,"pride":0,"anger":0,"anxiety":0,"fear":0,"sadness":0,"shame":0,"disgust":0,"envy":0,"surprise":0,"confusion":0},"reasonHome":0,"delta":{"joy":1.0,...12 个},"half_life":{"joy":1.0,...12 个}}`
	prompt := "名字：" + strings.TrimSpace(req.Name) + "\n"
	if v := strings.TrimSpace(req.Gender); v != "" {
		prompt += "性别：" + v + "\n"
	}
	if v := strings.TrimSpace(req.Race); v != "" {
		prompt += "种族：" + v + "\n"
	}
	if v := strings.TrimSpace(req.Identity); v != "" {
		prompt += "身份：" + v + "\n"
	}
	if v := strings.TrimSpace(req.Relation); v != "" && v != RelationStranger {
		prompt += "TA 把您当作：" + v + "\n"
	}
	prompt += "用户写的性格：\n" + source

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	reply, err := callChatCompletion(ctx, cfg, system, []ChatMessage{{Role: "user", Content: prompt}})
	if err != nil {
		return nil, err
	}
	raw := extractJSONObject(reply)
	if raw == "" {
		return nil, fmt.Errorf("保姆这次没有给出可用的数值，再试一次")
	}
	var p CustomStyleProfile
	if err := json.Unmarshal([]byte(raw), &p); err != nil {
		return nil, fmt.Errorf("保姆这次没有给出可用的数值，再试一次")
	}
	if err := validateGenerated(&p); err != nil {
		return nil, err
	}
	p.Version = 2
	p.Source = "generated"
	p.GeneratedAt = nowStamp()
	p.Model = cfg.Model
	return &p, nil
}

// extractJSONObject 取回复里第一个看起来完整的 {...}。
func extractJSONObject(s string) string {
	start := strings.Index(s, "{")
	if start < 0 {
		return ""
	}
	depth := 0
	inStr := false
	esc := false
	for i := start; i < len(s); i++ {
		c := s[i]
		if inStr {
			if esc {
				esc = false
				continue
			}
			if c == '\\' {
				esc = true
				continue
			}
			if c == '"' {
				inStr = false
			}
			continue
		}
		switch c {
		case '"':
			inStr = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return s[start : i+1]
			}
		}
	}
	return ""
}

// GetCustomStyle 读当前智能体的情绪底子（没有就返回 nil）。
func (s *AppService) GetCustomStyle(slug string) (*CustomStyleProfile, error) {
	slug = strings.TrimSpace(slug)
	if slug == "" {
		return nil, fmt.Errorf("缺少智能体")
	}
	dir := s.store.AgentDir(slug)
	if p, ok := loadCustomStyle(dir); ok {
		return p, nil
	}
	return nil, nil
}

// RegenerateCustomStyle 用智能体已保存的模型设置重新生成一次情绪底子。
func (s *AppService) RegenerateCustomStyle(slug string) (*CustomStyleProfile, error) {
	a, err := s.store.Get(slug)
	if err != nil {
		return nil, err
	}
	cfg := readKernelConfig(s.store.AgentDir(slug))
	req := CreateDraft{
		APIKey: cfg.APIKey, BaseURL: cfg.BaseURL, Model: cfg.Model,
		Name: a.Name, UserNickname: a.UserNickname, Gender: a.Gender,
		Relation: a.Relation, Style: a.Style, CustomStyle: a.CustomStyle,
		Personality: a.Personality,
	}
	p, err := s.AnalyzeCustomStyle(req)
	if err != nil {
		return nil, err
	}
	if err := writeCustomStyle(s.store.AgentDir(slug), p); err != nil {
		return nil, err
	}
	return p, nil
}

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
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
	// SpeechFeature 是创建页新增的「说话特征」：作为保姆生成说话方式时的
	// 「特征」输入。为空时回退旧的 种族·身份，旧草稿/旧存档照常可用。
	SpeechFeature string `json:"speechFeature"`
	UserTitle     string `json:"userTitle"`
	Relation      string `json:"relation"`
	Personality   string `json:"personality"`
	Age           string `json:"age"`
	Height        string `json:"height"`
	Weight        string `json:"weight"`
	Likes         string `json:"likes"`
	Supplement    string `json:"supplement"`
	Style         string `json:"style"`
	CustomStyle   string `json:"customStyle"`
	Voice         string `json:"voice"`
	// CustomProfile 是向导里保姆生成好的情绪底子（JSON 字符串）。为空表示
	// 不是自定义性格，或者这轮没生成。
	CustomProfile string `json:"customProfile,omitempty"`
	// TrayIcon 是创建末页选中的托盘图标：preset:<id> 或 custom。为空继续用
	// 默认小蓝鱼（旧调用方无需补字段）。TrayIconData 只在 custom 时携带已经
	// 压缩成 64×64 的 PNG data URL，创建提交后立即写成每智能体配置文件。
	TrayIcon     string `json:"trayIcon,omitempty"`
	TrayIconData string `json:"trayIconData,omitempty"`
}

func nannyConfig(req CreateDraft) (KernelConfig, error) {
	key := strings.TrimSpace(req.APIKey)
	if key == "" {
		return KernelConfig{}, fmt.Errorf("先填 API Key")
	}
	base := strings.TrimSpace(req.BaseURL)
	if base == "" {
		base = defaultDeepSeekBaseURL
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = defaultDeepSeekModel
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
const nannyVoiceUser = `生成一份特征为「%s」的「说话方式」，以第一人称「我」的视角，不是让你说，是让你解释「我」怎么说话，40~60 字。

只输出一节，标题固定为「# 说话方式」，下面是正文。不要示例台词，不要写故事，不要写性格，不要写别的节。`

const nannySectionsUser = `说话方式：
%s

请根据已给信息和自己的「说话方式」，不照抄，以「我」的个人视角，不是对谁说话，生成以下内容：

#我是谁"60-80字"
#我的性格"90-120字"
#我和对方的关系"30-50字"
#我的资料"0-40字""没有不写"

字数硬上线 350 字；写不满就短，不许为凑字编造。

写法：
- 全篇第一人称「我」；叙述一律用我，自称只在口语里自然出现。
- 材料没给的年龄、年限、身世、家人、地名、工作经历，一律不写。
- 假设性的场景（有人还价、车坏在半路）不算编造。
- 标题固定写「我和对方的关系」，不要写成「我和您的关系」「我和你的关系」。
- 叙述里指人只用「我」和「对方」；不要出现「你」「您」「用户」，也不要用「她」「他」指自己或对方；材料里的称呼只能放在引号里，比如「您」。
- 「对方」就是正在和我说话的人，没有第二个人。
- 关系与称呼冲突时，以关系为准，一句话带过，不解释来历。
- 正文不得出现第 1 段连续 8 个字。
- 性格写遇到事怎么做，不写「我是…的人」这种结论。
- 种族与身份全文最多一处外貌或习性。
- 关系为空时整节省略；资料为「无」时整节省略，不留标题。
- 直接输出四节正文；不要前言、不要字数标注、不要解释。

%s`

// CompilePersona turns the draft into persona.md: a voice pass, then the four
// sections inside that voice. There is no long-lived system prompt — each call
// only sees the message it needs. Stage 1 is discarded on purpose; the voice
// lives in the wording, not as a stored block.
//
// For an existing persona that only needs the references touched by changed
// identity fields corrected (e.g. after an archive import renamed the agent),
// see CorrectPersona in persona_correct.go. That branch edits the old text and
// keeps everything untouched verbatim; it is not a CompilePersona re-run.
func (s *AppService) CompilePersona(req CreateDraft) (string, error) {
	cfg, err := nannyConfig(req)
	if err != nil {
		return "", err
	}
	if err := validateDraft(req); err != nil {
		pe := &personaError{Stage: "draft", Code: genCodeNoKey, Message: err.Error()}
		s.logPersonaErr(pe, cfg, 0)
		return "", pe
	}
	materials := personaMaterials(req)
	voice, err := s.compileVoice(cfg, personaFeature(req))
	if err != nil {
		pe := asStageError("voice", err)
		s.logPersonaErr(pe, cfg, 0)
		return "", pe
	}
	if len([]rune(voice)) < 20 {
		voice = ""
	}
	sections, err := s.compileSections(cfg, materials, voice, "")
	if err != nil {
		pe := asStageError("sections", err)
		s.logPersonaErr(pe, cfg, 0)
		return "", pe
	}
	out, ok := assemblePersona(sections)
	if !ok {
		pe := &personaError{
			Stage:   "assemble",
			Code:    genCodeStructure,
			Message: stageMessage("assemble", genCodeStructure),
			Snippet: truncateRunes(sections, 800),
		}
		s.logPersonaErr(pe, cfg, len([]rune(sections)))
		return "", pe
	}
	// A persona that addresses the user as 你/您 (or talks about 「她」) is
	// regenerated once. If the second pass is still off, keep it rather than
	// blocking creation: the user can edit the persona before finishing.
	if issues := personaIssues(out); len(issues) > 0 {
		retry, rerr := s.compileSections(cfg, materials, voice, personaRetryHint(issues))
		if rerr == nil {
			if fixed, ok2 := assemblePersona(retry); ok2 && len(personaIssues(fixed)) == 0 {
				out = fixed
			}
		}
	}
	return out, nil
}

// asStageError normalizes any failure into a personaError for the given stage.
func asStageError(stage string, err error) *personaError {
	var pe *personaError
	if errors.As(err, &pe) {
		pe.Stage = stage
		return pe
	}
	return newStageError(stage, err)
}

// logPersonaErr writes one failure record (never the key) and keeps the last
// ten. Logging is best effort and must not change the error the user sees.
func (s *AppService) logPersonaErr(pe *personaError, cfg KernelConfig, chars int) {
	if s == nil || s.store == nil || pe == nil {
		return
	}
	host := ""
	if u, err := url.Parse(strings.TrimSpace(cfg.BaseURL)); err == nil {
		host = u.Host
	}
	writePersonaGenLog(s.store.Root, personaLogRecord{
		Stage:   pe.Stage,
		Code:    pe.Code,
		Model:   cfg.Model,
		BaseURL: host,
		Chars:   chars,
		Snippet: pe.Snippet,
	})
}

// personaFeature is the step-1 hook. A filled-in [说话特征] is handed to the
// nanny as-is; an empty one falls back to the old race·identity feature so
// old drafts and old archives keep behaving exactly as before. Nothing about
// personality, relation, gender or age goes into this stage.
func personaFeature(req CreateDraft) string {
	if feature := strings.TrimSpace(req.SpeechFeature); feature != "" {
		return feature
	}
	race := strings.TrimSpace(req.Race)
	identity := strings.TrimSpace(req.Identity)
	switch {
	case race != "" && identity != "":
		return race + "·" + identity
	case identity != "":
		return identity
	case race != "":
		return race
	}
	return "普通智能体"
}

// personaMaterials renders the material block both stages share.
func personaMaterials(req CreateDraft) string {
	var b strings.Builder
	line := func(k, v string) {
		v = strings.TrimSpace(v)
		if v != "" {
			b.WriteString(k + "：" + v + "\n")
		}
	}
	b.WriteString("材料：\n")
	line("名字", req.Name)
	line("自称", req.SelfName)
	line("种族", req.Race)
	line("身份", req.Identity)
	line("性别", req.Gender)
	line("我的性格", req.Personality)
	var info []string
	for _, kv := range [][2]string{{"年龄", req.Age}, {"身高", req.Height}, {"体重", req.Weight}, {"喜好", req.Likes}} {
		if v := strings.TrimSpace(kv[1]); v != "" {
			info = append(info, kv[0]+v)
		}
	}
	if len(info) > 0 {
		b.WriteString("我的资料：" + strings.Join(info, "，") + "\n")
	} else {
		b.WriteString("我的资料：无\n")
	}
	line("对方叫", req.UserNickname)
	line("对方是我的", req.Relation)
	line("我叫对方", req.UserTitle)
	b.WriteString("我对待除对方外的人：礼貌、保持距离。\n")
	return b.String()
}

// compileVoice is stage 1.
func (s *AppService) compileVoice(cfg KernelConfig, feature string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	reply, err := callChatCompletion(ctx, cfg, "",
		[]ChatMessage{{Role: "user", Content: fmt.Sprintf(nannyVoiceUser, feature)}})
	if err != nil {
		return "", err
	}
	reply = cleanMarkdownReply(reply)
	if reply == "" {
		return "", &personaError{
			Stage:   "voice",
			Code:    genCodeEmpty,
			Message: stageMessage("voice", genCodeEmpty),
		}
	}
	return reply, nil
}

// compileSections is stage 2: four sections, inside the voice when there is
// one. A missing voice only changes the wording of the request. hint is only
// non-empty on the single retry after a pronoun miss.
func (s *AppService) compileSections(cfg KernelConfig, materials, voice, hint string) (string, error) {
	if strings.TrimSpace(voice) == "" {
		voice = "（没有单独的说话方式；按材料里的性格自然说话。）"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	req := fmt.Sprintf(nannySectionsUser, voice, materials)
	if hint != "" {
		req = fmt.Sprintf(nannySectionsUser, voice, materials+hint)
	}
	reply, err := callChatCompletion(ctx, cfg, "",
		[]ChatMessage{{Role: "user", Content: req}})
	if err != nil {
		return "", err
	}
	reply = cleanMarkdownReply(reply)
	if reply == "" {
		return "", &personaError{
			Stage:   "sections",
			Code:    genCodeEmpty,
			Message: stageMessage("sections", genCodeEmpty),
		}
	}
	return reply, nil
}

// assemblePersona extracts the sections no matter how the model styled the
// headings (with or without a space, ##, bold, "60-80字" appended), keeps them
// in order, and trims the result to 350 runes at a sentence boundary. It only
// fails when the two mandatory sections are missing, so a styling quirk never
// blocks creation.
func assemblePersona(sections string) (string, bool) {
	text := cleanMarkdownReply(sections)
	text = strings.ReplaceAll(text, "**", "")
	// Accept the common near-misses for the relation heading and fold them into
	// the one canonical title, so a pronoun slip never drops a whole section.
	text = strings.ReplaceAll(text, "我和您的关系", "我和对方的关系")
	text = strings.ReplaceAll(text, "我和你的关系", "我和对方的关系")
	text = strings.ReplaceAll(text, "我和TA的关系", "我和对方的关系")
	text = strings.ReplaceAll(text, "我和ta的关系", "我和对方的关系")
	re := regexp.MustCompile(`(?m)^[ \t]*#{1,4}[ \t]*(我是谁|我的性格|我和对方的关系|我的资料)`)
	idx := re.FindAllStringSubmatchIndex(text, -1)
	if len(idx) == 0 {
		// Some models drop the hashes entirely and write 「我是谁：」; accept
		// that shape too rather than failing the whole generation.
		re = regexp.MustCompile(`(?:^|\n)[ \t]*(我是谁|我的性格|我和对方的关系|我的资料)[：:]?[ \t]*`)
		idx = re.FindAllStringSubmatchIndex(text, -1)
	}
	if len(idx) == 0 {
		return "", false
	}
	found := map[string]string{}
	order := []string{}
	for i, m := range idx {
		head := text[m[2]:m[3]]
		begin := m[1]
		endAt := len(text)
		if i+1 < len(idx) {
			endAt = idx[i+1][0]
		}
		body := strings.TrimSpace(text[begin:endAt])
		body = strings.Trim(body, "*_ \t\n")
		// Drop a trailing quota the model copied from the prompt
		// ("（60-80字）", "(90-120字)").
		body = regexp.MustCompile(`^[（(][^）)]{1,12}[）)]`).ReplaceAllString(body, "")
		body = strings.TrimSpace(body)
		if body != "" && found[head] == "" {
			found[head] = body
			order = append(order, head)
		}
	}
	if found["我是谁"] == "" || found["我的性格"] == "" {
		return "", false
	}
	var b strings.Builder
	for _, h := range order {
		if h == "我的资料" && (found[h] == "" || found[h] == "无" || found[h] == "没有") {
			continue
		}
		b.WriteString("# " + h + "\n" + found[h] + "\n\n")
	}
	out := strings.TrimSpace(b.String())
	out = strings.Join(strings.Split(out, "\r\n"), "\n")
	n := len([]rune(out))
	if n > 350 {
		cut := []rune(out)[:350]
		last := -1
		for i := len(cut) - 1; i >= 0; i-- {
			if cut[i] == '。' || cut[i] == '\n' {
				last = i
				break
			}
		}
		if last > 80 {
			cut = cut[:last+1]
		}
		out = strings.TrimSpace(string(cut))
		n = len([]rune(out))
	}
	if n < 40 {
		return "", false
	}
	return out + "\n", true
}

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
	system := "你是 BAB 的保姆程序。根据智能体和用户的关系、性格，给出 4 个简短、自然、适合日常称呼用户的称呼。只输出每行一个称呼，不要编号，不要解释，不要引号。"
	// 称呼建议在“身份确认”页就能点，那时智能体名字可能还没填；名字只是
	// 可选的补充材料，不再作为前置条件。
	prompt := ""
	if v := strings.TrimSpace(req.Name); v != "" {
		prompt += "智能体名字：" + v + "\n"
	}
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
	trayChoice, err := normalizeTrayIconChoice(req.TrayIcon)
	if err != nil {
		return AgentView{}, err
	}
	var trayIconPNG []byte
	if trayChoice == trayIconCustom {
		trayIconPNG, err = normalizeTrayIconDataURL(req.TrayIconData)
		if err != nil {
			return AgentView{}, fmt.Errorf("托盘图标无效：%w", err)
		}
	}
	a := Agent{
		Name:          strings.TrimSpace(req.Name),
		Gender:        strings.TrimSpace(req.Gender),
		Race:          strings.TrimSpace(req.Race),
		Identity:      strings.TrimSpace(req.Identity),
		SelfName:      strings.TrimSpace(req.SelfName),
		SpeechFeature: strings.TrimSpace(req.SpeechFeature),
		UserTitle:     strings.TrimSpace(req.UserTitle),
		Relation:      strings.TrimSpace(req.Relation),
		Personality:   personality,
		Age:           strings.TrimSpace(req.Age),
		Height:        strings.TrimSpace(req.Height),
		Weight:        strings.TrimSpace(req.Weight),
		Likes:         strings.TrimSpace(req.Likes),
		Supplement:    strings.TrimSpace(req.Supplement),
		UserNickname:  strings.TrimSpace(req.UserNickname),
		Style:         strings.TrimSpace(req.Style),
		CustomStyle:   strings.TrimSpace(req.CustomStyle),
		Voice:         strings.TrimSpace(req.Voice),
		TrayIcon:      trayChoice,
	}
	created, err := s.store.createWithProfile(a, persona, req.APIKey, req.BaseURL, req.Model, trayIconPNG)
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
- seeds 是情绪的稳定起点（3500…6500，中性 5000，对应显示 -15…+15）：普通人偏离 5000 约 0–1500（每 100 点 = 1 个显示点）；至少要 3 项 |值−5000| ≥ 400，尽量分开，不要都高或都低；总和（高于 5000 的偏离之和）不超过 6000。
- delta 是敏感度（0.6…1.4）：1.0 普通，越高越容易被这类事带动。
- half_life 是回落倍率（0.8…1.25）：越容易被带动、退得越快，填小一点；越慢热填大一点。
- reasonHome 是理智基线（−100…100）：越高越克制；deltaReason 是理智变化强度（0.6…1.4），1.0 普通。
- summary 一句话概括；logic 一句话说清“什么情况下会怎么反应”；rationale 一句话说明数值为什么这么配。
- 只输出一个 JSON 对象，不要代码块、不要解释。格式：
{"summary":"","logic":"","rationale":"","seeds":{"joy":5000,"love":5000,"pride":5000,"anger":5000,"anxiety":5000,"fear":5000,"sadness":5000,"shame":5000,"disgust":5000,"envy":5000,"surprise":5000,"confusion":5000},"reasonHome":0,"deltaReason":1.0,"delta":{"joy":1.0,...12 个},"half_life":{"joy":1.0,...12 个}}`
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
	if v := strings.TrimSpace(req.Relation); v != "" {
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
	p.Version = 3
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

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

// CompilePersona asks the nanny to turn the draft into a persona.md draft. It
// does not create or modify any agent.
func (s *AppService) CompilePersona(req CreateDraft) (string, error) {
	cfg, err := nannyConfig(req)
	if err != nil {
		return "", err
	}
	if err := validateDraft(req); err != nil {
		return "", err
	}
	rel := strings.TrimSpace(req.Relation)
	// "陌生" (and an empty value) means they have not met: the persona must not
	// invent a relationship section. Presets and custom text do get one.
	knowsRelation := rel != "" && rel != RelationStranger
	sections := "我是谁 / 我的性格"
	if knowsRelation {
		sections += " / 我和你的关系"
	}
	sections += " / 我的资料 / 说话方式"
	system := `你是 BAB 的“保姆程序”，负责把用户提供的设定整理成一份完整、自然、可长期使用的智能体人格文件。
要求：
1. 只输出 Markdown 人格正文，不要解释，不要代码块，不要输出 API Key。
2. 用“` + sections + `”这几个一级标题组织。
3. 第一人称写，像这个角色在介绍自己；不要写成第三人称人物卡。
4. 保留用户给的具体事实，不要编造用户没有提供的经历和隐私。
5. 资料为空的部分可以简短带过，不要硬凑。
6. 称呼用户时按用户指定的称呼；没有指定就用“你”。
7. 长度控制在 600–1200 字。`
	if !knowsRelation {
		system += "\n8. 用户和这个智能体还没认识：不要写“我和你的关系”小节，也不要自称是主人、朋友、恋人等任何关系。"
	}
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
	if v := strings.TrimSpace(req.Relation); v != "" && knowsRelation {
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

package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestNannyRejectsEmptyKey(t *testing.T) {
	svc := &AppService{}
	if err := svc.TestNanny("", "", ""); err == nil {
		t.Fatal("empty key should fail")
	}
	if _, err := svc.CompilePersona(CreateDraft{Name: "Nova"}); err == nil {
		t.Fatal("empty key should fail")
	}
}

func TestCompilePersonaFromMock(t *testing.T) {
	var seenBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		seenBody = string(body)
		if !strings.Contains(seenBody, "Nova") {
			t.Errorf("prompt missing name: %s", body)
		}
		w.Header().Set("Content-Type", "application/json")
		content := "```markdown\n# 我是谁\n我是 Nova。\n\n# 我的性格\n安静。\n```"
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, strconv.Quote(content))
	}))
	defer srv.Close()
	svc := &AppService{}
	out, err := svc.CompilePersona(CreateDraft{
		APIKey: "test-key", BaseURL: srv.URL, Model: "mock",
		Name: "Nova", UserNickname: "阿辰", Style: "温柔共情", Relation: "陌生",
	})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(out, "```") || !strings.Contains(out, "我是 Nova") {
		t.Fatalf("bad persona: %q", out)
	}
	if strings.Contains(seenBody, "TA 把您当作：") {
		t.Fatalf("没有关系时不该写关系材料：%s", seenBody)
	}
	for _, need := range []string{"# 我和对方的关系", "材料没给位置时", "300–900 字"} {
		if !strings.Contains(seenBody, need) {
			t.Fatalf("生成提示词缺少 %q：%s", need, seenBody)
		}
	}
}

func TestCompilePersonaPresetRelationAsksForSection(t *testing.T) {
	var seenBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		seenBody = string(body)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"choices":[{"message":{"content":"# 我是谁\nNova"}}]}`)
	}))
	defer srv.Close()
	svc := &AppService{}
	if _, err := svc.CompilePersona(CreateDraft{
		APIKey: "k", BaseURL: srv.URL, Model: "mock",
		Name: "Nova", UserNickname: "阿辰", Style: "温柔共情", Relation: "搭档",
	}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(seenBody, "TA 把您当作：搭档") {
		t.Fatalf("预设身份应写进材料：%s", seenBody)
	}
	if !strings.Contains(seenBody, "# 我和对方的关系") {
		t.Fatalf("生成提示词应固定五段结构：%s", seenBody)
	}
}

func TestCompilePersonaCarriesRaceAndIdentity(t *testing.T) {
	var seenBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		seenBody = string(body)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"choices":[{"message":{"content":"# 我是谁\nNova"}}]}`)
	}))
	defer srv.Close()
	svc := &AppService{}
	if _, err := svc.CompilePersona(CreateDraft{
		APIKey: "k", BaseURL: srv.URL, Model: "mock",
		Name: "Nova", UserNickname: "阿辰", Style: "温柔共情", Relation: "陌生",
		Gender: "女", Race: "亚兽人", Identity: "猫人 · 咖啡店店员",
	}); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"种族：亚兽人", "身份：猫人 · 咖啡店店员"} {
		if !strings.Contains(seenBody, want) {
			t.Fatalf("提示词缺少 %q：%s", want, seenBody)
		}
	}
}

func TestValidateDraftRequiresThreeFacts(t *testing.T) {
	base := CreateDraft{Name: "Nova", UserNickname: "阿辰", Style: "温柔共情"}
	if err := validateDraft(base); err != nil {
		t.Fatalf("完整草稿不该报错：%v", err)
	}
	for name, draft := range map[string]CreateDraft{
		"没有名字":  {UserNickname: "阿辰", Style: "温柔共情"},
		"没有昵称":  {Name: "Nova", Style: "温柔共情"},
		"没有底子":  {Name: "Nova", UserNickname: "阿辰"},
		"自定义太短": {Name: "Nova", UserNickname: "阿辰", Style: "自定义", CustomStyle: "很短"},
	} {
		if err := validateDraft(draft); err == nil {
			t.Fatalf("%s 应该报错", name)
		}
	}
	long := strings.Repeat("温柔", 20)
	if err := validateDraft(CreateDraft{Name: "Nova", UserNickname: "阿辰", Style: "自定义", CustomStyle: long}); err != nil {
		t.Fatalf("够长的自定义不该报错：%v", err)
	}
}

func TestGeneratedPersonaOmitsStrangerRelation(t *testing.T) {
	dir := t.TempDir()
	if err := writeGeneratedPersona(dir, Agent{Name: "Nova", Relation: "陌生"}); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "entity", "persona", "persona.md"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "我和你的关系") || strings.Contains(string(raw), "陌生") {
		t.Fatalf("陌生不该写关系小节：%s", raw)
	}
	if err := writeGeneratedPersona(dir, Agent{Name: "Nova", Relation: "搭档"}); err != nil {
		t.Fatal(err)
	}
	raw, _ = os.ReadFile(filepath.Join(dir, "entity", "persona", "persona.md"))
	if !strings.Contains(string(raw), "# 我和你的关系") || !strings.Contains(string(raw), "搭档") {
		t.Fatalf("预设关系应写小节：%s", raw)
	}
}

func TestCreateAgentFromDraftWritesConfirmedFiles(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "selector"}
	persona := "# 我是谁\n我是 Nova。\n\n# 我的性格\n安静。\n"
	view, err := svc.CreateAgentFromDraft(CreateDraft{
		Name: "Nova", Gender: "女", SelfName: "我", UserTitle: "你",
		Relation: "搭档", Personality: "安静", Likes: "猫",
		UserNickname: "阿辰", Style: "温柔共情",
		APIKey: "test-key", BaseURL: "http://example.invalid/v1", Model: "mock",
	}, persona)
	if err != nil {
		t.Fatal(err)
	}
	root := st.AgentDir(view.Slug)
	if raw, err := os.ReadFile(filepath.Join(root, "entity", "persona", "persona.md")); err != nil || string(raw) != persona {
		t.Fatalf("persona: %q %v", raw, err)
	}
	var cfg KernelConfig
	raw, err := os.ReadFile(filepath.Join(root, "entity", "config", "llm.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.APIKey != "test-key" || cfg.Model != "mock" || cfg.EntityName != "Nova" {
		t.Fatalf("bad config: %+v", cfg)
	}
	var a Agent
	raw, err = os.ReadFile(filepath.Join(root, "agent.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &a); err != nil {
		t.Fatal(err)
	}
	if a.Gender != "女" || a.UserTitle != "你" || a.Likes != "猫" {
		t.Fatalf("bad agent: %+v", a)
	}
}

func TestCreateWithProfileRejectsEmptyKeyWithoutLeavingDir(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	_, err = st.CreateWithProfile(Agent{Name: "Nova"}, "# 我是谁\nNova", "", "", "")
	if err == nil {
		t.Fatal("empty key should fail")
	}
	entries, _ := os.ReadDir(filepath.Join(st.Root, "agents"))
	if len(entries) != 0 {
		t.Fatalf("leftover dirs: %v", entries)
	}
}

func TestCompilePersonaTwoStageOrder(t *testing.T) {
	voice := "# 说话方式\n我说话短，句尾常带一个「嗯」。被问急了会先停半秒，再一句一句顶回去。" +
		"平时不抢话，别人说完才接；碰到不懂的就直接问，不装懂。高兴的时候话会变多，但不喊，最多把句子拉长一点；" +
		"难过就不出声，隔一会儿才应一句，也不解释为什么。夜里比白天话少。\n\n" +
		"我会说的话：\n- 嗯，知道了。\n- 你先说。\n- 我没生气。"
	var calls []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		s := string(body)
		switch {
		case strings.Contains(s, "第 1 步"):
			calls = append(calls, "voice")
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, strconv.Quote(voice))
		case strings.Contains(s, "第 2 步"):
			calls = append(calls, "sections")
			w.Header().Set("Content-Type", "application/json")
			content := "# 我是谁\n我是 Nova。\n\n# 我的性格\n别人说话时我听着，不插嘴。\n\n# 我和对方的关系\n还没定，先叫名字。"
			fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, strconv.Quote(content))
		default:
			calls = append(calls, "one-shot")
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"choices":[{"message":{"content":"# 我是谁\nfallback"}}]}`)
		}
	}))
	defer srv.Close()
	svc := &AppService{}
	out, err := svc.CompilePersona(CreateDraft{
		APIKey: "k", BaseURL: srv.URL, Model: "mock",
		Name: "Nova", UserNickname: "阿辰", Style: "温柔共情", Relation: "搭档",
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(calls) != 2 || calls[0] != "voice" || calls[1] != "sections" {
		t.Fatalf("调用顺序 = %#v", calls)
	}
	if !strings.HasPrefix(out, "# 我是谁") {
		t.Fatalf("人格应以「我是谁」开头：%q", out)
	}
	if strings.Count(out, "# 说话方式") != 1 {
		t.Fatalf("说话方式应只有一节：%q", out)
	}
	if strings.Index(out, "# 说话方式") < strings.Index(out, "# 我和对方的关系") {
		t.Fatalf("说话方式应在最后：%q", out)
	}
	if !strings.Contains(out, "我会说的话") {
		t.Fatalf("三句原话丢了：%q", out)
	}
}

func TestCompilePersonaFallsBackWhenVoiceIsThin(t *testing.T) {
	var calls []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		s := string(body)
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.Contains(s, "第 1 步"):
			calls = append(calls, "voice")
			fmt.Fprintf(w, `{"choices":[{"message":{"content":"# 说话方式\n嗯。"}}]}`)
		default:
			calls = append(calls, "one-shot")
			fmt.Fprintf(w, `{"choices":[{"message":{"content":"# 我是谁\n我是 fallback 版。"}}]}`)
		}
	}))
	defer srv.Close()
	svc := &AppService{}
	out, err := svc.CompilePersona(CreateDraft{
		APIKey: "k", BaseURL: srv.URL, Model: "mock",
		Name: "Nova", UserNickname: "阿辰", Style: "温柔共情",
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(calls) != 2 || calls[1] != "one-shot" {
		t.Fatalf("应回退单次版：%#v", calls)
	}
	if !strings.Contains(out, "fallback 版") {
		t.Fatalf("没有用回退结果：%q", out)
	}
}

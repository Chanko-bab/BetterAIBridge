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

func TestGeneratedPersonaOmitsEmptyRelation(t *testing.T) {
	dir := t.TempDir()
	if err := writeGeneratedPersona(dir, Agent{Name: "Nova", Relation: ""}); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "entity", "persona", "persona.md"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "我和你的关系") {
		t.Fatalf("没有关系就不该写关系小节：%s", raw)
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

// personaMockServer answers stage 1 with a short voice and stage 2 with four
// sections; it records every request body so tests can check what each call saw.
func personaMockServer(t *testing.T, seen *[]string, voice string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		*seen = append(*seen, string(body))
		content := voice
		if strings.Contains(string(body), "材料：") {
			content = "# 我是谁\n我是 Nova，一只亚兽人猫人，在咖啡店做事。耳朵会跟着情绪动，但我尽量不让它动。\n\n" +
				"# 我的性格\n忙的时候话少，闲下来会问一句今天怎么样。被夸会先愣一下，再说别的。\n\n" +
				"# 我和对方的关系\n对方是我的搭档阿辰。我习惯先听对方说完，再决定要不要接话。\n\n" +
				"# 我的资料\n无"
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, strconv.Quote(content))
	}))
}

func TestCompilePersonaTwoStage(t *testing.T) {
	var seen []string
	srv := personaMockServer(t, &seen, "# 说话方式\n我说话短，尾音软，急了会把同一句重复一遍。")
	defer srv.Close()
	svc := &AppService{}
	out, err := svc.CompilePersona(CreateDraft{
		APIKey: "k", BaseURL: srv.URL, Model: "mock", Style: "温柔共情",
		Name: "Nova", Race: "亚兽人", Identity: "猫人·咖啡店店员",
		UserNickname: "阿辰", Relation: "搭档", UserTitle: "阿辰",
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(seen) != 2 {
		t.Fatalf("应两段调用，实际 %d", len(seen))
	}
	if !strings.Contains(seen[0], "亚兽人·猫人·咖啡店店员") || strings.Contains(seen[0], "材料：") {
		t.Fatalf("第一段只该看到特征：%s", seen[0])
	}
	for _, need := range []string{"材料：", "对方是我的：搭档", "我叫对方：阿辰", "字数硬上线 350 字"} {
		if !strings.Contains(seen[1], need) {
			t.Fatalf("第二段缺少 %q：%s", need, seen[1])
		}
	}
	if strings.Contains(out, "# 说话方式") {
		t.Fatalf("说话方式不该进人格：%s", out)
	}
	if n := len([]rune(out)); n > 350 || n < 100 {
		t.Fatalf("人格长度 %d 不在范围", n)
	}
	if !strings.Contains(out, "我是 Nova") || !strings.Contains(out, "# 我和对方的关系") {
		t.Fatalf("人格内容不对：%s", out)
	}
}

func TestCompilePersonaEmptyRelationLeavesNoClaim(t *testing.T) {
	var seen []string
	srv := personaMockServer(t, &seen, "# 说话方式\n我说话短。")
	defer srv.Close()
	svc := &AppService{}
	if _, err := svc.CompilePersona(CreateDraft{
		APIKey: "k", BaseURL: srv.URL, Model: "mock", Style: "温柔共情", Name: "Nova", UserNickname: "阿辰",
	}); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(seen[1], "对方是我的：") {
		t.Fatalf("关系为空时不该写关系材料：%s", seen[1])
	}
}

func TestCompilePersonaThinVoiceStillWorks(t *testing.T) {
	var seen []string
	srv := personaMockServer(t, &seen, "短。")
	defer srv.Close()
	svc := &AppService{}
	if _, err := svc.CompilePersona(CreateDraft{
		APIKey: "k", BaseURL: srv.URL, Model: "mock", Style: "温柔共情", Name: "Nova", UserNickname: "阿辰", Relation: "搭档",
	}); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 2 || !strings.Contains(seen[1], "没有单独的说话方式") {
		t.Fatalf("薄声音应退成无声音版：%#v", seen)
	}
}

func TestAssemblePersonaTolerantStyling(t *testing.T) {
	raw := "**#我是谁**（60-80字）\n我是 Nova，一只猫人，在店里做事。\n\n## 我的性格\n忙的时候话少，闲下来会问一句今天怎么样。被夸会先愣一下。\n\n#我的资料\n无"
	out, ok := assemblePersona(raw)
	if !ok {
		t.Fatalf("样式差异不该让人格失败：%q", out)
	}
	for _, bad := range []string{"60-80", "# 我的资料", "**"} {
		if strings.Contains(out, bad) {
			t.Fatalf("清理不干净 %q：%s", bad, out)
		}
	}
	if !strings.HasPrefix(out, "# 我是谁") || !strings.Contains(out, "# 我的性格") {
		t.Fatalf("结构不对：%s", out)
	}
}

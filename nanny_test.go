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
	"sync/atomic"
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

func TestPersonaIssuesSkipsQuotes(t *testing.T) {
	clean := "# 我是谁\n我是 Nova。我称呼对方「您」。" // quoted address is fine
	if got := personaIssues(clean); len(got) != 0 {
		t.Fatalf("引号内的称呼不该算问题：%v", got)
	}
	bad := "# 我是谁\n我是 Nova，您店里的人。她总会先问我一句。"
	issues := personaIssues(bad)
	if len(issues) == 0 {
		t.Fatal("裸的您/她应被识别")
	}
}

func TestCompilePersonaRegeneratesOnceOnPronouns(t *testing.T) {
	var calls int32
	var second string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		content := "# 说话方式\n我说话短。"
		if strings.Contains(string(body), "材料：") {
			n := atomic.AddInt32(&calls, 1)
			second = string(body)
			if n == 1 {
				content = "# 我是谁\n我是 Nova，您店里的人。\n\n# 我的性格\n忙的时候话少。\n\n# 我和您的关系\n我是对方的搭档。"
			} else {
				content = "# 我是谁\n我是 Nova，对方店里的人。\n\n# 我的性格\n忙的时候话少。\n\n# 我和对方的关系\n我是对方的搭档。"
			}
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, strconv.Quote(content))
	}))
	defer srv.Close()
	svc := &AppService{}
	out, err := svc.CompilePersona(CreateDraft{
		APIKey: "k", BaseURL: srv.URL, Model: "mock", Style: "温柔共情",
		Name: "Nova", UserNickname: "阿辰", Relation: "搭档", UserTitle: "您",
	})
	if err != nil {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Fatalf("应重生成一次，实际第二段调用 %d 次", calls)
	}
	if !strings.Contains(second, "上一版把对方写成了") {
		t.Fatalf("重生成没有带提示：%s", second)
	}
	if got := personaIssues(out); len(got) != 0 {
		t.Fatalf("重生成后仍有人称问题 %v：%s", got, out)
	}
	if !strings.Contains(out, "# 我和对方的关系") {
		t.Fatalf("标题没归一：%s", out)
	}
}

func TestAssemblePersonaNormalizesRelationHeading(t *testing.T) {
	raw := "# 我是谁\n我是 Nova。\n\n# 我的性格\n话少。\n\n# 我和您的关系\n我们是搭档。"
	out, ok := assemblePersona(raw)
	if !ok {
		t.Fatal("别名标题不该让人格失败")
	}
	if !strings.Contains(out, "# 我和对方的关系") || strings.Contains(out, "我和您的关系") {
		t.Fatalf("标题未归一：%s", out)
	}
}

func TestPersonaFeatureUsesSpeechFeatureAndFallsBack(t *testing.T) {
	cases := []struct {
		name string
		req  CreateDraft
		want string
	}{
		{"填了说话特征就直接用它", CreateDraft{SpeechFeature: "语速慢，尾音上扬", Race: "亚兽人", Identity: "猫人"}, "语速慢，尾音上扬"},
		{"首尾空白不算填", CreateDraft{SpeechFeature: "  \t ", Race: "亚兽人", Identity: "猫人"}, "亚兽人·猫人"},
		{"空值回退旧算法：只有身份", CreateDraft{Identity: "咖啡店店员"}, "咖啡店店员"},
		{"空值回退旧算法：只有种族", CreateDraft{Race: "狼族"}, "狼族"},
		{"全空仍有默认", CreateDraft{}, "普通智能体"},
	}
	for _, tc := range cases {
		if got := personaFeature(tc.req); got != tc.want {
			t.Fatalf("%s：personaFeature = %q，想要 %q", tc.name, got, tc.want)
		}
	}
}

func TestCompilePersonaSpeechFeatureDrivesVoiceStage(t *testing.T) {
	var seen []string
	srv := personaMockServer(t, &seen, "# 说话方式\n我语速慢，尾音上扬，句尾爱带一个「呀」。")
	defer srv.Close()
	svc := &AppService{}
	feature := "语速慢，尾音上扬，爱用「呀」「嘛」收尾"
	if _, err := svc.CompilePersona(CreateDraft{
		APIKey: "k", BaseURL: srv.URL, Model: "mock", Style: "温柔共情",
		Name: "Nova", Race: "亚兽人", Identity: "猫人·咖啡店店员",
		SpeechFeature: feature, UserNickname: "阿辰",
	}); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 2 {
		t.Fatalf("应两段调用，实际 %d", len(seen))
	}
	if !strings.Contains(seen[0], "特征为「"+feature+"」") {
		t.Fatalf("第一段的特征应来自 [说话特征]：%s", seen[0])
	}
	if strings.Contains(seen[0], "亚兽人·猫人") {
		t.Fatalf("填了说话特征就不该再把 种族·身份 当特征：%s", seen[0])
	}
}

func TestCompilePersonaWithoutSpeechFeatureStillUsesLegacyFeature(t *testing.T) {
	var seen []string
	srv := personaMockServer(t, &seen, "# 说话方式\n我说话短，尾音软。")
	defer srv.Close()
	svc := &AppService{}
	if _, err := svc.CompilePersona(CreateDraft{
		APIKey: "k", BaseURL: srv.URL, Model: "mock", Style: "温柔共情",
		Name: "Nova", Race: "亚兽人", Identity: "猫人·咖啡店店员", UserNickname: "阿辰",
	}); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 2 || !strings.Contains(seen[0], "特征为「亚兽人·猫人·咖啡店店员」") {
		t.Fatalf("没填说话特征应回退旧的 种族·身份：%#v", seen)
	}
}

func TestSuggestTitlesWorksBeforeAgentNameIsFilled(t *testing.T) {
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		seen = append(seen, string(body))
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, strconv.Quote("主人\n阿辰\n搭档\n笨蛋"))
	}))
	defer srv.Close()
	svc := &AppService{}
	// 身份确认页在智能体名字之前；没有名字也必须能想称呼。
	got, err := svc.SuggestTitles(CreateDraft{
		APIKey: "k", BaseURL: srv.URL, Model: "mock", UserNickname: "阿辰", Relation: "搭档",
	})
	if err != nil {
		t.Fatalf("还没填智能体名字时也应能想称呼：%v", err)
	}
	if len(got) != 4 || got[0] != "主人" || got[3] != "笨蛋" {
		t.Fatalf("称呼候选不对：%#v", got)
	}
	if len(seen) != 1 {
		t.Fatalf("应调用一次，实际 %d", len(seen))
	}
	if strings.Contains(seen[0], "智能体名字") {
		t.Fatalf("没填名字时不该送空的智能体名字行：%s", seen[0])
	}
	for _, need := range []string{"用户和智能体的关系：搭档", "用户昵称：阿辰"} {
		if !strings.Contains(seen[0], need) {
			t.Fatalf("称呼材料缺 %q：%s", need, seen[0])
		}
	}
	// 填过名字后再点（回到身份确认页）：名字仍作为补充材料送给保姆。
	seen = nil
	if _, err := svc.SuggestTitles(CreateDraft{
		APIKey: "k", BaseURL: srv.URL, Model: "mock", UserNickname: "阿辰", Relation: "搭档", Name: "小满",
	}); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 1 || !strings.Contains(seen[0], "智能体名字：小满") {
		t.Fatalf("有名字时应带上名字材料：%#v", seen)
	}
}

func TestOldAgentAndDraftWithoutSpeechFeatureStayCompatible(t *testing.T) {
	var a Agent
	if err := json.Unmarshal([]byte(`{"slug":"old","name":"旧人","race":"亚兽人","identity":"猫人"}`), &a); err != nil {
		t.Fatal(err)
	}
	if a.SpeechFeature != "" {
		t.Fatalf("旧 agent.json 不该读出说话特征：%q", a.SpeechFeature)
	}
	var d CreateDraft
	if err := json.Unmarshal([]byte(`{"name":"旧人","userNickname":"阿辰","style":"温柔共情","race":"亚兽人","identity":"猫人"}`), &d); err != nil {
		t.Fatal(err)
	}
	if d.SpeechFeature != "" {
		t.Fatalf("旧草稿不该读出说话特征：%q", d.SpeechFeature)
	}
	if got := personaFeature(d); got != "亚兽人·猫人" {
		t.Fatalf("旧草稿应回退 种族·身份，得到 %q", got)
	}
}

func TestSpeechFeaturePersistsAndRoundTripsThroughArchive(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "selector"}
	feature := "语速慢，尾音上扬，爱用「呀」收尾"
	persona := "# 我是谁\n我是 Nova。\n\n# 我的性格\n话少。\n"
	view, err := svc.CreateAgentFromDraft(CreateDraft{
		Name: "Nova", Gender: "女", SelfName: "我", Race: "正常人类", Identity: "店员",
		SpeechFeature: feature, UserNickname: "阿辰", Style: "温柔共情",
		APIKey: "test-key", BaseURL: "http://example.invalid/v1", Model: "mock",
	}, persona)
	if err != nil {
		t.Fatal(err)
	}
	// 1) agent.json
	var onDisk Agent
	if err := json.Unmarshal(mustRead(t, filepath.Join(st.AgentDir(view.Slug), "agent.json")), &onDisk); err != nil {
		t.Fatal(err)
	}
	if onDisk.SpeechFeature != feature {
		t.Fatalf("agent.json 的 speechFeature = %q", onDisk.SpeechFeature)
	}
	// 2) agents.json 索引
	agents, err := st.Agents()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, a := range agents {
		if a.Slug == view.Slug {
			found = true
			if a.SpeechFeature != feature {
				t.Fatalf("agents.json 的 speechFeature = %q", a.SpeechFeature)
			}
		}
	}
	if !found {
		t.Fatalf("索引里找不到 %s", view.Slug)
	}
	// 3) 导出 → 导入 roundtrip；再次导出时也还在包里。
	pack, _, err := st.ExportAgentArchive(view.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	imported, _, err := st.ImportArchiveFile(pack, ArchiveImportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if imported.SpeechFeature != feature {
		t.Fatalf("导入后的 speechFeature = %q", imported.SpeechFeature)
	}
	var importedDisk Agent
	if err := json.Unmarshal(mustRead(t, filepath.Join(st.AgentDir(imported.Slug), "agent.json")), &importedDisk); err != nil {
		t.Fatal(err)
	}
	if importedDisk.SpeechFeature != feature {
		t.Fatalf("导入落盘的 speechFeature = %q", importedDisk.SpeechFeature)
	}
	pack2, _, err := st.ExportAgentArchive(imported.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	again, _, err := st.ImportArchiveFile(pack2, ArchiveImportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if again.SpeechFeature != feature {
		t.Fatalf("二次导入后的 speechFeature = %q", again.SpeechFeature)
	}
}

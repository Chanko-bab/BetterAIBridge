package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
)

// personaCorrectOld 是一份由 CompilePersona 生成的典型人格（四节、第一人称）。
const personaCorrectOld = `# 我是谁
我是 Nova，一只亚兽人猫人，在街角的咖啡店做事。耳朵会跟着情绪动，但我尽量不让它动，怕吓到客人。

# 我的性格
忙的时候话少，闲下来会问一句今天怎么样。被夸会先愣一下，再把话题岔开。遇到麻烦不急着下结论，先听对方把话说完。

# 我和对方的关系
对方是我的搭档阿辰。一起做事的时候，我习惯先听对方说完，再决定要不要接话；拿不准的时候就直说。

# 我的资料
喜欢猫，也喜欢在打烊后慢慢收拾吧台。
`

// personaCorrectNameEdited 只把「Nova」改成「小满」，其余逐字不变。
const personaCorrectNameEdited = `# 我是谁
我是小满，一只亚兽人猫人，在街角的咖啡店做事。耳朵会跟着情绪动，但我尽量不让它动，怕吓到客人。

# 我的性格
忙的时候话少，闲下来会问一句今天怎么样。被夸会先愣一下，再把话题岔开。遇到麻烦不急着下结论，先听对方把话说完。

# 我和对方的关系
对方是我的搭档阿辰。一起做事的时候，我习惯先听对方说完，再决定要不要接话；拿不准的时候就直说。

# 我的资料
喜欢猫，也喜欢在打烊后慢慢收拾吧台。
`

// personaCorrectRewrite 是「整篇重写」：事实相同、标题相同、篇幅相近，但措辞
// 全换；原文保留率约 49%，必须被修正分支的守卫挡下。
const personaCorrectRewrite = `# 我是谁
我叫小满，是住在城里的亚兽人猫人，如今在一家书店工作。情绪一上来，耳朵就会不听话地抖动，我总想办法把它按住。

# 我的性格
平时话不算多，忙起来更是只挑要紧的说；空下来才问一句今天过得如何。听到夸奖会先发呆，然后赶紧说点别的。碰上棘手的事不急着下判断，总要先听完对方的话。

# 我和对方的关系
阿辰是我的搭档。共事时我多半等对方说完再开口；心里没底的时候，也会老老实实讲出来。

# 我的资料
猫和打烊后的吧台都是我喜欢的，收拾起来不紧不慢。
`

// 名字在文中出现两次；用来测「旧名没改干净」。
const personaCorrectStaleOld = `# 我是谁
我是 Nova，一只亚兽人猫人，在咖啡店做事。

# 我的性格
忙的时候话少，闲下来会问一句今天怎么样。被夸会先愣一下，再把话题岔开。

# 我和对方的关系
对方是我的搭档阿辰。阿辰会喊我 Nova，我也习惯了这个名字。
`

const personaCorrectStaleNew = `# 我是谁
我是小满，一只亚兽人猫人，在咖啡店做事。

# 我的性格
忙的时候话少，闲下来会问一句今天怎么样。被夸会先愣一下，再把话题岔开。

# 我和对方的关系
对方是我的搭档阿辰。阿辰会喊我小满，我也习惯了这个名字。
`

type personaCorrectSentBody struct {
	Model    string `json:"model"`
	Messages []struct {
		Role    string `json:"role"`
		Content string `json:"content"`
	} `json:"messages"`
}

func (p personaCorrectSentBody) system() string {
	for _, m := range p.Messages {
		if m.Role == "system" {
			return m.Content
		}
	}
	return ""
}

func (p personaCorrectSentBody) user() string {
	for _, m := range p.Messages {
		if m.Role == "user" {
			return m.Content
		}
	}
	return ""
}

func parsePersonaCorrectSent(t *testing.T, raw string) personaCorrectSentBody {
	t.Helper()
	var p personaCorrectSentBody
	if err := json.Unmarshal([]byte(raw), &p); err != nil {
		t.Fatalf("请求不是合法 JSON: %v\n%s", err, raw)
	}
	return p
}

// personaCorrectMock 记录每次请求的 body / Authorization，并按测试给的 reply 回答。
// 返回 status=0 表示正常 200 回答；否则原样写回 status + content。
type personaCorrectMock struct {
	mu     sync.Mutex
	bodies []string
	auth   []string
	reply  func(call int, body string) (status int, content string)
}

func (m *personaCorrectMock) snapshotBodies() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]string, len(m.bodies))
	copy(out, m.bodies)
	return out
}

func (m *personaCorrectMock) snapshotAuth() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]string, len(m.auth))
	copy(out, m.auth)
	return out
}

func newPersonaCorrectMock(t *testing.T, reply func(call int, body string) (int, string)) (*httptest.Server, *personaCorrectMock) {
	t.Helper()
	m := &personaCorrectMock{reply: reply}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		m.mu.Lock()
		m.bodies = append(m.bodies, string(raw))
		m.auth = append(m.auth, r.Header.Get("Authorization"))
		call := len(m.bodies)
		m.mu.Unlock()
		status, content := 0, ""
		if m.reply != nil {
			status, content = m.reply(call, string(raw))
		}
		if status != 0 {
			w.WriteHeader(status)
			_, _ = io.WriteString(w, content)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, strconv.Quote(content))
	}))
	t.Cleanup(srv.Close)
	return srv, m
}

func personaCorrectNameChange() []PersonaFieldChange {
	return []PersonaFieldChange{{Field: "name", Old: "Nova", New: "小满"}}
}

func TestCorrectPersonaAppliesMinimalNameEdit(t *testing.T) {
	srv, mock := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		return 0, personaCorrectNameEdited
	})
	svc := &AppService{}
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: personaCorrectOld,
		Changes:    personaCorrectNameChange(),
		APIKey:     "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatalf("不应报错：%v", err)
	}
	if out.Status != PersonaCorrectionApplied || !out.Changed || out.Fallback {
		t.Fatalf("应判为 applied：%+v", out)
	}
	if out.Persona != personaCorrectNameEdited {
		t.Fatalf("返回的不是修正稿：%q", out.Persona)
	}
	if out.Attempts != 1 || out.Warning != "" || out.Preserved < 0.9 {
		t.Fatalf("报告不对：attempts=%d warning=%q preserved=%v", out.Attempts, out.Warning, out.Preserved)
	}

	bodies := mock.snapshotBodies()
	if len(bodies) != 1 {
		t.Fatalf("应只调用一次模型，实际 %d", len(bodies))
	}
	sent := parsePersonaCorrectSent(t, bodies[0])
	if sent.Model != "mock" {
		t.Fatalf("model = %q", sent.Model)
	}
	sys, user := sent.system(), sent.user()
	for _, need := range []string{
		"人格修正", "不是重写人格",
		"未受影响的内容一律逐字保留",
		"原文没提到的字段不要硬写进去",
		"就把原文原样返回",
		"只输出修正后的完整人格正文",
		"不要包在代码块里",
	} {
		if !strings.Contains(sys, need) {
			t.Fatalf("system 提示缺少 %q：\n%s", need, sys)
		}
	}
	for _, need := range []string{
		"<<<BAB_OLD_PERSONA_BEGIN>>>", strings.TrimSpace(personaCorrectOld), "<<<BAB_OLD_PERSONA_END>>>",
		"姓名：Nova → 小满",
		"只做必要修正",
		"没有提到、未受影响的内容原样保留",
	} {
		if !strings.Contains(user, need) {
			t.Fatalf("user 提示缺少 %q：\n%s", need, user)
		}
	}
	if strings.Contains(user, "上一次输出被退回") {
		t.Fatalf("第一次调用不该带退回提示：\n%s", user)
	}
}

func TestCorrectPersonaDoesNotTouchAgentFiles(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	persona := "# 小兰\n\n我是小兰，温柔，喜欢陪人说话，也会认真记事。\n"
	a, err := st.CreateWithProfile(
		Agent{Name: "小兰", UserNickname: "阿迟", UserTitle: "主人", Relation: "主人"},
		persona, "sk-secret", defaultDeepSeekBaseURL, defaultDeepSeekModel,
	)
	if err != nil {
		t.Fatal(err)
	}
	dir := st.AgentDir(a.Slug)
	rawBefore, err := os.ReadFile(filepath.Join(dir, "entity", "persona", "persona.md"))
	if err != nil {
		t.Fatal(err)
	}
	old := strings.TrimSpace(string(rawBefore))
	// 旧存档用名字当标题：「# 小兰」→「# 小满」，标题变化必须被改动本身解释。
	corrected := strings.ReplaceAll(old, "小兰", "小满")
	if corrected == old {
		t.Fatalf("测试人格里应包含旧名字：%q", old)
	}
	srv, _ := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		return 0, corrected
	})
	before := snapshotAgentDir(t, dir)
	svc := &AppService{store: st, mode: "selector"}
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: old,
		Changes:    []PersonaFieldChange{{Field: "name", Old: "小兰", New: "小满"}},
		APIKey:     "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatalf("不应报错：%v", err)
	}
	if out.Status != PersonaCorrectionApplied || out.Persona != corrected {
		t.Fatalf("名字在标题里也应能修：status=%s persona=%q warning=%q", out.Status, out.Persona, out.Warning)
	}
	after := snapshotAgentDir(t, dir)
	if !reflect.DeepEqual(before, after) {
		t.Fatalf("CorrectPersona 不该写智能体文件：\nbefore=%v\nafter=%v", before, after)
	}
	if _, err := os.Stat(filepath.Join(dir, "entity", "persona", "persona.md")); err != nil {
		t.Fatalf("persona.md 不应被改动：%v", err)
	}
}

func TestCorrectPersonaWithoutPersonaFieldsSkipsModel(t *testing.T) {
	srv, mock := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		t.Fatal("没有可修正的身份字段时不该调用模型")
		return 0, ""
	})
	svc := &AppService{}
	// 这些都不是人格里的身份字段；旧值等于新值的也等于没改。
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: personaCorrectOld,
		Changes: []PersonaFieldChange{
			{Field: "apiKey", Old: "old-key", New: "new-key"},
			{Field: "baseUrl", Old: "http://a", New: "http://b"},
			{Field: "model", Old: "a", New: "b"},
			{Field: "avatarData", Old: "data:a", New: "data:b"},
			{Field: "style", Old: "温柔共情", New: "冷静理性"},
			{Field: "personality", Old: "安静", New: "活泼"},
			{Field: "name", Old: "Nova", New: " Nova "},
		},
		APIKey: "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatalf("不应报错：%v", err)
	}
	if out.Status != PersonaCorrectionUnchanged || out.Reason != "no_changes" || out.Changed || out.Fallback {
		t.Fatalf("应原样返回：%+v", out)
	}
	if out.Persona != personaCorrectOld || out.Attempts != 0 {
		t.Fatalf("不该改动原文或调用模型：attempts=%d persona=%q", out.Attempts, out.Persona)
	}
	if len(mock.snapshotBodies()) != 0 {
		t.Fatal("不该发出任何模型请求")
	}
}

func TestCorrectPersonaMissingKeyFallsBackWithoutCallingModel(t *testing.T) {
	srv, mock := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		t.Fatal("缺 Key 不该发请求")
		return 0, ""
	})
	svc := &AppService{}
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: personaCorrectOld, Changes: personaCorrectNameChange(), BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatalf("缺 Key 也应回退而不是报错：%v", err)
	}
	if !out.Fallback || out.Status != PersonaCorrectionFallback || out.Changed {
		t.Fatalf("应判 fallback：%+v", out)
	}
	if out.Persona != personaCorrectOld {
		t.Fatalf("回退必须保留旧人格原文：%q", out.Persona)
	}
	if out.Reason != "model_error:no_key" || !strings.Contains(out.Warning, "API Key") || !strings.Contains(out.Warning, "已保留原人格原文") {
		t.Fatalf("报告不对：reason=%q warning=%q", out.Reason, out.Warning)
	}
	if out.Attempts != 0 || len(mock.snapshotBodies()) != 0 {
		t.Fatalf("不该调用模型：attempts=%d calls=%d", out.Attempts, len(mock.snapshotBodies()))
	}
}

func TestCorrectPersonaModelErrorsFallBackToOriginal(t *testing.T) {
	cases := []struct {
		name       string
		status     int
		content    string
		wantReason string
		wantWarn   string
	}{
		{"服务端 5xx", http.StatusInternalServerError, "upstream exploded", "model_error:server", "服务端"},
		{"Key 不对 401", http.StatusUnauthorized, "bad key", "model_error:invalid_key", "401/403"},
		{"空回复", 0, "", "model_error:empty", "空内容"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv, mock := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
				return tc.status, tc.content
			})
			svc := &AppService{}
			out, err := svc.CorrectPersona(PersonaCorrectRequest{
				OldPersona: personaCorrectOld, Changes: personaCorrectNameChange(),
				APIKey: "k", BaseURL: srv.URL, Model: "mock",
			})
			if err != nil {
				t.Fatalf("模型失败不该以 error 返回：%v", err)
			}
			if !out.Fallback || out.Status != PersonaCorrectionFallback || out.Changed {
				t.Fatalf("应回退：%+v", out)
			}
			if out.Persona != personaCorrectOld {
				t.Fatalf("回退必须原样返回旧人格：%q", out.Persona)
			}
			if out.Reason != tc.wantReason || !strings.Contains(out.Warning, tc.wantWarn) || !strings.Contains(out.Warning, "已保留原人格原文") {
				t.Fatalf("报告不对：reason=%q warning=%q", out.Reason, out.Warning)
			}
			if out.Attempts != 1 || len(mock.snapshotBodies()) != 1 {
				t.Fatalf("模型错误不重试：attempts=%d calls=%d", out.Attempts, len(mock.snapshotBodies()))
			}
		})
	}
}

func TestCorrectPersonaRetriesAfterDroppedSection(t *testing.T) {
	truncated := strings.Split(personaCorrectNameEdited, "\n# 我的资料")[0] + "\n"
	srv, mock := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		if call == 1 {
			return 0, truncated // 少了「我的资料」整节
		}
		return 0, personaCorrectNameEdited
	})
	svc := &AppService{}
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: personaCorrectOld, Changes: personaCorrectNameChange(),
		APIKey: "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out.Status != PersonaCorrectionApplied || !out.Changed || out.Persona != personaCorrectNameEdited {
		t.Fatalf("第二遍应通过：%+v", out)
	}
	if out.Attempts != 2 {
		t.Fatalf("应调用两次，实际 %d", out.Attempts)
	}
	bodies := mock.snapshotBodies()
	if len(bodies) != 2 {
		t.Fatalf("应调用两次，实际 %d", len(bodies))
	}
	first := parsePersonaCorrectSent(t, bodies[0]).user()
	if strings.Contains(first, "上一次输出被退回") {
		t.Fatalf("第一遍不该带退回提示：\n%s", first)
	}
	second := parsePersonaCorrectSent(t, bodies[1])
	if second.Model != "mock" || second.system() != personaCorrectSystem {
		t.Fatalf("第二遍应沿用同一 system/model：%+v", second.Model)
	}
	for _, need := range []string{
		"上一次输出被退回", "标题或分节", "我的资料",
		"只替换必须改的词句", "逐字照抄旧人格原文",
		"姓名：Nova → 小满", strings.TrimSpace(personaCorrectOld),
	} {
		if !strings.Contains(second.user(), need) {
			t.Fatalf("第二遍提示缺少 %q：\n%s", need, second.user())
		}
	}
}

func TestCorrectPersonaFallsBackOnWholeRewrite(t *testing.T) {
	srv, mock := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		return 0, personaCorrectRewrite
	})
	svc := &AppService{}
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: personaCorrectOld, Changes: personaCorrectNameChange(),
		APIKey: "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatalf("改写过多应回退而不是报错：%v", err)
	}
	if !out.Fallback || out.Status != PersonaCorrectionFallback || out.Changed {
		t.Fatalf("整篇重写必须被挡下：%+v", out)
	}
	if out.Reason != "over_rewritten" {
		t.Fatalf("reason = %q，想要 over_rewritten", out.Reason)
	}
	if out.Persona != personaCorrectOld {
		t.Fatalf("必须保留旧人格原文：%q", out.Persona)
	}
	if out.Preserved <= 0 || out.Preserved >= personaCorrectMinPreserved {
		t.Fatalf("preserved = %v，应低于阈值 %v", out.Preserved, personaCorrectMinPreserved)
	}
	if out.Attempts != 2 || len(mock.snapshotBodies()) != 2 {
		t.Fatalf("应退回重试一次：attempts=%d calls=%d", out.Attempts, len(mock.snapshotBodies()))
	}
	if !strings.Contains(out.Warning, "改写") || !strings.Contains(out.Warning, "已保留原人格原文") {
		t.Fatalf("warning 应说明是改写过多：%q", out.Warning)
	}
	second := parsePersonaCorrectSent(t, mock.snapshotBodies()[1]).user()
	for _, need := range []string{"上一次输出被退回", "改写了太多原文", "原文只保留了约", "只替换必须改的词句"} {
		if !strings.Contains(second, need) {
			t.Fatalf("重试提示缺少 %q：\n%s", need, second)
		}
	}
}

func TestCorrectPersonaRetriesWhenOldNameRemains(t *testing.T) {
	// 只改了第一处，第二处还留着旧名 Nova。
	stale := strings.Replace(personaCorrectStaleNew, "阿辰会喊我小满", "阿辰会喊我 Nova", 1)
	srv, mock := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		if call == 1 {
			return 0, stale
		}
		return 0, personaCorrectStaleNew
	})
	svc := &AppService{}
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: personaCorrectStaleOld,
		Changes:    []PersonaFieldChange{{Field: "name", Old: "Nova", New: "小满"}},
		APIKey:     "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out.Status != PersonaCorrectionApplied || out.Persona != personaCorrectStaleNew || out.Attempts != 2 {
		t.Fatalf("第二遍改干净应通过：%+v", out)
	}
	bodies := mock.snapshotBodies()
	if len(bodies) != 2 {
		t.Fatalf("应调用两次，实际 %d", len(bodies))
	}
	second := parsePersonaCorrectSent(t, bodies[1]).user()
	for _, need := range []string{"上一次输出被退回", "旧值「Nova」还在修正稿里", "新值「小满」"} {
		if !strings.Contains(second, need) {
			t.Fatalf("重试提示缺少 %q：\n%s", need, second)
		}
	}
}

func TestCorrectPersonaFallsBackWhenOldNameRemains(t *testing.T) {
	stale := strings.Replace(personaCorrectStaleNew, "阿辰会喊我小满", "阿辰会喊我 Nova", 1)
	srv, _ := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		return 0, stale
	})
	svc := &AppService{}
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: personaCorrectStaleOld,
		Changes:    []PersonaFieldChange{{Field: "name", Old: "Nova", New: "小满"}},
		APIKey:     "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !out.Fallback || out.Reason != "not_applied" || out.Persona != personaCorrectStaleOld || out.Changed {
		t.Fatalf("旧名没改干净应回退：%+v", out)
	}
	if !strings.Contains(out.Warning, "旧称呼") || !strings.Contains(out.Warning, "已保留原人格原文") {
		t.Fatalf("warning = %q", out.Warning)
	}
	if out.Attempts != 2 || out.Preserved < 0.9 {
		t.Fatalf("应重试一次且保留率高：attempts=%d preserved=%v", out.Attempts, out.Preserved)
	}
}

func TestCorrectPersonaAcceptsUnchangedOutputForNonLiteralChange(t *testing.T) {
	// 说话特征往往不在人格里逐字出现；原文没有可改处时，模型原样返回不算失败。
	srv, _ := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		return 0, personaCorrectOld
	})
	svc := &AppService{}
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: personaCorrectOld,
		Changes:    []PersonaFieldChange{{Field: "speechFeature", Old: "语速慢，尾音软", New: "语速快，爱用感叹号"}},
		APIKey:     "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out.Status != PersonaCorrectionUnchanged || out.Fallback || out.Changed || out.Persona != personaCorrectOld {
		t.Fatalf("原样返回应判 unchanged 而非 fallback：%+v", out)
	}
	if out.Reason != "model_kept_original" || !strings.Contains(out.Warning, "没有改动人格原文") {
		t.Fatalf("应提醒人工确认：reason=%q warning=%q", out.Reason, out.Warning)
	}
}

func TestCorrectPersonaWarnsWhenNewValueNotLiteral(t *testing.T) {
	// relation 改成「伙伴」，模型改用了同义说法「同行」：不算失败，但提醒确认。
	soft := strings.Replace(personaCorrectOld, "搭档", "同行", -1)
	srv, _ := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		return 0, soft
	})
	svc := &AppService{}
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: personaCorrectOld,
		Changes:    []PersonaFieldChange{{Field: "relation", Old: "搭档", New: "伙伴"}},
		APIKey:     "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out.Status != PersonaCorrectionApplied || !out.Changed || out.Fallback {
		t.Fatalf("软提醒不该拒绝修正稿：%+v", out)
	}
	if !strings.Contains(out.Warning, "新值「伙伴」") || !strings.Contains(out.Warning, "请确认") {
		t.Fatalf("warning = %q", out.Warning)
	}
}

func TestCorrectPersonaCleansMarkdownFence(t *testing.T) {
	srv, _ := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		return 0, "```markdown\n" + personaCorrectNameEdited + "\n```"
	})
	svc := &AppService{}
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: personaCorrectOld, Changes: personaCorrectNameChange(),
		APIKey: "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out.Status != PersonaCorrectionApplied || out.Persona != personaCorrectNameEdited {
		t.Fatalf("应去掉代码围栏后通过：status=%s persona=%q", out.Status, out.Persona)
	}
}

func TestCorrectPersonaAcceptsWindowsLineEndings(t *testing.T) {
	// 旧人格来自 Windows 存档（CRLF），模型按提示返回 LF；标题/保留率比较不能因此误判。
	oldCRLF := strings.ReplaceAll(personaCorrectOld, "\n", "\r\n")
	srv, _ := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		return 0, personaCorrectNameEdited
	})
	svc := &AppService{}
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: oldCRLF, Changes: personaCorrectNameChange(),
		APIKey: "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out.Status != PersonaCorrectionApplied || out.Persona != personaCorrectNameEdited || out.Fallback {
		t.Fatalf("CRLF 旧人格应正常修正：status=%s reason=%q warning=%q", out.Status, out.Reason, out.Warning)
	}
}

func TestCorrectPersonaRejectsEmptyOldPersona(t *testing.T) {
	svc := &AppService{}
	if _, err := svc.CorrectPersona(PersonaCorrectRequest{}); err == nil {
		t.Fatal("旧人格为空应报输入错误")
	}
	if _, err := svc.CorrectPersonaWithConfig("  \n\t", personaCorrectNameChange(), KernelConfig{APIKey: "k"}); err == nil {
		t.Fatal("旧人格只有空白应报输入错误")
	}
}

func TestCorrectPersonaWithConfigUsesGivenModelConfig(t *testing.T) {
	srv, mock := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		return 0, personaCorrectNameEdited
	})
	svc := &AppService{}
	out, err := svc.CorrectPersonaWithConfig(personaCorrectOld, personaCorrectNameChange(), KernelConfig{
		APIKey: "cfg-key", BaseURL: srv.URL, Model: "cfg-model",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out.Status != PersonaCorrectionApplied || out.Model != "cfg-model" {
		t.Fatalf("应使用给定配置：%+v", out)
	}
	bodies := mock.snapshotBodies()
	if len(bodies) != 1 || parsePersonaCorrectSent(t, bodies[0]).Model != "cfg-model" {
		t.Fatalf("请求里的 model 不对：%v", bodies)
	}
	if auth := mock.snapshotAuth(); len(auth) != 1 || auth[0] != "Bearer cfg-key" {
		t.Fatalf("Authorization = %v", auth)
	}
}

func TestCorrectPersonaFallbackWritesCorrectStageLog(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	srv, _ := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		return 0, personaCorrectRewrite
	})
	svc := &AppService{store: st}
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: personaCorrectOld, Changes: personaCorrectNameChange(),
		APIKey: "sk-very-secret", BaseURL: srv.URL, Model: "mock-model",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !out.Fallback {
		t.Fatalf("应回退：%+v", out)
	}
	dir := filepath.Join(st.Root, "logs", "persona_gen")
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 {
		t.Fatalf("应写一条修正失败记录：entries=%v err=%v", entries, err)
	}
	logRaw, err := os.ReadFile(filepath.Join(dir, entries[0].Name()))
	if err != nil {
		t.Fatal(err)
	}
	raw := string(logRaw)
	for _, need := range []string{`"stage": "correct"`, `"code": "over_rewritten"`, `"model": "mock-model"`} {
		if !strings.Contains(raw, need) {
			t.Fatalf("日志缺少 %q：\n%s", need, raw)
		}
	}
	if strings.Contains(raw, "sk-very-secret") {
		t.Fatalf("日志绝不能带 API Key：\n%s", raw)
	}
	// 日志只是报告：不能写进智能体目录。
	agents, err := st.Agents()
	if err != nil {
		t.Fatal(err)
	}
	if len(agents) != 0 {
		t.Fatalf("不该创建或改动智能体：%+v", agents)
	}
}

func TestPersonaChangesFromPatchFiltersAndOrders(t *testing.T) {
	oldValues := map[string]string{
		"name": "Nova", "gender": "女", "race": "亚兽人", "identity": "猫人·咖啡店店员",
		"selfName": "我", "speechFeature": "语速慢，尾音软", "relation": "搭档",
		"userNickname": "阿辰", "userTitle": "阿辰", "age": "20", "height": "165",
		"weight": "48", "likes": "猫", "supplement": "怕生", "apiKey": "sk-old",
	}
	patch := map[string]string{
		"name": " 小满 ", "gender": "女", // gender 没变
		"race": "", "identity": "书店店员", "speechFeature": "语速快，爱笑",
		"relation": "恋人", "userNickname": "阿迟", "userTitle": "哥哥",
		"age": "20", "likes": "", "supplement": "怕生",
		"apiKey": "sk-new", "baseUrl": "https://example.invalid/v1", "model": "m",
		"avatarData": "data:image/png;base64,AAAA", "style": "温柔共情", "customStyle": "x",
		"personality": "活泼", "unknownKey": "whatever",
	}
	got := PersonaChangesFromPatch(oldValues, patch)
	want := []PersonaFieldChange{
		{Field: "name", Label: "姓名", Old: "Nova", New: "小满"},
		{Field: "race", Label: "种族", Old: "亚兽人", New: ""},
		{Field: "identity", Label: "身份", Old: "猫人·咖啡店店员", New: "书店店员"},
		{Field: "speechFeature", Label: "说话特征", Old: "语速慢，尾音软", New: "语速快，爱笑"},
		{Field: "relation", Label: "关系（对方是我的）", Old: "搭档", New: "恋人"},
		{Field: "userNickname", Label: "对方昵称", Old: "阿辰", New: "阿迟"},
		{Field: "userTitle", Label: "我叫对方的称呼", Old: "阿辰", New: "哥哥"},
		{Field: "likes", Label: "喜好", Old: "猫", New: ""},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("改动清单不对：\n got=%#v\nwant=%#v", got, want)
	}
	// 空 patch / 只有非人格字段 → 空清单（不触发修正）。
	if r := PersonaChangesFromPatch(oldValues, nil); len(r) != 0 {
		t.Fatalf("nil patch 应为空：%#v", r)
	}
	if r := PersonaChangesFromPatch(oldValues, map[string]string{"apiKey": "x", "model": "y", "avatarData": "z"}); len(r) != 0 {
		t.Fatalf("非人格字段应被忽略：%#v", r)
	}
	// 旧值缺失（nil）时旧值按空处理，仍会列出改动。
	if r := PersonaChangesFromPatch(nil, map[string]string{"name": "小满"}); len(r) != 1 || r[0].Old != "" || r[0].New != "小满" {
		t.Fatalf("旧值缺省时应按未填处理：%#v", r)
	}
}

func TestPersonaIdentityValuesCoversAllKnownFields(t *testing.T) {
	a := Agent{
		Name: "Nova", SelfName: "我", Gender: "女", Race: "亚兽人", Identity: "猫人",
		SpeechFeature: "语速慢", Relation: "搭档", UserNickname: "阿辰", UserTitle: "阿辰",
		Age: "20", Height: "165", Weight: "48", Likes: "猫", Supplement: "怕生",
	}
	got := PersonaIdentityValues(a)
	for _, f := range personaCorrectFields {
		if _, ok := got[f.Field]; !ok {
			t.Fatalf("PersonaIdentityValues 缺少字段 %q", f.Field)
		}
	}
	if got["name"] != "Nova" || got["speechFeature"] != "语速慢" || got["likes"] != "猫" {
		t.Fatalf("旧值映射不对：%#v", got)
	}
	// 用 Agent 旧值 + patch 能直接接上 PersonaChangesFromPatch。
	changes := PersonaChangesFromPatch(got, map[string]string{"name": "小满", "speechFeature": "语速快", "apiKey": "x"})
	if len(changes) != 2 || changes[0].Field != "name" || changes[1].Field != "speechFeature" {
		t.Fatalf("应由 Agent 旧值算出改动：%#v", changes)
	}
}

func TestPersonaCorrectGuardHelpers(t *testing.T) {
	// 标题：数量/顺序/文字必须一致；只有旧值→新值能解释的标题变化才放行。
	changes := personaCorrectNameChange()
	if !samePersonaHeadings([]string{"我是谁", "我的性格"}, []string{"我是谁", "我的性格"}, changes) {
		t.Fatal("相同标题应通过")
	}
	if samePersonaHeadings([]string{"我是谁", "我的性格"}, []string{"我是谁"}, changes) {
		t.Fatal("少一节必须拒绝")
	}
	if samePersonaHeadings([]string{"我是谁", "我的性格"}, []string{"我是谁", "我的脾气"}, changes) {
		t.Fatal("无端改标题必须拒绝")
	}
	if !samePersonaHeadings([]string{"小兰"}, []string{"小满"}, []PersonaFieldChange{{Field: "name", Old: "小兰", New: "小满"}}) {
		t.Fatal("名字标题随 name 改动应放行")
	}
	if samePersonaHeadings([]string{"小兰"}, []string{"小满"}, []PersonaFieldChange{{Field: "likes", Old: "猫", New: "狗"}}) {
		t.Fatal("与改动无关的标题变化必须拒绝")
	}

	// 保留率：只改名字很高，整篇重写低于阈值。
	edited := personaPreservedRatio(normalizePersonaForCompare(personaCorrectOld), normalizePersonaForCompare(personaCorrectNameEdited))
	rewritten := personaPreservedRatio(normalizePersonaForCompare(personaCorrectOld), normalizePersonaForCompare(personaCorrectRewrite))
	if edited < 0.9 {
		t.Fatalf("只改名字的保留率应 >0.9，实际 %v", edited)
	}
	if !(rewritten < personaCorrectMinPreserved) {
		t.Fatalf("整篇重写的保留率应低于阈值 %v，实际 %v", personaCorrectMinPreserved, rewritten)
	}
	// 标题里的名字改动不影响正文保留率（比较时忽略空白与标题文字之外的内容）。
	if got := normalizePersonaForCompare(strings.ReplaceAll(personaCorrectStaleOld, "Nova", "小满")); got != normalizePersonaForCompare(personaCorrectStaleNew) {
		t.Fatalf("比较用的归一化应忽略空白：%q", got)
	}
}

func TestPersonaCorrectConfigDefaultsAndTrim(t *testing.T) {
	def := personaCorrectConfig(KernelConfig{})
	if def.BaseURL != defaultDeepSeekBaseURL || def.Model != defaultDeepSeekModel || def.APIKey != "" {
		t.Fatalf("默认配置不对：%+v", def)
	}
	got := personaCorrectConfig(KernelConfig{APIKey: " k ", BaseURL: " http://x/v1 ", Model: " m "})
	if got.APIKey != "k" || got.BaseURL != "http://x/v1" || got.Model != "m" {
		t.Fatalf("应去空白：%+v", got)
	}
}

func TestCorrectPersonaDetectsStaleCompoundIdentityToken(t *testing.T) {
	old := personaCorrectOld
	// 第一遍只把「咖啡店」改成「书店」，「猫人」这个旧身份词还留着。
	stale := strings.ReplaceAll(old, "咖啡店做事", "书店做事")
	// 第二遍把「亚兽人猫人」改成「普通人类」；新身份值「书店店员」是概括说法，
	// 不会逐字出现，只应给软提醒。
	good := strings.ReplaceAll(stale, "亚兽人猫人", "普通人类")
	srv, mock := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		if call == 1 {
			return 0, stale
		}
		return 0, good
	})
	svc := &AppService{}
	out, err := svc.CorrectPersona(PersonaCorrectRequest{
		OldPersona: old,
		Changes:    []PersonaFieldChange{{Field: "identity", Old: "猫人·咖啡店店员", New: "书店店员"}},
		APIKey:     "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out.Status != PersonaCorrectionApplied || out.Attempts != 2 || out.Persona != good {
		t.Fatalf("第二遍应通过：%+v", out)
	}
	if !strings.Contains(out.Warning, "新值「书店店员」") || !strings.Contains(out.Warning, "请确认") {
		t.Fatalf("新值是概括说法时应提醒确认：%q", out.Warning)
	}
	bodies := mock.snapshotBodies()
	if len(bodies) != 2 {
		t.Fatalf("应调用两次，实际 %d", len(bodies))
	}
	second := parsePersonaCorrectSent(t, bodies[1]).user()
	for _, need := range []string{"上一次输出被退回", "旧值「猫人」还在修正稿里", "新值「书店店员」"} {
		if !strings.Contains(second, need) {
			t.Fatalf("重试提示缺少 %q：\n%s", need, second)
		}
	}
}

func TestCorrectPersonaForImportUsesDraftAndPatch(t *testing.T) {
	draft := &ArchiveDraft{
		Name: "Nova", Gender: "女", Identity: "猫人·咖啡店店员", SpeechFeature: "语速慢，尾音软",
		UserNickname: "阿辰", Relation: "搭档", Persona: strings.TrimSpace(personaCorrectOld),
	}
	vals := PersonaIdentityValuesFromDraft(draft)
	if vals["name"] != "Nova" || vals["identity"] != "猫人·咖啡店店员" || vals["relation"] != "搭档" {
		t.Fatalf("草稿旧值映射不对：%#v", vals)
	}
	if PersonaIdentityValuesFromDraft(nil) != nil {
		t.Fatal("nil 草稿应返回 nil")
	}

	srv, mock := newPersonaCorrectMock(t, func(call int, body string) (int, string) {
		return 0, strings.TrimSpace(personaCorrectNameEdited)
	})
	svc := &AppService{}
	out, err := svc.CorrectPersonaForImport(draft, map[string]string{"name": "小满", "apiKey": "sk-new"}, KernelConfig{
		APIKey: "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out.Status != PersonaCorrectionApplied || out.Persona != strings.TrimSpace(personaCorrectNameEdited) {
		t.Fatalf("应把 patch 改成修正稿：%+v", out)
	}
	bodies := mock.snapshotBodies()
	if len(bodies) != 1 {
		t.Fatalf("应调用一次，实际 %d", len(bodies))
	}
	user := parsePersonaCorrectSent(t, bodies[0]).user()
	if !strings.Contains(user, "姓名：Nova → 小满") || strings.Contains(user, "apiKey") || strings.Contains(user, "sk-new") {
		t.Fatalf("只该把身份改动送进提示词：\n%s", user)
	}
	// 只改 apiKey/model 这类非人格字段：不调用模型，直接 unchanged。
	out2, err := svc.CorrectPersonaForImport(draft, map[string]string{"apiKey": "sk-new", "model": "m"}, KernelConfig{
		APIKey: "k", BaseURL: srv.URL, Model: "mock",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out2.Status != PersonaCorrectionUnchanged || out2.Reason != "no_changes" || out2.Attempts != 0 {
		t.Fatalf("非人格改动不该触发修正：%+v", out2)
	}
	if len(mock.snapshotBodies()) != 1 {
		t.Fatalf("不该再调用模型：%d", len(mock.snapshotBodies()))
	}
	if _, err := svc.CorrectPersonaForImport(nil, map[string]string{"name": "小满"}, KernelConfig{APIKey: "k"}); err == nil {
		t.Fatal("缺少草稿应报输入错误")
	}
}

// snapshotAgentDir 记录智能体目录下每个文件的内容，用于断言修正接口不改数据。
func snapshotAgentDir(t *testing.T, root string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if info.IsDir() {
			return nil
		}
		raw, rerr := os.ReadFile(path)
		if rerr != nil {
			return rerr
		}
		rel, rerr := filepath.Rel(root, path)
		if rerr != nil {
			return rerr
		}
		out[rel] = string(raw)
		return nil
	})
	if err != nil {
		t.Fatalf("遍历智能体目录失败：%v", err)
	}
	return out
}

package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// seedInboxModule 与 seedMemberModule 相同，但返回 store 里注册的第二个成员 B。
func seedInboxModule(t *testing.T, st *Store) (agentA, agentB, instance string) {
	t.Helper()
	agentA, instance = seedMemberModule(t, st)
	b, err := st.Create("小库")
	if err != nil {
		t.Fatal(err)
	}
	return agentA, b.Slug, instance
}

func TestMemberInboxDeliverValidation(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	owner, _, instance := seedInboxModule(t, st)
	st.SetKernelAgent(owner)
	mux := st.gatewayMux()

	base := map[string]any{"instance": instance, "agent": owner, "to": "msg:g1", "ref": "k-0", "text": "在"}
	cases := []struct {
		name string
		body map[string]any
		code int
		want string
	}{
		{"缺 to", map[string]any{"instance": instance, "agent": owner, "ref": "k-0", "text": "在"}, http.StatusBadRequest, "deliver 需要 to"},
		{"缺 ref", map[string]any{"instance": instance, "agent": owner, "to": "x", "text": "在"}, http.StatusBadRequest, "deliver 需要 ref 与 text"},
		{"非成员", map[string]any{"instance": instance, "agent": owner, "to": "不存在", "ref": "k-0", "text": "在"}, http.StatusBadRequest, "不是成员"},
	}
	for _, c := range cases {
		rec := memberRequest(t, mux, http.MethodPost, "/v1/modules/deliver", c.body)
		if rec.Code != c.code || !strings.Contains(rec.Body.String(), c.want) {
			t.Fatalf("%s: %d %s", c.name, rec.Code, rec.Body.String())
		}
	}

	// 关动作权限 → 投递 403。
	_ = st.SetFunctionPermission("evt", instance, "actions", false)
	rec := memberRequest(t, mux, http.MethodPost, "/v1/modules/deliver", base)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "动作权限未开启") {
		t.Fatalf("关动作权限应 403：%d %s", rec.Code, rec.Body.String())
	}
	_ = st.SetFunctionPermission("evt", instance, "actions", true)
}

func TestMemberInboxTwoRounds(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	owner, other, instance := seedInboxModule(t, st)
	st.SetKernelAgent(owner) // 内核里只有 owner，other 不在场
	mux := st.gatewayMux()

	// 第一轮：A 投给不在场的 B。
	rec := memberRequest(t, mux, http.MethodPost, "/v1/modules/deliver", map[string]any{
		"instance": instance, "agent": owner, "to": other, "ref": "k-1", "text": "今晚你来吗",
	})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"unread":1`) {
		t.Fatalf("deliver A→B：%d %s", rec.Code, rec.Body.String())
	}

	// B 读收件箱：一条未读，内容与引用号都在。
	rec = memberRequest(t, mux, http.MethodGet, "/v1/modules/inbox?instance="+instance+"&agent="+other, nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "今晚你来吗") || !strings.Contains(rec.Body.String(), "k-1") {
		t.Fatalf("B inbox：%d %s", rec.Code, rec.Body.String())
	}

	// mark=1 读走：再查未读为 0，条目变已读。
	rec = memberRequest(t, mux, http.MethodGet, "/v1/modules/inbox?instance="+instance+"&agent="+other+"&mark=1", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"unread":0`) {
		t.Fatalf("mark：%d %s", rec.Code, rec.Body.String())
	}
	rec = memberRequest(t, mux, http.MethodGet, "/v1/modules/inbox?instance="+instance+"&agent="+other, nil)
	if !strings.Contains(rec.Body.String(), `"read":true`) {
		t.Fatalf("读后应标已读：%s", rec.Body.String())
	}

	// 第二轮：B 回到 A。绑定模组只有主人能发言，这里改成共享群（共享类 + 无主人 + 有成员）。
	path := filepath.Join(st.ModuleDir("evt"), "module.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var manifest map[string]any
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatal(err)
	}
	manifest["framework"] = map[string]any{"type": "shared-common"}
	out, _ := json.MarshalIndent(manifest, "", "  ")
	if err := os.WriteFile(path, out, 0o644); err != nil {
		t.Fatal(err)
	}
	bindings := st.loadBindings()
	b := bindings["evt"]
	b.Agent = ""
	b.Members = []string{owner, other}
	bindings["evt"] = b
	if err := st.saveBindings(bindings); err != nil {
		t.Fatal(err)
	}
	rec = memberRequest(t, mux, http.MethodPost, "/v1/modules/deliver", map[string]any{
		"instance": instance, "agent": other, "to": owner, "ref": "k-2", "text": "来，刚看到",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("deliver B→A：%d %s", rec.Code, rec.Body.String())
	}
	rec = memberRequest(t, mux, http.MethodGet, "/v1/modules/inbox?instance="+instance+"&agent="+owner, nil)
	if !strings.Contains(rec.Body.String(), "来，刚看到") || !strings.Contains(rec.Body.String(), other) {
		t.Fatalf("A inbox：%s", rec.Body.String())
	}
}

func TestMemberInboxPreamble(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	owner, other, instance := seedInboxModule(t, st)
	st.SetKernelAgent(owner)
	mux := st.gatewayMux()
	// 记住 B 的「上次内容」，投递时应作为回补首句带上；读走后清掉。
	st.noteMemberLine("evt", other, "上次说到一半的那句")
	entry, _, err := st.DeliverToMember("evt", owner, other, "k-9", "继续说")
	if err != nil {
		t.Fatal(err)
	}
	if entry.Preamble != "上次说到一半的那句" {
		t.Fatalf("回补首句缺失：%+v", entry)
	}
	rec := memberRequest(t, mux, http.MethodGet, "/v1/modules/inbox?instance="+instance+"&agent="+other+"&mark=1", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("mark：%d %s", rec.Code, rec.Body.String())
	}
	if got := st.peekMemberLine("evt", other); got != "" {
		t.Fatalf("读走后线索应清掉：%q", got)
	}
}

func TestMemberInboxPersists(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	owner, other, _ := seedInboxModule(t, st)
	st.SetKernelAgent(owner)
	if _, _, err := st.DeliverToMember("evt", owner, other, "k-7", "落盘这句"); err != nil {
		t.Fatal(err)
	}
	st2 := &Store{Root: root}
	entries, unread, err := st2.InboxEntries(other, false)
	if err != nil || len(entries) != 1 || unread != 1 || entries[0].Text != "落盘这句" {
		t.Fatalf("重启后收件箱不对：%+v unread=%d err=%v", entries, unread, err)
	}
}

func TestMemberInboxCapsAt200(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	owner, other, _ := seedInboxModule(t, st)
	st.SetKernelAgent(owner)
	for i := 0; i < inboxPerAgent+5; i++ {
		if _, _, err := st.DeliverToMember("evt", owner, other, fmt.Sprintf("k-%d", i), fmt.Sprintf("第 %d 条", i)); err != nil {
			t.Fatal(err)
		}
	}
	entries, _, err := st.InboxEntries(other, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != inboxPerAgent {
		t.Fatalf("应收敛到 %d 条：%d", inboxPerAgent, len(entries))
	}
	if !strings.Contains(entries[len(entries)-1].Text, "第 204 条") {
		t.Fatalf("应保留最新一条：%q", entries[len(entries)-1].Text)
	}
	_ = time.Now()
}

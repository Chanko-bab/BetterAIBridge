package main

import (
	"strings"
	"testing"
	"time"
)

func chatEvent(seq int64, at time.Time, actor string) HubEvent {
	return HubEvent{
		Seq: seq, At: at.Format("2006-01-02 15:04"),
		Function: FuncChat, Actor: actor, Source: "chat", Text: "……",
	}
}

func TestReflectDue(t *testing.T) {
	now := time.Now()
	reply := chatEvent(7, now.Add(-3*time.Minute), ActorAgent)
	earlierUser := chatEvent(6, now.Add(-4*time.Minute), ActorUser)

	cases := []struct {
		name    string
		events  []HubEvent
		state   reflectState
		want    bool
		comment string
	}{
		{"空时间线", nil, reflectState{}, false, "没说过话"},
		{"刚说完一分钟", []HubEvent{earlierUser, chatEvent(7, now.Add(-time.Minute), ActorAgent)}, reflectState{}, false, "不满两分钟"},
		{"沉默三分钟", []HubEvent{earlierUser, reply}, reflectState{}, true, "正常触发"},
		{"对方又说话了", []HubEvent{reply, chatEvent(8, now.Add(-time.Minute), ActorUser)}, reflectState{}, false, "不是沉默"},
		{"这条已经想过", []HubEvent{earlierUser, reply}, reflectState{LastReplySeq: 7}, false, "一条回复只反思一次"},
		{"冷却期内", []HubEvent{earlierUser, reply}, reflectState{LastAt: now.Add(-2 * time.Minute).Unix()}, false, "十分钟冷却"},
		{"冷却已过", []HubEvent{earlierUser, reply}, reflectState{LastAt: now.Add(-11 * time.Minute).Unix()}, true, "可以再说一句"},
	}
	for _, c := range cases {
		seq, ok := reflectDue(c.events, c.state, now)
		if ok != c.want {
			t.Errorf("%s: due=%v want %v（%s）", c.name, ok, c.want, c.comment)
		}
		if ok && seq != 7 {
			t.Errorf("%s: seq=%d want 7", c.name, seq)
		}
	}
}

// 状态已不是 reflectDue 的输入。用生产可达的 reflectOnce 证明：Busy 时沉默
// 三分钟仍会通过判定并推进 LastReplySeq（无 Key 分支只记进度、不调模型）；
// 若旧的「非在线不反思」还在，LastReplySeq 会保持 0。
func TestReflectOnceNotGatedByBusyPresence(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	now := time.Now()
	if ok, _ := k.record(HubEvent{
		At:       now.Add(-3 * time.Minute).Format("2006-01-02 15:04"),
		Function: FuncChat, Actor: ActorAgent, Text: "……", Source: "chat", Memory: MemorySkip,
	}); !ok {
		t.Fatal("写入聊天事件失败")
	}
	if err := savePresence(k.agentDir, PresenceBusy, "panel", now); err != nil {
		t.Fatal(err)
	}
	if k.reflectOnce() {
		t.Fatal("无 Key 时不应真正产出反思")
	}
	if st := loadReflect(k.agentDir); st.LastReplySeq == 0 {
		t.Fatal("Busy 状态不应再拦住 reflectDue（LastReplySeq 未推进）")
	}
}

// 非聊天事件（上线、状态、时间感）不能被当成"对方说过话"。
func TestReflectCandidateOnlyChat(t *testing.T) {
	now := time.Now()
	events := []HubEvent{
		chatEvent(3, now.Add(-5*time.Minute), ActorAgent),
		{Seq: 4, At: now.Add(-4 * time.Minute).Format("2006-01-02 15:04"), Function: FuncPresence, Actor: ActorUser, Source: "presence", Text: "上线了"},
		{Seq: 5, At: now.Add(-3 * time.Minute).Format("2006-01-02 15:04"), Function: FuncBrain, Actor: ActorAgent, Source: "time", Text: "距离上一次和对方说话已经 3 小时。"},
	}
	seq, _, ok := reflectCandidate(events)
	if !ok || seq != 3 {
		t.Fatalf("应只看聊天事件，got seq=%d ok=%v", seq, ok)
	}
}

func TestSanitizeReflection(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"「对方没回，我还有点话没说完。」", "对方没回，我还有点话没说完。"},
		{"  我\n在等  ", "我在等"},
		{"你还不说话", ""},
		{"她大概忙吧", ""},
		{"TA 不想理我", ""},
		{strings.Repeat("我", 60), strings.Repeat("我", reflectBudget)},
		{"```json {\"anger\": 2.0, \"anxiety\": 0.0}\n```", ""},
		{"{\"anger\": 2.0, \"anxiety\": 0.0}", ""},
		{"{\"line\":\"我有点在意。\",\"reason\":-1}", "我有点在意。"},
	}
	for _, c := range cases {
		if got := sanitizeReflection(c.in); got != c.want {
			t.Errorf("sanitizeReflection(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestCorruptSelfExciteLineIsHidden(t *testing.T) {
	a := Agent{Name: "库容", UserNickname: "琛柯"}
	bad := HubEvent{
		At: "2026-12-22 18:17", Format: InfoFormatV2, Function: FuncBrain, Actor: ActorAgent,
		Source: "self", Text: "```json { \"anger\": 2.0, \"anxiety\": 0.0, ",
	}
	if line := bad.LineWith(a); line != "" {
		t.Fatalf("corrupt self-excite line leaked: %q", line)
	}
	good := bad
	good.Text = "对方问得这么直，我得留半截话不说满。"
	if line := good.LineWith(a); !strings.Contains(line, "[BAB][思考][我]：") {
		t.Fatalf("normal self-excite line hidden: %q", line)
	}
}

func TestReflectStateRoundTrip(t *testing.T) {
	dir := t.TempDir()
	saveReflect(dir, reflectState{LastReplySeq: 42, LastAt: 1234567890})
	got := loadReflect(dir)
	if got.LastReplySeq != 42 || got.LastAt != 1234567890 {
		t.Fatalf("round trip = %+v", got)
	}
}

func TestUnwrapModelJSON(t *testing.T) {
	cases := []struct{ in, want string }{
		{`{"output":"对方应得那么轻，我是不是该安静退到一边。"}`, "对方应得那么轻，我是不是该安静退到一边。"},
		{"```json\n{\"line\":\"我在等对方。\"}\n```", "我在等对方。"},
		{"我就在这儿。", "我就在这儿。"},
		{`{"changes":{"joy":1}}`, `{"changes":{"joy":1}}`},
		{`{"output":""}`, `{"output":""}`},
	}
	for _, c := range cases {
		if got := unwrapModelJSON(c.in); got != c.want {
			t.Fatalf("unwrap(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

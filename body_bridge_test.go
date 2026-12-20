package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func sampleBodyReport() BodyReport {
	return BodyReport{
		Snapshot: BodySnapshot{
			Spirit:   "neutral",
			Profile:  "anime",
			Takeover: "none",
			Face:     "",
		},
		Vocabulary: BodyVocabulary{
			Spirits: []BodyVocabEntry{
				{Kind: "spirit", ID: "neutral", Label: "自然", Aliases: []string{"平常"}},
				{Kind: "spirit", ID: "confident", Label: "自信", Aliases: []string{"挺直"}},
			},
			Forms: []BodyVocabEntry{
				{Kind: "form", ID: "look_away", Label: "移开视线", FromSpirit: "neutral", ToSpirit: "confident", Legacy: true},
			},
			Actions: []BodyVocabEntry{
				{Kind: "action", ID: "glance_left", Label: "移开视线", Aliases: []string{"移开视线"}},
				{Kind: "action", ID: "small_nod", Label: "轻点头", Aliases: []string{"轻点头"}},
			},
			Faces: []BodyVocabEntry{
				{Kind: "face", ID: "soft_smile", Label: "浅笑", Aliases: []string{"微笑"}},
			},
			Assets: []BodyVocabEntry{
				{Kind: "expr", ID: "smile", Label: "微笑", Play: "toggle"},
				{Kind: "motion", ID: "wave", Label: "挥手", Play: "once"},
			},
		},
	}
}

func newBodyTestKernel(t *testing.T, snapshot BodySnapshot) *Kernel {
	t.Helper()
	k := &Kernel{body: NewBodyContext()}
	report := sampleBodyReport()
	report.Snapshot = snapshot
	if !k.BodyReport(report) && report.Event != nil {
		t.Fatal("带事件的报告应应用到身体槽")
	}
	return k
}

func TestBodyReportStoresStateAndAppliesEvent(t *testing.T) {
	k := &Kernel{body: NewBodyContext()}
	report := sampleBodyReport()
	report.Snapshot.Spirit = "confident"
	report.Event = &BodyEvent{ID: "action:stand_tall", Label: "自信地挺直了身子。"}
	if !k.BodyReport(report) {
		t.Fatal("真实形事件应被 BodyContext 接受")
	}
	state := k.BodyState()
	if state["loaded"] != true {
		t.Fatalf("loaded 应为 true：%+v", state)
	}
	snapshot := state["snapshot"].(BodySnapshot)
	if snapshot.Spirit != "confident" {
		t.Fatalf("快照未保存：%+v", snapshot)
	}
	slots := state["slots"].(map[string]string)
	if slots["newer"] != "自信地挺直了身子。" || slots["older"] != "" {
		t.Fatalf("两槽不对：%+v", slots)
	}
}

func TestBodyReportRecordsBodyEvent(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	report := sampleBodyReport()
	report.Event = &BodyEvent{ID: "action:small_nod", Label: "高兴地点了点头。", Scene: "房间"}
	before := len(k.hub.Recent(100))
	if !k.BodyReport(report) {
		t.Fatal("首个事件应生效")
	}
	state := k.BodyState()
	lines := state["slots"].(map[string]string)
	if lines["newer"] != "高兴地点了点头。" {
		t.Fatalf("missing line: %+v", lines)
	}
	events := k.hub.Recent(100)
	if len(events) != before+1 {
		t.Fatalf("应写入一条 [身体] Hub 事件，得到 %d 条", len(events)-before)
	}
	last := events[len(events)-1]
	if last.Function != FuncBody || last.Text != "高兴地点了点头。" || last.Actor != ActorAgent ||
		last.Knowledge != KnowledgeInteroception || last.Memory != MemorySkip ||
		last.Source != "body" || last.Intent != IntentHint {
		t.Fatalf("Hub 事件字段不对：%+v", last)
	}
	// 2 秒内同 id 被合并，不应重复写 Hub。
	if k.BodyReport(report) {
		t.Fatal("重复事件应被合并")
	}
	if got := len(k.hub.Recent(100)); got != before+1 {
		t.Fatalf("被合并事件不应写 Hub，当前 %d", got)
	}
}

// 非形变化（换神/风格/表情/姿态/档位/说话/清空/上线）只同步快照与词表，
// 不进入身体槽，也不产生任何 [身体] Hub 行；真实形事件才写入。
func TestBodyReportDropsNonShapeEvents(t *testing.T) {
	nonShape := []BodyEvent{
		{ID: "spirit:calm", Label: "换成平静（状态）的神情"},
		{ID: "spirit:joy", Label: "换成喜悦的神情"},
		{ID: "spirit:confident", Label: "摆出自信的姿态"},
		{ID: "style:playful", Label: "换了个姿态"},
		{ID: "lower:joy_expr_pleasing", Label: "换成喜悦·抬眼陪笑的神情"},
		{ID: "face:soft_smile", Label: "浅笑"},
		{ID: "face:none", Label: "收起了表情"},
		{ID: "expr:smile", Label: "做出微笑的表情"},
		{ID: "expr:none", Label: "收起了表情"},
		{ID: "motion:wave", Label: "做了个动作"},
		{ID: "speech:on", Label: "开始说话"},
		{ID: "profile:realistic", Label: "换了个状态"},
		{ID: "action:none", Label: "收起了动作"},
		{ID: "action:off", Label: "停止动作"},
		{ID: "form:none", Label: "收起了形"},
		{ID: "", Label: "上线了"},
		{ID: "上线了", Label: "上线了"},
		{ID: "action:", Label: "空动作"},
		{ID: "form:   ", Label: "空形"},
		{ID: "action: small_nod", Label: "带空格的形"},
		{ID: "action:small_nod extra", Label: "带空格的形"},
	}
	for _, ev := range nonShape {
		k := newTestKernel(t, "阿辰")
		beforeHub := len(k.hub.Recent(1000))
		olderBefore, newerBefore := k.body.Slots()
		report := sampleBodyReport()
		report.Snapshot.Spirit = "calm"
		report.Event = &BodyEvent{ID: ev.ID, Label: ev.Label, Scene: ev.Scene}
		if k.BodyReport(report) {
			t.Errorf("非形事件不应被接受：%+v", ev)
		}
		if got := len(k.hub.Recent(1000)); got != beforeHub {
			t.Errorf("非形事件不应写 Hub（%+v）：新增 %d 条", ev, got-beforeHub)
		}
		older, newer := k.body.Slots()
		if older != olderBefore || newer != newerBefore {
			t.Errorf("非形事件不应进身体槽（%+v）：(%q,%q) -> (%q,%q)", ev, olderBefore, newerBefore, older, newer)
		}
		state := k.BodyState()
		if state["loaded"] != true {
			t.Errorf("非形报告仍应保存 loaded：%+v", ev)
		}
		if snap := state["snapshot"].(BodySnapshot); snap.Spirit != "calm" {
			t.Errorf("非形报告仍应同步快照：%+v -> %+v", ev, snap)
		}
	}
}

func TestBodyReportAcceptsOnlyActionOrStaticFormAsShape(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	before := len(k.hub.Recent(1000))
	for i, ev := range []BodyEvent{
		{ID: "action:small_nod", Label: "高兴地点了点头。"},
		{ID: "form:stand_tall", Label: "自信地挺直了身子。"},
		{ID: "ACTION:float_down", Label: "失落地垂头。"},
	} {
		report := sampleBodyReport()
		ev.Scene = "房间"
		ev.At = time.Now().Add(time.Duration(i) * 3 * time.Second)
		report.Event = &ev
		if !k.BodyReport(report) {
			t.Fatalf("真实形事件应被接受：%+v", ev)
		}
	}
	if got := len(k.hub.Recent(1000)); got != before+3 {
		t.Fatalf("三条真实形事件应写三条 Hub，实际新增 %d", got-before)
	}
	older, newer := k.body.Slots()
	if older != "自信地挺直了身子。" || newer != "失落地垂头。" {
		t.Fatalf("身体槽应保留最近两条形：(%q,%q)", older, newer)
	}
}

func TestKernelBodyEventOnlyAcceptsShape(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	if k.BodyEvent(BodyEvent{ID: "spirit:calm", Label: "换成平静（状态）的神情"}) {
		t.Fatal("换神不是形，不应进入身体上下文")
	}
	if k.BodyEvent(BodyEvent{ID: "action:small_nod", Label: "   "}) {
		t.Fatal("空文案不应进入身体上下文")
	}
	if !k.BodyEvent(BodyEvent{ID: "action:small_nod", Label: "高兴地点了点头。"}) {
		t.Fatal("真实形事件应进入身体上下文")
	}
}

func TestBodyVocabularyPromptGateAndCurrentSpirit(t *testing.T) {
	k := newBodyTestKernel(t, BodySnapshot{Spirit: "neutral", Profile: "anime", Takeover: "none"})
	if got := k.BodyVocabularyPrompt("今天天气怎么样"); got != "" {
		t.Fatalf("普通聊天不应注入词表：%q", got)
	}
	got := k.BodyVocabularyPrompt("你能做个动作吗")
	if got == "" {
		t.Fatal("动作类问题应注入词表")
	}
	for _, want := range []string{"神", "自然", "confident", "移开视线", "soft_smile", "smile", "wave"} {
		if !strings.Contains(got, want) {
			t.Fatalf("词表缺少 %q：%s", want, got)
		}
	}
	if strings.Contains(got, "look_away") {
		t.Fatalf("旧形不应在提示词中重复列举：%s", got)
	}
	if utf8.RuneCountInString(got) > bodyVocabPromptBudgetRunes {
		t.Fatalf("词表超预算：%d", utf8.RuneCountInString(got))
	}

	// 当前神变成 confident 后，只能从 neutral 进入的形不应再列出。
	report := sampleBodyReport()
	report.Snapshot.Spirit = "confident"
	k.BodyReport(report)
	got = k.BodyVocabularyPrompt("现在什么姿态")
	if !strings.Contains(got, "当前神可进入的形：（无）") {
		t.Fatalf("当前神不匹配时形的列表应为空：%s", got)
	}
}

func TestDispatchBodyCommandValidationAndProfile(t *testing.T) {
	k := newBodyTestKernel(t, BodySnapshot{Spirit: "neutral", Profile: "anime", Takeover: "none"})
	var emitted []BodyCommand
	k.SetBodyEmitter(func(cmd BodyCommand) { emitted = append(emitted, cmd) })

	// 别名归一化为正式 id。
	if ok, reason := k.DispatchBodyCommand(BodyCommand{Kind: "spirit", ID: "挺直", Priority: 2, Source: "emotion"}); !ok {
		t.Fatalf("别名 spirit 应通过：%s", reason)
	}
	if emitted[0].ID != "confident" {
		t.Fatalf("spirit 别名未归一化：%+v", emitted[0])
	}
	if ok, _ := k.DispatchBodyCommand(BodyCommand{Kind: "spirit", ID: "ghost", Priority: 2}); ok {
		t.Fatal("未知 spirit 应拒绝")
	}
	if getBodyLastReject(k) == "" {
		t.Fatal("拒绝原因未记录")
	}

	// 形要求当前神匹配；清空形永远允许。
	if ok, _ := k.DispatchBodyCommand(BodyCommand{Kind: "form", ID: "look_away", Priority: 2}); !ok {
		t.Fatal("当前 neutral 进入 look_away 应通过")
	}
	if ok, _ := k.DispatchBodyCommand(BodyCommand{Kind: "form", ID: "none", Priority: 2}); !ok {
		t.Fatal("清空形应允许")
	}

	// 表情/动作的 play 类型必须与指令类型一致。
	if ok, _ := k.DispatchBodyCommand(BodyCommand{Kind: "expr", ID: "wave", Priority: 2}); ok {
		t.Fatal("once 动作不能当表情")
	}
	if ok, _ := k.DispatchBodyCommand(BodyCommand{Kind: "motion", ID: "smile", Priority: 2}); ok {
		t.Fatal("toggle 表情不能当动作")
	}
	if ok, _ := k.DispatchBodyCommand(BodyCommand{Kind: "expr", ID: "smile", Priority: -3}); !ok || emitted[len(emitted)-1].Priority != 0 {
		t.Fatalf("优先级 <0 应夹到 0：ok=%v last=%+v", ok, emitted[len(emitted)-1])
	}
	if ok, _ := k.DispatchBodyCommand(BodyCommand{Kind: "motion", ID: "wave", Priority: 9}); !ok || emitted[len(emitted)-1].Priority != 3 {
		t.Fatalf("优先级 >3 应夹到 3：ok=%v last=%+v", ok, emitted[len(emitted)-1])
	}

	// 主动机不能改档位，自动源可以。
	if ok, reason := k.DispatchBodyCommand(BodyCommand{Kind: "profile", ID: "realistic", Source: "active"}); ok || reason == "" {
		t.Fatalf("主动机改档位应拒绝：ok=%v reason=%q", ok, reason)
	}
	if ok, reason := k.DispatchBodyCommand(BodyCommand{Kind: "profile", ID: "realistic", Source: "emotion"}); !ok {
		t.Fatalf("自动源改档位应允许：%s", reason)
	}
	if ok, _ := k.DispatchBodyCommand(BodyCommand{Kind: "profile", ID: "unknown", Source: "emotion"}); ok {
		t.Fatal("未知档位应拒绝")
	}

	// 没有渲染器时，校验通过也返回失败。
	k.SetBodyEmitter(nil)
	if ok, reason := k.DispatchBodyCommand(BodyCommand{Kind: "face", ID: "微笑", Priority: 2}); ok || reason == "" {
		t.Fatalf("缺少 emitter 应失败：ok=%v reason=%q", ok, reason)
	}
}

func TestBodyLowerSpiritVocabularyAndCommand(t *testing.T) {
	k := &Kernel{body: NewBodyContext()}
	report := BodyReport{
		Snapshot: BodySnapshot{
			Spirit: "joy", Style: "playful", EmotionSpirit: "joy",
			LowerSpirits: []string{"joy_expr_playful"}, Profile: "anime", Takeover: "none",
		},
		Vocabulary: BodyVocabulary{
			Spirits: []BodyVocabEntry{
				{Kind: "spirit", ID: "joy", Label: "喜悦", Aliases: []string{"开心"}},
				{Kind: "spirit", ID: "calm", Label: "平静"},
			},
			Styles: []BodyVocabEntry{{Kind: "style", ID: "playful", Label: "调皮"}},
			LowerSpirits: []BodyVocabEntry{
				{Kind: "lower", ID: "joy_expr_playful", Label: "喜悦·俏皮的表情", Aliases: []string{"俏皮"}},
				{Kind: "lower", ID: "joy_expr_pleasing", Label: "喜悦·抬眼陪笑的表情"},
			},
			Forms:  []BodyVocabEntry{},
			Faces:  []BodyVocabEntry{},
			Assets: []BodyVocabEntry{},
		},
	}
	k.BodyReport(report)
	state := k.BodyState()
	vocab := state["vocabulary"].(BodyVocabulary)
	if len(vocab.LowerSpirits) != 2 || vocab.LowerSpirits[0].Kind != "lower" {
		t.Fatalf("lowerSpirits 词表未保存：%+v", vocab.LowerSpirits)
	}
	prompt := k.BodyVocabularyPrompt("换个表情")
	for _, want := range []string{"下位神", "喜悦", "风格=调皮", "喜悦·俏皮的表情", "joy_expr_playful"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("提示词缺少 %q：%s", want, prompt)
		}
	}
	var emitted []BodyCommand
	k.SetBodyEmitter(func(cmd BodyCommand) { emitted = append(emitted, cmd) })
	if ok, reason := k.DispatchBodyCommand(BodyCommand{Kind: "lower", ID: "俏皮", Priority: 2}); !ok {
		t.Fatalf("lower 别名应通过：%s", reason)
	}
	if len(emitted) != 1 || emitted[0].Kind != "lower" || emitted[0].ID != "joy_expr_playful" {
		t.Fatalf("lower 未归一化/发出：%+v", emitted)
	}
	if ok, _ := k.DispatchBodyCommand(BodyCommand{Kind: "lower", ID: "missing", Priority: 2}); ok {
		t.Fatal("未知 lower 应拒绝")
	}
}

func TestBodyActionAndSpeechVocabularyAndCommand(t *testing.T) {
	k := &Kernel{body: NewBodyContext()}
	report := sampleBodyReport()
	report.Vocabulary.Actions = []BodyVocabEntry{
		{Kind: "action", ID: "small_nod", Label: "轻点头", Aliases: []string{"轻点头"}},
		{Kind: "action", ID: "deep_nod", Label: "深点头", Aliases: []string{"郑重颔首"}},
	}
	report.Vocabulary.Speech = []BodyVocabEntry{
		{Kind: "speech", ID: "on", Label: "开始说话"},
		{Kind: "speech", ID: "off", Label: "停止说话"},
	}
	k.BodyReport(report)
	state := k.BodyState()
	vocab := state["vocabulary"].(BodyVocabulary)
	if len(vocab.Actions) != 2 || vocab.Actions[0].Kind != "action" {
		t.Fatalf("action 词表未保存：%+v", vocab.Actions)
	}
	if len(vocab.Speech) != 2 {
		t.Fatalf("speech 词表未保存：%+v", vocab.Speech)
	}
	prompt := k.BodyVocabularyPrompt("做个动作")
	for _, want := range []string{"形库动作", "轻点头", "small_nod", "说话形"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("提示词缺少 %q：%s", want, prompt)
		}
	}
	var emitted []BodyCommand
	k.SetBodyEmitter(func(cmd BodyCommand) { emitted = append(emitted, cmd) })
	if ok, reason := k.DispatchBodyCommand(BodyCommand{Kind: "action", ID: "轻点头", Priority: 2}); !ok {
		t.Fatalf("action 中文别名应通过：%s", reason)
	}
	if ok, reason := k.DispatchBodyCommand(BodyCommand{Kind: "action", ID: "郑重颔首", Priority: 2}); !ok {
		t.Fatalf("action 别名应通过：%s", reason)
	}
	if ok, reason := k.DispatchBodyCommand(BodyCommand{Kind: "action", ID: "small_nod", Priority: 2}); !ok {
		t.Fatalf("action 应通过：%s", reason)
	}
	if ok, reason := k.DispatchBodyCommand(BodyCommand{Kind: "action", ID: "none", Priority: 2}); !ok {
		t.Fatalf("action 结束应通过：%s", reason)
	}
	if ok, reason := k.DispatchBodyCommand(BodyCommand{Kind: "speech", ID: "on", Priority: 0}); !ok {
		t.Fatalf("speech on 应通过：%s", reason)
	}
	if ok, reason := k.DispatchBodyCommand(BodyCommand{Kind: "speech", ID: "off", Priority: 0}); !ok {
		t.Fatalf("speech off 应通过：%s", reason)
	}
	if ok, _ := k.DispatchBodyCommand(BodyCommand{Kind: "speech", ID: "maybe", Priority: 0}); ok {
		t.Fatal("未知 speech 应拒绝")
	}
	if ok, _ := k.DispatchBodyCommand(BodyCommand{Kind: "action", ID: "missing", Priority: 2}); ok {
		t.Fatal("未知 action 应拒绝")
	}
	if len(emitted) < 5 {
		t.Fatalf("应发出 action/speech 命令：%+v", emitted)
	}
}

func getBodyLastReject(k *Kernel) string {
	k.bodyMu.Lock()
	defer k.bodyMu.Unlock()
	return k.bodyLastReject
}

func TestParseReplyBody(t *testing.T) {
	cases := []struct {
		name, reply, clean, kind, id string
	}{
		{
			name:  "最后单独一行",
			reply: "我转过去一点。\n<<body:form:look_away>>",
			clean: "我转过去一点。",
			kind:  "form", id: "look_away",
		},
		{
			name:  "行内标记只删标记不取指令",
			reply: "我笑了笑 <<body:face:blush>> 没说话",
			clean: "我笑了笑  没说话",
		},
		{
			name:  "只有标记不会发空气泡",
			reply: "<<body:spirit:confident>>",
			clean: "<<body:spirit:confident>>",
		},
		{
			name:  "同一行两个标记不算",
			reply: "嗯。\n<<body:spirit:confident>> <<body:face:blush>>",
			clean: "嗯。",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			clean, kind, id := parseReplyBody(tc.reply)
			if clean != tc.clean || kind != tc.kind || id != tc.id {
				t.Fatalf("got clean=%q kind=%q id=%q, want clean=%q kind=%q id=%q",
					clean, kind, id, tc.clean, tc.kind, tc.id)
			}
		})
	}
}

func TestBodyEndpointsAndCORS(t *testing.T) {
	k := newBodyTestKernel(t, BodySnapshot{Spirit: "neutral", Profile: "anime", Takeover: "none"})
	body, err := json.Marshal(sampleBodyReport())
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/body/report", bytes.NewReader(body))
	rr := httptest.NewRecorder()
	k.handleBodyReport(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("POST /body/report = %d %s", rr.Code, rr.Body.String())
	}
	if got := rr.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Fatalf("ACAO = %q", got)
	}

	opt := httptest.NewRequest(http.MethodOptions, "/body/report", nil)
	orr := httptest.NewRecorder()
	k.handleBodyReport(orr, opt)
	if orr.Code != http.StatusNoContent {
		t.Fatalf("OPTIONS /body/report = %d", orr.Code)
	}
	if orr.Header().Get("Access-Control-Allow-Methods") == "" {
		t.Fatal("预检缺少 Allow-Methods")
	}

	stateReq := httptest.NewRequest(http.MethodGet, "/body/state", nil)
	srr := httptest.NewRecorder()
	k.handleBodyState(srr, stateReq)
	if srr.Code != http.StatusOK {
		t.Fatalf("GET /body/state = %d", srr.Code)
	}
	var payload struct {
		OK   bool           `json:"ok"`
		Body map[string]any `json:"body"`
	}
	if err := json.Unmarshal(srr.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if !payload.OK || payload.Body["loaded"] != true {
		t.Fatalf("state 内容不对：%s", srr.Body.String())
	}
}

func TestLegacyGodCommandAcceptedAsSpirit(t *testing.T) {
	k := newBodyTestKernel(t, BodySnapshot{Spirit: "neutral", Profile: "anime", Takeover: "none"})
	var emitted []BodyCommand
	k.SetBodyEmitter(func(cmd BodyCommand) { emitted = append(emitted, cmd) })
	if ok, reason := k.DispatchBodyCommand(BodyCommand{Kind: "god", ID: "挺直", Priority: 2}); !ok {
		t.Fatalf("入站旧 god 命令应被兼容：%s", reason)
	}
	if len(emitted) != 1 || emitted[0].Kind != "spirit" || emitted[0].ID != "confident" {
		t.Fatalf("旧命令规范化失败：%+v", emitted)
	}
}

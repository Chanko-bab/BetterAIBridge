package main

import (
	"os"
	"regexp"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestBodyContextKeepsTwoFixedLines(t *testing.T) {
	b := NewBodyContext()
	at := time.Date(2026, 12, 20, 10, 0, 0, 0, time.Local)
	b.Apply(BodyEvent{ID: "1", Scene: "房间", Label: "站得挺直", At: at})
	b.Apply(BodyEvent{ID: "2", Scene: "窗边", Label: "歪头", At: at.Add(3 * time.Second)})
	b.Apply(BodyEvent{ID: "3", Scene: "房间", Label: "轻点头", At: at.Add(6 * time.Second)})
	want := "[10:00][窗边][身体][我]：歪头\n[10:00][房间][身体][我]：轻点头"
	if got := b.PromptBlock(); got != want {
		t.Fatalf("got %q want %q", got, want)
	}
	recent := b.Recent()
	if len(recent) != 2 || recent[0].Scene != "窗边" || recent[1].Label != "轻点头" {
		t.Fatalf("recent = %+v", recent)
	}
}

func TestBodyFunctionIsHintOnlyAndNoMemory(t *testing.T) {
	spec, ok := functionSpecFor(FuncBody)
	if !ok || spec.DisplayName != "身体" || spec.Memory != MemorySkip || spec.DefaultIntent != IntentHint {
		t.Fatalf("body function spec wrong: %+v ok=%v", spec, ok)
	}
	hasHintOnly := false
	for _, c := range spec.Capabilities {
		if c == CapHintOnly {
			hasHintOnly = true
		}
	}
	if !hasHintOnly {
		t.Fatalf("body function must be hint_only: %+v", spec)
	}
	if _, in := memRoundFunctions[FuncBody]; in {
		t.Fatal("body must not enter LiveWindow")
	}
}

func TestBodyLiveWindowExcludesBodyEvents(t *testing.T) {
	now := time.Date(2026, 12, 20, 14, 30, 0, 0, time.Local)
	at := now.Add(-time.Minute).Format("2006-01-02 15:04")
	events := []HubEvent{
		{At: at, Function: FuncBody, Actor: ActorAgent, Text: "轻点头", Visibility: VisibilityAgent},
		{At: at, Function: FuncChat, Actor: ActorUser, Text: "你好呀", Visibility: VisibilityAgent},
	}
	got, _ := NewMemLayers(t.TempDir()).LiveWindow(events, Agent{Name: "小兰", UserNickname: "阿辰"}, now)
	if strings.Contains(got, "轻点头") {
		t.Fatalf("body event leaked into LiveWindow: %q", got)
	}
	if !strings.Contains(got, "你好呀") {
		t.Fatalf("user chat missing from LiveWindow: %q", got)
	}
}

func TestMainPromptHasBodyLinesButNoOldActionVocabulary(t *testing.T) {
	p := BuildPromptWithObjectAndBody(Agent{Name: "库容"}, "", "", "", "", "", "", nil, "", "", "", time.Time{}, nil, "", "", "[10:00][房间][身体][我]：轻点头", time.Now())
	if !strings.Contains(p.System, "轻点头") {
		t.Fatal("body lines missing")
	}
	for _, bad := range []string{"<<body:", "<<act:", "动作：", "姿势：", "身体可用词表"} {
		if strings.Contains(p.System, bad) {
			t.Fatalf("main prompt leaked %q", bad)
		}
	}
}

func TestBodyContextEmptyBeforeFirstEvent(t *testing.T) {
	if got := NewBodyContext().PromptBlock(); got != "" {
		t.Fatalf("got %q", got)
	}
	older, newer := NewBodyContext().Slots()
	if older != "" || newer != "" {
		t.Fatalf("empty slots = %q / %q", older, newer)
	}
}

func TestBodyContextSlotsShift(t *testing.T) {
	b := NewBodyContext()
	at := time.Date(2026, 12, 15, 10, 0, 0, 0, time.Local)
	if !b.Apply(BodyEvent{ID: "spirit:confident", Label: "站得挺直", At: at}) {
		t.Fatal("第一次事件应生效")
	}
	older, newer := b.Slots()
	if older != "" || newer != "站得挺直" {
		t.Fatalf("一槽 = %q / %q", older, newer)
	}
	if got := b.PromptBlock(); got != "[10:00][房间][身体][我]：站得挺直" {
		t.Fatalf("第一次事件后 = %q", got)
	}
	if !b.Apply(BodyEvent{ID: "form:look_away", Label: "把头转向一边", At: at.Add(5 * time.Second)}) {
		t.Fatal("第二次事件应生效")
	}
	older, newer = b.Slots()
	if older != "站得挺直" || newer != "把头转向一边" {
		t.Fatalf("两槽 = %q / %q", older, newer)
	}
	got := b.PromptBlock()
	want := "[10:00][房间][身体][我]：站得挺直\n[10:00][房间][身体][我]：把头转向一边"
	if got != want {
		t.Fatalf("第二次事件后 = %q，期望 %q", got, want)
	}
	if lines := strings.Split(got, "\n"); len(lines) != 2 {
		t.Fatalf("必须只有两行，实际 %d 行：%q", len(lines), got)
	}
}

func TestBodyContextDebounce(t *testing.T) {
	b := NewBodyContext()
	at := time.Date(2026, 12, 15, 10, 0, 0, 0, time.Local)
	if !b.Apply(BodyEvent{ID: "form:look_away", Label: "把头转向一边", At: at}) {
		t.Fatal("第一次事件应生效")
	}
	if b.Apply(BodyEvent{ID: "form:look_away", Label: "换个说法", At: at.Add(1500 * time.Millisecond)}) {
		t.Fatal("同 id 2 秒内应合并")
	}
	if strings.Contains(b.PromptBlock(), "换个说法") {
		t.Fatal("被合并的事件不应改写行为行")
	}
	if b.Apply(BodyEvent{ID: "form:look_away_2", Label: "把头转向一边", At: at.Add(1600 * time.Millisecond)}) {
		t.Fatal("同行为 2 秒内应合并")
	}
	if !b.Apply(BodyEvent{ID: "form:stand_tall", Label: "站得挺直", At: at.Add(3 * time.Second)}) {
		t.Fatal("超过 2 秒的新事件应生效")
	}
}

func TestBodyContextDefaultsTimeAndScene(t *testing.T) {
	b := NewBodyContext()
	if !b.Apply(BodyEvent{ID: "form:wind", Label: "歪头"}) {
		t.Fatal("应接受默认时间与场景")
	}
	recent := b.Recent()
	if len(recent) != 1 || recent[0].Scene != "房间" || recent[0].At.IsZero() {
		t.Fatalf("默认值不对：%+v", recent)
	}
	if !regexp.MustCompile(`^\[\d{2}:\d{2}\]\[房间\]\[身体\]\[我\]：歪头$`).MatchString(b.PromptBlock()) {
		t.Fatalf("格式不对：%q", b.PromptBlock())
	}
}

func TestBodyContextTruncatesLabelNotStructure(t *testing.T) {
	b := NewBodyContext()
	long := strings.Repeat("长", 100)
	b.Apply(BodyEvent{ID: "form:long", Label: long, At: time.Now()})
	lines := strings.Split(b.PromptBlock(), "\n")
	if len(lines) != 1 {
		t.Fatalf("应只有一行，实际 %q", lines)
	}
	line := lines[0]
	if !strings.Contains(line, "[身体][我]：") {
		t.Fatalf("结构标签丢失：%q", line)
	}
	idx := strings.Index(line, "：")
	label := []rune(line[idx+len("："):])
	if len(label) > bodyLabelMaxRunes || len(label) == 0 {
		t.Fatalf("label 截断不对：%d 字 %q", len(label), line)
	}
	if utf8.RuneCountInString(line) > 43 {
		t.Fatalf("单行超过固定长度：%d 字 %q", utf8.RuneCountInString(line), line)
	}
}

func TestBodyPromptLayerOrderAndBudget(t *testing.T) {
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.Local)
	body := "[10:00][房间][身体][我]：站得挺直\n[10:02][房间][身体][我]：歪头"
	p := BuildPromptWithObjectAndBody(Agent{Name: "库容"}, "", "", "", "", "对方在线。", "", nil, "", "", "", time.Time{}, nil, "", "", body, now)
	pos := map[string]int{}
	for i, l := range p.Layers {
		pos[l.ID] = i
	}
	timeIdx, ok := pos["time"]
	if !ok {
		t.Fatalf("缺少 time 层：%+v", p.Layers)
	}
	bodyIdx, ok := pos["body"]
	if !ok {
		t.Fatalf("缺少 body 层：%+v", p.Layers)
	}
	if _, ok := pos["presence"]; ok {
		t.Fatalf("状态常驻层已删除，不应再出现：%+v", p.Layers)
	}
	if timeIdx >= bodyIdx {
		t.Fatalf("body 层应在 time 之后：time=%d body=%d", timeIdx, bodyIdx)
	}
	if strings.Contains(p.System, "对方在线") || strings.Contains(p.System, "# 对方现在的状态") {
		t.Fatalf("旧状态文本泄漏进提示词：\n%s", p.System)
	}
	if !strings.Contains(p.System, body) {
		t.Fatalf("提示词缺少 body 行为行：%q", p.System)
	}
	if !strings.Contains(p.Layers[bodyIdx].Body, "[身体][我]：站得挺直") {
		t.Fatalf("body 层内容不对：%q", p.Layers[bodyIdx].Body)
	}
	if p.Chars != utf8.RuneCountInString(p.System) {
		t.Fatalf("Chars 不对：%d != %d", p.Chars, utf8.RuneCountInString(p.System))
	}
	huge := strings.Repeat("长", 500)
	p2 := BuildPromptWithObjectAndBody(Agent{Name: "库容"}, "", "", "", "", "", "", nil, "", "", "", time.Time{}, nil, "", "", huge, now)
	for _, l := range p2.Layers {
		if l.ID == "body" && l.Chars > 200 {
			t.Fatalf("body 层超过预算：%d", l.Chars)
		}
	}
}

func TestBodyContextWritesNoFiles(t *testing.T) {
	dir := t.TempDir()
	old, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(dir); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.Chdir(old) }()
	b := NewBodyContext()
	at := time.Now()
	b.Apply(BodyEvent{ID: "form:a", Label: "抬手", At: at})
	b.Apply(BodyEvent{ID: "form:b", Label: "歪头", At: at.Add(3 * time.Second)})
	_ = b.PromptBlock()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("body 模块不应写文件，实际新增 %d 个", len(entries))
	}
}

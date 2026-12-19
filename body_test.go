package main

import (
	"os"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestBodyContextDefaultLines(t *testing.T) {
	b := NewBodyContext()
	got := b.PromptBlock()
	want := "[身体][我]：刚刚我在安静待着。\n[身体][我]：现在我在安静待着。"
	if got != want {
		t.Fatalf("默认两行 = %q，期望 %q", got, want)
	}
}

func TestBodyContextSlotsShift(t *testing.T) {
	b := NewBodyContext()
	at := time.Date(2026, 12, 15, 10, 0, 0, 0, time.Local)
	if !b.Apply(BodyEvent{ID: "spirit:confident", Label: "站得挺直", At: at}) {
		t.Fatal("第一次事件应生效")
	}
	got := b.PromptBlock()
	want := "[身体][我]：刚刚我在安静待着。\n[身体][我]：现在我在站得挺直。"
	if got != want {
		t.Fatalf("第一次事件后 = %q，期望 %q", got, want)
	}
	if !b.Apply(BodyEvent{ID: "form:look_away", Label: "把头转向一边", At: at.Add(5 * time.Second)}) {
		t.Fatal("第二次事件应生效")
	}
	got = b.PromptBlock()
	want = "[身体][我]：刚刚我在站得挺直。\n[身体][我]：现在我在把头转向一边。"
	if got != want {
		t.Fatalf("第二次事件后 = %q，期望 %q", got, want)
	}
	if lines := strings.Split(got, "\n"); len(lines) != 2 {
		t.Fatalf("必须始终只有两行，实际 %d 行：%q", len(lines), got)
	}
}

func TestBodyContextDebounce(t *testing.T) {
	b := NewBodyContext()
	at := time.Date(2026, 12, 15, 10, 0, 0, 0, time.Local)
	if !b.Apply(BodyEvent{ID: "form:look_away", Label: "把头转向一边", At: at}) {
		t.Fatal("第一次事件应生效")
	}
	// 同 id 2 秒内合并。
	if b.Apply(BodyEvent{ID: "form:look_away", Label: "换个说法", At: at.Add(1500 * time.Millisecond)}) {
		t.Fatal("同 id 2 秒内应合并")
	}
	if strings.Contains(b.PromptBlock(), "换个说法") {
		t.Fatal("被合并的事件不应改写两行")
	}
	// 不同 id、同 label 2 秒内也合并。
	if b.Apply(BodyEvent{ID: "form:look_away_2", Label: "把头转向一边", At: at.Add(1600 * time.Millisecond)}) {
		t.Fatal("同行为 2 秒内应合并")
	}
	if !b.Apply(BodyEvent{ID: "form:stand_tall", Label: "站得挺直", At: at.Add(3 * time.Second)}) {
		t.Fatal("超过 2 秒的新事件应生效")
	}
}

func TestBodyContextTruncatesLabelNotStructure(t *testing.T) {
	b := NewBodyContext()
	long := strings.Repeat("长", 100)
	b.Apply(BodyEvent{ID: "form:long", Label: long, At: time.Now()})
	for _, line := range strings.Split(b.PromptBlock(), "\n") {
		if !strings.HasPrefix(line, "[身体][我]：") {
			t.Fatalf("结构前缀丢失：%q", line)
		}
		if !strings.HasSuffix(line, "。") {
			t.Fatalf("句号丢失：%q", line)
		}
		if utf8.RuneCountInString(line) > 40 {
			t.Fatalf("单行超过 40 字：%d 字 %q", utf8.RuneCountInString(line), line)
		}
	}
}

func TestBodyPromptLayerOrderAndBudget(t *testing.T) {
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.Local)
	body := "[身体][我]：刚刚我在安静待着。\n[身体][我]：现在我在站得挺直。"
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
	presenceIdx, ok := pos["presence"]
	if !ok {
		t.Fatalf("缺少 presence 层：%+v", p.Layers)
	}
	if !(timeIdx < bodyIdx && bodyIdx < presenceIdx) {
		t.Fatalf("body 层应在 time 与 presence 之间：time=%d body=%d presence=%d", timeIdx, bodyIdx, presenceIdx)
	}
	if !strings.Contains(p.System, body) {
		t.Fatalf("提示词缺少 body 两行：%q", p.System)
	}
	if !strings.Contains(p.Layers[bodyIdx].Body, "刚刚我在") {
		t.Fatalf("body 层内容不对：%q", p.Layers[bodyIdx].Body)
	}
	if p.Chars != utf8.RuneCountInString(p.System) {
		t.Fatalf("Chars 不对：%d != %d", p.Chars, utf8.RuneCountInString(p.System))
	}
	// body 层有硬预算，超长内容不能无限膨胀。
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

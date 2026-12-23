package main

import (
	"strings"
	"testing"
	"time"
)

// 口径：显示句（=音频句）已经被人看到，不能算被打断；只有 segments[sent:]
// 这些未显示句才是被打断的内容，统一变成“我还想说「...」，结果被打断了”。
func TestBuildInterruptInfoQuotesUndisplayedOnly(t *testing.T) {
	info := buildInterruptInfo(false, interruptDetail{
		Segments: []string{"第一句说完了。", "第二句本来要说的话。", "第三句。"},
		Sent:     1,
	})
	if info.Text != "我还想说「第二句本来要说的话。」「第三句。」，结果被打断了。" {
		t.Fatalf("undisplayed monologue = %s", info.Text)
	}
	if len(info.Wanted) != 2 || info.Wanted[0] != "第二句本来要说的话。" || info.Wanted[1] != "第三句。" {
		t.Fatalf("wanted = %#v", info.Wanted)
	}
	for _, banned := range []string{"第一句说完了。", "第 1/3 段", "话停在", "刚说完", "刚说到", "上一句话还没说完"} {
		if strings.Contains(info.Text, banned) {
			t.Fatalf("displayed sentence/fraction must not be called interrupted (%q): %s", banned, info.Text)
		}
	}

	// 只显示到第二句时，被打断的只有第三句。
	info = buildInterruptInfo(false, interruptDetail{
		Segments: []string{"第一句。", "第二句。", "第三句还没说。"},
		Sent:     2,
	})
	if info.Text != "我还想说「第三句还没说。」，结果被打断了。" {
		t.Fatalf("only last undisplayed = %s", info.Text)
	}
	if strings.Contains(info.Text, "第二句") || strings.Contains(info.Text, "第 2/3") {
		t.Fatalf("displayed sentence leaked into monologue: %s", info.Text)
	}

	// 回复已生成但一句都没显示（sent=0）：所有句子都属于未显示内容。
	info = buildInterruptInfo(true, interruptDetail{
		Segments: []string{"第一句。", "第二句。"},
		Sent:     0,
	})
	if info.Text != "我还想说「第一句。」「第二句。」，结果被打断了。" || !info.BeforeSpeak {
		t.Fatalf("nothing displayed = %s before=%v", info.Text, info.BeforeSpeak)
	}

	// 全部显示完：没有“未显示句”，不能写成“我还想说/被打断”。
	allSent := buildInterruptInfo(false, interruptDetail{
		Segments: []string{"第一句。", "最后一句。"},
		Sent:     2,
	})
	if !allSent.AllDisplayed || len(allSent.Wanted) != 0 {
		t.Fatalf("all-displayed info = %+v", allSent)
	}
	if allSent.Text != "我想说的已经都显示出来了，对方先开口了。" {
		t.Fatalf("all-displayed text = %s", allSent.Text)
	}
	for _, banned := range []string{"我还想说", "被打断", "第 2/2", "最后一句"} {
		if strings.Contains(allSent.Text, banned) {
			t.Fatalf("all-displayed must not claim interrupted content (%q): %s", banned, allSent.Text)
		}
	}

	// 生成阶段连 segments 都没有：保持“还没开口”。
	if info := buildInterruptInfo(true, interruptDetail{}); !info.BeforeSpeak || info.Text != "我还没开口，对方就先说了。" {
		t.Fatalf("generation-stage before-speak = %+v", info)
	}
	// 没有 segments 的旧接口（测试/历史）保留兜底句。
	if info := buildInterruptInfo(false, interruptDetail{}); info.Text != "我上一句话还没说完，被打断了。" {
		t.Fatalf("legacy fallback = %+v", info)
	}
}

func TestInterruptNoticeNannyFactLifecycle(t *testing.T) {
	k, _ := newToolTestKernel(t, chatTextResponse("好。"))
	base := time.Now()
	k.noteInterruptNotice(interruptInfo{Wanted: []string{"第二句还没说出口的话。"}, BeforeSpeak: false}, base)
	f, ok := k.interruptFactAt(base.Add(interruptNoticeTTL - time.Second))
	if !ok {
		t.Fatal("interrupt fact should exist within TTL")
	}
	if !strings.HasPrefix(f.ID, interruptNoticeIDPrefix) || f.Title != "你打断了对方的话。" || f.Level != "warn" || f.sticky {
		t.Fatalf("interrupt fact = %+v", f)
	}
	if !strings.Contains(f.Note, "对方还想说「第二句还没说出口的话。」") {
		t.Fatalf("nanny note should point at the undisplayed sentence: %q", f.Note)
	}
	if strings.Contains(f.Note, "停在") {
		t.Fatalf("nanny note must not say the displayed sentence stopped: %q", f.Note)
	}
	if _, ok := k.interruptFactAt(base.Add(interruptNoticeTTL)); ok {
		t.Fatal("interrupt fact should expire at TTL")
	}

	// 全部显示完：没有“未显示句”，Note 明确说已经全部显示。
	k.noteInterruptNotice(interruptInfo{AllDisplayed: true}, base.Add(2*time.Second))
	f, ok = k.interruptFact()
	if !ok || f.Note != "对方的话已经都显示出来了。" {
		t.Fatalf("all-displayed nanny fact = %+v ok=%v", f, ok)
	}

	k.noteInterruptNotice(interruptInfo{BeforeSpeak: true}, base.Add(3*time.Second))
	f, ok = k.interruptFact()
	if !ok || f.Note != "对方还没开口。" {
		t.Fatalf("before-speak nanny fact = %+v ok=%v", f, ok)
	}
}

func TestNoteInterruptedWritesUndisplayedMonologueAndNannyFact(t *testing.T) {
	k, _ := newToolTestKernel(t, chatTextResponse("好。"))
	svc := &AppService{store: k.store, mode: "agent", slug: k.slug, kernel: k}

	// 固定更新缓存，避免 NannyFacts 触发联网更新检查；与 nanny_feed_test 同一手法。
	nannyFeed.mu.Lock()
	nannyFeed.ok = true
	nannyFeed.at = time.Now()
	nannyFeed.info = UpdateInfo{Current: appVersion}
	nannyFeed.last = map[string]string{}
	nannyFeed.shown = ""
	nannyFeed.mu.Unlock()
	_ = svc.NannyFacts() // 懒接上 onKeyChange → NotifyNanny

	k.noteInterrupted(false, interruptDetail{
		Segments: []string{"第一句已经显示。", "第二句还没显示。", "第三句也没显示。"},
		Sent:     1,
	})

	// [思考] 只列未显示句，显示句不能出现在“被打断”的独白里。
	found := false
	for _, e := range k.hub.Recent(10) {
		if e.Source != "interrupt" {
			continue
		}
		found = true
		for _, want := range []string{"我还想说", "第二句还没显示。", "第三句也没显示。", "结果被打断了"} {
			if !strings.Contains(e.Text, want) {
				t.Fatalf("interrupt hub text missing %q: %s", want, e.Text)
			}
		}
		for _, banned := range []string{"第一句已经显示。", "第 1/3 段", "话停在", "刚说完", "上一句话还没说完"} {
			if strings.Contains(e.Text, banned) {
				t.Fatalf("interrupt hub text must not call displayed sentence interrupted (%q): %s", banned, e.Text)
			}
		}
	}
	if !found {
		t.Fatal("missing interrupt hub event")
	}

	// 保姆栏应出现一句「你打断了对方的话。」，Note 指向未显示句。
	facts := svc.NannyFacts()
	var interruptFact *NannyFact
	for i := range facts {
		if strings.HasPrefix(facts[i].ID, interruptNoticeIDPrefix) {
			interruptFact = &facts[i]
		}
	}
	if interruptFact == nil || interruptFact.Title != "你打断了对方的话。" {
		t.Fatalf("nanny facts missing interruption notice: %+v", facts)
	}
	if !strings.Contains(interruptFact.Note, "还想说") || strings.Contains(interruptFact.Note, "第一句已经显示") {
		t.Fatalf("nanny note should refer to undisplayed content: %q", interruptFact.Note)
	}

	// 清空本次；下一次打断是新的 Seq/ID，必须重新出现。
	_ = svc.DismissNannyFacts()
	for _, f := range svc.NannyFacts() {
		if strings.HasPrefix(f.ID, interruptNoticeIDPrefix) {
			t.Fatalf("dismissed interrupt notice should be hidden: %+v", f)
		}
	}
	k.noteInterrupted(true)
	again, ok := k.interruptFact()
	if !ok || again.ID == interruptFact.ID {
		t.Fatalf("new interrupt should get a new ID: old=%s new=%+v ok=%v", interruptFact.ID, again, ok)
	}
	if again.Note != "对方还没开口。" {
		t.Fatalf("generation-stage note = %q", again.Note)
	}
}

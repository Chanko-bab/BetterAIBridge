package main

import (
	"strings"
	"testing"
	"time"
)

func TestBuildInterruptInfoQuotesCutPoint(t *testing.T) {
	info := buildInterruptInfo(false, interruptDetail{
		Segments: []string{"第一句说完了。", "第二句本来要说的话。", "第三句。"},
		Sent:     1,
	})
	for _, want := range []string{"上一句话还没说完", "话停在第 1/3 段", "第一句说完了。", "下一句本来要说", "第二句本来要说的话。", "没来得及"} {
		if !strings.Contains(info.Text, want) {
			t.Fatalf("cut-point text missing %q: %s", want, info.Text)
		}
	}
	if strings.Contains(info.Text, "刚说完") || strings.Contains(info.Text, "刚说到") {
		t.Fatalf("backend cannot know whether the audio finished; text must stay neutral: %s", info.Text)
	}
	if info.Quote != "第一句说完了。" || info.Next != "第二句本来要说的话。" {
		t.Fatalf("quote/next = %q / %q", info.Quote, info.Next)
	}

	allSent := buildInterruptInfo(false, interruptDetail{
		Segments: []string{"第一句。", "最后一句。"},
		Sent:     2,
	})
	if !strings.Contains(allSent.Text, "最后一句") || !strings.Contains(allSent.Text, "第 2/2 段") || strings.Contains(allSent.Text, "没来得及") {
		t.Fatalf("all-sent text = %s", allSent.Text)
	}

	for _, info := range []interruptInfo{
		buildInterruptInfo(true, interruptDetail{Segments: []string{"没发出的。"}, Sent: 0}),
		buildInterruptInfo(false, interruptDetail{}),
	} {
		if !info.BeforeSpeak || info.Text != "我还没开口，对方就先说了。" {
			t.Fatalf("before-speak = %+v", info)
		}
	}
}

func TestInterruptNoticeNannyFactLifecycle(t *testing.T) {
	k, _ := newToolTestKernel(t, chatTextResponse("好。"))
	base := time.Now()
	k.noteInterruptNotice(interruptInfo{Quote: "第一句还没说完的话。", BeforeSpeak: false}, base)
	f, ok := k.interruptFactAt(base.Add(interruptNoticeTTL - time.Second))
	if !ok {
		t.Fatal("interrupt fact should exist within TTL")
	}
	if !strings.HasPrefix(f.ID, interruptNoticeIDPrefix) || f.Title != "你打断了对方的话。" || f.Level != "warn" || f.sticky {
		t.Fatalf("interrupt fact = %+v", f)
	}
	if !strings.Contains(f.Note, "第一句还没说完的话。") {
		t.Fatalf("nanny note should carry the interrupted quote: %q", f.Note)
	}
	if _, ok := k.interruptFactAt(base.Add(interruptNoticeTTL)); ok {
		t.Fatal("interrupt fact should expire at TTL")
	}

	k.noteInterruptNotice(interruptInfo{BeforeSpeak: true}, base.Add(2*time.Second))
	f, ok = k.interruptFact()
	if !ok || f.Note != "对方还没开口。" {
		t.Fatalf("before-speak nanny fact = %+v ok=%v", f, ok)
	}
}

func TestNoteInterruptedWritesCutPointAndNannyFact(t *testing.T) {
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

	k.noteInterrupted(false, interruptDetail{Segments: []string{"第一句说完了。", "第二句还没说出口。"}, Sent: 1})

	// [思考] 必须带切点；旧检查仍能读到“上一句话还没说完”。
	found := false
	for _, e := range k.hub.Recent(10) {
		if e.Source != "interrupt" {
			continue
		}
		found = true
		for _, want := range []string{"上一句话还没说完", "第 1/2 段", "第一句说完了。", "第二句还没说出口。"} {
			if !strings.Contains(e.Text, want) {
				t.Fatalf("interrupt hub text missing %q: %s", want, e.Text)
			}
		}
	}
	if !found {
		t.Fatal("missing interrupt hub event")
	}

	// 保姆栏应出现一句「你打断了对方的话。」，且不影响 Key 等常驻事实。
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

package main

import (
	"strings"
	"testing"
)

func TestSplitReplyShort(t *testing.T) {
	got := splitReply("我在呢。")
	if len(got) != 1 || got[0] != "我在呢。" {
		t.Fatalf("%#v", got)
	}
	if splitReply("   ") != nil {
		t.Fatal("空白应返回 nil")
	}
}

func TestSplitReplyAtSentenceEnds(t *testing.T) {
	text := "今天天气很好，我出门走了走。路上看到一只猫，它趴在人行道上晒太阳，一动不动。我蹲下来看了它一会儿，它连眼睛都没睁。后来我就走了。"
	got := splitReply(text)
	if len(got) < 2 || len(got) > replyMaxParts {
		t.Fatalf("段数 %d：%#v", len(got), got)
	}
	for _, p := range got {
		if !strings.HasPrefix(p, "今天") && !strings.Contains(p, "。") && !strings.Contains(p, "！") && !strings.Contains(p, "？") {
			t.Fatalf("段尾没有标点：%q", p)
		}
	}
	if joined := strings.Join(got, ""); strings.ReplaceAll(joined, " ", "") != strings.ReplaceAll(text, " ", "") {
		t.Fatalf("拼接后丢了字：%q", joined)
	}
}

func TestSplitReplyKeepsActionIntact(t *testing.T) {
	action := "〖歪头看着你，好像在等一个答案〗"
	text := "你说得对。" + action + "那我们就这么办吧。还有别的事吗？"
	got := splitReply(text)
	for _, p := range got {
		if strings.Count(p, "〖") != strings.Count(p, "〗") {
			t.Fatalf("动作被劈开：%q", p)
		}
	}
	found := false
	for _, p := range got {
		if strings.Contains(p, "〖歪头看着你") {
			found = true
		}
	}
	if !found {
		t.Fatalf("动作整段没落在任何一条里：%#v", got)
	}
}

func TestSplitReplyCapsAtThree(t *testing.T) {
	text := strings.Repeat("这是一句话。", 30)
	got := splitReply(text)
	if len(got) > replyMaxParts {
		t.Fatalf("段数 %d：%#v", len(got), got)
	}
	total := 0
	for _, p := range got {
		total += len([]rune(p))
	}
	if total < len([]rune(text))-replyMaxParts {
		t.Fatalf("合并后丢字过多：%d / %d", total, len([]rune(text)))
	}
}

func TestSplitReplyHardCutWithoutPunctuation(t *testing.T) {
	text := strings.Repeat("啊", 200)
	got := splitReply(text)
	if len(got) == 0 || len(got) > replyMaxParts {
		t.Fatalf("%#v", got)
	}
	for _, p := range got {
		if len([]rune(p)) == 0 {
			t.Fatal("空段")
		}
	}
}

func TestSplitReplyCollapsesNewlines(t *testing.T) {
	got := splitReply("第一行\n\n第二行   第三行")
	if len(got) != 1 {
		t.Fatalf("%#v", got)
	}
	if got[0] != "第一行 第二行 第三行" {
		t.Fatalf("%q", got[0])
	}
}

func TestSplitReplyMergeShortTail(t *testing.T) {
	text := strings.Repeat("长句子长句子长句子。", 4) + "嗯。"
	got := splitReply(text)
	if len(got) < 1 {
		t.Fatal("没有段")
	}
	last := got[len(got)-1]
	if len([]rune(last)) < 2 {
		t.Fatalf("尾段太短：%q", last)
	}
}

func TestSplitReplyKeepsQuotedPoemTogether(t *testing.T) {
	// 图1：一首带「」的诗不能因为句末“。”被分段切成两个气泡（被中断）。
	text := "主人喵~ 那您听着——「花间一壶酒，独酌无相亲。举杯邀明月，对影成三人。」 唔...背完了，我尾巴都还是悬着没敢放下喵。这首诗挑得合不合您心意？夜里一个人对着影子，我猜着倒像在说您，也像在说我呢。"
	got := splitReply(text)
	if len(got) == 0 || len(got) > replyMaxParts {
		t.Fatalf("段数 %d：%#v", len(got), got)
	}
	poemLine := ""
	for _, p := range got {
		if strings.Count(p, "「") != strings.Count(p, "」") {
			t.Fatalf("引号被劈开：%q", p)
		}
		if strings.Contains(p, "花间一壶酒") {
			poemLine = p
		}
	}
	if poemLine == "" || !strings.Contains(poemLine, "对影成三人。」") {
		t.Fatalf("整首诗应在同一段：%#v", got)
	}
	if joined := strings.Join(got, ""); strings.ReplaceAll(joined, " ", "") != strings.ReplaceAll(text, " ", "") {
		t.Fatalf("拼接后丢了字：%q", joined)
	}
}

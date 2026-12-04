package main

import (
	"strings"
	"testing"
)

func TestPlanRecallRules(t *testing.T) {
	cases := []struct {
		text string
		want string
	}{
		{"我有点累了", "skip"},
		{"我不记得了", "skip"},
		{"记得带伞", "skip"},
		{"你别提那件事了", "skip"},
		{"我好像忘了", "skip"},
		{"回忆", "clarify"},
		{"你还记得吗", "clarify"},
		{"想想", "clarify"},
		{"你还记得看海的事吗", "direct"},
		{"上周我们去的那家店叫什么", "maybe"},
		{"11月29日那天发生了什么", "maybe"},
		{"你还记得上周吃的什么吗", "direct"},
	}
	for _, c := range cases {
		got := PlanRecall(c.text)
		if got.Kind != c.want {
			t.Errorf("%q: got %s, want %s (%s)", c.text, got.Kind, c.want, got.Why)
		}
	}
}

func TestPlanRecallExtractsTimeAndArg(t *testing.T) {
	p := PlanRecall("你还记得上周在「海边」那家店吗")
	if p.Kind != "direct" {
		t.Fatalf("kind=%s", p.Kind)
	}
	if p.When != "上周" {
		t.Errorf("when=%q", p.When)
	}
	if p.Arg != "海边" {
		t.Errorf("arg=%q", p.Arg)
	}
}

func TestPickRecallClarifyLineNoRepeat(t *testing.T) {
	if len(recallClarifyLines) < 10 {
		t.Fatalf("需要至少十句澄清台词，实际 %d", len(recallClarifyLines))
	}
	seen := map[string]int{}
	var prev []string
	for i := 0; i < 40; i++ {
		line := PickRecallClarifyLine()
		if strings.TrimSpace(line) == "" {
			t.Fatal("空台词")
		}
		seen[line]++
		for _, p := range prev {
			if p == line {
				t.Fatalf("连续五次内重复：%q", line)
			}
		}
		prev = append(prev, line)
		if len(prev) > 4 {
			prev = prev[1:]
		}
	}
	if len(seen) < 8 {
		t.Errorf("随机面太窄：%d 句", len(seen))
	}
}

func TestParseRecallGate(t *testing.T) {
	base := PlanRecall("上周那家店叫什么")
	if base.Kind != "maybe" {
		t.Fatalf("base kind=%s", base.Kind)
	}
	ok := parseRecallGate(`{"recall":true,"when":"上周","about":"那家店","why":"在问过去"}`, base)
	if ok.Kind != "direct" || ok.Arg != "那家店" || ok.When != "上周" {
		t.Fatalf("got %+v", ok)
	}
	no := parseRecallGate(`{"recall":false,"why":"只是随口问"}`, base)
	if no.Kind != "skip" {
		t.Fatalf("got %+v", no)
	}
	thin := parseRecallGate(`{"recall":true,"about":"事情"}`, base)
	if thin.Kind != "clarify" {
		t.Fatalf("got %+v", thin)
	}
	bad := parseRecallGate(`not json`, base)
	if bad.Kind != "maybe" {
		t.Fatalf("坏输出应回退，got %+v", bad)
	}
}

func TestRecallQuery(t *testing.T) {
	p := RecallPlan{When: "上周", Arg: "海边"}
	if q := recallQuery(p); q != "上周 海边" {
		t.Fatalf("%q", q)
	}
	if q := recallQuery(RecallPlan{}); q != "" {
		t.Fatalf("%q", q)
	}
}

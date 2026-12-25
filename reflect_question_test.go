package main

import (
	"strings"
	"testing"
)

func TestBraEvalParsesReflect(t *testing.T) {
	res, err := ParseBraEval(`{"mainEmotion":"","mainBand":0,"reason":0,"reflect":true,"why":"对方没回"}`)
	if err != nil {
		t.Fatalf("只有 reflect=true 也算有效结果：%v", err)
	}
	if !res.Reflect {
		t.Fatal("reflect 应为 true")
	}

	res, err = ParseBraEval(`{"mainEmotion":"anger","mainBand":1,"reason":0}`)
	if err != nil {
		t.Fatalf("常规结果不该报错：%v", err)
	}
	if res.Reflect {
		t.Fatal("没写 reflect 时应为 false")
	}
}

func TestEnsureQuestion(t *testing.T) {
	cases := map[string]string{
		"对方是不是不想理我了":   "对方是不是不想理我了？",
		"对方是不是不想理我了。":  "对方是不是不想理我了？",
		"对方是不是不想理我了？":  "对方是不是不想理我了？",
		"对方是不是不想理我了?":  "对方是不是不想理我了?",
		"对方是不是不想理我了！！": "对方是不是不想理我了？",
	}
	for in, want := range cases {
		if got := ensureQuestion(in); got != want {
			t.Errorf("ensureQuestion(%q) = %q, want %q", in, got, want)
		}
	}
	if got := ensureQuestion("  "); got != "" {
		t.Errorf("空串应返回空，实际 %q", got)
	}
	// 不得把陈述句里的引号或代词带进来（这一层只收尾）。
	if got := ensureQuestion("我有点乱"); !strings.HasSuffix(got, "？") {
		t.Errorf("应收尾成问句：%q", got)
	}
}

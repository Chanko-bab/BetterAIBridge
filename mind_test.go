package main

import (
	"testing"
	"time"
)

// 最近三轮 |档位| 合计 12 → 暂停。
func TestMindPausesOnBandTotal(t *testing.T) {
	st := &mindState{}
	recent := []braEvalSummary{{Total: 5}, {Total: 4}, {Total: 4}}
	paused, resumed := updateMindAfterRound(st, recent)
	if !paused || resumed {
		t.Fatalf("应暂停：paused=%v resumed=%v", paused, resumed)
	}
	if !st.Paused {
		t.Fatal("状态应为 paused")
	}
}

// 连续两轮 4 档也暂停。
func TestMindPausesOnHardRounds(t *testing.T) {
	st := &mindState{}
	if paused, _ := updateMindAfterRound(st, []braEvalSummary{{Total: 4}, {Total: 4}}); !paused {
		t.Fatal("连续两轮 4 档应暂停")
	}
}

// 单情绪显示值 90 也暂停。
func TestMindPausesOnPeak(t *testing.T) {
	st := &mindState{}
	if paused, _ := updateMindAfterRound(st, []braEvalSummary{{Total: 2, Peak: 92}}); !paused {
		t.Fatal("峰值 92 应暂停")
	}
}

// 中心化显示轴后，峰值到 40 就暂停。
func TestMindPausesOnCenteredPeak(t *testing.T) {
	st := &mindState{}
	if paused, _ := updateMindAfterRound(st, []braEvalSummary{{Total: 2, Peak: 40}}); !paused {
		t.Fatal("显示峰值 40 应暂停")
	}
}

// 暂停中，峰值仍在恢复线（35）上方时不能恢复。
func TestMindStaysPausedAboveCenteredResumeLine(t *testing.T) {
	st := &mindState{Paused: true}
	recent := []braEvalSummary{{Total: 1, Peak: 40}}
	for i := 0; i < 3; i++ {
		if _, resumed := updateMindAfterRound(st, recent); resumed {
			t.Fatalf("第 %d 轮峰值 40 不该恢复", i+1)
		}
	}
	if !st.Paused {
		t.Fatal("峰值 40 应仍处于暂停")
	}
}

// 暂停后要连续三轮平静才恢复。
func TestMindResumesAfterThreeQuietRounds(t *testing.T) {
	st := &mindState{Paused: true}
	quiet := []braEvalSummary{{Total: 1, Peak: 30}}
	for i := 0; i < 2; i++ {
		paused, resumed := updateMindAfterRound(st, quiet)
		if paused || resumed {
			t.Fatalf("第 %d 轮不该切换：paused=%v resumed=%v", i+1, paused, resumed)
		}
		if !st.Paused {
			t.Fatalf("第 %d 轮仍应暂停", i+1)
		}
	}
	if _, resumed := updateMindAfterRound(st, quiet); !resumed {
		t.Fatal("第三轮平静后应恢复")
	}
	if st.Paused || st.Low != 0 {
		t.Fatalf("恢复后 paused=false low=0，实际 %+v", st)
	}
}

// 暂停中突然又变强，恢复计数清零。
func TestMindResumeCounterResets(t *testing.T) {
	st := &mindState{Paused: true, Low: 2}
	updateMindAfterRound(st, []braEvalSummary{{Total: 5, Peak: 60}})
	if st.Low != 0 {
		t.Fatalf("强波动后 low 应归零，实际 %d", st.Low)
	}
	if !st.Paused {
		t.Fatal("仍应暂停")
	}
}

// 暂停中不掷自激骰子（不会因为调用而报错或改状态）。
func TestSelfExciteSkippedWhenPaused(t *testing.T) {
	dir := t.TempDir()
	st := mindState{Paused: true}
	saveMind(dir, st)
	k := &Kernel{agentDir: dir, agent: Agent{Name: "小兰"}}
	k.EnableBrainEval(true)
	k.maybeSelfExcite(braEvalResult{}, time.Now())
	got := loadMind(dir)
	if got.SelfCnt != 0 || got.SelfAt != 0 {
		t.Fatalf("暂停时不该自激：%+v", got)
	}
}

// 反思句不触发自激。
func TestSelfExciteSkippedForReflect(t *testing.T) {
	dir := t.TempDir()
	k := &Kernel{agentDir: dir, agent: Agent{Name: "小兰"}}
	k.EnableBrainEval(true)
	k.maybeSelfExcite(braEvalResult{Reflect: true}, time.Now())
	if got := loadMind(dir); got.SelfCnt != 0 {
		t.Fatalf("reflect 轮不该自激：%+v", got)
	}
}

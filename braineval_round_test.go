package main

import (
	"strings"
	"testing"
	"time"
)

// P0：一轮是两次「收到→回复」，一次交换不结轮。
func TestBrainRoundNeedsTwoExchanges(t *testing.T) {
	dir := t.TempDir()
	k := &Kernel{brainEval: NewBraEval(dir)}
	k.EnableBrainEval(true)
	k.agent = Agent{Name: "小兰"}

	k.noteBrainRound("在吗")
	k.finishBrainRound("在。")
	if got := len(k.round); got != 2 {
		t.Fatalf("一次交换后应攒 2 行，实际 %d", got)
	}
	if k.roundExchanges != 1 {
		t.Fatalf("一次交换后 roundExchanges 应是 1，实际 %d", k.roundExchanges)
	}

	k.noteBrainRound("陪我聊聊")
	k.finishBrainRound("好。")
	if got := len(k.round); got != 0 {
		t.Fatalf("两次交换后应清空缓冲，实际 %d", got)
	}
	if k.roundExchanges != 0 {
		t.Fatalf("结轮后 roundExchanges 应归零，实际 %d", k.roundExchanges)
	}
	if k.roundTimer != nil {
		t.Fatal("结轮后应停掉半轮定时器")
	}
}

// 半轮超过窗口要整段丢弃，不能和下一次对话拼在一起。
func TestDropHalfRound(t *testing.T) {
	k := &Kernel{brainEval: NewBraEval(t.TempDir())}
	k.EnableBrainEval(true)
	k.agent = Agent{Name: "小兰"}

	k.noteBrainRound("在吗")
	k.finishBrainRound("在。")
	k.dropHalfRound()
	if len(k.round) != 0 || k.roundExchanges != 0 {
		t.Fatalf("丢弃后应为空，实际 %d 行、%d 次交换", len(k.round), k.roundExchanges)
	}

	// 定时器确实挂着，并且到点会清缓冲。
	k.noteBrainRound("在吗")
	k.roundTimer.Stop()
	k.roundTimer = time.AfterFunc(10*time.Millisecond, func() { k.dropHalfRound() })
	time.Sleep(50 * time.Millisecond)
	if len(k.round) != 0 {
		t.Fatal("超时后应丢弃半轮")
	}
}

// 日志只写档位，不写前后绝对值。
func TestBandLineFormat(t *testing.T) {
	res := braEvalResult{
		MainEmotion: "anger",
		MainBand:    2,
		Reason:      -1,
	}
	line := braEvalBandLine(res, "被直接否定")
	if !strings.HasPrefix(line, "小脑：") {
		t.Fatalf("应以「小脑：」开头：%q", line)
	}
	if !strings.Contains(line, "愤怒 +2") || !strings.Contains(line, "理智 -1") {
		t.Fatalf("档位格式不对：%q", line)
	}
	if strings.Contains(line, "快乐") {
		t.Fatalf("derived emotions must not be printed as model-selected bands: %q", line)
	}
	if strings.Contains(line, "→") || strings.Contains(line, "0.") {
		t.Fatalf("日志里不该出现数值：%q", line)
	}
	if !strings.HasSuffix(line, "（被直接否定）") {
		t.Fatalf("内心话应放在末尾括号里：%q", line)
	}

	if got := braEvalBandLine(braEvalResult{}, ""); got != "" {
		t.Fatalf("没有变化时应返回空，实际 %q", got)
	}
}

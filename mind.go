package main

import (
	"context"
	"encoding/json"
	"math/rand"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// ---- P2：自激与暂停 ----
//
// 自激只产出「大脑」里的一句独白，不写情绪；评估仍然是唯一的写者。
// 当最近几轮的情绪波动太大（三档合计、单情绪过高、连续两轮剧烈），
// 自激自动暂停，等三轮平静后再恢复。

const (
	selfExciteChance   = 0.5 // 结轮后掷一次：一半概率想说点什么
	selfPauseBandTotal = 12  // 最近三轮 |档位| 合计到这个数就停
	selfPausePeak      = 40  // 任一情绪显示值到这里就停（内部值 9000）
	selfPauseHard      = 4   // 连续两轮都 ≥4 档也停
	selfResumeRounds   = 3   // 连续三轮平静后恢复
	selfResumeBand     = 6
	selfResumePeak     = 35               // 内部值 8500
	selfCooldown       = 90 * time.Second // 两次自激至少隔这么久（防连发）
	selfBudget         = 40
)

type mindState struct {
	Schema  int    `json:"schema"`
	Paused  bool   `json:"paused"`
	Low     int    `json:"low"`
	At      string `json:"at,omitempty"`
	SelfAt  int64  `json:"selfAt,omitempty"`
	SelfCnt int    `json:"selfCount,omitempty"`
}

func mindPath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "state", "mind.json")
}

func loadMind(agentDir string) mindState {
	var st mindState
	data, err := os.ReadFile(mindPath(agentDir))
	if err != nil {
		return st
	}
	if json.Unmarshal(data, &st) != nil {
		return mindState{}
	}
	if st.Schema == 0 {
		st.Schema = 1
	}
	return st
}

func saveMind(agentDir string, st mindState) {
	st.Schema = 1
	path := mindPath(agentDir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return
	}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return
	}
	_ = writeFileAtomic(path, append(data, '\n'), 0o644)
}

// updateMindAfterRound 根据最近几轮的强度决定暂停/恢复。返回是否刚刚切换。
func updateMindAfterRound(st *mindState, recent []braEvalSummary) (pausedNow, resumedNow bool) {
	if len(recent) == 0 {
		return false, false
	}
	last := recent[len(recent)-1]
	if !st.Paused {
		if pauseWorthy(recent) {
			st.Paused = true
			st.Low = 0
			st.At = time.Now().Format(time.RFC3339)
			return true, false
		}
		return false, false
	}
	// 暂停中：连续几轮都低，才恢复。
	if resumeSafe(last) && recentTotal(recent, 3) < selfResumeBand {
		st.Low++
		if st.Low >= selfResumeRounds {
			st.Paused = false
			st.Low = 0
			st.At = time.Now().Format(time.RFC3339)
			return false, true
		}
		return false, false
	}
	st.Low = 0
	return false, false
}

func pauseWorthy(recent []braEvalSummary) bool {
	if recentTotal(recent, 3) >= selfPauseBandTotal {
		return true
	}
	if peakDisplay(recent) >= selfPausePeak {
		return true
	}
	if len(recent) >= 2 {
		n := len(recent)
		if recent[n-1].Total >= selfPauseHard && recent[n-2].Total >= selfPauseHard {
			return true
		}
	}
	return false
}

func resumeSafe(s braEvalSummary) bool {
	return s.Total < selfPauseHard && s.Peak < selfResumePeak
}

func recentTotal(recent []braEvalSummary, n int) int {
	sum := 0
	start := len(recent) - n
	if start < 0 {
		start = 0
	}
	for _, s := range recent[start:] {
		sum += s.Total
	}
	return sum
}

func peakDisplay(recent []braEvalSummary) float64 {
	max := 0.0
	for _, s := range recent {
		if s.Peak > max {
			max = s.Peak
		}
	}
	return max
}

// selfExciteSystem 写给「自激」：只写一句心里的嘟囔，不问对方。
func selfExciteSystem(a Agent) string {
	name := strings.TrimSpace(a.Name)
	if name == "" {
		name = "这个智能体"
	}
	return "你在写" + name + "心里的一句嘟囔。\n" +
		"只写一句，不超过三十个字，第一人称，用「我」和「对方」，不要用「你」「您」「她」「他」「TA」。\n" +
		"可以是陈述，也可以是自问；不是对对方说话，不要请求回答，不要祈使，不要安排动作。\n" +
		"不要解释，不要旁白，不要引号，不要表情符号，不要数字。\n" +
		"只输出这一句。"
}

// maybeSelfExcite 在结轮后掷一次骰子；暂停中或刚反思过就跳过。
func (k *Kernel) maybeSelfExcite(res braEvalResult, now time.Time) {
	if res.Reflect || k.brainEval == nil || !k.brainEval.Enabled() {
		return
	}
	st := loadMind(k.agentDir)
	if st.Paused {
		return
	}
	if st.SelfAt > 0 && now.Unix()-st.SelfAt < int64(selfCooldown/time.Second) {
		return
	}
	if rand.Float64() >= selfExciteChance {
		return
	}

	k.mu.Lock()
	cfg := k.config
	agent := k.agent
	k.mu.Unlock()
	if strings.TrimSpace(cfg.APIKey) == "" {
		return
	}

	emo, reason := k.emotion.DisplaySnapshot()
	hub := k.hubLinesForEval(braEvalHubLines)
	persona := k.system
	input := k.brainEval.buildInput(persona, emo, reason, hub, []string{"（这一轮说完了。）"}, k.lastBrainEvalLine())

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), braEvalTimeout)
		defer cancel()
		model := strings.TrimSpace(cfg.SmallModel)
		if model == "" {
			model = cfg.Model
		}
		raw, _, err := callSmallModel(ctx, cfg, model, selfExciteSystem(agent), input)
		if err != nil {
			return
		}
		line := trimRunes(sanitizeReflection(raw), selfBudget)
		if line == "" {
			return
		}
		k.record(HubEvent{
			At: now.Format("2006-01-02 15:04"), Function: FuncBrain, Actor: ActorAgent,
			Text: line, Knowledge: KnowledgeInteroception, Importance: 1,
			Memory: MemorySkip, Visibility: VisibilityAgent, Source: "self",
		})
		st := loadMind(k.agentDir)
		st.SelfAt = now.Unix()
		st.SelfCnt++
		saveMind(k.agentDir, st)
	}()
}

// notePauseChange 把暂停/恢复写进信息统筹，只给智能体看一句人话。
func (k *Kernel) notePauseChange(pausedNow, resumedNow bool, now time.Time) {
	var text string
	switch {
	case pausedNow:
		text = "心里太满了，先停一停。"
	case resumedNow:
		text = "好像缓过来一点了。"
	default:
		return
	}
	k.record(HubEvent{
		At: now.Format("2006-01-02 15:04"), Function: FuncBrain, Actor: ActorAgent,
		Text: text, Knowledge: KnowledgeInteroception, Importance: 1,
		Memory: MemorySkip, Visibility: VisibilityAgent, Source: "mind",
	})
}

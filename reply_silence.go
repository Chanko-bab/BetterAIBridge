package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// 「对方选择沉默」只在保姆栏留一条一次性提示。
//
// 触发/回复架构里，本轮触发源含 [对话]，但模型这一轮没有任何发往 [对话]
// 的回复时，不重试、不写空回复、不气泡也不语音；由内核调用 NoteReplySilence
// 记账，保姆栏据此显示一条 warn。它不是常驻问题：用户清空保姆栏就藏起来，
// 下一轮新的沉默（新的 Seq）仍会出现。
const (
	// replySilenceTTL 是这条提示的可见窗口；超过后自己消失。
	replySilenceTTL = 15 * time.Minute
	// replySilenceWindow 是没有等到回复的功能窗口。状态文件里的 Window 字段。
	replySilenceWindow = "对话"
	// replySilenceTitle 是保姆栏标题，与旧 Python 0.6.5 的文案一致。
	replySilenceTitle = "对方选择沉默"
	// replySilenceNote 只陈述行为事实，不要求用户动手。
	replySilenceNote = "这一轮没有回话，不会重试。"
	// replySilenceIDPrefix 加 Seq 组成每轮唯一的 NannyFact ID。
	replySilenceIDPrefix = "reply-silence:"
)

// replySilenceState 是 <agentDir>/entity/state/reply_silence.json 的内容。
//
// Seq 单调递增：清空或过期后只把 TriggerID/Window/At 清掉，Seq 仍保留，
// 所以下一轮一定是新的 ID，不会被保姆栏「清空本次」的记录误藏起来。
type replySilenceState struct {
	Seq       int64  `json:"seq"`
	TriggerID string `json:"trigger_id,omitempty"`
	Window    string `json:"window,omitempty"`
	At        string `json:"at,omitempty"` // RFC3339Nano
}

// replySilenceMu 序列化同一进程内的读改写；状态本身只落在文件里，不新增
// Kernel 字段，内核重启后 Seq 和 TTL 都还作数。
var replySilenceMu sync.Mutex

func replySilencePath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "state", "reply_silence.json")
}

func loadReplySilence(agentDir string) replySilenceState {
	var st replySilenceState
	if strings.TrimSpace(agentDir) == "" {
		return st
	}
	raw, err := os.ReadFile(replySilencePath(agentDir))
	if err != nil {
		return st
	}
	if err := json.Unmarshal(raw, &st); err != nil {
		return replySilenceState{}
	}
	return st
}

func saveReplySilence(agentDir string, st replySilenceState) error {
	if strings.TrimSpace(agentDir) == "" {
		return nil
	}
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(replySilencePath(agentDir), append(raw, '\n'), 0o644)
}

// activeAt 判断这条记录在 now 时是否仍应出现在保姆栏：Seq 有效、At 能解析，
// 且在 15 分钟 TTL 内（到点即过期）。
func (st replySilenceState) activeAt(now time.Time) bool {
	if st.Seq <= 0 {
		return false
	}
	at, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(st.At))
	if err != nil {
		return false
	}
	return now.Before(at.Add(replySilenceTTL))
}

func replySilenceSeqFromID(id string) int64 {
	if !strings.HasPrefix(id, replySilenceIDPrefix) {
		return 0
	}
	n, err := strconv.ParseInt(strings.TrimPrefix(id, replySilenceIDPrefix), 10, 64)
	if err != nil || n < 0 {
		return 0
	}
	return n
}

func replySilenceID(seq int64) string {
	return replySilenceIDPrefix + strconv.FormatInt(seq, 10)
}

// NoteReplySilence 记下一次「[对话] 没等到回复」的沉默。
//
// 每次调用都让 Seq 加一并落盘，然后通过现有 notifyKeyChange 机制触发
// 保姆栏刷新（AppService 已把 onKeyChange 接 NotifyNanny）。只写状态文件；
// 不写聊天、hub、待发气泡或语音。每轮只应调用一次。
//
// 注意：notifyKeyChange 会同步走到 AppService.NannyFacts（内部会取 k.mu），
// 所以调用方不要持有 k.mu。
func (k *Kernel) NoteReplySilence(triggerEventID string, now time.Time) {
	if k == nil {
		return
	}
	if now.IsZero() {
		now = time.Now()
	}
	replySilenceMu.Lock()
	st := loadReplySilence(k.agentDir)
	floor := st.Seq
	// 保姆栏的「清空」按 ID 记在数据根里，多个智能体共用一份。若状态文件
	// 被删或序号落后，清空记录里的最大序号也要抬起来，保证新 ID 不会撞上
	// 已经被清空过的旧 ID。
	if k.store != nil {
		for id := range readNannyDismissed(k.store.Root) {
			if n := replySilenceSeqFromID(id); n > floor {
				floor = n
			}
		}
	}
	next := replySilenceState{
		Seq:       floor + 1,
		TriggerID: strings.TrimSpace(triggerEventID),
		Window:    replySilenceWindow,
		At:        now.Format(time.RFC3339Nano),
	}
	_ = saveReplySilence(k.agentDir, next)
	replySilenceMu.Unlock()
	k.notifyKeyChange()
}

// ClearReplySilence 清掉当前这次沉默（新用户对话 / 任何 [对话] 出站后调用）。
//
// 只清 TriggerID/Window/At，保留 Seq：否则下次从 reply-silence:1 重新开始，
// 会被上次「清空保姆栏」记下的旧 ID 永远藏住。保姆栏若有这条提示，会立即
// 刷新消失。
func (k *Kernel) ClearReplySilence() {
	if k == nil || strings.TrimSpace(k.agentDir) == "" {
		return
	}
	replySilenceMu.Lock()
	st := loadReplySilence(k.agentDir)
	wasActive := st.activeAt(time.Now())
	if st.Seq > 0 {
		_ = saveReplySilence(k.agentDir, replySilenceState{Seq: st.Seq})
	}
	replySilenceMu.Unlock()
	if wasActive {
		k.notifyKeyChange()
	}
}

// replySilenceFact 是 nannyOpenFacts 挂载的那条 warn；TTL 外或已清空时不存在。
// 非 sticky：用户可以清空本次；ID 带 Seq，下一轮新 Seq 是另一条事实。
func (k *Kernel) replySilenceFact() (NannyFact, bool) {
	return k.replySilenceFactAt(time.Now())
}

// replySilenceFactAt 与 replySilenceFact 相同，但用调用方给的时钟，便于测 TTL。
func (k *Kernel) replySilenceFactAt(now time.Time) (NannyFact, bool) {
	if k == nil || strings.TrimSpace(k.agentDir) == "" {
		return NannyFact{}, false
	}
	replySilenceMu.Lock()
	st := loadReplySilence(k.agentDir)
	replySilenceMu.Unlock()
	if !st.activeAt(now) {
		return NannyFact{}, false
	}
	return NannyFact{
		ID:     replySilenceID(st.Seq),
		Level:  "warn",
		Title:  replySilenceTitle,
		Note:   replySilenceNote,
		sticky: false,
	}, true
}

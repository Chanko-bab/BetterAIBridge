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

// 打断的切点与保姆栏一次性提示。
//
// 智能体侧：noteInterrupted 把「从哪一句被打断」写进 [思考] 事件，让下一轮
// 提示词知道停在哪一句、下一句原本要说什么。
// 用户侧：保姆栏出现一条 warn「你打断了对方的话。」，非 sticky、唯一 ID、
// 短 TTL；每次打断都是新 ID，所以清空过一次不会把以后的提示也藏掉。
const (
	interruptNoticeTTL      = 60 * time.Second
	interruptNoticeTitle    = "你打断了对方的话。"
	interruptNoticeIDPrefix = "interrupt:"
)

// interruptDetail 由 finishReply 传入：pr.segments 与已回执段数。
type interruptDetail struct {
	Segments []string
	Sent     int
}

type interruptInfo struct {
	Text         string
	Wanted       []string
	BeforeSpeak  bool
	AllDisplayed bool
}

type interruptNoticeState struct {
	Seq          int64  `json:"seq"`
	At           string `json:"at,omitempty"`
	Quote        string `json:"quote,omitempty"`
	BeforeSpeak  bool   `json:"beforeSpeak,omitempty"`
	AllDisplayed bool   `json:"allDisplayed,omitempty"`
}

var interruptNoticeMu sync.Mutex

func interruptNoticePath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "state", "interrupt_notice.json")
}

func loadInterruptNotice(agentDir string) interruptNoticeState {
	var st interruptNoticeState
	if strings.TrimSpace(agentDir) == "" {
		return st
	}
	raw, err := os.ReadFile(interruptNoticePath(agentDir))
	if err != nil {
		return st
	}
	if json.Unmarshal(raw, &st) != nil {
		return interruptNoticeState{}
	}
	return st
}

func saveInterruptNotice(agentDir string, st interruptNoticeState) error {
	if strings.TrimSpace(agentDir) == "" {
		return nil
	}
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(interruptNoticePath(agentDir), append(raw, '\n'), 0o644)
}

func (st interruptNoticeState) activeAt(now time.Time) bool {
	if st.Seq <= 0 {
		return false
	}
	at, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(st.At))
	if err != nil {
		return false
	}
	return now.Before(at.Add(interruptNoticeTTL))
}

func interruptNoticeSeqFromID(id string) int64 {
	if !strings.HasPrefix(id, interruptNoticeIDPrefix) {
		return 0
	}
	n, err := strconv.ParseInt(strings.TrimPrefix(id, interruptNoticeIDPrefix), 10, 64)
	if err != nil || n < 0 {
		return 0
	}
	return n
}

func interruptNoticeID(seq int64) string {
	return interruptNoticeIDPrefix + strconv.FormatInt(seq, 10)
}

// quote 把一段回复压成可以安全放进提示词/Nanny 栏的一行引文。
func interruptQuote(raw string, maxRunes int) string {
	s := strings.Join(strings.Fields(strings.ReplaceAll(raw, "\r", " ")), " ")
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	if maxRunes <= 0 {
		maxRunes = 40
	}
	r := []rune(s)
	if len(r) > maxRunes {
		return string(r[:maxRunes]) + "…"
	}
	return s
}

// buildInterruptInfo 的口径：已经显示出来的句子（显示句=音频句）是被人看到的，
// 不能算“被打断”。只有它之后还没显示的 segments[sent:] 才是被打断的内容，
// 内心独白统一为“我还想说「...」，结果被打断了。”，不写第几分之几段。
func buildInterruptInfo(beforeSpeak bool, detail interruptDetail) interruptInfo {
	total := len(detail.Segments)
	sent := detail.Sent
	if sent < 0 {
		sent = 0
	}
	if sent > total {
		sent = total
	}
	if total == 0 {
		if beforeSpeak {
			return interruptInfo{Text: "我还没开口，对方就先说了。", BeforeSpeak: true}
		}
		return interruptInfo{Text: "我上一句话还没说完，被打断了。"}
	}

	// 关键：已显示句（segments[:sent]）不参与“被打断”；所有未显示句
	// （segments[sent:]）都是被打断的内容，不是只取“下一句”。
	remaining := detail.Segments[sent:]
	wanted := make([]string, 0, len(remaining))
	for _, s := range remaining {
		if q := interruptQuote(s, 60); q != "" {
			wanted = append(wanted, q)
		}
	}
	if len(wanted) > 0 {
		var b strings.Builder
		b.WriteString("我还想说")
		for _, q := range wanted {
			b.WriteString("「")
			b.WriteString(q)
			b.WriteString("」")
		}
		b.WriteString("，结果被打断了。")
		return interruptInfo{Text: b.String(), Wanted: wanted, BeforeSpeak: beforeSpeak}
	}

	// 没有未显示句：显示句已经完整出现，不能写成“被打断内容”。
	if sent > 0 {
		return interruptInfo{Text: "我想说的已经都显示出来了，对方先开口了。", AllDisplayed: true}
	}
	if beforeSpeak {
		return interruptInfo{Text: "我还没开口，对方就先说了。", BeforeSpeak: true}
	}
	return interruptInfo{Text: "我上一句话还没说完，被打断了。"}
}

// noteInterruptNotice 记录一次打断的一次性保姆事实，并推 nanny:facts。
// 与 reply-silence 一样只写状态文件；不进聊天/hub/提示词。
func (k *Kernel) noteInterruptNotice(info interruptInfo, now time.Time) {
	if k == nil || strings.TrimSpace(k.agentDir) == "" {
		return
	}
	if now.IsZero() {
		now = time.Now()
	}
	interruptNoticeMu.Lock()
	st := loadInterruptNotice(k.agentDir)
	floor := st.Seq
	// 清空过的旧 ID 不能复用，否则下一次打断会被用户上次的“清空”藏掉。
	if k.store != nil {
		for id := range readNannyDismissed(k.store.Root) {
			if n := interruptNoticeSeqFromID(id); n > floor {
				floor = n
			}
		}
	}
	next := interruptNoticeState{
		Seq:          floor + 1,
		At:           now.Format(time.RFC3339Nano),
		BeforeSpeak:  info.BeforeSpeak,
		AllDisplayed: info.AllDisplayed,
	}
	if len(info.Wanted) > 0 {
		next.Quote = interruptQuote(info.Wanted[0], 36)
	}
	_ = saveInterruptNotice(k.agentDir, next)
	interruptNoticeMu.Unlock()
	k.notifyKeyChange()
	// 到点主动再推一次，让打开着的保姆栏自己收掉过期提示。
	time.AfterFunc(interruptNoticeTTL, func() { k.notifyKeyChange() })
}

func (k *Kernel) interruptFact() (NannyFact, bool) {
	return k.interruptFactAt(time.Now())
}

func (k *Kernel) interruptFactAt(now time.Time) (NannyFact, bool) {
	if k == nil || strings.TrimSpace(k.agentDir) == "" {
		return NannyFact{}, false
	}
	interruptNoticeMu.Lock()
	st := loadInterruptNotice(k.agentDir)
	interruptNoticeMu.Unlock()
	if !st.activeAt(now) {
		return NannyFact{}, false
	}
	note := ""
	if st.BeforeSpeak {
		note = "对方还没开口。"
	} else if q := interruptQuote(st.Quote, 24); q != "" {
		note = "对方还想说「" + q + "」…。"
	} else if st.AllDisplayed {
		note = "对方的话已经都显示出来了。"
	}
	return NannyFact{
		ID:     interruptNoticeID(st.Seq),
		Level:  "warn",
		Title:  interruptNoticeTitle,
		Note:   note,
		sticky: false,
	}, true
}

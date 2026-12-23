package main

import (
	"fmt"
	"strings"
	"sync"
	"time"
)

// 打断与分段回复的收尾。
//
// 语义（按用户口径）：
//   - 助手一句话被拆成 1–3 段，段与段之间停一下；
//   - 用户在"停一下"期间说话 = 打断：后面还没发出去的段作废；
//   - 已经发出去的段是正常发言，不标"被打断"；
//   - 三段都发完后再说话，只是正常接话，不算打断。
//
// 因此助手行不能在 Chat 里立刻写盘：前端每显示一段回执一次，全部结束
// （或被打断、或超时）后，才把"已发段"拼起来写进 chat.jsonl / Hub。

// replyTimeout 是前端不回执时的兜底：到点把已回执的段落盘，避免吞消息。
const replyTimeout = 15 * time.Second

// hintTTL 是"刚刚"提示的有效期；打断后两轮内基本就会被用掉。
const hintTTL = 10 * time.Minute

// hintMax 是最多保留几条；超过就把更早的挤掉。
const hintMax = 2

type hintLine struct {
	text string
	at   time.Time
}

type pendingReply struct {
	id        string
	segments  []string
	function  string
	label     string
	createdAt time.Time

	mu       sync.Mutex
	sent     int  // 已回执的段数（0..len(segments)）
	finished bool // 已经落盘，后续回执一律忽略
	timer    *time.Timer
}

func (k *Kernel) ensureReplyMap() {
	if k.replies == nil {
		k.replies = make(map[string]*pendingReply)
	}
}

// startReply 注册一条待回执的回复，并起一个超时兜底。返回 messageId。
func (k *Kernel) startReply(segments []string, function, label string, now time.Time) string {
	k.replyMu.Lock()
	k.ensureReplyMap()
	k.replySeq++
	id := fmt.Sprintf("%d-%d", now.Unix(), k.replySeq)
	pr := &pendingReply{id: id, segments: segments, function: function, label: label, createdAt: now}
	k.replies[id] = pr
	k.replyMu.Unlock()

	pr.timer = time.AfterFunc(replyTimeout, func() {
		// 超时：把已经回执过的段落盘。这既可能是前端崩了，也可能是切页。
		k.finishReply(id, -1, false, true)
	})
	return id
}

// AckSegment 记录"第 index 段已经显示出来了"。允许乱序与重复：只推进计数。
func (k *Kernel) AckSegment(id string, index int) error {
	k.replyMu.Lock()
	pr := k.replies[id]
	k.replyMu.Unlock()
	if pr == nil {
		return fmt.Errorf("找不到这条回复")
	}
	pr.mu.Lock()
	defer pr.mu.Unlock()
	if pr.finished {
		return nil // 幂等：收尾之后再来回执不算错
	}
	if index < 0 {
		return nil
	}
	if index+1 > pr.sent {
		pr.sent = index + 1
	}
	if pr.sent > len(pr.segments) {
		pr.sent = len(pr.segments)
	}
	return nil
}

// FinishReply 收尾：sentCount<0 表示"用已回执的段数"；interrupted 为真时
// 说明用户打断了她，需要补一条 [大脑] 提示与情绪增量。
func (k *Kernel) FinishReply(id string, sentCount int, interrupted bool) error {
	return k.finishReply(id, sentCount, interrupted, false)
}

func (k *Kernel) finishReply(id string, sentCount int, interrupted, timeout bool) error {
	k.replyMu.Lock()
	pr := k.replies[id]
	delete(k.replies, id)
	k.replyMu.Unlock()
	if pr == nil {
		return nil
	}
	if pr.timer != nil {
		pr.timer.Stop()
	}

	pr.mu.Lock()
	if pr.finished {
		pr.mu.Unlock()
		return nil
	}
	pr.finished = true
	sent := pr.sent
	if sentCount >= 0 {
		sent = sentCount
	}
	if sent > len(pr.segments) {
		sent = len(pr.segments)
	}
	if sent < 0 {
		sent = 0
	}
	pr.mu.Unlock()

	if sent > 0 {
		text := strings.Join(pr.segments[:sent], "")
		// 只落盘已经发出去的段，并把分段一起保存：聊天页刷新/重开后按原段
		// 恢复成多个气泡，不能把原本分断的几句话合成一条。
		sentSegments := append([]string(nil), pr.segments[:sent]...)
		k.appendAssistantWith(pr.function, text, pr.label, sentSegments...)
		// 说完一轮才评估要不要主动开口：不能在回复还没说完时抢话。
		go k.tryProactive("turn")
	}
	if interrupted {
		// 生成阶段就被打断（sent==0）和"说了一半"要分开说：不然她会以为
		// 自己已经开过口。把已回执的段与切点一起传进去，让 [思考] 能写出
		// 停在哪一句、下一句原本要说什么，而不是只有一句“被打断了”。
		k.noteInterrupted(sent == 0, interruptDetail{Segments: pr.segments, Sent: sent})
	}
	if timeout && sent == 0 {
		// 超时且一段都没回执：什么都不写，避免凭空出现一句话。
		return nil
	}
	return nil
}

// noteInterrupted 写一条 [思考] 事件（带切点）、施加 cut_off、挂一次性保姆提示。
// "刚刚"提示队列仍保留（历史接口），但该层已不注入提示词。
func (k *Kernel) noteInterrupted(beforeSpeak bool, details ...interruptDetail) {
	detail := interruptDetail{}
	if len(details) > 0 {
		detail = details[0]
	}
	info := buildInterruptInfo(beforeSpeak, detail)
	text := info.Text
	k.addHint(text)
	k.emotion.ApplyStimulus("cut_off")
	k.record(HubEvent{
		At:         time.Now().Format("2006-01-02 15:04"),
		Project:    ProjectBAB,
		Function:   FuncBrain,
		Actor:      ActorAgent,
		Text:       text,
		Knowledge:  KnowledgeInteroception,
		Importance: 2,
		Memory:     MemoryDigest,
		Cooldown:   "interrupt",
		Cool:       time.Minute,
		Source:     "interrupt",
	})
	k.noteInterruptNotice(info, time.Now())
}

// addHint 把一句话塞进"刚刚"，最多两条、十分钟内有效。
func (k *Kernel) addHint(text string) {
	text = strings.TrimSpace(text)
	if text == "" {
		return
	}
	now := time.Now()
	k.hintsMu.Lock()
	defer k.hintsMu.Unlock()
	kept := make([]hintLine, 0, len(k.hints)+1)
	for _, h := range k.hints {
		if now.Sub(h.at) <= hintTTL && h.text != text {
			kept = append(kept, h)
		}
	}
	kept = append(kept, hintLine{text: text, at: now})
	if len(kept) > hintMax {
		kept = kept[len(kept)-hintMax:]
	}
	k.hints = kept
}

// takeHints 取走当前提示（用过即清，避免同一件事连续两轮反复说）。
func (k *Kernel) takeHints() []string {
	now := time.Now()
	k.hintsMu.Lock()
	defer k.hintsMu.Unlock()
	out := make([]string, 0, len(k.hints))
	for _, h := range k.hints {
		if now.Sub(h.at) <= hintTTL {
			out = append(out, h.text)
		}
	}
	k.hints = nil
	return out
}

// AbortChat 取消正在生成的请求（用户在请求返回前就说话了）。
func (k *Kernel) AbortChat() {
	k.cancelMu.Lock()
	cancel := k.chatCancel
	k.cancelMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

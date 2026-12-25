package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"strings"
	"sync"
	"time"
)

// module_room_reply.go：通用房间回复等待。
//
// 与信息统筹分开：这里只负责“什么时候让谁回”。入站消息与上下文仍走
// kernel 的 /v1/modules/ingest + Hub/InfoStore。任何使用本入口的模块都遵守：
//   - 普通消息：候选等待随机 6–8 秒；先到点且仍在线/选中者发言，非空回复后
//     其他候选取消；沉默/失败由后续到点者补位；
//   - 被 mentions 点名（@/叫名字/群体称呼由模组解析）：只让被点名的候选回应，
//     到点后各自 1 秒起答；多人被点名时每人都可回一次（不互相取消）；
//   - 普通消息没有点名时，仍然只让最先到点的一位发言；
//   - 新用户消息取消旧轮并重新计时；迟到结果丢弃。

// 可注入，测试时缩短到毫秒。
var (
	roomRoundWaitMin     = 6 * time.Second
	roomRoundWaitMax     = 8 * time.Second
	roomRoundMentionWait = 1 * time.Second
	roomRoundNewTimer    = func(d time.Duration, fn func()) *time.Timer { return time.AfterFunc(d, fn) }
	roomRoundRandMu      sync.Mutex
	roomRoundRandFn      = rand.Float64
)

type roomRoundCandidate struct {
	Member       ModuleRosterMember
	TriggerHubID string
	deadline     time.Time
	timer        *time.Timer
	fired        bool
	attempted    bool
	done         bool
}

type roomRoundFailure struct {
	Slug  string `json:"slug"`
	Name  string `json:"name"`
	Error string `json:"error"`
}

type roomRoundReply struct {
	Slug string `json:"slug"`
	Name string `json:"name"`
	Text string `json:"text"`
}

type roomRound struct {
	ID          string
	ModuleID    string
	InstanceID  string
	Window      string
	MessageID   string
	TriggerText string
	TriggerAt   string
	candidates  map[string]*roomRoundCandidate
	order       []string
	active      bool
	spoken      bool
	inFlight    string
	failures    []roomRoundFailure
	silent      []string
	replies     []roomRoundReply
	multi       bool
	history     []moduleReplyEvent
}

type roomRoundRequest struct {
	Instance  string             `json:"instance"`
	MessageID string             `json:"messageId"`
	Text      string             `json:"text"`
	Window    string             `json:"window,omitempty"`
	At        string             `json:"at,omitempty"`
	Mentions  []string           `json:"mentions,omitempty"`
	History   []moduleReplyEvent `json:"history,omitempty"`
}

func roomRoundDelay(mentioned bool) time.Duration {
	if mentioned {
		return roomRoundMentionWait
	}
	minWait, maxWait := roomRoundWaitMin, roomRoundWaitMax
	if maxWait < minWait {
		maxWait = minWait
	}
	roomRoundRandMu.Lock()
	f := roomRoundRandFn()
	roomRoundRandMu.Unlock()
	if f < 0 {
		f = 0
	}
	if f > 1 {
		f = 1
	}
	return minWait + time.Duration(f*float64(maxWait-minWait))
}

func roomRoundKey(moduleID, instance string) string {
	return strings.TrimSpace(moduleID) + "\x1f" + strings.TrimSpace(instance)
}

func stopRoomRoundTimers(round *roomRound) {
	for _, c := range round.candidates {
		if c.timer != nil {
			c.timer.Stop()
		}
	}
}

// cancelRoomRoundLocked 取消当前房间的未完成轮；调用方持有 s.roomMu。
func (s *Store) cancelRoomRoundLocked(key string) *roomRound {
	old := s.roomRounds[key]
	if old == nil {
		return nil
	}
	old.active = false
	stopRoomRoundTimers(old)
	delete(s.roomRounds, key)
	return old
}

func (s *Store) cancelRoomRoundsForModule(moduleID string) {
	s.roomMu.Lock()
	defer s.roomMu.Unlock()
	for key, round := range s.roomRounds {
		if round.ModuleID == moduleID {
			round.active = false
			stopRoomRoundTimers(round)
			delete(s.roomRounds, key)
		}
	}
}

func (s *Store) cancelRoomRound(moduleID, instance string) {
	s.roomMu.Lock()
	defer s.roomMu.Unlock()
	s.cancelRoomRoundLocked(roomRoundKey(moduleID, instance))
}

// handleModuleRoomRound 是 POST /v1/modules/room-round：接收房间新消息，先入
// 信息统筹，再按先到点者发言调度回复。返回立即完成（不阻塞模型/等待）。
func (s *Store) handleModuleRoomRound(w http.ResponseWriter, r *http.Request) {
	if !s.gatewayAuth(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 POST"})
		return
	}
	moduleID := strings.TrimSpace(r.Header.Get(moduleHeader))
	if moduleID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 " + moduleHeader})
		return
	}
	var req roomRoundRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
		return
	}
	req.MessageID = strings.TrimSpace(req.MessageID)
	req.Text = strings.TrimSpace(req.Text)
	if req.MessageID == "" || req.Text == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "room-round 需要 messageId 与 text"})
		return
	}
	m, inst, err := s.moduleEventGate(moduleID, req.Instance)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": err.Error()})
		return
	}
	if inst.Origin != "source" && !moduleFunctionAllows(m, inst.Kind, CapReplyable) {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "这个功能不可回复"})
		return
	}
	window := strings.TrimSpace(req.Window)
	if window == "" {
		window = moduleWindowLabel(inst)
	}
	// 房间快照 + 当前消息：用于给每位候选补录/去重，不直接作为模型上下文。
	history := make([]moduleReplyEvent, 0, len(req.History)+1)
	seen := map[string]bool{}
	for _, ev := range req.History {
		id := strings.TrimSpace(ev.ID)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		history = append(history, ev)
	}
	current := moduleReplyEvent{ID: req.MessageID, Kind: "user", Actor: ActorUser, Text: req.Text, At: req.At}
	if seen[req.MessageID] {
		for i := range history {
			if strings.TrimSpace(history[i].ID) == req.MessageID {
				history[i] = current
				break
			}
		}
	} else {
		history = append(history, current)
	}
	if len(history) > 120 {
		history = history[len(history)-120:]
	}

	view, err := s.moduleRosterFor(moduleID, inst.ID)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": err.Error()})
		return
	}
	online := make([]ModuleRosterMember, 0, len(view.Members))
	for _, member := range view.Members {
		if member.Online {
			online = append(online, member)
		}
	}
	mentions := map[string]bool{}
	for _, raw := range req.Mentions {
		if slug := strings.TrimSpace(raw); slug != "" {
			mentions[slug] = true
		}
	}
	useMentions := len(mentions) > 0
	wanted := map[string]bool{}
	for _, member := range online {
		if mentions[member.Slug] {
			wanted[member.Slug] = true
		}
	}
	key := roomRoundKey(moduleID, inst.ID)
	// 新消息即取消同房间上一轮未完成等待/发言权（旧迟到结果丢弃）。
	s.roomMu.Lock()
	s.cancelRoomRoundLocked(key)
	s.roomMu.Unlock()
	if len(online) == 0 {
		out := map[string]any{
			"ok": true, "roundId": "", "messageId": req.MessageID, "candidates": []string{}, "outcome": "no_online",
		}
		if useMentions {
			out["outcome"] = "mention_offline"
			out["error"] = "被点名的成员当前不在线"
		}
		writeJSON(w, http.StatusOK, out)
		return
	}

	// 先把快照写进每个在线成员的信息统筹（信息统筹是总感知）；只有被点名/
	// 本轮有资格回应的成员才进入回复调度。
	round := &roomRound{
		ModuleID:    moduleID,
		InstanceID:  inst.ID,
		Window:      window,
		MessageID:   req.MessageID,
		TriggerText: req.Text,
		TriggerAt:   req.At,
		candidates:  map[string]*roomRoundCandidate{},
		order:       make([]string, 0, len(online)),
		active:      true,
		multi:       useMentions,
		history:     append([]moduleReplyEvent(nil), history...),
	}
	ingestFailed := 0
	var firstErr string
	for _, member := range online {
		ids, ingestErr := s.ingestRoomHistoryToKernel(m, inst, window, member.Slug, history)
		if ingestErr != nil {
			ingestFailed++
			if firstErr == "" {
				firstErr = ingestErr.Error()
			}
			continue
		}
		// 被点名时，没有被点到的在线成员仍收信息统筹，但不获得本轮发言权。
		if useMentions && !wanted[member.Slug] {
			continue
		}
		triggerID := ids[req.MessageID]
		if triggerID == "" {
			ingestFailed++
			if firstErr == "" {
				firstErr = "入站后缺少当前消息的 Hub id"
			}
			continue
		}
		round.candidates[member.Slug] = &roomRoundCandidate{
			Member: member, TriggerHubID: triggerID,
		}
		round.order = append(round.order, member.Slug)
	}
	if len(round.order) == 0 {
		out := map[string]any{
			"ok": true, "roundId": "", "messageId": req.MessageID, "candidates": []string{},
			"outcome": "unavailable",
		}
		if useMentions {
			out["outcome"] = "mention_offline"
			out["error"] = "被点名的成员当前不在线"
		} else if firstErr != "" {
			out["error"] = firstErr
		}
		writeJSON(w, http.StatusOK, out)
		return
	}

	s.roomMu.Lock()
	s.roomSeq++
	round.ID = fmt.Sprintf("rr-%d", s.roomSeq)
	if s.roomRounds == nil {
		s.roomRounds = map[string]*roomRound{}
	}
	s.roomRounds[key] = round
	s.roomMu.Unlock()

	for _, slug := range round.order {
		c := round.candidates[slug]
		d := roomRoundDelay(mentions[slug])
		c.deadline = time.Now().Add(d)
		targetRound, targetSlug := round, slug
		c.timer = roomRoundNewTimer(d, func() { s.roomRoundTimerFired(targetRound, targetSlug) })
	}
	candidates := append([]string(nil), round.order...)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "roundId": round.ID, "messageId": req.MessageID, "candidates": candidates,
		"outcome": "queued", "window": window,
	})
}

// ingestRoomHistoryToKernel 把房间快照交给目标内核写信息统筹，返回消息 id → Hub id。
func (s *Store) ingestRoomHistoryToKernel(m ModuleManifest, inst FunctionInstance, window, slug string, history []moduleReplyEvent) (map[string]string, error) {
	base := strings.TrimSuffix(s.liveKernelURL(slug), "/")
	if base == "" {
		return nil, fmt.Errorf("%s 当前不在线（内核不可达）", slug)
	}
	body := moduleIngestRequest{
		Project: m.ID, Function: window, Instance: inst.ID, Source: "pbab:" + m.ID,
		Member: slug, Events: history,
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequest(http.MethodPost, base+"/v1/modules/ingest", bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("入站信息统筹失败：%v", err)
	}
	defer resp.Body.Close()
	rawResp, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("入站信息统筹失败：HTTP %d %s", resp.StatusCode, snippetOf(rawResp))
	}
	var out struct {
		OK    bool              `json:"ok"`
		IDs   map[string]string `json:"ids"`
		Error string            `json:"error"`
	}
	if err := json.Unmarshal(rawResp, &out); err != nil || !out.OK {
		if out.Error == "" {
			out.Error = "入站响应格式不对"
		}
		return nil, fmt.Errorf("入站信息统筹失败：%s", out.Error)
	}
	return out.IDs, nil
}

func (s *Store) roomRoundTimerFired(round *roomRound, slug string) {
	s.roomMu.Lock()
	if !round.active || round.spoken {
		s.roomMu.Unlock()
		return
	}
	c := round.candidates[slug]
	if c == nil || c.done || c.attempted || c.fired {
		s.roomMu.Unlock()
		return
	}
	c.fired = true
	if round.inFlight != "" {
		// 当前有一句还在等模型；等它沉默/失败后再让已到点的候选补位。
		s.roomMu.Unlock()
		return
	}
	c.attempted = true
	round.inFlight = slug
	s.roomMu.Unlock()
	go s.attemptRoomRound(round, slug)
}

func (s *Store) attemptRoomRound(round *roomRound, slug string) {
	view, err := s.moduleRosterFor(round.ModuleID, round.InstanceID)
	if err != nil {
		s.finishRoomRoundAttempt(round, slug, "", fmt.Errorf("读取成员失败：%v", err))
		return
	}
	var member *ModuleRosterMember
	for i := range view.Members {
		if view.Members[i].Slug == slug && view.Members[i].Online {
			m := view.Members[i]
			member = &m
			break
		}
	}
	if member == nil {
		s.finishRoomRoundAttempt(round, slug, "", fmt.Errorf("现在不在线或不在选中名单"))
		return
	}
	reply, err := s.callRoomRoundKernelReply(round, *member)
	s.finishRoomRoundAttempt(round, slug, reply, err)
}

func (s *Store) callRoomRoundKernelReply(round *roomRound, member ModuleRosterMember) (string, error) {
	m, inst, err := s.moduleEventGate(round.ModuleID, round.InstanceID)
	if err != nil {
		return "", err
	}
	base := strings.TrimSuffix(s.liveKernelURL(member.Slug), "/")
	if base == "" {
		return "", fmt.Errorf("内核不可达")
	}
	// events 只是一条触发/引用元数据（使用 Hub 行 id），不再作为上下文正文。
	trigger := moduleReplyEvent{ID: round.candidates[member.Slug].TriggerHubID, Kind: "user", Actor: ActorUser, Text: round.TriggerText, At: round.TriggerAt}
	body := map[string]any{
		"project":        m.ID,
		"function":       moduleWindowLabel(inst),
		"window":         round.Window,
		"capabilities":   []string{CapReplyable},
		"instance":       inst.ID,
		"source":         m.ID,
		"member":         member.Slug,
		"overview":       s.modulePromptContext(m.ID, inst.ID, member.Slug),
		"objectRelation": s.moduleObjectRelationForEvents(m, inst, member.Slug, round.history),
		"objects":        s.moduleReplyObjectsForEvents(m, inst, member.Slug, round.history),
		"events":         []moduleReplyEvent{trigger},
	}
	raw, _ := json.Marshal(body)
	req, err := http.NewRequest(http.MethodPost, base+"/v1/modules/reply", bytes.NewReader(raw))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: replyCallTimeout}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	rawResp, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("内核返回 HTTP %d：%s", resp.StatusCode, snippetOf(rawResp))
	}
	var out struct {
		OK    bool   `json:"ok"`
		Reply string `json:"reply"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(rawResp, &out); err != nil {
		return "", fmt.Errorf("内核回复不是 JSON")
	}
	if !out.OK {
		if out.Error == "" {
			out.Error = "内核没给回复"
		}
		return "", fmt.Errorf("%s", out.Error)
	}
	return strings.TrimSpace(out.Reply), nil
}

func roomRoundAllDone(round *roomRound) bool {
	for _, c := range round.candidates {
		if !c.done {
			return false
		}
	}
	return true
}

// finishRoomRoundAttempt 记录一次尝试结果，并决定补位/结束/胜利。
// 普通消息（single）仍是先到点者非空回复即结束；点名轮（multi）里每个被点名
// 候选各回一次，沉默/失败不阻塞其他人，全部结束后一次回传 replies。
func (s *Store) finishRoomRoundAttempt(round *roomRound, slug, reply string, err error) {
	s.roomMu.Lock()
	if !round.active {
		s.roomMu.Unlock()
		return
	}
	c := round.candidates[slug]
	if c == nil {
		s.roomMu.Unlock()
		return
	}
	round.inFlight = ""
	c.done = true
	name := c.Member.Name
	if name == "" {
		name = slug
	}
	if err != nil {
		round.failures = append(round.failures, roomRoundFailure{Slug: slug, Name: name, Error: err.Error()})
	} else if reply != "" {
		round.replies = append(round.replies, roomRoundReply{Slug: slug, Name: name, Text: reply})
		if !round.multi {
			round.spoken = true
		}
	} else {
		round.silent = append(round.silent, name)
	}

	if round.spoken {
		round.active = false
		stopRoomRoundTimers(round)
		delete(s.roomRounds, roomRoundKey(round.ModuleID, round.InstanceID))
		result := s.roomRoundResult(round)
		s.roomMu.Unlock()
		go s.notifyRoomRoundResult(round, result)
		return
	}

	// 先让本轮里已经到点但排在在途调用之后的候选补位。
	next := ""
	for _, candidateSlug := range round.order {
		cc := round.candidates[candidateSlug]
		if cc != nil && cc.fired && !cc.attempted && !cc.done {
			next = candidateSlug
			break
		}
	}
	if next != "" {
		nc := round.candidates[next]
		nc.attempted = true
		round.inFlight = next
		s.roomMu.Unlock()
		go s.attemptRoomRound(round, next)
		return
	}
	if roomRoundAllDone(round) {
		round.active = false
		stopRoomRoundTimers(round)
		delete(s.roomRounds, roomRoundKey(round.ModuleID, round.InstanceID))
		result := s.roomRoundResult(round)
		s.roomMu.Unlock()
		go s.notifyRoomRoundResult(round, result)
		return
	}
	s.roomMu.Unlock()
}

func (s *Store) roomRoundResult(round *roomRound) map[string]any {
	outcome := "silent"
	if len(round.replies) > 0 {
		outcome = "replied"
	} else if len(round.failures) > 0 {
		outcome = "failed"
	}
	errs := make([]map[string]any, 0, len(round.failures))
	for _, f := range round.failures {
		errs = append(errs, map[string]any{"slug": f.Slug, "name": f.Name, "error": f.Error})
	}
	payload := map[string]any{
		"action":    "room_round_result",
		"roundId":   round.ID,
		"messageId": round.MessageID,
		"outcome":   outcome,
		"final":     true,
		"errors":    errs,
		"silent":    append([]string(nil), round.silent...),
	}
	replies := make([]map[string]any, 0, len(round.replies))
	for _, r := range round.replies {
		replies = append(replies, map[string]any{"slug": r.Slug, "name": r.Name, "text": r.Text})
	}
	payload["replies"] = replies
	if len(replies) == 1 {
		// 兼容只认单 reply 的旧读取方；新模块优先读 replies。
		payload["reply"] = replies[0]
	}
	return payload
}

func (s *Store) notifyRoomRoundResult(round *roomRound, payload map[string]any) {
	for attempt := 0; attempt < 3; attempt++ {
		if _, err := newModuleRPC(s, round.ModuleID).call("run", payload); err == nil {
			return
		}
		time.Sleep(150 * time.Millisecond)
	}
	s.logModuleEvent(round.ModuleID, "REJECT", fmt.Sprintf("room-round 结果回传失败 round=%s", round.ID))
}

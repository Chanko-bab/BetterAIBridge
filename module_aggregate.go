package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

// P4：聚合与回复。
//
// 触发回复的只有「用户 / 第三方」两类事件；智能体自己的上行（agent）只落 hub，
// 否则会自己回自己。聚合窗口取功能表 aggregate.windowMs（默认 5s），
// 条数上限取 aggregate.maxBatch（默认 20）；重要度 >= 3 视为急件，立即 flush。

const (
	defaultAggWindowMs = 5000
	defaultAggMaxBatch = 20
	urgentImportance   = 3
	replyCallTimeout   = 90 * time.Second
)

type aggKey struct {
	Module   string
	Instance string
	// Member 是这条批次的收件成员（P4-2）：共用/共处同一实例可能按成员分桶，
	// 回传 run 时带上，模组才知道「是谁回的」。
	Member string
}

type aggEvent struct {
	ID            string `json:"id"`
	Actor         string `json:"actor"`
	Text          string `json:"text"`
	ObjectID      string `json:"objectId,omitempty"`
	ObjectDisplay string `json:"objectDisplay,omitempty"`
}

type aggBatch struct {
	key      aggKey
	project  string
	function string
	window   string // [功能] = the accessible conversation instance
	replyTo  string // P4-2：host=只留宿主场景；module=回传给模组（缺省）
	events   []aggEvent
	firstAt  time.Time // 批内第一条事件入窗的时间，算平均延迟用
	timer    *time.Timer
}

var aggMu sync.Mutex

func (s *Store) aggState() map[aggKey]*aggBatch {
	if s.agg == nil {
		s.agg = map[aggKey]*aggBatch{}
	}
	return s.agg
}

// enqueueModuleEvent 把一条已落 hub 的事件放进聚合窗口。
// hubID 为空时不参与回复，只当记录。member 是收件成员，replyTo 是回执去向
// （host 只留宿主场景、module 回传模组，缺省 module）。
func (s *Store) enqueueModuleEvent(moduleID, moduleName, function, instance, hubID, actor, text, intent string, importance int, member, replyTo, window, object string) {
	s.enqueueModuleEventWithObject(moduleID, moduleName, function, instance, hubID, actor, text, intent, importance, member, replyTo, window, object, "", "")
}

// enqueueModuleEventWithObject 额外保留原始模组对象 ID/昵称，供回复时按位置取关系提示。
func (s *Store) enqueueModuleEventWithObject(moduleID, moduleName, function, instance, hubID, actor, text, intent string, importance int, member, replyTo, window, object, rawObjectID, rawObjectDisplay string) {
	if strings.TrimSpace(hubID) == "" || text == "" {
		return
	}
	if actor == ActorAgent || intent == "hint" {
		return // 只对用户/第三方说话回应；hint 只进上下文（见文件头）
	}
	if m, err := s.getModule(moduleID); err == nil && !moduleFunctionAllows(m, function, CapReplyable) {
		return // 不可回复的功能窗口只进信息统筹上下文，不自动回话
	}
	s.metricBook().eligible(moduleID)
	key := aggKey{Module: moduleID, Instance: instance, Member: strings.TrimSpace(member)}
	aggWindow, maxBatch := s.aggregateSettings(moduleID, function)

	aggMu.Lock()
	b := s.aggState()[key]
	if b == nil {
		b = &aggBatch{key: key, project: moduleName, function: function, window: window, replyTo: replyTo, firstAt: time.Now()}
		s.aggState()[key] = b
	}
	if strings.TrimSpace(b.window) == "" {
		b.window = window
	}
	aggActor := actor
	if strings.TrimSpace(object) != "" {
		aggActor = strings.TrimSpace(object)
	}
	b.events = append(b.events, aggEvent{
		ID: hubID, Actor: aggActor, Text: text,
		ObjectID: strings.TrimSpace(rawObjectID), ObjectDisplay: strings.TrimSpace(rawObjectDisplay),
	})
	if b.timer == nil {
		batch := b
		b.timer = time.AfterFunc(time.Duration(aggWindow)*time.Millisecond, func() { s.flushAggregate(batch) })
	}
	urgent := importance >= urgentImportance
	full := len(b.events) >= maxBatch
	aggMu.Unlock()

	if urgent || full {
		s.flushAggregate(b)
	}
}

// aggregateSettings 读功能表上的 aggregate（windowMs/maxBatch），缺省用常量。
func (s *Store) aggregateSettings(moduleID, function string) (int, int) {
	window, maxBatch := defaultAggWindowMs, defaultAggMaxBatch
	m, err := s.getModule(moduleID)
	if err != nil {
		return window, maxBatch
	}
	for _, f := range m.Functions {
		if f.Key != function || f.Aggregate == nil {
			continue
		}
		if f.Aggregate.WindowMs > 0 {
			window = f.Aggregate.WindowMs
		}
		if f.Aggregate.MaxBatch > 0 {
			maxBatch = f.Aggregate.MaxBatch
		}
		break
	}
	return window, maxBatch
}

// flushAggregate 取走当前批次（同批只发一次）。
func (s *Store) flushAggregate(b *aggBatch) {
	aggMu.Lock()
	cur := s.aggState()[b.key]
	if cur != b {
		aggMu.Unlock()
		return
	}
	if len(b.events) == 0 {
		aggMu.Unlock()
		return
	}
	events := b.events
	delete(s.aggState(), b.key)
	aggMu.Unlock()

	if b.timer != nil {
		b.timer.Stop()
	}
	go s.replyToBatch(b, events)
}

// callToken 匹配回复末尾的「动作调用」：<<call:动作名 {"参数":...}>>
// 与 live2d 的 <<act:id>> 同一思路：只认整行、只认最后一行，正文里的不执行。
var callTokenRE = regexp.MustCompile(`^<<call:([a-zA-Z][a-zA-Z0-9_-]*)\s*(\{.*\})?>>$`)

// parseCallToken 从回复里取动作：返回去掉标记的正文、动作名与参数。
func parseCallToken(reply string) (clean, action string, params map[string]any) {
	lines := strings.Split(strings.ReplaceAll(reply, "\r\n", "\n"), "\n")
	last := len(lines) - 1
	for last >= 0 && strings.TrimSpace(lines[last]) == "" {
		last--
	}
	if last < 0 {
		return reply, "", nil
	}
	m := callTokenRE.FindStringSubmatch(strings.TrimSpace(lines[last]))
	if m == nil {
		return reply, "", nil
	}
	if strings.TrimSpace(m[2]) != "" {
		if err := json.Unmarshal([]byte(m[2]), &params); err != nil {
			return reply, "", nil // 参数坏了就整条不执行，正文照发
		}
	}
	clean = strings.TrimSpace(strings.Join(append(lines[:last], lines[last+1:]...), "\n"))
	if clean == "" {
		return reply, "", nil
	}
	return clean, m[1], params
}

// replyToBatch 请内核生成一句回复，再把回复回传给模组（run 动词）。
// 回复里若带 <<call:动作 {...}>>，先执行一次动作（run + 注册建议），再回传正文。
func (s *Store) replyToBatch(b *aggBatch, events []aggEvent) {
	s.metricBook().batch(b.key.Module)
	ids := make([]string, 0, len(events))
	for _, e := range events {
		ids = append(ids, e.ID)
	}
	reply, hubID, refs, err := s.callModuleReply(b, events)
	latency := time.Since(b.firstAt)
	if err != nil {
		s.metricBook().reply(b.key.Module, 0, len(events), 0, err)
		s.logModuleEvent(b.key.Module, "REJECT", "回复失败："+err.Error())
		return
	}
	s.metricBook().reply(b.key.Module, refs, len(events), latency, nil)
	s.logModuleEvent(b.key.Module, "OK", fmt.Sprintf("reply %s id=%s refs=%d", b.key.Instance, hubID, refs))
	if strings.TrimSpace(reply) == "" {
		s.logModuleEvent(b.key.Module, "OK", fmt.Sprintf("skip %s（这次没有在当前窗口回话）", b.key.Instance))
		return
	}

	clean, action, params := parseCallToken(reply)
	if action != "" {
		// 回复里的 <<call:…>> 属于「回复时机」的动作，source=reply。
		_, _ = s.runAction(b.key.Module, b.key.Instance, action, "reply", params)
	}
	// P7 B2：正文里显式的 <<act:…>> 是「思考中主动动作」，剥掉后各自执行。
	clean, acts := extractActTokens(clean)
	for _, a := range acts {
		_, _ = s.runAction(b.key.Module, b.key.Instance, a.Action, "thinking", a.Params)
	}

	// P4-2：replyTo=host 时回复只留在宿主场景（内核已写 hub），不回传模组；
	// 缺省/显式 module 才走 run 回传（房间自己就是场景）。
	if b.replyTo == "host" {
		s.logModuleEvent(b.key.Module, "OK", fmt.Sprintf("reply host %s id=%s refs=%d（只留宿主场景）", b.key.Instance, hubID, refs))
		return
	}

	// 阶段二：回传模组。模组没运行/没实现 run 只记日志，不影响 hub 已写下的回复。
	s.forwardReply(b, clean, ids)
}

// forwardReply 把最终正文交给模组 run。
func (s *Store) forwardReply(b *aggBatch, reply string, ids []string) {
	payload := map[string]any{
		"instance":   b.key.Instance,
		"reply":      reply,
		"references": ids,
	}
	if b.key.Member != "" {
		payload["member"] = b.key.Member
	}
	if out, err := newModuleRPC(s, b.key.Module).call("run", payload); err != nil {
		s.logModuleEvent(b.key.Module, "REJECT", "回传模组失败："+err.Error())
		return
	} else {
		s.applyRegisterSuggestions(b.key.Module, out)
	}
}

// callModuleReply 调内核 /v1/modules/reply，拿回一句回复、它的 hub 行 id，以及
// 这条回复实际引用到的事件数（P6 引用完整率用；老内核不回 refs 时按 0 算）。
func (s *Store) callModuleReply(b *aggBatch, events []aggEvent) (string, string, int, error) {
	m, err := s.getModule(b.key.Module)
	if err != nil {
		return "", "", 0, err
	}
	desc, prompt := "", ""
	var capabilities []string
	overview := ""
	if m.Protocol >= 2 {
		overview = s.modulePromptContext(m.ID, b.key.Instance, b.key.Member)
		capabilities = []string{CapReplyable}
	} else {
		for _, f := range m.Functions {
			if f.Key == b.function {
				desc, prompt = f.Description, f.AgentPrompt
				capabilities = append(capabilities, f.Capabilities...)
				break
			}
		}
	}
	window := strings.TrimSpace(b.window)
	if window == "" {
		window = b.key.Instance
	}
	objectRelation := ""
	var replyObjects []moduleReplyObject
	if m.Protocol >= 2 {
		list, _ := s.loadFunctionInstances(m.ID)
		if inst, ok := instanceByID(list, b.key.Instance); ok {
			// 功能对象提示词与关系网共用同一 content 生成器；旧“印象/知道的/最近一次”
			// 格式退出。旧的 moduleObjectRelationLayer 仅留兼容/测试，不再进回复。
			relEvents := make([]moduleReplyEvent, 0, len(events))
			for _, e := range events {
				if strings.TrimSpace(e.ObjectID) != "" {
					relEvents = append(relEvents, moduleReplyEvent{Object: e.ObjectID})
				}
			}
			objectRelation = s.moduleObjectRelationForEvents(m, inst, b.key.Member, relEvents)
			replyObjects = s.moduleReplyObjectsForBatch(m, b, inst, events)
		}
	}
	project := b.project
	if m.Protocol >= 2 {
		// [模组] 槽恒为模组 ID，不随显示名或调用方缓存变化。
		project = m.ID
	}
	body := map[string]any{
		"project":      project,
		"function":     b.function,
		"window":       window,
		"capabilities": capabilities,
		"instance":     b.key.Instance,
		"description":  desc,
		"prompt":       prompt,
		"source":       b.key.Module,
		"events":       events,
	}
	if overview != "" {
		body["overview"] = overview
	}
	if objectRelation != "" {
		body["objectRelation"] = objectRelation
	}
	if len(replyObjects) > 0 {
		body["objects"] = replyObjects
	}
	if b.key.Member != "" {
		body["member"] = b.key.Member
	}
	if m.Protocol < 2 {
		if identity := s.instanceIdentityBlock(b.key.Module, b.key.Instance); identity != "" {
			body["identity"] = identity
		}
	}
	raw, _ := json.Marshal(body)
	target := strings.TrimSuffix(s.KernelURL(), "/") + "/v1/modules/reply"
	req, err := http.NewRequest(http.MethodPost, target, bytes.NewReader(raw))
	if err != nil {
		return "", "", 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: replyCallTimeout}
	resp, err := client.Do(req)
	if err != nil {
		return "", "", 0, err
	}
	defer resp.Body.Close()
	var out struct {
		OK    bool   `json:"ok"`
		Reply string `json:"reply"`
		ID    string `json:"id"`
		Refs  int    `json:"refs"`
		Error string `json:"error"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return "", "", 0, err
	}
	if !out.OK {
		if out.Error == "" {
			out.Error = "内核没给回复"
		}
		return "", "", 0, fmt.Errorf("%s", out.Error)
	}
	return out.Reply, out.ID, out.Refs, nil
}

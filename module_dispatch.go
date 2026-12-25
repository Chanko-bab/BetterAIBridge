// P4 事件投递：按四类决定收件人，再决定每条事件落到哪个智能体的 hub。
// 绑定类只投主人；共用类投事件里点名的成员；共处类投"成员 ∩ 在场"；
// 非绑定类不写 hub（回执走 RPC 返回）。
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// errUnboundNoHub 是非绑定类事件的统一回执原因。
var errUnboundNoHub = errors.New("非绑定类不写 hub，回执走 RPC 返回")

// eventPlan 是一次投递的收件计划。
type eventPlan struct {
	Class      string
	Recipients []string
}

// planEventRecipients 按类算收件人；member 只在共用类里用得上。
func (s *Store) planEventRecipients(m ModuleManifest, b ModuleBinding, member string) (eventPlan, error) {
	switch m.Class() {
	case ClassBound:
		if strings.TrimSpace(b.Agent) == "" {
			return eventPlan{}, errors.New("模组还没绑定到任何智能体")
		}
		return eventPlan{Class: string(ClassBound), Recipients: []string{b.Agent}}, nil
	case ClassSharedCommon:
		member = strings.TrimSpace(member)
		if member == "" && len(b.Members) == 1 {
			member = b.Members[0]
		}
		if member == "" {
			return eventPlan{}, errors.New("共用类要指明 member（这条消息算谁的）")
		}
		if !containsSlug(b.Members, member) {
			return eventPlan{}, fmt.Errorf("member 不在成员名单：%s", member)
		}
		return eventPlan{Class: string(ClassSharedCommon), Recipients: []string{member}}, nil
	case ClassSharedCoexist:
		presence := intersect(b.Members, s.readPresence(m.ID, b.Members))
		if len(presence) == 0 {
			return eventPlan{}, errors.New("房间没有在场成员")
		}
		return eventPlan{Class: string(ClassSharedCoexist), Recipients: presence}, nil
	default:
		return eventPlan{}, errUnboundNoHub
	}
}

// claimEventID 处理客户端重试去重：同一个 module|eventId 只投一次。
// 只清理 10 分钟前的键，避免无限增长。
func (s *Store) claimEventID(key string) bool {
	s.eventSeenMu.Lock()
	defer s.eventSeenMu.Unlock()
	if s.eventSeen == nil {
		s.eventSeen = map[string]time.Time{}
	}
	now := time.Now()
	for k, at := range s.eventSeen {
		if now.Sub(at) > 10*time.Minute {
			delete(s.eventSeen, k)
		}
	}
	if _, ok := s.eventSeen[key]; ok {
		return false
	}
	s.eventSeen[key] = now
	return true
}

// appendModuleEventRecord 把事件正文落一份到模组自己的位置（共处 fan-out 只存引用时靠它回查）。
func (s *Store) appendModuleEventRecord(m ModuleManifest, id string, req moduleEventRequest, actor string, recipients []string) {
	dir := filepath.Join(s.ModuleDir(m.ID), "data")
	if m.Protocol >= 2 {
		dir = s.moduleDataDir(m, "")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	line, err := json.Marshal(map[string]any{
		"id":         id,
		"module":     m.ID,
		"function":   req.Function,
		"object":     req.Object,
		"actor":      actor,
		"text":       strings.TrimSpace(req.Text),
		"refs":       req.Refs,
		"mentions":   req.Mentions,
		"at":         time.Now().Format(time.RFC3339),
		"recipients": recipients,
	})
	if err != nil {
		return
	}
	f, err := os.OpenFile(filepath.Join(dir, "events.jsonl"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.Write(append(line, '\n'))
}

// queueAgentEventRef 给离线成员的收件箱放一行引用（只存 id/位置，不复制正文）。
func (s *Store) queueAgentEventRef(slug string, m ModuleManifest, id, function, object string) error {
	dir := filepath.Join(s.AgentDir(slug), "entity", "modules")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	line, err := json.Marshal(map[string]any{
		"id":       id,
		"module":   m.ID,
		"function": function,
		"object":   object,
		"from":     "pbab",
		"at":       time.Now().Format(time.RFC3339),
	})
	if err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(dir, "inbox.jsonl"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	_, _ = f.Write(append(line, '\n'))
	return nil
}

// postKernelEvent 把一条事件交给当前面板内核写 hub；返回内核回执。
func (s *Store) postKernelEvent(payload kernelEventPayload) (map[string]any, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	target := strings.TrimSuffix(s.KernelURL(), "/") + "/v1/modules/event"
	req, err := http.NewRequest(http.MethodPost, target, bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("内核 HTTP %d：%s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var out map[string]any
	_ = json.Unmarshal(body, &out)
	return out, nil
}

// deliverModuleEvent 执行一次投递，返回汇总（含内核回执字段）。
func (s *Store) deliverModuleEvent(m ModuleManifest, inst FunctionInstance, b ModuleBinding, req moduleEventRequest, actor, visibility string, importance int, perm FunctionPermission) (map[string]any, eventPlan, error) {
	plan, err := s.planEventRecipients(m, b, req.Member)
	if err != nil {
		return nil, plan, err
	}
	id := strings.TrimSpace(req.EventID)
	if id == "" {
		id = fmt.Sprintf("%s-%d", m.ID, time.Now().UnixNano())
	} else if !s.claimEventID(m.ID + "|" + id) {
		return map[string]any{"ok": true, "id": id, "duplicate": true}, plan, nil
	}
	function := strings.TrimSpace(req.Function)
	if function == "" {
		function = inst.Kind
	}
	window := moduleWindowLabel(inst)
	s.appendModuleEventRecord(m, id, req, actor, plan.Recipients)
	objectID := strings.TrimSpace(req.Object)
	objectDisplay, objectRole := "", ""
	var resolvedObject ModuleObject
	objectResolved := false
	if o, ok := resolveModuleObject(inst, objectID); ok {
		resolvedObject, objectResolved = o, true
		objectID = o.ID
		objectDisplay = o.Display
		if objectDisplay == "" {
			objectDisplay = o.ID
		}
		objectRole = o.Role
	}
	aggObject := objectID
	if objectDisplay != "" {
		aggObject = objectDisplay
	}

	out := map[string]any{"ok": true, "id": id}
	delivered := make([]string, 0, len(plan.Recipients))
	queued := make([]string, 0, len(plan.Recipients))
	local := strings.TrimSpace(s.KernelAgent())
	for _, rcpt := range plan.Recipients {
		// 对象在模组位置被遇到 → 宿主登记进该成员自己的关系网。失败只记日志，不阻断事件。
		if objectResolved {
			if err := s.observeModuleObjectAt(m, inst, rcpt, resolvedObject, window, ""); err != nil {
				debugLog(s, "module relation observe %s/%s: %v", m.ID, rcpt, err)
			}
		}
		// 没记内核主人（老调用/单测直连）时按"本机就是唯一收件人"处理；正式启动总会记。
		toKernel := s.KernelURL() != "" && ((local != "" && rcpt == local) || local == "")
		if !toKernel {
			if err := s.queueAgentEventRef(rcpt, m, id, function, aggObject); err != nil {
				s.logModuleEvent(m.ID, "REJECT", fmt.Sprintf("收件箱写入失败 %s：%v", rcpt, err))
				continue
			}
			queued = append(queued, rcpt)
			continue
		}
		payload := kernelEventPayload{
			Project:       m.ID,
			Function:      window,
			FunctionKind:  function,
			Actor:         actor,
			Text:          strings.TrimSpace(req.Text),
			Intent:        strings.TrimSpace(req.Intent),
			References:    append(append([]string{}, req.Refs...), req.Mentions...),
			Visibility:    visibility,
			Importance:    importance,
			Summary:       req.Summary,
			Source:        "pbab:" + m.ID,
			Memory:        perm.Memory,
			Emotion:       perm.Emotion,
			Object:        objectID,
			Member:        strings.TrimSpace(req.Member),
			ObjectDisplay: objectDisplay,
			ObjectRole:    objectRole,
		}
		kout, err := s.postKernelEvent(payload)
		if err != nil {
			s.logModuleEvent(m.ID, "REJECT", "内核不可用："+err.Error())
			return nil, plan, fmt.Errorf("内核不可用：%w", err)
		}
		if v, ok := kout["id"]; ok && fmt.Sprint(v) != "" {
			id = fmt.Sprint(v) // 以内核 id 为准
			out["id"] = id
		}
		for _, key := range []string{"memory", "memoryReason", "emotion", "emotionReason"} {
			if v, ok := kout[key]; ok {
				out[key] = v
			}
		}
		delivered = append(delivered, rcpt)
	}
	out["class"] = plan.Class
	out["recipients"] = plan.Recipients
	out["delivered"] = delivered
	out["queued"] = queued
	return out, plan, nil
}

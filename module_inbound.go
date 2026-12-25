package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// module_inbound.go：模组房间消息进入目标智能体信息统筹的唯一入口。
//
// 规则：
//   - 用户消息 → ActorUser；其他成员消息 → 成员显示名（信息统筹行里显示名字，不是“我”）。
//   - 本成员自己的旧回复跳过：生成时已由 recordAgentOutbound 写入，不再重复。
//   - 按 模组|实例|房间消息ID 持久去重；重复快照返回原 Hub 行 id，不重复入账。
//   - 走 Hub/InfoStore 唯一通道；不触发额外模型回合，不写额外记忆副本。

const moduleIngestMaxKeys = 4000

// moduleIngestEvent 是入站端点与 agent-reply 共用的事件形状（与 moduleReplyEvent 相同）。
type moduleIngestRequest struct {
	Project  string             `json:"project"`
	Function string             `json:"function"`
	Instance string             `json:"instance"`
	Source   string             `json:"source"`
	Member   string             `json:"member,omitempty"`
	Events   []moduleReplyEvent `json:"events"`
}

func (k *Kernel) moduleIngestFile() string {
	if strings.TrimSpace(k.agentDir) == "" {
		return ""
	}
	return filepath.Join(k.agentDir, "entity", "state", "module_ingest.json")
}

func (k *Kernel) loadModuleIngestLocked() {
	if k.moduleIngestLoaded {
		return
	}
	k.moduleIngestLoaded = true
	if k.moduleIngestSeen == nil {
		k.moduleIngestSeen = map[string]string{}
	}
	path := k.moduleIngestFile()
	if path == "" {
		return
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var saved struct {
		Order []string          `json:"order"`
		IDs   map[string]string `json:"ids"`
	}
	if json.Unmarshal(raw, &saved) != nil {
		return
	}
	for _, key := range saved.Order {
		if hubID := strings.TrimSpace(saved.IDs[key]); hubID != "" {
			k.moduleIngestSeen[key] = hubID
			k.moduleIngestOrder = append(k.moduleIngestOrder, key)
		}
	}
}

func (k *Kernel) saveModuleIngestLocked() {
	path := k.moduleIngestFile()
	if path == "" {
		return
	}
	saved := struct {
		Order []string          `json:"order"`
		IDs   map[string]string `json:"ids"`
	}{Order: append([]string(nil), k.moduleIngestOrder...), IDs: map[string]string{}}
	for _, key := range k.moduleIngestOrder {
		if id := k.moduleIngestSeen[key]; id != "" {
			saved.IDs[key] = id
		}
	}
	_ = writeJSONAtomic(path, saved, 0o644)
}

func moduleIngestKey(project, instance, id string) string {
	return strings.TrimSpace(project) + "\x1f" + strings.TrimSpace(instance) + "\x1f" + strings.TrimSpace(id)
}

func moduleEventStamp(at string) string {
	at = strings.TrimSpace(at)
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02 15:04:05", "2006-01-02 15:04", "2006-01-02T15:04"} {
		if t, err := time.Parse(layout, at); err == nil {
			return t.Format("2006-01-02 15:04")
		}
	}
	return time.Now().Format("2006-01-02 15:04")
}

func moduleEventKind(e moduleReplyEvent) string {
	kind := strings.ToLower(strings.TrimSpace(e.Kind))
	if kind == "user" || kind == "member" {
		return kind
	}
	actor := strings.TrimSpace(e.Actor)
	if actor == "" || actor == ActorUser || actor == "用户" {
		return "user"
	}
	return "member"
}

// ingestModuleEvents 把模组房间消息写入本内核的 Hub/InfoStore，并返回
// 房间消息 id → Hub 事件 id 的映射（已入账的旧消息也返回原映射）。
func (k *Kernel) ingestModuleEvents(project, function, instance, source, member string, events []moduleReplyEvent) (map[string]string, error) {
	ids := map[string]string{}
	project = strings.TrimSpace(project)
	function = strings.TrimSpace(function)
	instance = strings.TrimSpace(instance)
	if project == "" || function == "" || instance == "" {
		return ids, fmt.Errorf("入站信息缺少模组/功能/实例")
	}
	if k == nil || k.hub == nil {
		return ids, fmt.Errorf("信息统筹未就绪")
	}
	if strings.TrimSpace(source) == "" {
		source = "pbab:" + project
	}
	member = strings.TrimSpace(member)
	if member == "" {
		member = strings.TrimSpace(k.slug)
	}
	k.moduleIngestMu.Lock()
	defer k.moduleIngestMu.Unlock()
	k.loadModuleIngestLocked()
	var (
		ingestManifest ModuleManifest
		ingestInst     FunctionInstance
		haveIngestInst bool
	)
	if k.store != nil {
		if m, err := k.store.getModule(project); err == nil {
			if list, err := k.store.loadFunctionInstances(project); err == nil {
				if inst, ok := instanceByID(list, instance); ok {
					ingestManifest, ingestInst, haveIngestInst = m, inst, true
				}
			}
		}
	}
	// 旧关系片先按 Hub 历史补齐事件/对齐实际窗口名（下一次新消息不产生新旧两个位置）。
	if haveIngestInst {
		_ = k.store.reconcileRelationFromHub(member)
	}
	dirty := false
	for _, e := range events {
		msgID := strings.TrimSpace(e.ID)
		if msgID == "" {
			continue
		}
		text := strings.TrimSpace(e.Text)
		if text == "" {
			continue
		}
		kind := moduleEventKind(e)
		slug := strings.TrimSpace(e.Slug)
		name := strings.TrimSpace(e.Name)
		if kind == "member" && slug != "" && slug == member {
			continue // 自己的旧回复已经由回复写入路径入账
		}
		if kind == "member" && slug == "" && e.Kind == "" && strings.TrimSpace(e.Actor) == strings.TrimSpace(k.agent.Name) {
			continue // 旧模组没带 slug 时的兼容兜底
		}
		key := moduleIngestKey(project, instance, msgID)
		if hubID, ok := k.moduleIngestSeen[key]; ok && hubID != "" {
			ids[msgID] = hubID
			continue
		}
		actor := ""
		if kind == "user" {
			actor = ActorUser
		} else if name != "" {
			actor = name
		} else if slug != "" {
			actor = slug
		} else if a := strings.TrimSpace(e.Actor); a != "" && a != ActorAgent && a != "智能体" {
			actor = a
		} else {
			actor = "成员"
		}
		ev := HubEvent{
			At:         moduleEventStamp(e.At),
			Project:    project,
			Function:   function,
			Actor:      actor,
			Text:       text,
			Format:     InfoFormatV2,
			Knowledge:  KnowledgeObserved,
			Importance: 1,
			Visibility: VisibilityAgent,
			Memory:     MemorySkip,
			Source:     source,
		}
		ok, err := k.hub.EmitRef(&ev)
		if err != nil {
			return ids, err
		}
		if !ok {
			continue
		}
		if k.info != nil {
			k.info.Admit(ev)
		}
		k.moduleIngestSeen[key] = ev.ID
		k.moduleIngestOrder = append(k.moduleIngestOrder, key)
		ids[msgID] = ev.ID
		// 通用对象登记：任何模组的入站事件，只要带发言者/对象身份，就在目标
		// 智能体的关系网写 [模组][功能] 位置片。只对新入账事件做，重复快照不刷。
		if haveIngestInst {
			k.observeIngestObjects(ingestManifest, ingestInst, member, function, e, ev.At)
		}
		dirty = true
	}
	for len(k.moduleIngestOrder) > moduleIngestMaxKeys {
		old := k.moduleIngestOrder[0]
		k.moduleIngestOrder = k.moduleIngestOrder[1:]
		delete(k.moduleIngestSeen, old)
		dirty = true
	}
	if dirty {
		k.saveModuleIngestLocked()
	}
	return ids, nil
}

// observeIngestObjects 把一条入站事件里的发言者/对象登记到目标智能体的关系网。
// 不针对具体模组：kind/slug 映射宿主身份，Object 走模组声明对象；自己的对象跳过。
func (k *Kernel) observeIngestObjects(m ModuleManifest, inst FunctionInstance, targetSlug, function string, e moduleReplyEvent, at string) {
	if k == nil || k.store == nil {
		return
	}
	for _, o := range k.store.moduleEventRelationObjects(targetSlug, inst, e) {
		if err := k.store.observeModuleObjectAt(m, inst, targetSlug, o, function, at); err != nil {
			debugLog(k.store, "module object observe %s/%s: %v", m.ID, targetSlug, err)
		}
	}
}

// handleModuleIngest 是宿主→内核的入站端点：只写信息统筹，不调用模型。
func (k *Kernel) handleModuleIngest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 POST"})
		return
	}
	var req moduleIngestRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "入站请求不是 JSON"})
		return
	}
	ids, err := k.ingestModuleEvents(req.Project, req.Function, req.Instance, req.Source, req.Member, req.Events)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "ids": ids})
}

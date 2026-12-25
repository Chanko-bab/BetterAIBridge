package main

import (
	"fmt"
	"hash/fnv"
	"strings"
	"time"
)

// moduleWindowTarget is one replyable [功能] window: an accessible module
// conversation instance (for example one QQ group chat). Every window gets its
// own model tool, so the agent can send a message there without that output
// replacing what it says in the current window.
type moduleWindowTarget struct {
	ModuleID    string
	ModuleName  string
	InstanceID  string
	Window      string
	Kind        string
	KindName    string
	Description string
	Prompt      string
}

// moduleWindowToolName is deterministic for one conversation instance. Tool
// names are identifiers, not information-hub labels; the visible name is in the
// tool description.
func moduleWindowToolName(moduleID, instanceID string) string {
	h := fnv.New64a()
	_, _ = h.Write([]byte(moduleID + "\x00" + instanceID))
	return fmt.Sprintf("window_%016x", h.Sum64())
}

// moduleWindowTargets lists every replyable window of every module enabled for
// this agent. Hint-only functions stay context-only and never become target
// tools; the agent may consume their context through another replyable window.
func (k *Kernel) moduleWindowTargets() []moduleWindowTarget {
	if k.store == nil {
		return nil
	}
	views, err := k.store.ListModules()
	if err != nil {
		return nil
	}
	var out []moduleWindowTarget
	for _, v := range views {
		if !v.Enabled || !moduleVisibleTo(v, k.slug) {
			continue
		}
		instances, err := k.store.loadFunctionInstances(v.ID)
		if err != nil {
			continue
		}
		for _, inst := range instances {
			if inst.Status != FunctionActive {
				continue
			}
			declared, ok := k.store.declaredKind(v.ModuleManifest, inst.Kind)
			if !ok || !moduleFunctionAllows(v.ModuleManifest, inst.Kind, CapReplyable) {
				continue
			}
			out = append(out, moduleWindowTarget{
				ModuleID:    v.ID,
				ModuleName:  v.Name,
				InstanceID:  inst.ID,
				Window:      moduleWindowLabel(inst),
				Kind:        inst.Kind,
				KindName:    declared.Name,
				Description: declared.Description,
				Prompt:      declared.AgentPrompt,
			})
		}
	}
	return out
}

func moduleWindowToolDefinition(t moduleWindowTarget) map[string]any {
	desc := "在「" + t.ModuleName + "」的「" + t.Window + "」里发一条消息。"
	if strings.TrimSpace(t.KindName) != "" {
		desc += "功能：" + t.KindName + "。"
	}
	if strings.TrimSpace(t.Description) != "" {
		desc += t.Description
	}
	if strings.TrimSpace(t.Prompt) != "" {
		desc += " 功能提示：" + t.Prompt
	}
	return map[string]any{
		"type": "function",
		"function": map[string]any{
			"name":        moduleWindowToolName(t.ModuleID, t.InstanceID),
			"description": desc,
			"parameters": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"text": map[string]any{
						"type":        "string",
						"description": "要发到「" + t.Window + "」里的正文。",
					},
				},
				"required": []string{"text"},
			},
		},
	}
}

func (k *Kernel) moduleWindowToolTarget(name string) (moduleWindowTarget, bool) {
	for _, t := range k.moduleWindowTargets() {
		if moduleWindowToolName(t.ModuleID, t.InstanceID) == name {
			return t, true
		}
	}
	return moduleWindowTarget{}, false
}

// sendModuleWindowMessage records the agent's message under the target window
// ([模组][功能][我]) and forwards it to the module's run verb. It never writes
// a local [对话] row and never pretends the current window replied.
func (k *Kernel) sendModuleWindowMessage(t moduleWindowTarget, text string, now time.Time) error {
	if k.store == nil {
		return fmt.Errorf("模组存储不可用")
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return fmt.Errorf("窗口消息为空")
	}
	m, err := k.store.getModule(t.ModuleID)
	if err != nil {
		return err
	}
	if !moduleFunctionAllows(m, t.Kind, CapReplyable) {
		return fmt.Errorf("这个窗口不可回复")
	}
	_, ok := k.recordAgentOutbound(HubEvent{
		Project: t.ModuleName, Function: t.Window, Text: text,
		Intent: IntentReply, Knowledge: KnowledgeObserved, Importance: 1,
		Memory: MemorySkip, Source: "pbab:" + t.ModuleID,
	}, now)
	if !ok {
		return fmt.Errorf("写信息统筹失败")
	}
	if err := k.store.forwardWindowReply(t.ModuleID, t.InstanceID, text); err != nil {
		return fmt.Errorf("窗口已记下，但回传模组失败：%w", err)
	}
	return nil
}

func (k *Kernel) runWindowTool(turn agentTurnContext, out *agentToolOutcome, call chatFunctionCall, now time.Time) error {
	target, ok := k.moduleWindowToolTarget(strings.TrimSpace(call.Name))
	if !ok {
		return fmt.Errorf("窗口工具已不可用：%s", call.Name)
	}
	var args struct {
		Text string `json:"text"`
	}
	if err := decodeToolCallArgs(call.Arguments, &args); err != nil {
		return fmt.Errorf("窗口工具参数无效：%w", err)
	}
	// 旧 window_* 工具指向当前模块窗口时，必须像 reply 一样把正文交回外层
	// 回合：由 handleModuleReply 统一写 Hub 并返回 room-round。直接
	// sendModuleWindowMessage 会写成 [模块名][窗口] 并转发给模组，调度器
	// 会把这句当沉默，导致下一候选补位、房间里出现两人回答。
	if !turn.LocalChat && turn.CurrentTargetID == moduleReplyTargetID(target.ModuleID, target.InstanceID) {
		out.ModuleReplies = append(out.ModuleReplies, strings.TrimSpace(args.Text))
		return nil
	}
	return k.sendModuleWindowMessage(target, args.Text, now)
}

// runChatTool lets a turn whose current window is not [对话] (a module window,
// or a hint-only consumer turn) speak back into the local [对话] window. It
// records [对话][我] and queues the bubble for the chat page; it never pretends
// the source window itself replied.
func (k *Kernel) runChatTool(call chatFunctionCall, now time.Time) error {
	var args struct {
		Text string `json:"text"`
	}
	if err := decodeToolCallArgs(call.Arguments, &args); err != nil {
		return fmt.Errorf("对话窗口工具参数无效：%w", err)
	}
	return k.deliverLocalChatText(args.Text, "window-tool", now)
}

// deliverLocalChatText is the [对话] reply handler for a turn whose current
// window is not local chat (module turn / background trigger / generic reply to
// a non-current [对话]): it records [对话][我] and queues the bubble for the
// chat page, which polls TakeProactive. Local chat turns keep the normal
// segmented ack flow and collect their replies before calling startReply.
func (k *Kernel) deliverLocalChatText(text, source string, now time.Time) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return fmt.Errorf("对话窗口消息为空")
	}
	id, ok := k.recordAgentOutbound(HubEvent{
		Function: FuncChat, Text: text, Intent: IntentReply,
		Knowledge: KnowledgeInteroception, Importance: 2,
		Memory: MemoryWrite, Source: source,
	}, now)
	if !ok || id == "" {
		return fmt.Errorf("写 [对话] 信息统筹失败")
	}
	segments := splitReply(text)
	m := ChatMessage{Role: "assistant", Content: text, Segments: segments, At: now.Format(time.RFC3339)}
	k.mu.Lock()
	k.history = append(k.history, m)
	if len(k.history) > 40 {
		k.history = append([]ChatMessage(nil), k.history[len(k.history)-40:]...)
	}
	k.pending = append(k.pending, m)
	k.mu.Unlock()
	k.persistMessage(m)
	return nil
}

// forwardWindowReply sends a proactive/reply message in one module window back
// to the module's run verb. The hub row has already been written by the kernel.
func (s *Store) forwardWindowReply(moduleID, instanceID, reply string) error {
	payload := map[string]any{
		"instance":   instanceID,
		"reply":      reply,
		"references": []string{},
	}
	out, err := newModuleRPC(s, moduleID).call("run", payload)
	if err != nil {
		s.logModuleEvent(moduleID, "REJECT", "窗口回复失败："+err.Error())
		return err
	}
	s.applyRegisterSuggestions(moduleID, out)
	return nil
}

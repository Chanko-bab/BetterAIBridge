package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// moduleAuthorAvatarData 读取包内作者头像（相对路径、必须在包内、≤1MB、图片）。
func moduleAuthorAvatarData(dir, rel string) string {
	rel = strings.TrimSpace(filepath.ToSlash(rel))
	if rel == "" || filepath.IsAbs(rel) || strings.HasPrefix(rel, "../") || strings.Contains(rel, "/../") {
		return ""
	}
	base, err := filepath.Abs(dir)
	if err != nil {
		return ""
	}
	path := filepath.Join(base, filepath.FromSlash(rel))
	clean, err := filepath.Abs(path)
	if err != nil || !strings.HasPrefix(clean, base+string(os.PathSeparator)) {
		return ""
	}
	raw, err := os.ReadFile(clean)
	if err != nil || len(raw) == 0 || len(raw) > 1<<20 {
		return ""
	}
	mime := http.DetectContentType(raw)
	if !strings.HasPrefix(mime, "image/") {
		return ""
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(raw)
}

// module_bridge.go 是 PBAB「桥」模型的核心：
//   - 固定功能在安装时由清单建立，不必等进程注册；
//   - 来源同步只交当前快照，宿主自己算新增、移除和对象变化；
//   - 模组侧身份要与宿主身份绑定，并由宿主校验后写入回复提示词。

// BridgeSourceItem 是来源当前的一个条目。id 稳定，name 是用户看到的功能名。
type BridgeSourceItem struct {
	ID          string         `json:"id"`
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	AgentPrompt string         `json:"agentPrompt,omitempty"`
	Objects     []ModuleObject `json:"objects,omitempty"`
}

// ModuleIdentity 是桥登记的模组侧账号身份。昵称由桥提供，宿主只接受参与者。
type ModuleIdentity struct {
	ID       string `json:"id"`
	Nickname string `json:"nickname"`
	HostRef  string `json:"hostRef"`
	Avatar   string `json:"avatar,omitempty"`
}

// ModuleIdentityView 是给面板查看的绑定结果（不进入智能体提示词）。
type ModuleIdentityView struct {
	ID          string `json:"id"`
	Nickname    string `json:"nickname"`
	HostRef     string `json:"hostRef"`
	HostName    string `json:"hostName,omitempty"`
	HostKind    string `json:"hostKind,omitempty"`
	HostDisplay string `json:"hostDisplay,omitempty"`
	Avatar      string `json:"avatar,omitempty"`
}

// HostContextAgent 是宿主向桥提供的身份资料；不包含记忆、人格原文或密钥。
type HostContextAgent struct {
	Slug         string `json:"slug"`
	Name         string `json:"name"`
	Avatar       string `json:"avatar,omitempty"`
	UserNickname string `json:"userNickname,omitempty"`
	Relation     string `json:"relation,omitempty"`
	UserTitle    string `json:"userTitle,omitempty"`
	Status       string `json:"status"`
	Online       bool   `json:"online"`
}

func sourceByKey(m ModuleManifest, key string) (ModuleSource, bool) {
	for _, src := range m.Sources {
		if src.Key == key {
			return src, true
		}
	}
	return ModuleSource{}, false
}

func instanceByID(list []FunctionInstance, id string) (FunctionInstance, bool) {
	for _, it := range list {
		if it.ID == id {
			return it, true
		}
	}
	return FunctionInstance{}, false
}

func (s *Store) identitiesPath(id string) string {
	return filepath.Join(s.moduleStateBase(id), "identities.json")
}

func (s *Store) loadModuleIdentities(id string) []ModuleIdentity {
	b, err := os.ReadFile(s.identitiesPath(id))
	if err != nil {
		return nil
	}
	var f struct {
		Identities []ModuleIdentity `json:"identities"`
	}
	if json.Unmarshal(trimBOM(b), &f) != nil {
		return nil
	}
	return f.Identities
}

func (s *Store) saveModuleIdentities(id string, list []ModuleIdentity) error {
	if list == nil {
		list = []ModuleIdentity{}
	}
	raw, err := json.MarshalIndent(map[string]any{"identities": list}, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(s.identitiesPath(id), append(raw, '\n'), 0o644)
}

// seedFixedFunctions 把 protocol 2 清单的固定功能落成真实功能行：安装即存在。
// 重复调用幂等；升级删掉的固定功能会标记为 removed 留痕。
func (s *Store) seedFixedFunctions(m ModuleManifest) error {
	if m.Protocol < 2 {
		return nil
	}
	list, err := s.loadFunctionInstances(m.ID)
	if err != nil {
		return err
	}
	now := time.Now().Format(time.RFC3339)
	want := map[string]bool{}
	for _, f := range m.Functions {
		id := f.Key + ":fixed"
		want[id] = true
		it, ok := instanceByID(list, id)
		if !ok {
			it = FunctionInstance{ID: id, RegisteredAt: now}
		}
		it.Kind, it.Local = f.Key, "fixed"
		it.Name = f.Name
		it.Origin, it.Source = "fixed", ""
		it.Description, it.AgentPrompt = f.Description, f.AgentPrompt
		it.Objects = normalizeModuleObjects(f.Objects)
		// 固定功能由安装它的用户一并接受；不再走逐个审批。
		it.Status = FunctionActive
		it.Reason = ""
		it.Decision = "active"
		it.UpdatedAt = now
		if ok {
			for i := range list {
				if list[i].ID == id {
					list[i] = it
					break
				}
			}
		} else {
			list = append(list, it)
		}
	}
	for i := range list {
		if list[i].Origin == "fixed" && !want[list[i].ID] && list[i].Status != FunctionRemoved {
			list[i].Status = FunctionRemoved
			list[i].Reason = "新版本清单已移除这个固定功能"
			list[i].UpdatedAt = now
		}
	}
	return s.saveFunctionInstances(m.ID, list)
}

// SyncModuleSource 接收某个来源的完整快照。新增条目自动成为待批准功能；
// 已存在的条目保留审批状态并整份替换对象（因此删除/改名也能实时反映）。
func (s *Store) SyncModuleSource(id, sourceKey string, items []BridgeSourceItem) ([]FunctionInstance, error) {
	m, err := s.getModule(id)
	if err != nil {
		return nil, err
	}
	sourceKey = strings.TrimSpace(sourceKey)
	if _, ok := sourceByKey(m, sourceKey); !ok {
		return nil, fmt.Errorf("模组没有声明来源：%s", sourceKey)
	}
	list, err := s.loadFunctionInstances(id)
	if err != nil {
		return nil, err
	}
	now := time.Now().Format(time.RFC3339)
	seen := map[string]bool{}
	for _, item := range items {
		item.ID = strings.TrimSpace(item.ID)
		if !localKeyRe.MatchString(item.ID) {
			return nil, fmt.Errorf("来源条目 id 不合法：%q", item.ID)
		}
		if strings.TrimSpace(item.Name) == "" {
			return nil, fmt.Errorf("来源条目 %s 缺少 name", item.ID)
		}
		if len(item.Objects) > 2000 {
			return nil, fmt.Errorf("来源条目 %s 的对象超过 2000 个", item.ID)
		}
		instID := sourceKey + ":" + item.ID
		if seen[instID] {
			return nil, fmt.Errorf("来源条目重复：%s", item.ID)
		}
		seen[instID] = true
		it, exists := instanceByID(list, instID)
		if !exists {
			it = FunctionInstance{ID: instID, RegisteredAt: now, Status: FunctionPending}
		}
		it.Kind, it.Local = sourceKey, item.ID
		it.Origin, it.Source = "source", sourceKey
		it.Name = strings.TrimSpace(item.Name)
		it.Description = strings.TrimSpace(item.Description)
		it.AgentPrompt = strings.TrimSpace(item.AgentPrompt)
		it.Objects = normalizeModuleObjects(item.Objects)
		it.UpdatedAt = now
		if exists && it.Status == FunctionRemoved {
			// 同一稳定条目重新出现：沿用用户已经做过的决定。
			switch it.Decision {
			case "active":
				it.Status = FunctionActive
			case "rejected":
				it.Status = FunctionRejected
			default:
				it.Status = FunctionPending
			}
			it.Reason = ""
		}
		if it.Status == "" {
			it.Status = FunctionPending
		}
		if exists {
			for i := range list {
				if list[i].ID == instID {
					list[i] = it
					break
				}
			}
		} else {
			list = append(list, it)
		}
	}
	// 快照里没有的条目 = 来源移除：保留历史与决定，但立即注销。
	for i := range list {
		it := &list[i]
		if it.Source != sourceKey || seen[it.ID] || it.Status == FunctionRemoved {
			continue
		}
		it.Status = FunctionRemoved
		it.Reason = "来源中已移除"
		it.UpdatedAt = now
	}
	if err := s.saveFunctionInstances(id, list); err != nil {
		return nil, err
	}
	out := make([]FunctionInstance, 0)
	for _, it := range list {
		if it.Source == sourceKey || it.Kind == sourceKey {
			out = append(out, it)
		}
	}
	return out, nil
}

// parseHostRef 只认 agent:<slug> / user:<slug>；user:owner 归一为绑定的那个成员。
func parseHostRef(ref string, b ModuleBinding) (kind, slug string, ok bool) {
	ref = strings.TrimSpace(ref)
	kind, slug, found := strings.Cut(ref, ":")
	if !found {
		return "", "", false
	}
	kind, slug = strings.ToLower(strings.TrimSpace(kind)), strings.TrimSpace(slug)
	if kind == "user" && slug == "owner" {
		slug = strings.TrimSpace(b.Agent)
	}
	if slug == "" || strings.ContainsAny(slug, `/\`) {
		return "", "", false
	}
	if kind != "agent" && kind != "user" {
		return "", "", false
	}
	return kind, slug, true
}

func moduleParticipants(m ModuleManifest, b ModuleBinding) []string {
	switch m.Class() {
	case ClassBound:
		if strings.TrimSpace(b.Agent) != "" {
			return []string{strings.TrimSpace(b.Agent)}
		}
	case ClassSharedCommon, ClassSharedCoexist:
		return cleanSlugs(b.Members)
	}
	return nil
}

func participantAllowed(participants []string, slug string) bool {
	return containsSlug(participants, slug)
}

// SyncModuleIdentities 用完整快照更新模组侧身份。宿主校验每个 hostRef 都是
// 本模组的有效参与者，并保证一个宿主身份在本模组里只有一个模组侧账号。
func (s *Store) SyncModuleIdentities(id string, list []ModuleIdentity) error {
	m, err := s.getModule(id)
	if err != nil {
		return err
	}
	b := s.loadBindings()[id]
	participants := moduleParticipants(m, b)
	clean := make([]ModuleIdentity, 0, len(list))
	seenID, seenRef := map[string]bool{}, map[string]bool{}
	for _, it := range list {
		it.ID = strings.TrimSpace(it.ID)
		it.Nickname = strings.TrimSpace(it.Nickname)
		it.Avatar = strings.TrimSpace(it.Avatar)
		if !localKeyRe.MatchString(it.ID) {
			return fmt.Errorf("身份 id 不合法：%q", it.ID)
		}
		if it.Nickname == "" {
			return fmt.Errorf("身份 %s 缺少昵称", it.ID)
		}
		if len([]rune(it.Nickname)) > 80 {
			return fmt.Errorf("身份 %s 的昵称过长", it.ID)
		}
		kind, slug, ok := parseHostRef(it.HostRef, b)
		if !ok {
			return fmt.Errorf("身份 %s 的 hostRef 不合法：%q", it.ID, it.HostRef)
		}
		if !participantAllowed(participants, slug) {
			return fmt.Errorf("身份 %s 指向的宿主身份不是本模组的使用者：%s", it.ID, it.HostRef)
		}
		canonical := kind + ":" + slug
		if seenID[it.ID] {
			return fmt.Errorf("身份 id 重复：%s", it.ID)
		}
		if seenRef[canonical] {
			return fmt.Errorf("同一个宿主身份只能绑定一个模组身份：%s", canonical)
		}
		seenID[it.ID], seenRef[canonical] = true, true
		it.HostRef = canonical
		clean = append(clean, it)
	}
	return s.saveModuleIdentities(id, clean)
}

// functionDeclForInstance 取具体功能行的声明：来源条目继承 source 模板，可覆盖文案。
func (s *Store) functionDeclForInstance(m ModuleManifest, it FunctionInstance) ModuleFunction {
	var decl ModuleFunction
	if it.Origin == "source" {
		src, ok := sourceByKey(m, it.Source)
		if !ok {
			return ModuleFunction{Key: it.Kind, Name: it.Name, Endpoint: "run", Capabilities: []string{"replyable"}}
		}
		decl = ModuleFunction{
			Key:          it.Kind,
			Name:         src.Name,
			Description:  src.Description,
			AgentPrompt:  src.AgentPrompt,
			Endpoint:     "run",
			Capabilities: []string{"callable", "replyable"},
			Objects:      nil,
		}
	} else if d, ok := s.declaredKind(m, it.Kind); ok {
		decl = d
	} else {
		decl = ModuleFunction{Key: it.Kind, Name: it.Name, Endpoint: "run", Capabilities: []string{"replyable"}}
	}
	if d := strings.TrimSpace(it.Description); d != "" {
		decl.Description = d
	}
	if p := strings.TrimSpace(it.AgentPrompt); p != "" {
		decl.AgentPrompt = p
	}
	return decl
}

// moduleIdentitiesView 把身份绑定补上宿主显示名，供面板展示。
func (s *Store) moduleIdentitiesView(id string) []ModuleIdentityView {
	list := s.loadModuleIdentities(id)
	if len(list) == 0 {
		return nil
	}
	agents, _ := s.Agents()
	bySlug := map[string]Agent{}
	for _, a := range agents {
		bySlug[a.Slug] = a
	}
	out := make([]ModuleIdentityView, 0, len(list))
	for _, it := range list {
		kind, slug, _ := parseHostRef(it.HostRef, ModuleBinding{})
		v := ModuleIdentityView{ID: it.ID, Nickname: it.Nickname, HostRef: it.HostRef, HostKind: kind, Avatar: it.Avatar}
		if a, ok := bySlug[slug]; ok {
			v.HostName = a.Name
			if kind == "user" {
				v.HostDisplay = a.UserNickname
			} else {
				v.HostDisplay = a.Name
			}
		}
		out = append(out, v)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// modulePromptContext 按桥模型生成回复模组功能时使用的唯一概览句：
//
//	模组ID是「…」，[功能]有「A」「B」；「A」是什么、可以做什么：…；
//	「B」是什么、可以做什么：…；你在这里的名字是「…」，“用户”在这里的名字是「…」。
//
// 只列当前生效的功能；功能解释只取面向智能体的 agentPrompt。对象名单不进这里，
// 对象提示由关系网在真正遇到对象时另行提供。模组ID就是信息统筹里的 [模组] 槽。
func (s *Store) modulePromptContext(id, instanceID, agentSlug string) string {
	m, err := s.getModule(id)
	if err != nil || m.Protocol < 2 {
		return ""
	}
	list, _ := s.loadFunctionInstances(id)
	inst, ok := instanceByID(list, instanceID)
	if !ok {
		return ""
	}
	active := make([]FunctionInstance, 0, len(list))
	for _, it := range list {
		if it.Status == FunctionActive {
			active = append(active, it)
		}
	}
	if len(active) == 0 {
		active = append(active, inst)
	}
	names := make([]string, 0, len(active))
	explanations := make([]string, 0, len(active))
	for _, it := range active {
		decl := s.functionDeclForInstance(m, it)
		name := strings.TrimSpace(it.Name)
		if name == "" {
			name = strings.TrimSpace(decl.Name)
		}
		if name == "" {
			name = it.Kind
		}
		text := strings.TrimSpace(decl.AgentPrompt)
		if text == "" {
			text = "暂无面向智能体的说明"
		}
		text = strings.TrimRight(text, "。.!！?？")
		names = append(names, "「"+name+"」")
		explanations = append(explanations, "「"+name+"」是什么、可以做什么："+text)
	}

	agentSlug = strings.TrimSpace(agentSlug)
	ids := s.loadModuleIdentities(id)
	selfRef, userRef := "agent:"+agentSlug, "user:"+agentSlug
	selfName, userName := "", ""
	for _, ident := range ids {
		switch ident.HostRef {
		case selfRef:
			if selfName == "" {
				selfName = ident.Nickname
			}
		case userRef:
			if userName == "" {
				userName = ident.Nickname
			}
		}
	}

	var b strings.Builder
	b.WriteString("模组ID是「" + m.ID + "」，[功能]有" + strings.Join(names, "、") + "；")
	b.WriteString(strings.Join(explanations, "；"))
	if selfName == "" {
		b.WriteString("；你在这里的名字尚未绑定")
	} else {
		b.WriteString("；你在这里的名字是「" + selfName + "」")
	}
	if userName == "" {
		b.WriteString("，“用户”在这里的名字尚未绑定。")
	} else {
		b.WriteString("，“用户”在这里的名字是「" + userName + "」。")
	}
	return b.String()
}

// hostContextAgents 给 /v1/modules/host-context 用：只列本模组的使用者。
func (s *Store) hostContextAgents(id string) (ModuleManifest, []HostContextAgent, error) {
	m, err := s.getModule(id)
	if err != nil {
		return ModuleManifest{}, nil, err
	}
	b := s.loadBindings()[id]
	participants := moduleParticipants(m, b)
	out := make([]HostContextAgent, 0, len(participants))
	for _, slug := range participants {
		a, err := s.Get(slug)
		if err != nil {
			continue
		}
		status, running := s.memberActivity(slug)
		out = append(out, HostContextAgent{
			Slug: slug, Name: a.Name, Avatar: s.AvatarDataURL(a),
			UserNickname: a.UserNickname, Relation: a.Relation, UserTitle: a.UserTitle,
			Status: status, Online: running && status == "online",
		})
	}
	return m, out, nil
}

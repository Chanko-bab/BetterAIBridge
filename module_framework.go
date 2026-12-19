package main

import (
	"strings"
)

// 四类模组（框架）的判别与派生。
//
// 判别只看声明 framework.type；缺省（未写 framework 块）按绑定类处理，
// 因为这类包没有成员概念、只能挂在一个智能体下。
//
// 四类只在三处派生：菜单挂点、收件人集合、数据目录；
// 其余规则（依赖、门、事件四要素、审计、指标）四类共用。

type ModuleClass string

const (
	ClassBound         ModuleClass = "bound"          // 绑定：一个主人
	ClassSharedCommon  ModuleClass = "shared-common"  // 共用：多成员、互不知道
	ClassSharedCoexist ModuleClass = "shared-coexist" // 共处：多成员、互相知道、有在场表
	ClassUnbound       ModuleClass = "unbound"        // 非绑定：无主无成员，只作能力/前置
)

// ModuleFramework 是 module.json 里的 framework 块。
// 现有解析器会忽略未知字段，新增字段不影响旧安装检查。
type ModuleFramework struct {
	Type        string               `json:"type,omitempty"`
	Binding     FrameworkBinding     `json:"binding,omitempty"`
	Data        FrameworkData        `json:"data,omitempty"`
	Delivery    FrameworkDelivery    `json:"delivery,omitempty"`
	Presence    bool                 `json:"presence,omitempty"`
	Objects     []string             `json:"objects,omitempty"`
	Menu        FrameworkMenu        `json:"menu,omitempty"`
	Permissions FrameworkPermissions `json:"permissions,omitempty"`
	Lifecycle   FrameworkLifecycle   `json:"lifecycle,omitempty"`
	Gates       FrameworkGates       `json:"gates,omitempty"`
}

type FrameworkBinding struct {
	Shape string `json:"shape,omitempty"`
}

type FrameworkData struct {
	Scope  string `json:"scope,omitempty"`
	Layout string `json:"layout,omitempty"`
}

type FrameworkDelivery struct {
	Recipients string `json:"recipients,omitempty"`
	ReplyTo    string `json:"replyTo,omitempty"`
	Aggregate  string `json:"aggregate,omitempty"`
}

type FrameworkMenu struct {
	Slot string `json:"slot,omitempty"`
}

type FrameworkPermissions struct {
	Unit   string   `json:"unit,omitempty"`
	Levels int      `json:"levels,omitempty"`
	Extra  []string `json:"extra,omitempty"`
}

type FrameworkLifecycle struct {
	Stop    string `json:"stop,omitempty"`
	Data    string `json:"data,omitempty"`
	Cascade string `json:"cascade,omitempty"`
}

type FrameworkGates struct {
	Provides []string `json:"provides,omitempty"`
	Wants    []string `json:"wants,omitempty"`
	Status   string   `json:"status,omitempty"`
}

func validClass(t string) bool {
	switch ModuleClass(t) {
	case ClassBound, ClassSharedCommon, ClassSharedCoexist, ClassUnbound:
		return true
	}
	return false
}

// Class 返回模组的四类判别。未声明 framework.type 时按绑定类处理。
func (m ModuleManifest) Class() ModuleClass {
	if m.Framework != nil {
		t := strings.ToLower(strings.TrimSpace(m.Framework.Type))
		if t == "gate" {
			return ClassUnbound
		}
		if validClass(t) {
			return ModuleClass(t)
		}
	}
	return ClassBound
}

// MenuSlot 派生菜单挂点：owner / eachMember / abilityPage / none。
func (m ModuleManifest) MenuSlot() string {
	if m.Framework != nil {
		if s := strings.TrimSpace(m.Framework.Menu.Slot); s != "" {
			return s
		}
	}
	switch m.Class() {
	case ClassBound:
		return "owner"
	case ClassSharedCommon, ClassSharedCoexist:
		return "eachMember"
	case ClassUnbound:
		return "abilityPage"
	}
	return "none"
}

// DataScope 派生数据作用域：private / pool+slice / room+slice / global。
func (m ModuleManifest) DataScope() string {
	if m.Framework != nil {
		if s := strings.TrimSpace(m.Framework.Data.Scope); s != "" {
			return s
		}
	}
	switch m.Class() {
	case ClassSharedCommon:
		return "pool+slice"
	case ClassSharedCoexist:
		return "room+slice"
	case ClassUnbound:
		return "global"
	}
	return "private"
}

// StopCondition 派生停止条件：unbind / lastLeave / never。
func (m ModuleManifest) StopCondition() string {
	if m.Framework != nil {
		if s := strings.TrimSpace(m.Framework.Lifecycle.Stop); s != "" {
			return s
		}
	}
	switch m.Class() {
	case ClassBound:
		return "unbind"
	case ClassSharedCommon, ClassSharedCoexist:
		return "lastLeave"
	}
	return "never"
}

// CanSeeMenu 判断某个智能体能不能在菜单里看到这个模组。
// 绑定类只给主人；共用/共处给每个成员；非绑定不进人菜单。
func (m ModuleManifest) CanSeeMenu(b ModuleBinding, agent string) bool {
	agent = strings.TrimSpace(agent)
	if agent == "" {
		return false
	}
	switch m.Class() {
	case ClassBound:
		return strings.TrimSpace(b.Agent) == agent
	case ClassSharedCommon, ClassSharedCoexist:
		return containsString(b.Members, agent)
	}
	return false
}

// Recipients 派生一条事件的收件人：
// 绑定→主人；共用→事件所属成员（且必须是成员）；共处→成员∩在场；非绑定→无。
func (m ModuleManifest) Recipients(b ModuleBinding, evMember string, present []string) []string {
	switch m.Class() {
	case ClassBound:
		if a := strings.TrimSpace(b.Agent); a != "" {
			return []string{a}
		}
	case ClassSharedCommon:
		if ev := strings.TrimSpace(evMember); ev != "" && containsString(b.Members, ev) {
			return []string{ev}
		}
	case ClassSharedCoexist:
		if len(present) == 0 {
			return append([]string(nil), b.Members...)
		}
		out := make([]string, 0, len(b.Members))
		for _, a := range b.Members {
			if containsString(present, a) {
				out = append(out, a)
			}
		}
		return out
	}
	return nil
}

// FrameworkWarnings 是安装检查里对 framework 块的非阻断提示。
func (m ModuleManifest) FrameworkWarnings() []string {
	if m.Framework == nil {
		return []string{"缺少 framework.type，按绑定类处理"}
	}
	t := strings.ToLower(strings.TrimSpace(m.Framework.Type))
	if t == "" {
		return []string{"framework.type 为空，按绑定类处理"}
	}
	if !validClass(t) {
		return nil // 由阻断项处理
	}
	return nil
}

// FrameworkIssue 返回 framework 块的阻断问题（空 = 通过）。
func (m ModuleManifest) FrameworkIssue() string {
	if m.Framework == nil {
		return ""
	}
	t := strings.ToLower(strings.TrimSpace(m.Framework.Type))
	if t == "" {
		return ""
	}
	if !validClass(t) {
		return "framework.type 不合法：" + t + "（只认 bound / shared-common / shared-coexist / unbound）"
	}
	return ""
}

func containsString(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

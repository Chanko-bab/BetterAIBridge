package main

import (
	"fmt"
	"strings"
)

// resolveModuleObject 按稳定 id（或显示名兜底）找功能实例下的对象。
// 事件里的 object 优先按 id 解析；老包仍可传显示名。
func resolveModuleObject(inst FunctionInstance, ref string) (ModuleObject, bool) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return ModuleObject{}, false
	}
	for _, o := range inst.Objects {
		if o.ID == ref {
			return o, true
		}
	}
	for _, o := range inst.Objects {
		if o.Display == ref {
			return o, true
		}
	}
	return ModuleObject{}, false
}

// moduleObjectsIdentityBlock 把功能实例的对象注册变成给智能体的「模组身份」层：
// 谁是自己、谁是管理号/管理员、当前对象是谁、各自对应哪个宿主身份。
// 它只包含模组声明的身份/角色，不含宿主关系卡；关系印象仍由宿主关系网维护。
func moduleObjectsIdentityBlock(objs []ModuleObject) string {
	if len(objs) == 0 {
		return ""
	}
	lines := make([]string, 0, len(objs))
	for _, o := range objs {
		label := strings.TrimSpace(o.Display)
		if label == "" {
			label = o.ID
		}
		var bits []string
		if r := strings.TrimSpace(o.Role); r != "" {
			bits = append(bits, "角色="+r)
		}
		if k := strings.TrimSpace(o.Kind); k != "" && k != "object" {
			bits = append(bits, "类型="+k)
		}
		if h := strings.TrimSpace(o.HostRef); h != "" {
			bits = append(bits, "宿主身份="+h)
		}
		if len(o.Manages) > 0 {
			bits = append(bits, "管理="+strings.Join(o.Manages, ","))
		}
		line := "- 「" + label + "」"
		if o.ID != label {
			line += "（id=" + o.ID + "）"
		}
		if len(bits) > 0 {
			line += "：" + strings.Join(bits, "；")
		}
		lines = append(lines, line)
	}
	return "你在本模组登记的对象/身份：\n" + strings.Join(lines, "\n") +
		"\n（role/hostRef/manages 由本模组解释；据此判断自己是谁、谁是管理号/管理员、当前对象是谁。关系印象仍由宿主关系网提供，不在这里重复。）"
}

// instanceIdentityBlock 找功能实例并生成身份层；找不到实例返回空串。
func (s *Store) instanceIdentityBlock(moduleID, instanceID string) string {
	list, err := s.loadFunctionInstances(moduleID)
	if err != nil {
		return ""
	}
	for _, it := range list {
		if it.ID != instanceID {
			continue
		}
		return moduleObjectsIdentityBlock(it.Objects)
	}
	return ""
}

// moduleIdentityDebug 用于日志/测试的简短摘要。
func moduleIdentityDebug(objs []ModuleObject) string {
	names := make([]string, 0, len(objs))
	for _, o := range objs {
		names = append(names, fmt.Sprintf("%s(%s)", o.ID, o.Role))
	}
	return strings.Join(names, ",")
}

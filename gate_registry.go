package main

import "strings"

// GateKind 是门的形状：single 一扇门一个占有人；multi 一条链，按启用顺序串。
type GateKind string

const (
	GateSingle GateKind = "single"
	GateMulti  GateKind = "multi"
)

// GateSlot 是门的默认槽位：system = BAB自带实现；placeholder = 只声明契约、没有实现。
type GateSlot string

const (
	GateSystem      GateSlot = "system"
	GatePlaceholder GateSlot = "placeholder"
)

// GateSpec 是 BAB对一扇门的静态声明。门清单随BAB版本走，模组只能占、不能造。
type GateSpec struct {
	Name        string
	Kind        GateKind
	Slot        GateSlot
	Version     int // 系统契约版本；placeholder 允许 0（未冻结）
	Verb        string
	Implemented bool // 系统适配器是否已落地（false 时调用返回 501）
	Description string
}

var gateSpecs = []GateSpec{
	{Name: "tts", Kind: GateSingle, Slot: GateSystem, Version: 1, Verb: "speak", Implemented: true,
		Description: "文本转语音；系统实现是 tts.go 的 edge/system/openai/local"},
	{Name: "stt", Kind: GateSingle, Slot: GateSystem, Version: 1, Verb: "recognize",
		Description: "语音转文本；系统实现是 stt.go 的 recognize*"},
	{Name: "llm.chat", Kind: GateSingle, Slot: GateSystem, Version: 1, Verb: "chat",
		Description: "对话补全；系统实现是现有内核/供应商调用"},
	{Name: "memory.recall", Kind: GateSingle, Slot: GateSystem, Version: 1, Verb: "recall",
		Description: "记忆检索；系统实现是 MemoryDigest"},
	{Name: "memory.write", Kind: GateMulti, Slot: GateSystem, Version: 1, Verb: "write",
		Description: "记忆落盘链；多播，按启用顺序串"},
	{Name: "prompt.layer", Kind: GateMulti, Slot: GateSystem, Version: 1, Verb: "compile",
		Description: "提示词图层；多播，按启用顺序串"},
	{Name: "view.avatar", Kind: GateSingle, Slot: GateSystem, Version: 1, Verb: "avatar",
		Description: "立绘/外观；系统实现是立绘文件"},
	{Name: "storage", Kind: GateSingle, Slot: GateSystem, Version: 1, Verb: "storage",
		Description: "数据目录；系统实现是模组数据目录"},
	{Name: "tools.web", Kind: GateSingle, Slot: GatePlaceholder, Version: 0, Verb: "search",
		Description: "网页检索/抓取；占位门，Go 侧没有内建 web 工具"},
}

// GateSpecByName 查一扇门的声明。
func GateSpecByName(name string) (GateSpec, bool) {
	name = strings.TrimSpace(name)
	for _, g := range gateSpecs {
		if g.Name == name {
			return g, true
		}
	}
	return GateSpec{}, false
}

// KnownGates 返回门清单里所有名字，用于安装校验与报错提示。
func KnownGates() []string {
	out := make([]string, 0, len(gateSpecs))
	for _, g := range gateSpecs {
		out = append(out, g.Name)
	}
	return out
}

// GateNamesText 把门清单拼成一行，供安装报错时列出现有门。
func GateNamesText() string {
	return strings.Join(KnownGates(), " / ")
}

package main

// The program knows exactly three role words and one built-in project. They
// are constants on purpose: "主人" and "owner" were the old spelling and must
// not grow back inside strings. Anything module-specific (QQ, group chat,
// Bilibili) is supplied by the module at runtime and is never registered here.
const (
	ActorUser  = "用户"
	ActorAgent = "智能体"
	ActorGuest = "第三方"

	ProjectBAB = "BAB"

	// FuncChat is ordinary chat; FuncBrain is the small brain writing to the
	// memory itself (the meeting line is one of these); FuncDrive marks an urge
	// that came out of the drives layer; FuncRecall marks a turn that came out
	// of remembering a past episode. A meeting is not a separate feature, so
	// there is no FuncMeet.
	FuncChat   = "聊天"
	FuncBrain  = "大脑"
	FuncDrive  = "驱动"
	FuncRecall = "回忆"
	FuncSystem = "系统"

	// RelationStranger is the default relation: it means "not met yet", not
	// "the field is empty". A filled setting never replaces the meeting event.
	RelationStranger = "陌生"
)

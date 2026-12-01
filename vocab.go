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

	// FuncChat is ordinary chat; FuncBrain is the emotion/reason side of the
	// agent; FuncSmallBrain is everything the restricted model produces — a
	// memory digest or an urge. A drive is one dimension inside the small brain,
	// not a function of its own. FuncRecall marks a turn that came out of
	// remembering a past episode. A meeting is not a separate feature, so there
	// is no FuncMeet.
	FuncChat       = "聊天"
	FuncBrain      = "大脑"
	FuncSmallBrain = "小脑"
	FuncRecall     = "回忆"
	FuncSystem     = "系统"
	// FuncDebug is the instrument channel: substrate levels, token counts and
	// other numbers the agent can never feel. It is written to the timeline for
	// diagnosis only — never memory, never the prompt.
	FuncDebug = "调试"
	// FuncPresence is the panel's online/busy/away switch. It is a hint-only
	// function: the event tells the timeline that the user showed up or left,
	// it never becomes memory and never enters the prompt.
	FuncPresence = "状态"

	// RelationStranger is the default relation: it means "not met yet", not
	// "the field is empty". A filled setting never replaces the meeting event.
	RelationStranger = "陌生"
)

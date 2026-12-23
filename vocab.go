package main

// The program knows exactly three person-role words plus the reserved result
// object, and one built-in project. They are constants on purpose: "主人" and
// "owner" were the old spelling and must not grow back inside strings. Anything
// module-specific (QQ, group chat, Bilibili) is supplied by the module at
// runtime and is never registered here.
//
// Function names are routing keys: they are the switch keys in defaultIntent,
// classifyMemory and the log filters, and they are what the user reads in the
// timeline. Renames therefore require a read-layer compatibility map in
// displayFunction, not a data migration.
const (
	ActorUser  = "用户"
	ActorAgent = "智能体"
	ActorGuest = "第三方"
	// ActorResult is the reserved object label of a capability result (a
	// 查询结果). It is not a person: 我 is the agent, 结果 is what came back
	// to the agent at a query position.
	ActorResult = "结果"

	ProjectBAB = "BAB"

	// FuncChat is ordinary chat; FuncRecall marks a turn that came out of
	// remembering a past episode (skip memory: the reply already carries it).
	FuncChat = "对话"
	// FuncRecall is the agent's own recall window. The display name is 回忆
	// (the user's word and the historical legacy name); old rows that say
	// 回想 are mapped onto it by displayFunction, so stored data is not
	// migrated. The tool name stays `recall` for compatibility.
	FuncRecall = "回忆"
	// FuncBrain is the reason/introspection channel: reflection, judgement,
	// plans, and the drive urge. Digest, not write.
	FuncBrain = "思考"
	// FuncSmallBrain is the fast, pre-conscious judgement channel. Hint only,
	// never memory; classifyRecall and the round's flash judgement feed it.
	FuncSmallBrain = "直觉"
	// FuncEmotion carries emotion changes only. 档位 (band) lines stay in the
	// prompt and never become events; a change above threshold becomes one
	// event here.
	FuncEmotion = "心情"
	// FuncBody records executed body behaviors for the timeline and resident
	// prompt. It is hint-only and never memory material.
	FuncBody = "身体"
	// FuncSystem is the scene/observer channel: presence, arrivals, scene
	// switches, co-presence of others.
	FuncSystem = "现场"
	// FuncDebug is the instrument channel: substrate levels, token counts and
	// other numbers the agent can never feel. It is written to the timeline for
	// diagnosis only — never memory, never the prompt, rendered grey in the UI.
	FuncDebug = "仪表"
	// FuncPresence is the panel's online/busy/away switch. It is a hint-only
	// function: the event tells the timeline that the user showed up or left,
	// it never becomes memory and never enters the prompt.
	FuncPresence = "状态"
	// FuncTool is the launcher-side query channel (relations, functions). Both
	// the request ([我]) and its result ([结果]) are ordinary information-hub
	// events at this position; they share the query context limit.
	FuncTool = "查询"
)

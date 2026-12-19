package main

import "testing"

func TestSlotLabelUsesSelfAndNickname(t *testing.T) {
	a := Agent{Name: "小兰", SelfName: "本喵", UserNickname: "琛柯", UserTitle: "主人"}
	cases := []struct{ actor, want string }{
		{ActorAgent, "我"},
		{ActorUser, "琛柯"},
		{ActorGuest, ActorGuest},
		{"", ""},
	}
	for _, c := range cases {
		if got := slotLabel(a, c.actor); got != c.want {
			t.Fatalf("slotLabel(%q) = %q, want %q", c.actor, got, c.want)
		}
	}
}

func TestSlotLabelFallsBackHonestly(t *testing.T) {
	// No nickname yet: the role word is honest; a pronoun would be ambiguous.
	if got := slotLabel(Agent{}, ActorUser); got != ActorUser {
		t.Fatalf("empty nickname: got %q", got)
	}
	for _, name := range []string{"我", "对方", "你", "您", "TA"} {
		if got := slotLabel(Agent{UserNickname: name}, ActorUser); got != ActorUser {
			t.Fatalf("pronoun nickname %q: got %q", name, got)
		}
	}
	// A nickname equal to the agent's own name would read like two of the same
	// person in the log; fall back rather than disambiguate by guessing.
	if got := slotLabel(Agent{Name: "小兰", UserNickname: "小兰"}, ActorUser); got != ActorUser {
		t.Fatalf("colliding nickname: got %q", got)
	}
	if got := slotLabel(Agent{Name: "小兰"}, ActorAgent); got != "我" {
		t.Fatalf("agent slot: got %q", got)
	}
}

func TestLocalizeEventTextTouchesOnlyActorSlot(t *testing.T) {
	a := Agent{Name: "小兰", UserNickname: "琛柯"}
	userLine := "[2026-12-03][22:09][BAB][对话][用户]：你就是我的小猫吗？"
	if got, want := localizeEventText(a, userLine), "[2026-12-03][22:09][BAB][对话][琛柯]：你就是我的小猫吗？"; got != want {
		t.Fatalf("user line = %q, want %q", got, want)
	}
	agentLine := "[2026-12-03][22:09][BAB][思考][智能体]：今天，我开始认识「琛柯」。"
	if got, want := localizeEventText(a, agentLine), "[2026-12-03][22:09][BAB][思考][我]：今天，我开始认识「琛柯」。"; got != want {
		t.Fatalf("agent line = %q, want %q", got, want)
	}
	// New lines already carry labels and must pass through untouched.
	newLine := "[2026-12-03][22:10][BAB][对话][我]：这句是我说的"
	if got := localizeEventText(a, newLine); got != newLine {
		t.Fatalf("new line was rewritten: %q", got)
	}
	// The word inside the text must survive: only 「][角色]：」 is a slot.
	body := "[2026-12-03][22:10][BAB][对话][用户]：智能体 这个词不是我说的"
	if got, want := localizeEventText(a, body), "[2026-12-03][22:10][BAB][对话][琛柯]：智能体 这个词不是我说的"; got != want {
		t.Fatalf("body text was rewritten: %q", got)
	}
	if got := localizeEventText(a, ""); got != "" {
		t.Fatalf("empty text: %q", got)
	}
}

func TestLocalizeEventLinesKeepsOrder(t *testing.T) {
	a := Agent{Name: "小兰", UserNickname: "琛柯"}
	in := []string{
		"[2026-12-03][08:00][BAB][对话][用户]：早",
		"[2026-12-03][08:01][BAB][对话][智能体]：早呀",
	}
	out := localizeEventLines(a, in)
	if len(out) != 2 || out[0] != "[2026-12-03][08:00][BAB][对话][琛柯]：早" || out[1] != "[2026-12-03][08:01][BAB][对话][我]：早呀" {
		t.Fatalf("lines = %#v", out)
	}
	if localizeEventLines(a, nil) != nil {
		t.Fatal("nil should stay nil")
	}
}

func TestHubLineUsesSelfLabel(t *testing.T) {
	a := Agent{Name: "小兰", UserNickname: "琛柯"}
	e := HubEvent{At: "2026-12-03 22:51", Project: "BAB", Function: FuncChat, Actor: ActorAgent, Text: "嗯。"}
	if got, want := e.LineWith(a), "[2026-12-03][22:51][BAB][对话][我]：嗯。"; got != want {
		t.Fatalf("line = %q, want %q", got, want)
	}
	u := HubEvent{At: "2026-12-03 22:52", Function: FuncChat, Actor: ActorUser, Text: "呐。"}
	if got, want := u.LineWith(a), "[2026-12-03][22:52][BAB][对话][琛柯]：呐。"; got != want {
		t.Fatalf("user line = %q, want %q", got, want)
	}
}

package main

import "testing"

func TestActorNameUsesRecordedNames(t *testing.T) {
	a := Agent{Name: "小兰", SelfName: "我", UserNickname: "琛柯", UserTitle: "主人"}
	cases := []struct{ actor, want string }{
		{ActorAgent, "小兰"},
		{ActorUser, "琛柯"},
		{ActorGuest, ActorGuest},
		{"", ""},
	}
	for _, c := range cases {
		if got := actorName(a, c.actor); got != c.want {
			t.Fatalf("actorName(%q) = %q, want %q", c.actor, got, c.want)
		}
	}
}

func TestActorNameFallsBackHonestly(t *testing.T) {
	// No name: keeping the role word is honest; inventing one is not.
	if got := actorName(Agent{}, ActorAgent); got != ActorAgent {
		t.Fatalf("empty agent name: got %q", got)
	}
	if got := actorName(Agent{SelfName: "我"}, ActorAgent); got != "我" {
		t.Fatalf("self name fallback: got %q", got)
	}
	// A pronoun is not a name; the role word is better than 「您」.
	if got := actorName(Agent{UserTitle: "您"}, ActorUser); got != ActorUser {
		t.Fatalf("pronoun title: got %q", got)
	}
	if got := actorName(Agent{UserTitle: "大人 / 主人"}, ActorUser); got != "大人" {
		t.Fatalf("title fallback: got %q", got)
	}
}

func TestLocalizeEventTextTouchesOnlyActorSlot(t *testing.T) {
	a := Agent{Name: "小兰", UserNickname: "琛柯"}
	userLine := "[22:09][BAB][聊天][用户]：你就是我的小猫吗？"
	if got, want := localizeEventText(a, userLine), "[22:09][BAB][聊天][琛柯]：你就是我的小猫吗？"; got != want {
		t.Fatalf("user line = %q, want %q", got, want)
	}
	agentLine := "[22:09][BAB][大脑][智能体]：今天，我开始认识「琛柯」。"
	if got, want := localizeEventText(a, agentLine), "[22:09][BAB][大脑][小兰]：今天，我开始认识「琛柯」。"; got != want {
		t.Fatalf("agent line = %q, want %q", got, want)
	}
	// The word inside the text must survive: only 「][角色]：」 is a slot.
	body := "[22:10][BAB][聊天][用户]：智能体 这个词不是我说的"
	if got, want := localizeEventText(a, body), "[22:10][BAB][聊天][琛柯]：智能体 这个词不是我说的"; got != want {
		t.Fatalf("body text was rewritten: %q", got)
	}
	if got := localizeEventText(a, ""); got != "" {
		t.Fatalf("empty text: %q", got)
	}
}

func TestLocalizeEventLinesKeepsOrder(t *testing.T) {
	a := Agent{Name: "小兰", UserNickname: "琛柯"}
	in := []string{
		"[08:00][BAB][聊天][用户]：早",
		"[08:01][BAB][聊天][智能体]：早呀",
	}
	out := localizeEventLines(a, in)
	if len(out) != 2 || out[0] != "[08:00][BAB][聊天][琛柯]：早" || out[1] != "[08:01][BAB][聊天][小兰]：早呀" {
		t.Fatalf("lines = %#v", out)
	}
	if localizeEventLines(a, nil) != nil {
		t.Fatal("nil should stay nil")
	}
}

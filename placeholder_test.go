package main

import (
	"strings"
	"testing"
)

func TestRenderSubstitutesAndKeepsConditional(t *testing.T) {
	out, err := Render("{{?address}}我称呼对方「{{address}}」。{{/address}}你好，{{user}}。", map[string]string{
		"user":    "阿辰",
		"address": "您",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out != "我称呼对方「您」。你好，阿辰。" {
		t.Fatalf("render = %q", out)
	}
}

func TestRenderDropsEmptyConditional(t *testing.T) {
	out, err := Render("{{?address}}我称呼对方「{{address}}」。{{/address}}你好，{{user}}。", map[string]string{
		"user": "阿辰",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out != "你好，阿辰。" {
		t.Fatalf("render = %q", out)
	}
	if strings.Contains(out, "称呼") {
		t.Fatalf("empty conditional leaked: %q", out)
	}
}

func TestRenderRejectsUnknownKey(t *testing.T) {
	if _, err := Render("你好，{{boss}}。", map[string]string{"user": "阿辰"}); err == nil {
		t.Fatal("unknown key must fail")
	}
}

func TestRenderRejectsUnclosedAndStrayTags(t *testing.T) {
	if _, err := Render("你好，{{user", nil); err == nil {
		t.Fatal("unclosed tag must fail")
	}
	if _, err := Render("你好，{{/user}}", nil); err == nil {
		t.Fatal("stray close tag must fail")
	}
}

// One level is the whole grammar: a template that nests conditionals is a
// template that should have been two sentences.
func TestRenderRejectsNestedConditional(t *testing.T) {
	if _, err := Render("{{?user}}{{?agent}}x{{/agent}}{{/user}}", map[string]string{"user": "阿辰", "agent": "小兰"}); err == nil {
		t.Fatal("nested conditional must fail")
	}
}

func TestShippedTemplatesValidate(t *testing.T) {
	for name, tpl := range map[string]string{
		"identity": tplIdentity,
		"user":     tplUser,
		"known":    tplKnown,
		"address":  tplAddress,
		"mood":     tplMood,
		"memory":   tplMemory,
		"event":    tplEventLine,
	} {
		if err := Validate(tpl); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
	}
}

func TestEventLineTemplate(t *testing.T) {
	out, err := Render(tplEventLine, map[string]string{
		"date":     "2026-12-15",
		"time":     "18:42",
		"project":  ProjectBAB,
		"function": FuncChat,
		"actor":    ActorUser,
		"text":     "你好。",
	})
	if err != nil {
		t.Fatal(err)
	}
	if out != "[2026-12-15][18:42][BAB][对话][用户]：你好。" {
		t.Fatalf("event line = %q", out)
	}
}

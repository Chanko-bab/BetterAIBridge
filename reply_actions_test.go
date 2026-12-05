package main

import (
	"reflect"
	"testing"
)

func TestParseReplyActionsLastLine(t *testing.T) {
	clean, ids := parseReplyActions("好呀，我坐过来。\n<<act:nod>>")
	if want := "好呀，我坐过来。"; clean != want {
		t.Fatalf("clean = %q, want %q", clean, want)
	}
	if want := []string{"nod"}; !reflect.DeepEqual(ids, want) {
		t.Fatalf("ids = %v, want %v", ids, want)
	}
}

func TestParseReplyActionsTwoIDs(t *testing.T) {
	_, ids := parseReplyActions("……嗯。\n<<act:nod>>, <<act:smile>>")
	if want := []string{"nod", "smile"}; !reflect.DeepEqual(ids, want) {
		t.Fatalf("ids = %v, want %v", ids, want)
	}
}

func TestParseReplyActionsInlineMarkerStrippedButNoAction(t *testing.T) {
	clean, ids := parseReplyActions("我<<act:nod>>点了点头，没说话。")
	if clean != "我点了点头，没说话。" {
		t.Fatalf("clean = %q", clean)
	}
	if len(ids) != 0 {
		t.Fatalf("inline marker must not count as action, got %v", ids)
	}
}

func TestParseReplyActionsMarkerAttachedToSentence(t *testing.T) {
	// 最后一行有正文又有标记：不当动作，只删标记。
	clean, ids := parseReplyActions("好。<<act:nod>>")
	if clean != "好。" {
		t.Fatalf("clean = %q", clean)
	}
	if len(ids) != 0 {
		t.Fatalf("ids = %v, want none", ids)
	}
}

func TestParseReplyActionsEmptyBodyFallback(t *testing.T) {
	clean, ids := parseReplyActions("<<act:nod>>")
	if clean != "<<act:nod>>" {
		t.Fatalf("clean = %q, want original", clean)
	}
	if len(ids) != 0 {
		t.Fatalf("ids = %v, want none", ids)
	}
}

func TestParseReplyActionsDedupes(t *testing.T) {
	_, ids := parseReplyActions("嗯。\n<<act:nod>> <<act:nod>>")
	if want := []string{"nod"}; !reflect.DeepEqual(ids, want) {
		t.Fatalf("ids = %v, want %v", ids, want)
	}
}

func TestParseReplyActionsIgnoresTrailingBlankLines(t *testing.T) {
	clean, ids := parseReplyActions("好。\n\n<<act:look_l>>\n\n")
	if clean != "好。" {
		t.Fatalf("clean = %q", clean)
	}
	if want := []string{"look_l"}; !reflect.DeepEqual(ids, want) {
		t.Fatalf("ids = %v, want %v", ids, want)
	}
}

func TestParseReplyActionsRejectsBadIDs(t *testing.T) {
	for _, bad := range []string{
		"好。\n<<act:Nod>>",
		"好。\n<<act:n>>",
		"好。\n<<act:nod!>>",
		"好。\n<<act:nod>> extra",
		"好。\n<<act:nod>> <<act:shake>> <<act:sway>>",
	} {
		clean, ids := parseReplyActions(bad)
		if len(ids) != 0 {
			t.Fatalf("%q -> ids %v, want none", bad, ids)
		}
		if clean == "" {
			t.Fatalf("%q -> empty clean", bad)
		}
	}
}

func TestParseReplyActionsKeepsPlainText(t *testing.T) {
	text := "今天有点累，先这样吧。"
	clean, ids := parseReplyActions(text)
	if clean != text || len(ids) != 0 {
		t.Fatalf("clean=%q ids=%v", clean, ids)
	}
}

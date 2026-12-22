package main

import (
	"strconv"
	"strings"
	"testing"
)

func mirrorTestFrame(slug string, seq int, params string) string {
	return `{"type":"frame","slug":"` + slug + `","seq":` + strconv.Itoa(seq) +
		`,"params":` + params + `,"view":{"scale":1.2,"offsetX":3,"offsetY":-4}}`
}

func TestLive2DMirrorRelayStoresLatestAndRejectsBadFrames(t *testing.T) {
	emitted := []string{}
	logs := []string{}
	relay := newLive2DMirrorRelay("agent-a",
		func(payload string) { emitted = append(emitted, payload) },
		func(message string) { logs = append(logs, message) },
	)
	first := mirrorTestFrame("agent-a", 1, "[0.1,-0.2]")
	if err := relay.publish(first); err != nil {
		t.Fatalf("valid frame: %v", err)
	}
	if relay.latest("agent-a") != first || relay.latest("") != first {
		t.Fatal("latest should return the stored frame")
	}
	if relay.latest("agent-b") != "" {
		t.Fatal("another agent must not read this frame")
	}
	if len(emitted) != 1 || emitted[0] != first || len(logs) != 1 || !strings.Contains(logs[0], "seq=1") {
		t.Fatalf("expected one relay + one first-frame log: emitted=%d logs=%v", len(emitted), logs)
	}
	second := mirrorTestFrame("agent-a", 2, "[0.3]")
	if err := relay.publish(second); err != nil || relay.latest("agent-a") != second {
		t.Fatalf("second valid frame not stored: %v", err)
	}
	if len(logs) != 1 {
		t.Fatal("normal frames should not spam debug.log")
	}
	bad := []string{
		"",
		"{bad json",
		mirrorTestFrame("other", 3, "[0.1]"),
		`{"type":"hello","slug":"agent-a","seq":3,"params":[0.1],"view":{"scale":1,"offsetX":0,"offsetY":0}}`,
		`{"type":"frame","slug":"agent-a","seq":0,"params":[0.1],"view":{"scale":1,"offsetX":0,"offsetY":0}}`,
		`{"type":"frame","slug":"agent-a","seq":3,"params":[],"view":{"scale":1,"offsetX":0,"offsetY":0}}`,
		`{"type":"frame","slug":"agent-a","seq":3,"params":[0.1],"view":{"scale":1,"offsetX":0}}`,
	}
	for _, payload := range bad {
		if err := relay.publish(payload); err == nil {
			t.Fatalf("bad payload accepted: %s", payload)
		}
	}
	if len(emitted) != 2 || relay.latest("agent-a") != second {
		t.Fatal("bad frames must not reach the mirror or replace the last good frame")
	}
	relay.report("boot\nerror details")
	if len(logs) != 2 || !strings.Contains(logs[1], "page: boot error details") {
		t.Fatalf("report should be sanitized into one log line: %v", logs)
	}
	relay.clear()
	if relay.latest("agent-a") != "" {
		t.Fatal("clear should discard the cached frame")
	}
}

func TestAppServiceMirrorRelayIsScopedToCurrentAgent(t *testing.T) {
	svc := &AppService{slug: "agent-a"}
	frame := mirrorTestFrame("agent-a", 1, "[0.1]")
	if err := svc.PublishLive2DFrame("agent-a", frame); err == nil {
		t.Fatal("relay must not work before injection")
	}
	emitted := []string{}
	svc.live2DMirror = newLive2DMirrorRelay("agent-a",
		func(payload string) { emitted = append(emitted, payload) }, nil)
	if err := svc.PublishLive2DFrame("agent-b", frame); err == nil {
		t.Fatal("another agent's frame should be rejected")
	}
	if err := svc.PublishLive2DFrame("agent-a", frame); err != nil {
		t.Fatalf("own agent frame: %v", err)
	}
	if svc.LatestLive2DFrame("agent-a") != frame || svc.LatestLive2DFrame("agent-b") != "" {
		t.Fatal("latest frame must be readable only by its agent")
	}
	svc.ReportLive2DMirror("agent-b", "should not log")
	svc.ReportLive2DMirror("agent-a", "first-frame")
	if len(emitted) != 1 {
		t.Fatalf("unexpected emit count: %d", len(emitted))
	}
}

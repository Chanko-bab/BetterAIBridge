package main

import "testing"

// The selector closes itself once an agent has been picked. That behaviour
// lives behind one hook so the agent process (which shares AppService) never
// tears down its own window when launching a second one.
func TestLaunchAgentInvokesSelectorHook(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.MarkRunning(a.Slug); err != nil {
		t.Fatal(err)
	}
	hit := 0
	svc := &AppService{store: st, mode: "selector", onLaunched: func() { hit++ }}
	result, err := svc.LaunchAgent(a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if result != "focused" {
		t.Fatalf("result = %q, want focused", result)
	}
	if hit != 1 {
		t.Fatalf("hook called %d times, want 1", hit)
	}
}

func TestAgentModeHasNoLaunchHook(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.MarkRunning(a.Slug); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "agent", slug: a.Slug}
	result, err := svc.LaunchAgent(a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if result != "focused" {
		t.Fatalf("result = %q, want focused", result)
	}
}

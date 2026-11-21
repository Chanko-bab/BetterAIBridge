package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Old agent files spelled the title key ownerTitle. Reading must keep working
// and the first load must rewrite the file in the new spelling, so the legacy
// key never spreads to newly written files.
func TestAgentReadsLegacyOwnerTitleAndRewrites(t *testing.T) {
	dir := t.TempDir()
	st, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	legacy := `[{"slug":"xiaolan","name":"小兰","relation":"搭档","ownerTitle":"您"}]`
	if err := os.WriteFile(filepath.Join(dir, "agents.json"), []byte(legacy), 0o644); err != nil {
		t.Fatal(err)
	}
	agents, err := st.Agents()
	if err != nil {
		t.Fatal(err)
	}
	if len(agents) != 1 || agents[0].UserTitle != "您" {
		t.Fatalf("agents = %#v", agents)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "agents.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "ownerTitle") {
		t.Fatalf("legacy key kept after rewrite: %s", raw)
	}
	if !strings.Contains(string(raw), `"userTitle": "您"`) {
		t.Fatalf("new key missing after rewrite: %s", raw)
	}
}

func TestAgentUserTitleWinsOverLegacyKey(t *testing.T) {
	var a Agent
	if err := json.Unmarshal([]byte(`{"userTitle":"大人","ownerTitle":"主人"}`), &a); err != nil {
		t.Fatal(err)
	}
	if a.UserTitle != "大人" {
		t.Fatalf("userTitle = %q", a.UserTitle)
	}
	b, err := json.Marshal(a)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), "ownerTitle") {
		t.Fatalf("marshal leaked legacy key: %s", b)
	}
}

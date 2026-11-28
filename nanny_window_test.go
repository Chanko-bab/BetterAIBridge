package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func nannyLevelOf(report NannyReport, id string) string {
	for _, c := range report.Checks {
		if c.ID == id {
			return c.Level
		}
	}
	return ""
}

func TestNannyReportWithoutAgent(t *testing.T) {
	svc := &AppService{mode: "selector"}
	report := svc.NannyReport()
	if len(report.Checks) != 1 || report.Checks[0].Level != nannyLevelBad {
		t.Fatalf("unexpected checks: %+v", report)
	}
	if report.Summary == "" || report.At == "" {
		t.Fatalf("report should be filled: %+v", report)
	}
}

func TestNannyReportKernelAndMemory(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "agent", slug: a.Slug}

	report := svc.NannyReport()
	if got := nannyLevelOf(report, "kernel"); got != nannyLevelBad {
		t.Fatalf("kernel = %q, want bad", got)
	}
	if got := nannyLevelOf(report, "model"); got != nannyLevelWarn {
		t.Fatalf("model = %q, want warn", got)
	}
	if got := nannyLevelOf(report, "memory"); got != nannyLevelOK {
		t.Fatalf("memory = %q, want ok（还没有记忆）", got)
	}
	if got := nannyLevelOf(report, "voice"); got != nannyLevelOK {
		t.Fatalf("voice = %q, want ok（默认关）", got)
	}

	// 写一点记忆，报告应该变成「记忆在账上」。
	mem := NewMemStore(st.AgentDir(a.Slug))
	if err := mem.Append(time.Now(), ProjectBAB, FuncChat, ActorUser, "今天好累"); err != nil {
		t.Fatal(err)
	}
	report = svc.NannyReport()
	if got := nannyLevelOf(report, "memory"); got != nannyLevelOK {
		t.Fatalf("memory after append = %q", got)
	}
	found := false
	for _, c := range report.Checks {
		if c.ID == "memory" && strings.Contains(c.Detail, "1 行") {
			found = true
		}
	}
	if !found {
		t.Fatalf("memory detail should mention rows: %+v", report.Checks)
	}
}

func TestNannyReportVoiceWarnsWhenEmpty(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	dir := st.AgentDir(a.Slug)
	if err := saveVoiceConfig(dir, VoiceConfig{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "agent", slug: a.Slug}
	if got := nannyLevelOf(svc.NannyReport(), "voice"); got != nannyLevelWarn {
		t.Fatalf("voice = %q, want warn", got)
	}
}

func TestHumanBytes(t *testing.T) {
	cases := map[int64]string{0: "0 B", 999: "999 B", 2048: "2.0 KB", 5 << 20: "5.0 MB"}
	for in, want := range cases {
		if got := humanBytes(in); got != want {
			t.Fatalf("humanBytes(%d) = %q, want %q", in, got, want)
		}
	}
}

func TestNannyReportLogSizeWarns(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	big := make([]byte, 6<<20)
	if err := os.WriteFile(filepath.Join(st.Root, "debug.log"), big, 0o644); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "agent", slug: a.Slug}
	if got := nannyLevelOf(svc.NannyReport(), "logs"); got != nannyLevelWarn {
		t.Fatalf("logs = %q, want warn", got)
	}
}

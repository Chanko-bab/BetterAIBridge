package main

import (
	"os"
	"path/filepath"
	"strings"
)

// agentAutoStartOutcome is one line of the startup report for an agent whose
// "自启" switch is on. Err is set when that agent failed to launch; the loop
// keeps going so one broken agent cannot block the others.
type agentAutoStartOutcome struct {
	Slug   string
	Result string // "started" or "focused"
	Err    error
}

// agentAutoStartSuppressed reports whether this process is a test, demo,
// resumed or temporary-data launch. Those must never spawn the user's real
// agents, so the auto-start pass is skipped entirely.
func agentAutoStartSuppressed(dataRootFlag string, demo, noAgentAutoStart bool, waitPID int) bool {
	return agentAutoStartSuppressedFor(dataRootFlag, demo, noAgentAutoStart, waitPID, os.Args[0])
}

// agentAutoStartSuppressedFor is the testable core; argv0 is passed in so the
// go-test binary name does not force every unit-test case to be "suppressed".
func agentAutoStartSuppressedFor(dataRootFlag string, demo, noAgentAutoStart bool, waitPID int, argv0 string) bool {
	if noAgentAutoStart || demo || waitPID > 0 {
		return true
	}
	// A custom data root (--data, or BAB_DATA_ROOT) is how tests and smoke
	// runs stay away from the real data; it is not the user's normal BAB.
	if strings.TrimSpace(dataRootFlag) != "" || strings.TrimSpace(os.Getenv("BAB_DATA_ROOT")) != "" {
		return true
	}
	// Debugger/automation and deep-link launches are test harnesses.
	for _, key := range []string{"BAB_CDP_PORT", "BAB_CDP_URL", "BAB_START_PAGE", "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"} {
		if strings.TrimSpace(os.Getenv(key)) != "" {
			return true
		}
	}
	// Explicit escape hatch for anyone wrapping BAB in their own harness.
	if strings.TrimSpace(os.Getenv("BAB_DISABLE_AGENT_AUTOSTART")) == "1" {
		return true
	}
	return isTestExecutable(argv0)
}

func isTestExecutable(path string) bool {
	name := strings.ToLower(filepath.Base(strings.TrimSpace(path)))
	return strings.HasSuffix(name, ".test") || strings.HasSuffix(name, ".test.exe")
}

// autoStartAgents opens every agent whose settings "自启" switch is on.
//
// It reuses the normal LaunchAgent path with notify=false so the selector stays
// put (the afterLaunch hook minimises it for a manual card click). An agent
// that is already running only gets a show request, exactly like a manual
// click; no second process is spawned. Agents with the switch off are ignored.
func (s *AppService) autoStartAgents() ([]agentAutoStartOutcome, error) {
	agents, err := s.store.Agents()
	if err != nil {
		return nil, err
	}
	var out []agentAutoStartOutcome
	for _, a := range agents {
		if !a.AutoStart {
			continue
		}
		result, err := s.launchAgent(a.Slug, false)
		if err != nil {
			out = append(out, agentAutoStartOutcome{Slug: a.Slug, Err: err})
			continue
		}
		out = append(out, agentAutoStartOutcome{Slug: a.Slug, Result: result})
	}
	return out, nil
}

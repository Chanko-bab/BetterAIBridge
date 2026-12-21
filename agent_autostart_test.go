package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func clearAgentAutoStartEnv(t *testing.T) {
	t.Helper()
	for _, key := range []string{
		"BAB_DATA_ROOT", "BAB_CDP_PORT", "BAB_CDP_URL", "BAB_START_PAGE",
		"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "BAB_DISABLE_AGENT_AUTOSTART",
	} {
		t.Setenv(key, "")
	}
}

func TestAgentAutoStartSuppression(t *testing.T) {
	const realExe = `C:\Program Files\BetterAIBridge\betteraibridge.exe`
	cases := []struct {
		name        string
		dataRoot    string
		demo        bool
		noAutoStart bool
		waitPID     int
		argv0       string
		envKey      string
		envValue    string
		want        bool
	}{
		{name: "normal launch", argv0: realExe, want: false},
		{name: "custom --data root", dataRoot: `C:\tmp\bab-test`, argv0: realExe, want: true},
		{name: "demo", demo: true, argv0: realExe, want: true},
		{name: "selector called back by panel", noAutoStart: true, argv0: realExe, want: true},
		{name: "wait-pid relaunch", waitPID: 4321, argv0: realExe, want: true},
		{name: "BAB_DATA_ROOT", argv0: realExe, envKey: "BAB_DATA_ROOT", envValue: `C:\tmp\bab-test`, want: true},
		{name: "CDP port", argv0: realExe, envKey: "BAB_CDP_PORT", envValue: "9222", want: true},
		{name: "CDP url", argv0: realExe, envKey: "BAB_CDP_URL", envValue: "http://127.0.0.1:9222", want: true},
		{name: "start page deep link", argv0: realExe, envKey: "BAB_START_PAGE", envValue: "settings", want: true},
		{name: "webview automation args", argv0: realExe, envKey: "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", envValue: "--remote-debugging-port=9222", want: true},
		{name: "explicit disable switch", argv0: realExe, envKey: "BAB_DISABLE_AGENT_AUTOSTART", envValue: "1", want: true},
		{name: "go test binary .test.exe", argv0: `C:\tmp\betteraibridge.test.exe`, want: true},
		{name: "go test binary .test", argv0: `/tmp/betteraibridge.test`, want: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			clearAgentAutoStartEnv(t)
			if tc.envKey != "" {
				t.Setenv(tc.envKey, tc.envValue)
			}
			got := agentAutoStartSuppressedFor(tc.dataRoot, tc.demo, tc.noAutoStart, tc.waitPID, tc.argv0)
			if got != tc.want {
				t.Fatalf("suppressed = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestIsTestExecutable(t *testing.T) {
	for name, want := range map[string]bool{
		`C:\BAB\betteraibridge.exe`:      false,
		`C:\BAB\betteraibridge.test.exe`: true,
		`/tmp/betteraibridge.test`:       true,
		`C:\BAB\betteraibridge.exe.test`: true,
		`C:\BAB\BETTERAIBRIDGE.TEST.EXE`: true,
	} {
		if got := isTestExecutable(name); got != want {
			t.Errorf("isTestExecutable(%q) = %v, want %v", name, got, want)
		}
	}
}

func TestSetAutoStartPersistsPerAgent(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("阿一")
	if err != nil {
		t.Fatal(err)
	}
	b, err := st.Create("阿二")
	if err != nil {
		t.Fatal(err)
	}
	// Default off, and an untouched index stays free of the new key.
	raw, err := os.ReadFile(filepath.Join(root, "agents.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "autoStart") {
		t.Fatalf("default index should omit autoStart: %s", raw)
	}
	if a.AutoStart || b.AutoStart {
		t.Fatalf("fresh agents should default autoStart=false: %+v %+v", a.AutoStart, b.AutoStart)
	}

	svc := &AppService{store: st}
	before, _ := st.Get(a.Slug)
	view, err := svc.SetAgentAutoStart(a.Slug, true)
	if err != nil {
		t.Fatal(err)
	}
	if !view.AutoStart {
		t.Fatalf("SetAgentAutoStart returned autoStart=false: %+v", view)
	}
	if view.LastUsed != before.LastUsed {
		t.Fatalf("flipping autoStart changed LastUsed: %q -> %q", before.LastUsed, view.LastUsed)
	}

	// A brand-new store over the same data root must see the persisted switch.
	st2, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	gotA, err := st2.Get(a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	gotB, err := st2.Get(b.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if !gotA.AutoStart {
		t.Fatal("autoStart=true was not persisted for the edited agent")
	}
	if gotB.AutoStart {
		t.Fatal("autoStart leaked onto another agent")
	}
	raw, _ = os.ReadFile(filepath.Join(root, "agents.json"))
	if !strings.Contains(string(raw), `"autoStart": true`) {
		t.Fatalf("agents.json does not contain the persisted switch: %s", raw)
	}

	// Turning it back off persists too, and drops the key again.
	view, err = svc.SetAgentAutoStart(a.Slug, false)
	if err != nil {
		t.Fatal(err)
	}
	if view.AutoStart {
		t.Fatal("SetAgentAutoStart(false) still reported true")
	}
	st3, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	gotA, err = st3.Get(a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if gotA.AutoStart {
		t.Fatal("autoStart=false was not persisted")
	}
	raw, _ = os.ReadFile(filepath.Join(root, "agents.json"))
	if strings.Contains(string(raw), "autoStart") {
		t.Fatalf("turning autoStart off should remove the key: %s", raw)
	}

	if _, err := svc.SetAgentAutoStart("missing-agent", true); err == nil {
		t.Fatal("unknown slug should fail")
	}
	if _, err := st.SetAutoStart("", true); err == nil {
		t.Fatal("empty slug should fail")
	}
}

func TestOldAgentIndexDefaultsAutoStartOff(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	legacy := `[{"slug":"old","name":"旧数据","isNew":false,"lastUsed":"2026-01-01T00:00:00Z","created":"2026-01-01T00:00:00Z"}]`
	if err := os.WriteFile(filepath.Join(root, "agents.json"), []byte(legacy), 0o644); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st}
	view, err := svc.GetAgentBySlug("old")
	if err != nil {
		t.Fatal(err)
	}
	if view.AutoStart {
		t.Fatal("legacy record without autoStart should read as false")
	}
	views, err := svc.ListAgents()
	if err != nil {
		t.Fatal(err)
	}
	if len(views) != 1 || views[0].AutoStart {
		t.Fatalf("ListAgents legacy view = %+v", views)
	}
	// The switch can be enabled on the old record and is then written normally.
	if _, err := svc.SetAgentAutoStart("old", true); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(root, "agents.json"))
	if !strings.Contains(string(raw), `"autoStart": true`) || !strings.Contains(string(raw), `"slug": "old"`) {
		t.Fatalf("legacy record after enabling: %s", raw)
	}
}

func newAutoStartService(t *testing.T) (*AppService, *Store, *[]string, *int) {
	t.Helper()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	spawned := &[]string{}
	hooked := new(int)
	svc := &AppService{store: st, mode: "selector"}
	svc.onLaunched = func() { *hooked++ }
	svc.spawnAgent = func(slug string) error {
		*spawned = append(*spawned, slug)
		return st.MarkRunning(slug)
	}
	return svc, st, spawned, hooked
}

func TestAutoStartAgentsStartsOnlyEnabledAndDeduplicates(t *testing.T) {
	svc, st, spawned, hooked := newAutoStartService(t)
	a, err := st.Create("阿一")
	if err != nil {
		t.Fatal(err)
	}
	b, err := st.Create("阿二")
	if err != nil {
		t.Fatal(err)
	}
	c, err := st.Create("阿三")
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range []Agent{a, b} {
		if _, err := st.SetAutoStart(a.Slug, true); err != nil {
			t.Fatal(err)
		}
	}
	// B is already running before BAB opens.
	if err := st.MarkRunning(b.Slug); err != nil {
		t.Fatal(err)
	}

	outcomes, err := svc.autoStartAgents()
	if err != nil {
		t.Fatal(err)
	}
	bySlug := map[string]agentAutoStartOutcome{}
	for _, o := range outcomes {
		bySlug[o.Slug] = o
	}
	if len(outcomes) != 2 {
		t.Fatalf("outcomes = %+v, want only the two enabled agents", outcomes)
	}
	if o := bySlug[a.Slug]; o.Err != nil || o.Result != "started" {
		t.Fatalf("enabled stopped agent outcome = %+v, want started", o)
	}
	if o := bySlug[b.Slug]; o.Err != nil || o.Result != "focused" {
		t.Fatalf("enabled running agent outcome = %+v, want focused", o)
	}
	if _, ok := bySlug[c.Slug]; ok {
		t.Fatal("agent with autoStart off was auto-started")
	}
	if len(*spawned) != 1 || (*spawned)[0] != a.Slug {
		t.Fatalf("spawned = %v, want only %s", *spawned, a.Slug)
	}
	if *hooked != 0 {
		t.Fatalf("selector afterLaunch hook called %d times; auto-start must keep the picker visible", *hooked)
	}
	if !st.Running(a.Slug) {
		t.Fatal("fake spawn should have marked A as running")
	}
	if !st.ConsumeShow(b.Slug) {
		t.Fatal("running agent B did not receive a show request")
	}
	if st.ConsumeShow(a.Slug) {
		t.Fatal("freshly started agent A should not get a show request")
	}
	if st.ConsumeShow(c.Slug) {
		t.Fatal("disabled agent C should not get a show request")
	}

	// A second pass sees everything running: only show requests, no new process.
	outcomes, err = svc.autoStartAgents()
	if err != nil {
		t.Fatal(err)
	}
	for _, o := range outcomes {
		if o.Err != nil || o.Result != "focused" {
			t.Fatalf("second pass outcome = %+v, want focused", o)
		}
	}
	if len(*spawned) != 1 {
		t.Fatalf("second pass spawned again: %v", *spawned)
	}
	if !st.ConsumeShow(a.Slug) || !st.ConsumeShow(b.Slug) {
		t.Fatal("running agents did not receive show requests on the second pass")
	}
	if *hooked != 0 || st.ConsumeShow(c.Slug) {
		t.Fatal("second pass changed hook/disabled-agent behaviour")
	}
}

func TestAutoStartAgentsNoEnabledAgents(t *testing.T) {
	svc, st, spawned, hooked := newAutoStartService(t)
	a, err := st.Create("阿一")
	if err != nil {
		t.Fatal(err)
	}
	outcomes, err := svc.autoStartAgents()
	if err != nil {
		t.Fatal(err)
	}
	if len(outcomes) != 0 || len(*spawned) != 0 || *hooked != 0 {
		t.Fatalf("nothing enabled: outcomes=%+v spawned=%v hooked=%d", outcomes, *spawned, *hooked)
	}
	if st.ConsumeShow(a.Slug) || st.Running(a.Slug) {
		t.Fatal("disabled agent was launched or shown")
	}
}

func TestAutoStartAgentsContinuesAfterLaunchFailure(t *testing.T) {
	svc, st, spawned, hooked := newAutoStartService(t)
	bad, err := st.Create("坏的")
	if err != nil {
		t.Fatal(err)
	}
	good, err := st.Create("好的")
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range []Agent{bad, good} {
		if _, err := st.SetAutoStart(a.Slug, true); err != nil {
			t.Fatal(err)
		}
	}
	boom := errors.New("spawn failed")
	svc.spawnAgent = func(slug string) error {
		if slug == bad.Slug {
			return boom
		}
		*spawned = append(*spawned, slug)
		return st.MarkRunning(slug)
	}

	outcomes, err := svc.autoStartAgents()
	if err != nil {
		t.Fatal(err)
	}
	if len(outcomes) != 2 {
		t.Fatalf("outcomes = %+v, want one failure + one start", outcomes)
	}
	var badOutcome, goodOutcome *agentAutoStartOutcome
	for i := range outcomes {
		switch outcomes[i].Slug {
		case bad.Slug:
			badOutcome = &outcomes[i]
		case good.Slug:
			goodOutcome = &outcomes[i]
		}
	}
	if badOutcome == nil || !errors.Is(badOutcome.Err, boom) {
		t.Fatalf("failed agent outcome = %+v, want boom", badOutcome)
	}
	if goodOutcome == nil || goodOutcome.Err != nil || goodOutcome.Result != "started" {
		t.Fatalf("good agent outcome = %+v, want started", goodOutcome)
	}
	if len(*spawned) != 1 || (*spawned)[0] != good.Slug {
		t.Fatalf("spawned = %v, want only %s", *spawned, good.Slug)
	}
	if *hooked != 0 {
		t.Fatalf("hook called %d times after failure pass", *hooked)
	}
}

func TestManualLaunchAgentStillNotifiesSelector(t *testing.T) {
	svc, st, spawned, hooked := newAutoStartService(t)
	a, err := st.Create("阿一")
	if err != nil {
		t.Fatal(err)
	}
	result, err := svc.LaunchAgent(a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if result != "started" || len(*spawned) != 1 || *hooked != 1 {
		t.Fatalf("manual first click: result=%q spawned=%v hooked=%d", result, *spawned, *hooked)
	}
	// Clicking again while running only asks the existing process to show.
	result, err = svc.LaunchAgent(a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if result != "focused" || len(*spawned) != 1 || *hooked != 2 {
		t.Fatalf("manual second click: result=%q spawned=%v hooked=%d", result, *spawned, *hooked)
	}
	if !st.ConsumeShow(a.Slug) {
		t.Fatal("manual click on running agent did not request show")
	}
}

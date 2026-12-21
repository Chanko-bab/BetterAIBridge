package main

import (
	"errors"
	"os"
	"strings"
	"testing"
)

// fakeStartupRegistry stands in for the Windows Run key so the tests never
// touch the real login entry of the machine running them.
type fakeStartupRegistry struct {
	supported bool
	value     string
	exists    bool
	reads     int
	writes    int
	deletes   int
	readErr   error
	writeErr  error
	deleteErr error
}

func (f *fakeStartupRegistry) Supported() bool { return f.supported }

func (f *fakeStartupRegistry) Read() (string, bool, error) {
	f.reads++
	if f.readErr != nil {
		return "", false, f.readErr
	}
	return f.value, f.exists, nil
}

func (f *fakeStartupRegistry) Write(command string) error {
	f.writes++
	if f.writeErr != nil {
		return f.writeErr
	}
	f.value = command
	f.exists = true
	return nil
}

func (f *fakeStartupRegistry) Delete() error {
	f.deletes++
	if f.deleteErr != nil {
		return f.deleteErr
	}
	f.value = ""
	f.exists = false
	return nil
}

func TestBabStartupDefaultOffThenEnableDisableIsIdempotent(t *testing.T) {
	const exe = `C:\Program Files\BetterAIBridge\betteraibridge.exe`
	fake := &fakeStartupRegistry{supported: true}

	st, err := babStartupStatusFor(exe, fake)
	if err != nil {
		t.Fatal(err)
	}
	if !st.Supported || st.Enabled || st.Stale {
		t.Fatalf("default status = %+v, want supported+off", st)
	}
	if st.Executable != exe || st.Expected != `"`+exe+`"` {
		t.Fatalf("expected/executable not filled: %+v", st)
	}

	st, err = setBabStartupFor(exe, fake, true)
	if err != nil {
		t.Fatal(err)
	}
	if !st.Enabled || st.Stale {
		t.Fatalf("after enable = %+v, want enabled", st)
	}
	if fake.writes != 1 {
		t.Fatalf("writes = %d, want 1", fake.writes)
	}
	if fake.value != `"`+exe+`"` {
		t.Fatalf("Run value = %q, want safely quoted exe", fake.value)
	}

	// Turning it on again must not write a second entry (or rewrite it).
	st, err = setBabStartupFor(exe, fake, true)
	if err != nil {
		t.Fatal(err)
	}
	if !st.Enabled || fake.writes != 1 {
		t.Fatalf("second enable: enabled=%v writes=%d, want true/1", st.Enabled, fake.writes)
	}

	st, err = setBabStartupFor(exe, fake, false)
	if err != nil {
		t.Fatal(err)
	}
	if st.Enabled || st.Stale || fake.exists || fake.deletes != 1 {
		t.Fatalf("after disable: status=%+v exists=%v deletes=%d", st, fake.exists, fake.deletes)
	}
	// Disabling an already absent entry is a no-op.
	if _, err = setBabStartupFor(exe, fake, false); err != nil {
		t.Fatal(err)
	}
	if fake.deletes != 1 {
		t.Fatalf("second disable deleted again: deletes=%d", fake.deletes)
	}
}

func TestBabStartupStaleEntryIsReportedAndRewritten(t *testing.T) {
	const exe = `C:\Program Files\BetterAIBridge\betteraibridge.exe`
	cases := []struct {
		name    string
		command string
	}{
		{"other path", `"D:\Old\BetterAIBridge\betteraibridge.exe"`},
		{"same exe with args", `"` + exe + `" --minimized`},
		{"unrelated program", `"C:\Windows\System32\notepad.exe"`},
		{"unterminated quote", `"C:\Program Files\BetterAIBridge\betteraibridge.exe`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fake := &fakeStartupRegistry{supported: true, value: tc.command, exists: true}
			st, err := babStartupStatusFor(exe, fake)
			if err != nil {
				t.Fatal(err)
			}
			if st.Enabled || !st.Stale {
				t.Fatalf("status = %+v, want stale+off", st)
			}
			if st.Command != tc.command {
				t.Fatalf("command = %q, want existing %q", st.Command, tc.command)
			}
			st, err = setBabStartupFor(exe, fake, true)
			if err != nil {
				t.Fatal(err)
			}
			if !st.Enabled || st.Stale || fake.writes != 1 {
				t.Fatalf("after rewrite: status=%+v writes=%d", st, fake.writes)
			}
			if fake.value != `"`+exe+`"` {
				t.Fatalf("rewritten value = %q", fake.value)
			}
		})
	}
}

func TestBabStartupAcceptsEquivalentExistingEntry(t *testing.T) {
	const exe = `C:\Program Files\BetterAIBridge\betteraibridge.exe`
	// Windows paths are case-insensitive; an existing entry for the same exe
	// must not be treated as stale or rewritten.
	fake := &fakeStartupRegistry{
		supported: true,
		value:     `"c:\program files\betteraibridge\BetterAIBridge.EXE"`,
		exists:    true,
	}
	st, err := babStartupStatusFor(exe, fake)
	if err != nil {
		t.Fatal(err)
	}
	if !st.Enabled || st.Stale {
		t.Fatalf("status = %+v, want enabled", st)
	}
	st, err = setBabStartupFor(exe, fake, true)
	if err != nil {
		t.Fatal(err)
	}
	if !st.Enabled || fake.writes != 0 {
		t.Fatalf("equivalent entry rewritten: writes=%d status=%+v", fake.writes, st)
	}
}

func TestBabStartupReadOnlyPath(t *testing.T) {
	exe := `C:\BAB\betteraibridge.exe`
	fake := &fakeStartupRegistry{supported: true, value: `"` + exe + `"`, exists: true}
	st, err := babStartupStatusFor(exe, fake)
	if err != nil {
		t.Fatal(err)
	}
	if !st.Enabled || fake.writes != 0 || fake.deletes != 0 {
		t.Fatalf("query only: status=%+v writes=%d deletes=%d", st, fake.writes, fake.deletes)
	}
}

func TestBabStartupErrorsAreReported(t *testing.T) {
	const exe = `C:\BAB\betteraibridge.exe`
	boom := errors.New("registry unavailable")

	t.Run("read", func(t *testing.T) {
		fake := &fakeStartupRegistry{supported: true, readErr: boom}
		if _, err := babStartupStatusFor(exe, fake); !errors.Is(err, boom) {
			t.Fatalf("status err = %v, want read error", err)
		}
		if _, err := setBabStartupFor(exe, fake, true); !errors.Is(err, boom) {
			t.Fatalf("set err = %v, want read error", err)
		}
		if fake.writes != 0 {
			t.Fatalf("wrote despite read failure: writes=%d", fake.writes)
		}
	})

	t.Run("write", func(t *testing.T) {
		fake := &fakeStartupRegistry{supported: true, writeErr: boom}
		st, err := setBabStartupFor(exe, fake, true)
		if !errors.Is(err, boom) {
			t.Fatalf("set err = %v, want write error", err)
		}
		if st.Enabled {
			t.Fatalf("reported enabled although write failed: %+v", st)
		}
	})

	t.Run("delete", func(t *testing.T) {
		fake := &fakeStartupRegistry{supported: true, value: `"` + exe + `"`, exists: true, deleteErr: boom}
		st, err := setBabStartupFor(exe, fake, false)
		if !errors.Is(err, boom) {
			t.Fatalf("set err = %v, want delete error", err)
		}
		if !st.Enabled {
			t.Fatalf("entry still exists but status says off: %+v", st)
		}
	})
}

func TestBabStartupUnsupportedPlatform(t *testing.T) {
	fake := &fakeStartupRegistry{supported: false}
	st, err := babStartupStatusFor(`C:\BAB\betteraibridge.exe`, fake)
	if err != nil {
		t.Fatal(err)
	}
	if st.Supported || st.Enabled {
		t.Fatalf("unsupported status = %+v", st)
	}
	if _, err := setBabStartupFor(`C:\BAB\betteraibridge.exe`, fake, true); err == nil {
		t.Fatal("set on unsupported platform should fail")
	}
	if fake.writes != 0 || fake.deletes != 0 {
		t.Fatalf("unsupported platform touched registry: writes=%d deletes=%d", fake.writes, fake.deletes)
	}
}

func TestRemoveBabStartupDuringUninstallOnlyWhenItTargetsThisExe(t *testing.T) {
	const exe = `C:\Program Files\BetterAIBridge\betteraibridge.exe`
	t.Run("targets this exe", func(t *testing.T) {
		fake := &fakeStartupRegistry{supported: true, value: `"` + exe + `"`, exists: true}
		removeBabStartupForInstalled(exe, fake)
		if fake.exists || fake.deletes != 1 {
			t.Fatalf("entry should be removed: exists=%v deletes=%d", fake.exists, fake.deletes)
		}
	})
	t.Run("targets another install", func(t *testing.T) {
		fake := &fakeStartupRegistry{supported: true, value: `"D:\Other\betteraibridge.exe"`, exists: true}
		removeBabStartupForInstalled(exe, fake)
		if !fake.exists || fake.deletes != 0 {
			t.Fatalf("another install's entry must survive: exists=%v deletes=%d", fake.exists, fake.deletes)
		}
	})
	t.Run("read error is ignored", func(t *testing.T) {
		fake := &fakeStartupRegistry{supported: true, exists: true, readErr: errors.New("denied")}
		removeBabStartupForInstalled(exe, fake)
		if fake.deletes != 0 {
			t.Fatalf("deleted despite read error: deletes=%d", fake.deletes)
		}
	})
	t.Run("unsupported platform", func(t *testing.T) {
		fake := &fakeStartupRegistry{supported: false, exists: true}
		removeBabStartupForInstalled(exe, fake)
		if fake.deletes != 0 {
			t.Fatalf("unsupported platform touched registry: deletes=%d", fake.deletes)
		}
	})
}

func TestQuoteWindowsArg(t *testing.T) {
	cases := []struct{ in, want string }{
		{`C:\Program Files\BetterAIBridge\betteraibridge.exe`, `"C:\Program Files\BetterAIBridge\betteraibridge.exe"`},
		{`C:\Program Files\BetterAIBridge\`, `"C:\Program Files\BetterAIBridge\\"`},
		{`C:\a"b\c.exe`, `"C:\a\"b\c.exe"`},
		{`C:\BAB\betteraibridge.exe`, `"C:\BAB\betteraibridge.exe"`},
	}
	for _, tc := range cases {
		if got := quoteWindowsArg(tc.in); got != tc.want {
			t.Errorf("quoteWindowsArg(%q) = %q, want %q", tc.in, got, tc.want)
		}
		if got := babStartupCommand(tc.in); got != tc.want {
			t.Errorf("babStartupCommand(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
	if got := babStartupCommand("   "); got != "" {
		t.Errorf("empty exe quoted as %q", got)
	}
}

func TestAppServiceBabStartupUsesCurrentExecutable(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	fake := &fakeStartupRegistry{supported: true}
	old := babStartupRegistry
	babStartupRegistry = fake
	defer func() { babStartupRegistry = old }()

	svc := &AppService{store: &Store{Root: t.TempDir()}}
	st, err := svc.GetBabStartup()
	if err != nil {
		t.Fatal(err)
	}
	if st.Enabled || st.Executable != exe || st.Command != "" {
		t.Fatalf("initial status = %+v", st)
	}
	st, err = svc.SetBabStartup(true)
	if err != nil {
		t.Fatal(err)
	}
	if !st.Enabled || !strings.EqualFold(fake.value, babStartupCommand(exe)) {
		t.Fatalf("enabled status=%+v registry=%q want=%q", st, fake.value, babStartupCommand(exe))
	}
	st, err = svc.SetBabStartup(false)
	if err != nil {
		t.Fatal(err)
	}
	if st.Enabled || fake.exists {
		t.Fatalf("disabled status=%+v exists=%v", st, fake.exists)
	}
}

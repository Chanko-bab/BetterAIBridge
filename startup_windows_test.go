//go:build windows

package main

import (
	"fmt"
	"os"
	"strings"
	"testing"

	"golang.org/x/sys/windows/registry"
)

// TestWindowsStartupRegistryReadsRealRunKey is the read-only half of the
// Windows integration check: it queries the live per-user Run key but writes
// nothing, so it is safe on any machine.
func TestWindowsStartupRegistryReadsRealRunKey(t *testing.T) {
	if _, ok := babStartupRegistry.(windowsStartupRegistry); !ok {
		t.Fatalf("default startup backend = %T, want windowsStartupRegistry", babStartupRegistry)
	}
	reg := windowsStartupRegistry{}
	if _, _, err := reg.Read(); err != nil {
		t.Fatalf("reading real HKCU Run key failed: %v", err)
	}
}

// TestWindowsStartupRegistryRoundTrip exercises the real registry code against a
// disposable key under HKCU instead of the live Run key, so running the tests
// cannot change whether BAB starts on the machine.
func TestWindowsStartupRegistryRoundTrip(t *testing.T) {
	parent := fmt.Sprintf(`Software\BetterAIBridgeTest-%d`, os.Getpid())
	keyPath := parent + `\Run`
	reg := windowsStartupRegistry{keyPath: keyPath, valueName: babStartupValueName}
	t.Cleanup(func() {
		_ = registry.DeleteKey(registry.CURRENT_USER, keyPath)
		_ = registry.DeleteKey(registry.CURRENT_USER, parent)
	})

	// Make sure a leftover key from an interrupted run cannot mask the test.
	if k, err := registry.OpenKey(registry.CURRENT_USER, keyPath, registry.SET_VALUE); err == nil {
		_ = k.DeleteValue(babStartupValueName)
		_ = k.Close()
	}

	if _, exists, err := reg.Read(); err != nil {
		if isRegistryAccessDenied(err) {
			t.Skipf("registry access not available in this environment: %v", err)
		}
		t.Fatalf("read missing key: %v", err)
	} else if exists {
		t.Fatal("value unexpectedly exists before write")
	}

	command := `"C:\Program Files\BetterAIBridge\betteraibridge.exe"`
	if err := reg.Write(command); err != nil {
		if isRegistryAccessDenied(err) {
			t.Skipf("registry write not available in this environment: %v", err)
		}
		t.Fatalf("write: %v", err)
	}
	got, exists, err := reg.Read()
	if err != nil || !exists || got != command {
		t.Fatalf("read after write = %q, %v, %v; want %q, true, nil", got, exists, err, command)
	}
	if err := reg.Delete(); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, exists, err := reg.Read(); err != nil || exists {
		t.Fatalf("read after delete = %v, %v; want false, nil", exists, err)
	}
	if err := reg.Delete(); err != nil {
		t.Fatalf("second delete should be a no-op: %v", err)
	}
}

func isRegistryAccessDenied(err error) bool {
	return err != nil && (os.IsPermission(err) || strings.Contains(err.Error(), "Access is denied") || strings.Contains(err.Error(), "拒绝访问"))
}

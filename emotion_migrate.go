package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// MigrateEmotionAgentDir converts agents/<slug>/entity/emotion/state.json
// from the old act1000 layout to act10000. It makes a .bak before replacing.
// Running it on an already-migrated agent is a no-op.
func MigrateEmotionAgentDir(agentDir string) error {
	path := filepath.Join(agentDir, "entity", "emotion", "state.json")
	b, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	var probe struct {
		Unit string `json:"unit"`
	}
	if json.Unmarshal(b, &probe) == nil && probe.Unit == "act10000" {
		return nil
	}
	tmp := path + ".new"
	if err := MigrateEmotionStateFile(path, tmp); err != nil {
		return fmt.Errorf("migrate emotion: %w", err)
	}
	if err := os.WriteFile(path+".bak", b, 0o600); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	return nil
}

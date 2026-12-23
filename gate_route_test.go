package main

import "testing"

func TestResolveGateTable(t *testing.T) {
	tts, _ := GateSpecByName("tts")
	web, _ := GateSpecByName("tools.web")
	layer, _ := GateSpecByName("prompt.layer")
	occ := gateOccupant{Module: "gate-a", Version: 1}

	cases := []struct {
		name       string
		spec       GateSpec
		occupant   gateOccupant
		hasOcc     bool
		agent      string
		adopters   []string
		wantSlot   string
		wantModule string
		wantReason string
	}{
		{"system 无占有人", tts, gateOccupant{}, false, "a", nil, "system", "", ""},
		{"system 有占有人 未采用", tts, occ, true, "a", nil, "system", "", ""},
		{"system 有占有人 已采用", tts, occ, true, "a", []string{"a"}, "module", "gate-a", ""},
		{"system 有占有人 别人采用", tts, occ, true, "b", []string{"a"}, "system", "", ""},
		{"system 占有人掉了 但已采用", tts, gateOccupant{}, false, "a", []string{"a"}, "system", "", "owner-down"},
		{"placeholder 无占有人", web, gateOccupant{}, false, "a", nil, "missing", "", "placeholder-missing"},
		{"placeholder 有占有人 未选使用者", web, gateOccupant{Module: "gate-w"}, true, "a", nil, "missing", "", "placeholder-missing"},
		{"placeholder 有占有人 已选使用者", web, gateOccupant{Module: "gate-w"}, true, "a", []string{"a"}, "module", "gate-w", ""},
		{"placeholder 占有人掉了 但已选", web, gateOccupant{}, false, "a", []string{"a"}, "missing", "", "placeholder-missing"},
		{"multi 有占有人 未选使用者", layer, gateOccupant{Module: "layer-a"}, true, "a", nil, "system", "", ""},
		{"multi 有占有人 已选使用者", layer, gateOccupant{Module: "layer-a"}, true, "a", []string{"a"}, "module", "layer-a", ""},
		{"multi 有占有人 别人已选", layer, gateOccupant{Module: "layer-a"}, true, "b", []string{"a"}, "system", "", ""},
		{"multi 无占有人", layer, gateOccupant{}, false, "a", nil, "system", "", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := ResolveGate(c.spec, c.occupant, c.hasOcc, c.agent, c.adopters)
			if got.Slot != c.wantSlot || got.Module != c.wantModule || got.Reason != c.wantReason {
				t.Fatalf("got %+v，want slot=%s module=%s reason=%s", got, c.wantSlot, c.wantModule, c.wantReason)
			}
		})
	}
}

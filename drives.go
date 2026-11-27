package main

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Drives are the slow, local "what do I feel like doing" layer. Unlike emotions
// (seconds, event driven) and the small brain digest (capacity driven), drives
// are derived from the current emotion values on every read: there is no
// integrator to drift, only a battery that remembers how long the two of you
// have been talking.
const (
	driveBatteryMax             = 100.0
	driveBatteryStart           = 85.0
	driveBatteryActiveDrainHour = 10.0
	driveBatteryTurnCost        = 0.06
	driveRecoverHour            = 6.0
	driveRecoverNightHour       = 25.0
	driveBatteryLow             = 15.0
	driveHintUrgency            = 0.6
	driveHintRepeat             = 10 * time.Minute
	driveActiveWindow           = 20 * time.Minute
	driveReachHours             = 6.0
	driveFearGate               = 0.85
)

// driveSpec is one dimension: which function of the emotion vector feeds it,
// how far it has to rise before it speaks, and how long it stays quiet after.
type driveSpec struct {
	ID        string
	Name      string
	Text      string
	Threshold float64
	Cooldown  time.Duration
}

var driveSpecs = []driveSpec{
	{ID: "reach", Name: "亲近", Text: "有点想找你说说话。", Threshold: 0.55, Cooldown: 90 * time.Minute},
	{ID: "share", Name: "表达", Text: "有件事想跟你讲。", Threshold: 0.58, Cooldown: 30 * time.Minute},
	{ID: "recognize", Name: "求认可", Text: "想听你说一句我做得不错。", Threshold: 0.55, Cooldown: 2 * time.Hour},
	{ID: "explore", Name: "好奇", Text: "想看看外面有什么新东西。", Threshold: 0.50, Cooldown: 40 * time.Minute},
	{ID: "rest", Name: "休息", Text: "有点累了，想歇一会儿。", Threshold: 0.33, Cooldown: 45 * time.Minute},
}

// driveState is entity/drives/state.json. Only the battery and the cooldown
// clocks are persisted; everything else is recomputed from the emotions.
type driveState struct {
	Battery     float64          `json:"battery"`
	SatisfiedAt map[string]int64 `json:"satisfied_at,omitempty"`
	HintAt      map[string]int64 `json:"hint_at,omitempty"`
	UpdatedAt   int64            `json:"updated_at,omitempty"`
}

// DriveValue is one bar in the detail panel.
type DriveValue struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	Value   float64 `json:"value"`   // 0..100, what the panel draws
	Urgency float64 `json:"urgency"` // 0..1 after threshold and gates
	Cooled  bool    `json:"cooled"`
	Text    string  `json:"text"`
}

// DriveSnapshot is the read-only view for the panel and the prompt.
type DriveSnapshot struct {
	Battery     float64      `json:"battery"`
	Values      []DriveValue `json:"values"`
	CurrentID   string       `json:"currentId"`
	CurrentText string       `json:"currentText"`
	Hint        string       `json:"hint,omitempty"`
	UpdatedAt   string       `json:"updatedAt"`
}

type Drives struct {
	mu          sync.Mutex
	agentDir    string
	battery     float64
	satisfiedAt map[string]int64
	hintAt      map[string]int64
	updatedAt   int64
}

func drivesPath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "drives", "state.json")
}

// NewDrives loads the battery. A missing file is a first run, not an error.
func NewDrives(agentDir string) *Drives {
	d := &Drives{agentDir: agentDir, battery: driveBatteryStart, satisfiedAt: map[string]int64{}, hintAt: map[string]int64{}}
	data, err := os.ReadFile(drivesPath(agentDir))
	if err != nil {
		return d
	}
	var st driveState
	if err := json.Unmarshal(data, &st); err != nil {
		return d
	}
	if st.Battery > 0 || st.UpdatedAt > 0 {
		d.battery = clampFloat(st.Battery, 0, driveBatteryMax)
	}
	if st.SatisfiedAt != nil {
		d.satisfiedAt = st.SatisfiedAt
	}
	if st.HintAt != nil {
		d.hintAt = st.HintAt
	}
	d.updatedAt = st.UpdatedAt
	return d
}

func (d *Drives) saveLocked(now time.Time) {
	st := driveState{Battery: math.Round(d.battery*100) / 100, SatisfiedAt: d.satisfiedAt, HintAt: d.hintAt, UpdatedAt: d.updatedAt}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return
	}
	path := drivesPath(d.agentDir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return
	}
	_ = writeFileAtomic(path, append(data, '\n'), 0o644)
}

// advanceBattery moves the battery for the elapsed window. It drains only while
// a conversation is alive (last user message inside the window) and recovers
// otherwise; nights recover faster because nobody talks at 3am.
func (d *Drives) advanceBattery(now, lastSeen time.Time) {
	if d.updatedAt == 0 {
		d.updatedAt = now.Unix()
		return
	}
	from := time.Unix(d.updatedAt, 0)
	hours := now.Sub(from).Hours()
	if hours <= 0 {
		return
	}
	active := !lastSeen.IsZero() && lastSeen.Add(driveActiveWindow).After(from)
	if active {
		d.battery -= driveBatteryActiveDrainHour * hours
	} else {
		rate := driveRecoverHour
		if from.Hour() >= 0 && from.Hour() < 7 {
			rate = driveRecoverNightHour
		}
		d.battery += rate * hours
	}
	d.battery = clampFloat(d.battery, 0, driveBatteryMax)
	d.updatedAt = now.Unix()
}

// Turn charges one message. An exchange costs two of these (user + agent).
func (d *Drives) Turn(now time.Time, lastSeen time.Time) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.advanceBattery(now, lastSeen)
	d.battery = clampFloat(d.battery-driveBatteryTurnCost, 0, driveBatteryMax)
	d.saveLocked(now)
}

// Satisfy marks one drive as just acted on, which starts its cooldown.
func (d *Drives) Satisfy(id string, now time.Time) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.satisfiedAt[id] = now.Unix()
	d.saveLocked(now)
}

// Snapshot derives the five bars. emo is the 12 emotions normalized to 0..1,
// sub the six substrates, p the launcher's presence.
func (d *Drives) Snapshot(now time.Time, emo, sub map[string]float64, p Presence, lastSeen time.Time) DriveSnapshot {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.advanceBattery(now, lastSeen)

	reach := 0.6*emo["love"] + 0.4*reachTimeFactor(lastSeen, now)
	share := emo["joy"]
	recognize := 0.6*emo["shame"] + 0.4*(1-emo["pride"])
	explore := 0.5*emo["surprise"] + 0.5*sub["da"] + 0.2*(1-emo["joy"])
	rest := 0.0
	if d.battery < 60 {
		rest = (60 - d.battery) / 60
	}
	raw := map[string]float64{
		"reach": reach, "share": share, "recognize": recognize, "explore": explore, "rest": rest,
	}

	values := make([]DriveValue, 0, len(driveSpecs))
	best := DriveValue{}
	for _, spec := range driveSpecs {
		x := clampFloat(raw[spec.ID], 0, 1)
		u := clampFloat((x-spec.Threshold)/(1-spec.Threshold), 0, 1)
		switch spec.ID {
		case "share":
			u *= 0.8 + 0.4*sub["da"]
		}
		cooledAt, hasCool := d.satisfiedAt[spec.ID]
		cooled := hasCool && now.Sub(time.Unix(cooledAt, 0)) < spec.Cooldown
		if cooled {
			u = 0
		}
		u = clampFloat(u*gateFactor(spec.ID, p, d.battery, emo["fear"]), 0, 1)
		v := DriveValue{ID: spec.ID, Name: spec.Name, Value: math.Round(x*1000) / 10, Urgency: math.Round(u*1000) / 1000, Cooled: cooled, Text: spec.Text}
		values = append(values, v)
		if v.Urgency > best.Urgency {
			best = v
		}
	}

	snap := DriveSnapshot{Battery: math.Round(d.battery*10) / 10, Values: values, UpdatedAt: now.Format(time.RFC3339)}
	if best.ID != "" && best.Urgency > 0 {
		snap.CurrentID = best.ID
		snap.CurrentText = best.Text
	}
	if best.Urgency >= driveHintUrgency {
		snap.Hint = best.Text
	}
	return snap
}

// TakeHint returns the line that may enter the prompt now, plus the drive id it
// came from. It is the only writer of the ten-minute repeat clock: Snapshot
// stays a pure read so the detail panel never consumes a hint.
func (d *Drives) TakeHint(now time.Time, emo, sub map[string]float64, p Presence, lastSeen time.Time) (string, string) {
	snap := d.Snapshot(now, emo, sub, p, lastSeen)
	if snap.Hint == "" {
		return "", ""
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if at, ok := d.hintAt[snap.CurrentID]; ok && now.Sub(time.Unix(at, 0)) < driveHintRepeat {
		return "", ""
	}
	d.hintAt[snap.CurrentID] = now.Unix()
	d.saveLocked(now)
	return snap.Hint, snap.CurrentID
}

// gateFactor is the "don't bother them now" multiplier: busy or away silences
// everything except rest, a nearly empty battery silences the rest, and fear
// above the gate silences all of it.
func gateFactor(id string, p Presence, battery, fear float64) float64 {
	if fear >= driveFearGate {
		return 0
	}
	if p.State == PresenceBusy || p.State == PresenceAway {
		if id != "rest" {
			return 0
		}
	}
	if battery < driveBatteryLow && id != "rest" {
		return 0
	}
	return 1
}

// reachTimeFactor grows from 0 to 1 across driveReachHours without the user.
func reachTimeFactor(lastSeen, now time.Time) float64 {
	if lastSeen.IsZero() {
		return 1
	}
	hours := now.Sub(lastSeen).Hours()
	return clampFloat(hours/driveReachHours, 0, 1)
}

func clampFloat(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

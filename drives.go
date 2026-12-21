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
// integrator to drift and no energy budget to spend. Restedness used to live
// here as a battery; it was removed on purpose, so the four dimensions below
// only depend on the conversation itself.
const (
	driveHintUrgency = 0.6
	driveHintRepeat  = 10 * time.Minute
	driveReachHours  = 6.0
	driveFearGate    = 0.85
	driveStateSchema = 2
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
}

// driveState is entity/drives/state.json. Only the cooldown clocks are
// persisted; the values are recomputed from the emotions on every read.
// Older files carry battery/rest keys; they are ignored on load and dropped on
// the next save.
type driveState struct {
	Schema      int              `json:"schema,omitempty"`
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
	Values      []DriveValue `json:"values"`
	CurrentID   string       `json:"currentId"`
	CurrentText string       `json:"currentText"`
	Hint        string       `json:"hint,omitempty"`
	UpdatedAt   string       `json:"updatedAt"`
}

type Drives struct {
	mu          sync.Mutex
	agentDir    string
	satisfiedAt map[string]int64
	hintAt      map[string]int64
	updatedAt   int64
}

func drivesPath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "drives", "state.json")
}

func knownDrive(id string) bool {
	for _, spec := range driveSpecs {
		if spec.ID == id {
			return true
		}
	}
	return false
}

// NewDrives loads the cooldown clocks. A missing file is a first run, not an
// error; unknown ids (the retired "rest") are dropped.
func NewDrives(agentDir string) *Drives {
	d := &Drives{agentDir: agentDir, satisfiedAt: map[string]int64{}, hintAt: map[string]int64{}}
	data, err := os.ReadFile(drivesPath(agentDir))
	if err != nil {
		return d
	}
	var st driveState
	if err := json.Unmarshal(data, &st); err != nil {
		return d
	}
	for id, at := range st.SatisfiedAt {
		if knownDrive(id) {
			d.satisfiedAt[id] = at
		}
	}
	for id, at := range st.HintAt {
		if knownDrive(id) {
			d.hintAt[id] = at
		}
	}
	d.updatedAt = st.UpdatedAt
	return d
}

func (d *Drives) saveLocked(now time.Time) {
	st := driveState{Schema: driveStateSchema, SatisfiedAt: d.satisfiedAt, HintAt: d.hintAt, UpdatedAt: d.updatedAt}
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

// Turn records that a message went through. It no longer charges energy; it
// only keeps updated_at fresh so the state file shows recent activity.
func (d *Drives) Turn(now time.Time) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.updatedAt = now.Unix()
	d.saveLocked(now)
}

// Satisfy marks one drive as just acted on, which starts its cooldown.
func (d *Drives) Satisfy(id string, now time.Time) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.satisfiedAt[id] = now.Unix()
	d.saveLocked(now)
}

// Snapshot derives the four bars. emo is the 12 emotions normalized to 0..1
// and sub the six substrates. Presence is deliberately not an input: state is
// a soft hint and must never mute or lower the drives.
func (d *Drives) Snapshot(now time.Time, emo, sub map[string]float64, lastSeen time.Time) DriveSnapshot {
	d.mu.Lock()
	defer d.mu.Unlock()

	reach := 0.6*emo["love"] + 0.4*reachTimeFactor(lastSeen, now)
	share := emo["joy"]
	recognize := 0.6*emo["shame"] + 0.4*(1-emo["pride"])
	explore := 0.5*emo["surprise"] + 0.5*sub["da"] + 0.2*(1-emo["joy"])
	raw := map[string]float64{
		"reach": reach, "share": share, "recognize": recognize, "explore": explore,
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
		u = clampFloat(u*gateFactor(emo["fear"]), 0, 1)
		v := DriveValue{ID: spec.ID, Name: spec.Name, Value: math.Round(x*1000) / 10, Urgency: math.Round(u*1000) / 1000, Cooled: cooled, Text: spec.Text}
		values = append(values, v)
		if v.Urgency > best.Urgency {
			best = v
		}
	}

	snap := DriveSnapshot{Values: values, UpdatedAt: now.Format(time.RFC3339)}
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
func (d *Drives) TakeHint(now time.Time, emo, sub map[string]float64, lastSeen time.Time) (string, string) {
	snap := d.Snapshot(now, emo, sub, lastSeen)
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

// gateFactor is the fear multiplier: fear above the gate silences all drives.
// Presence is not consulted here; the user's busy/away state is a soft hint,
// not a reason for code to suppress what the agent wants to do.
func gateFactor(fear float64) float64 {
	if fear >= driveFearGate {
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

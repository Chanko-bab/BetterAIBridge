package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func zeroEmotions() map[string]float64 {
	m := map[string]float64{}
	for _, k := range emotionKeys {
		m[k] = 0
	}
	return m
}

func zeroSubstrates() map[string]float64 {
	m := map[string]float64{}
	for _, k := range substrateOrder {
		m[k] = 0.3
	}
	return m
}

func driveByID(s DriveSnapshot, id string) DriveValue {
	for _, v := range s.Values {
		if v.ID == id {
			return v
		}
	}
	return DriveValue{}
}

func newTestDrives(t *testing.T, now time.Time) *Drives {
	t.Helper()
	d := &Drives{agentDir: t.TempDir(), satisfiedAt: map[string]int64{}, hintAt: map[string]int64{}}
	d.updatedAt = now.Unix()
	return d
}

func TestDriveReachFromLoveAndTime(t *testing.T) {
	now := time.Now()
	d := newTestDrives(t, now)
	emo := zeroEmotions()
	emo["love"] = 1

	// 刚说过话：只有 love 的 0.6，略高于阈值。
	snap := d.Snapshot(now, emo, zeroSubstrates(), Presence{State: PresenceOnline}, now)
	if got := driveByID(snap, "reach").Value; got < 55 || got > 65 {
		t.Fatalf("reach value = %v, want about 60", got)
	}

	// 六小时没说话：时间分项拉满，reach 到 1。
	snap = d.Snapshot(now, emo, zeroSubstrates(), Presence{State: PresenceOnline}, now.Add(-6*time.Hour))
	if got := driveByID(snap, "reach").Value; got < 99 {
		t.Fatalf("reach value after 6h = %v, want 100", got)
	}
}

func TestDriveRecognizeBlend(t *testing.T) {
	now := time.Now()
	d := newTestDrives(t, now)

	emo := zeroEmotions()
	emo["shame"] = 1
	if got := driveByID(d.Snapshot(now, emo, zeroSubstrates(), Presence{State: PresenceOnline}, now), "recognize").Urgency; got != 1 {
		t.Fatalf("shame=1 时 recognize urgency = %v, want 1", got)
	}

	emo = zeroEmotions()
	emo["pride"] = 1
	if got := driveByID(d.Snapshot(now, emo, zeroSubstrates(), Presence{State: PresenceOnline}, now), "recognize").Urgency; got != 0 {
		t.Fatalf("pride=1 时 recognize urgency = %v, want 0", got)
	}
}

func TestDriveHasNoRestOrBattery(t *testing.T) {
	now := time.Now()
	d := newTestDrives(t, now)
	snap := d.Snapshot(now, zeroEmotions(), zeroSubstrates(), Presence{State: PresenceOnline}, now)
	if len(snap.Values) != 4 {
		t.Fatalf("drives = %d, want 4", len(snap.Values))
	}
	for _, v := range snap.Values {
		if v.ID == "rest" {
			t.Fatal("rest 维度应已删除")
		}
	}
}

func TestDriveCooldownSilences(t *testing.T) {
	now := time.Now()
	d := newTestDrives(t, now)
	emo := zeroEmotions()
	emo["joy"] = 1

	if v := driveByID(d.Snapshot(now, emo, zeroSubstrates(), Presence{State: PresenceOnline}, now), "share"); v.Urgency == 0 {
		t.Fatal("joy=1 时 share 应该起念")
	}
	d.Satisfy("share", now)
	v := driveByID(d.Snapshot(now, emo, zeroSubstrates(), Presence{State: PresenceOnline}, now), "share")
	if v.Urgency != 0 || !v.Cooled {
		t.Fatalf("冷却中 share 应为 0 且 cooled，got %+v", v)
	}
	later := now.Add(31 * time.Minute)
	v = driveByID(d.Snapshot(later, emo, zeroSubstrates(), Presence{State: PresenceOnline}, later), "share")
	if v.Urgency == 0 {
		t.Fatal("冷却结束后 share 应恢复")
	}
}

func TestDriveGateBusyAndFear(t *testing.T) {
	now := time.Now()
	d := newTestDrives(t, now)
	emo := zeroEmotions()
	emo["love"] = 1

	if v := driveByID(d.Snapshot(now, emo, zeroSubstrates(), Presence{State: PresenceBusy}, now), "reach"); v.Urgency != 0 {
		t.Fatalf("忙碌时 reach 应静音，got %v", v.Urgency)
	}
	emo["fear"] = 0.9
	if v := driveByID(d.Snapshot(now, emo, zeroSubstrates(), Presence{State: PresenceOnline}, now), "reach"); v.Urgency != 0 {
		t.Fatalf("fear 高时全部静音，reach got %v", v.Urgency)
	}
}

func TestDriveTurnOnlyTouchesUpdatedAt(t *testing.T) {
	now := time.Now()
	d := newTestDrives(t, now)
	before := d.updatedAt
	d.Turn(now.Add(time.Minute))
	if d.updatedAt <= before {
		t.Fatalf("Turn 应刷新 updated_at，got %d", d.updatedAt)
	}
	if len(d.satisfiedAt) != 0 {
		t.Fatal("Turn 不应影响冷却表")
	}
}

func TestDriveStateRoundTrip(t *testing.T) {
	now := time.Now()
	dir := t.TempDir()
	d := &Drives{agentDir: dir, satisfiedAt: map[string]int64{}, hintAt: map[string]int64{}, updatedAt: now.Unix()}
	d.Satisfy("reach", now)
	loaded := NewDrives(dir)
	if loaded.satisfiedAt["reach"] == 0 {
		t.Fatal("冷却时间没读回")
	}
}

func TestDriveStateIgnoresLegacyBatteryAndRest(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "entity", "drives", "state.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	legacy := `{"battery":12.5,"satisfied_at":{"reach":1700000000,"rest":1700000000},"updated_at":1700000000}`
	if err := os.WriteFile(path, []byte(legacy), 0o644); err != nil {
		t.Fatal(err)
	}
	d := NewDrives(dir)
	if _, ok := d.satisfiedAt["rest"]; ok {
		t.Fatal("旧 state 里的 rest 应被丢弃")
	}
	if d.satisfiedAt["reach"] == 0 {
		t.Fatal("reach 的冷却应保留")
	}
	d.Turn(time.Now())
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) == legacy {
		t.Fatal("保存后不应再写回 battery")
	}
}

func TestDriveHintFiresOncePerWindow(t *testing.T) {
	now := time.Date(2026, 11, 28, 14, 0, 0, 0, time.Local)
	d := newTestDrives(t, now)
	emo := zeroEmotions()
	emo["love"] = 1
	p := Presence{State: PresenceOnline}

	hint, id := d.TakeHint(now, emo, zeroSubstrates(), p, now.Add(-6*time.Hour))
	if hint == "" || id != "reach" {
		t.Fatalf("六小时没说话应该起念，got %q %q", hint, id)
	}
	if again, _ := d.TakeHint(now, emo, zeroSubstrates(), p, now.Add(-6*time.Hour)); again != "" {
		t.Fatalf("十分钟内不应重复起念，got %q", again)
	}
	if later, _ := d.TakeHint(now.Add(11*time.Minute), emo, zeroSubstrates(), p, now.Add(-6*time.Hour)); later == "" {
		t.Fatal("过了十分钟应能再次起念")
	}
}

func TestSnapshotDoesNotConsumeHint(t *testing.T) {
	now := time.Date(2026, 11, 28, 14, 0, 0, 0, time.Local)
	d := newTestDrives(t, now)
	emo := zeroEmotions()
	emo["love"] = 1
	p := Presence{State: PresenceOnline}

	// 详情面板反复读快照，不能把提示吃掉。
	for i := 0; i < 3; i++ {
		if s := d.Snapshot(now, emo, zeroSubstrates(), p, now.Add(-6*time.Hour)); s.Hint == "" {
			t.Fatal("快照应该仍然带 hint")
		}
	}
	if hint, _ := d.TakeHint(now, emo, zeroSubstrates(), p, now.Add(-6*time.Hour)); hint == "" {
		t.Fatal("快照读取后 TakeHint 仍应能取到提示")
	}
}

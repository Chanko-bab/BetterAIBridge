package main

import (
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
	d := &Drives{agentDir: t.TempDir(), battery: driveBatteryStart, satisfiedAt: map[string]int64{}, hintAt: map[string]int64{}}
	d.updatedAt = now.Unix()
	return d
}

func TestDriveReachFromLoveAndTime(t *testing.T) {
	now := time.Now()
	d := newTestDrives(t, now)
	emo := zeroEmotions()
	emo["love"] = 1

	// 刚说过话：只有 love 的 0.6，低于 0.55 阈值之上一点点。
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

func TestDriveRestFromBattery(t *testing.T) {
	now := time.Now()
	d := newTestDrives(t, now)
	d.battery = 30
	v := driveByID(d.Snapshot(now, zeroEmotions(), zeroSubstrates(), Presence{State: PresenceOnline}, now), "rest")
	if v.Value < 49 || v.Value > 51 {
		t.Fatalf("battery 30 时 rest 值 = %v, want 50", v.Value)
	}
	if v.Urgency <= 0 {
		t.Fatalf("battery 30 时 rest 应该起念，urgency=%v", v.Urgency)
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
	// 30 分钟冷却结束后恢复。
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
	// 休息不被忙碌压掉。
	d.battery = 20
	if v := driveByID(d.Snapshot(now, emo, zeroSubstrates(), Presence{State: PresenceBusy}, now), "rest"); v.Urgency == 0 {
		t.Fatal("忙碌时 rest 仍应起念")
	}

	emo["fear"] = 0.9
	d.battery = 20
	if v := driveByID(d.Snapshot(now, emo, zeroSubstrates(), Presence{State: PresenceOnline}, now), "rest"); v.Urgency != 0 {
		t.Fatalf("fear 高时全部静音，rest got %v", v.Urgency)
	}
}

func TestBatteryDrainAndRecover(t *testing.T) {
	now := time.Now()
	d := newTestDrives(t, now)
	d.updatedAt = now.Add(-time.Hour).Unix()
	d.battery = 85

	// 活跃会话（5 分钟前说过话）：一小时掉 10。
	d.Snapshot(now, zeroEmotions(), zeroSubstrates(), Presence{State: PresenceOnline}, now.Add(-5*time.Minute))
	if d.battery < 74.9 || d.battery > 75.1 {
		t.Fatalf("活跃一小时 battery = %v, want 75", d.battery)
	}

	// 空闲两小时：按白天速率每小时 +6（固定下午两点，避开夜间加速）。
	noon := time.Date(2026, 11, 28, 14, 0, 0, 0, time.Local)
	d2 := &Drives{agentDir: t.TempDir(), battery: 40, satisfiedAt: map[string]int64{}, updatedAt: noon.Add(-2 * time.Hour).Unix()}
	d2.Snapshot(noon, zeroEmotions(), zeroSubstrates(), Presence{State: PresenceOnline}, noon.Add(-3*time.Hour))
	if d2.battery < 51.9 || d2.battery > 52.1 {
		t.Fatalf("空闲两小时 battery = %v, want 52", d2.battery)
	}
}

func TestBatteryClamp(t *testing.T) {
	now := time.Now()
	d := &Drives{agentDir: t.TempDir(), battery: 99, satisfiedAt: map[string]int64{}, updatedAt: now.Add(-10 * time.Hour).Unix()}
	d.Snapshot(now, zeroEmotions(), zeroSubstrates(), Presence{State: PresenceOnline}, now.Add(-11*time.Hour))
	if d.battery != driveBatteryMax {
		t.Fatalf("battery 上限 = %v", d.battery)
	}
}

func TestDriveTurnCost(t *testing.T) {
	now := time.Now()
	d := newTestDrives(t, now)
	d.battery = 50
	d.Turn(now, now)
	if d.battery > 49.95 || d.battery < 49.93 {
		t.Fatalf("一次来回后 battery = %v, want 49.94", d.battery)
	}
}

func TestDriveStateRoundTrip(t *testing.T) {
	now := time.Now()
	dir := t.TempDir()
	d := &Drives{agentDir: dir, battery: 63.5, satisfiedAt: map[string]int64{}, updatedAt: now.Unix()}
	d.Satisfy("reach", now)
	loaded := NewDrives(dir)
	if loaded.battery != 63.5 {
		t.Fatalf("battery 读回 = %v", loaded.battery)
	}
	if loaded.satisfiedAt["reach"] == 0 {
		t.Fatal("冷却时间没读回")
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

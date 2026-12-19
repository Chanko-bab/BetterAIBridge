package main

import (
	"testing"
	"time"
)

// TestScheduledActionsRunOnSchedule 锁住 P3 的计划任务入口：到点跑、没到点不跑、
// 停用的不跑、lastRun 回写；失败的任务也只记一次 lastRun，不每 30 秒重打。
func TestScheduledActionsRunOnSchedule(t *testing.T) {
	st, seen := testActionModule(t)
	svc := &AppService{store: st}
	dir := t.TempDir()
	now := time.Now()

	f := actionScheduleFile{Tasks: []actionTask{
		{ID: "a", Module: "m1", Instance: "msg:g1", Action: "refresh", EverySec: 60, Enabled: true},
		{ID: "b", Module: "m1", Instance: "msg:g1", Action: "off-task"},
	}}
	if err := saveActionSchedule(dir, f); err != nil {
		t.Fatal(err)
	}
	if n := svc.runDueScheduledActions(dir, now); n != 1 {
		t.Fatalf("首轮应跑 1 条（停用的不算），得到 %d", n)
	}
	if len(*seen) != 1 || (*seen)[0] != "refresh" {
		t.Fatalf("模组应只收到 refresh，得到 %+v", *seen)
	}
	if n := svc.runDueScheduledActions(dir, now.Add(10*time.Second)); n != 0 {
		t.Fatalf("没到 60 秒不应再跑，得到 %d", n)
	}
	if n := svc.runDueScheduledActions(dir, now.Add(61*time.Second)); n != 1 {
		t.Fatalf("超过 60 秒应再跑一次，得到 %d", n)
	}
	got, err := loadActionSchedule(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got.Tasks[0].LastRun == "" {
		t.Fatal("lastRun 应回写")
	}
}

// TestScheduledActionFailureStillAdvances：模组不存在也算跑过一次并记 lastRun，
// 避免坏任务每 30 秒重试。
func TestScheduledActionFailureStillAdvances(t *testing.T) {
	svc := &AppService{store: &Store{Root: t.TempDir()}}
	dir := t.TempDir()
	now := time.Now()
	f := actionScheduleFile{Tasks: []actionTask{
		{Module: "nope", Instance: "msg:g1", Action: "refresh", Enabled: true, EverySec: 30},
	}}
	if err := saveActionSchedule(dir, f); err != nil {
		t.Fatal(err)
	}
	if n := svc.runDueScheduledActions(dir, now); n != 1 {
		t.Fatalf("失败任务也应计一次尝试，得到 %d", n)
	}
	if n := svc.runDueScheduledActions(dir, now.Add(5*time.Second)); n != 0 {
		t.Fatalf("失败后 lastRun 已写，5 秒内不应重试，得到 %d", n)
	}
}

package main

import (
	"testing"
)

// W6-T3：阈值命中一次；同一模组同类告警 10 分钟内不重复；未命中不报。
func TestMetricsAlertsHitAndCooldown(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	writeFunctionModule(t, st.modulesRoot(), "evt", "auto")
	writeFunctionModule(t, st.modulesRoot(), "quiet", "auto")

	book := st.metricBook()
	for i := 0; i < 20; i++ {
		book.event("evt")
	}
	for i := 0; i < 12; i++ {
		book.reject("evt", "权限未开")
	}
	book.event("quiet")

	alerts, err := st.MetricsAlerts()
	if err != nil {
		t.Fatal(err)
	}
	if len(alerts) != 1 {
		t.Fatalf("应命中 1 条拒绝率告警，得到 %d：%+v", len(alerts), alerts)
	}
	if alerts[0].ModuleID != "evt" || alerts[0].Kind != "reject_rate" || alerts[0].Message == "" {
		t.Fatalf("告警内容不符：%+v", alerts[0])
	}

	again, err := st.MetricsAlerts()
	if err != nil {
		t.Fatal(err)
	}
	if len(again) != 0 {
		t.Fatalf("冷却期内不应重复告警：%+v", again)
	}
}

// 引用覆盖不足也应命中（Replies>=20 且 RefCompleteRate<0.5）。
func TestMetricsAlertsRefCoverage(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	writeFunctionModule(t, st.modulesRoot(), "talk", "auto")
	book := st.metricBook()
	for i := 0; i < 20; i++ {
		book.eligible("talk")
		book.batch("talk")
		book.reply("talk", 0, 3, 0, nil)
	}
	alerts, err := st.MetricsAlerts()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, a := range alerts {
		if a.ModuleID == "talk" && a.Kind == "ref_complete_rate" {
			found = true
		}
	}
	if !found {
		t.Fatalf("应命中引用覆盖告警：%+v", alerts)
	}
}

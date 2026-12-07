package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestParseActionFileSkipsBrokenEntries(t *testing.T) {
	raw := `{
	  "version": 3,
	  "maxPerReply": {"exec": 1, "state": 1},
	  "actions": [
	    {"id": "nod", "label": "点头", "class": "exec", "kind": "procedural", "preset": "nod", "ms": 1100},
	    {"id": "bad id", "label": "x", "class": "exec", "kind": "motion"},
	    {"id": "smile", "label": "笑", "class": "state", "kind": "expression", "name": "smile"},
	    {"id": "nod", "label": "重复", "class": "exec", "kind": "procedural", "preset": "nod"},
	    {"id": "weird", "label": "x", "class": "ambient", "kind": "motion"}
	  ]
	}`
	specs, err := parseActionFile([]byte(raw))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(specs) != 2 {
		t.Fatalf("want 2 specs, got %d (%+v)", len(specs), specs)
	}
	if specs[0].ID != "nod" || specs[0].Label != "点头" {
		t.Fatalf("first spec wrong: %+v", specs[0])
	}
	if specs[1].Class != "state" || specs[1].Emotion != "joy" {
		t.Fatalf("expression spec wrong: %+v", specs[1])
	}
}

func TestParseActionFileRejectsOldVersion(t *testing.T) {
	if _, err := parseActionFile([]byte(`{"version":1,"actions":[{"id":"nod","class":"exec","kind":"procedural"}]}`)); err == nil {
		t.Fatal("expected version error")
	}
}

func TestBuildActionSkeletonSkipsIdle(t *testing.T) {
	dir := t.TempDir()
	model3 := `{
	  "Version": 3,
	  "FileReferences": {
	    "Moc": "kumi.moc3",
	    "Textures": ["textures/tex_00.png"],
	    "Motions": {
	      "Idle": [{}, {}],
	      "TapBody": [{}],
	      "Wave": [{}, {}]
	    },
	    "Expressions": [{"Name": "smile"}, {"Name": "angry"}]
	  }
	}`
	if err := os.WriteFile(filepath.Join(dir, "kumi.model3.json"), []byte(model3), 0o644); err != nil {
		t.Fatal(err)
	}
	specs := buildActionSkeleton(dir, live2DMeta{Model3: "model/kumi.model3.json"})
	if len(specs) == 0 {
		t.Fatal("no specs")
	}
	if specs[0].ID != "nod" || specs[0].Kind != "procedural" {
		t.Fatalf("procedural must come first, got %+v", specs[0])
	}
	ids := map[string]ActionSpec{}
	for _, s := range specs {
		ids[s.ID] = s
	}
	if _, ok := ids["idle_0"]; ok {
		t.Fatal("idle group must be skipped")
	}
	if _, ok := ids["tapbody_0"]; !ok {
		t.Fatalf("tapbody_0 missing: %v", ids)
	}
	if _, ok := ids["wave_1"]; !ok {
		t.Fatalf("wave_1 missing: %v", ids)
	}
	smile, ok := ids["expr_smile"]
	if !ok {
		t.Fatalf("expr_smile missing: %v", ids)
	}
	if smile.Class != "state" || smile.Kind != "expression" || smile.Emotion != "joy" {
		t.Fatalf("smile spec wrong: %+v", smile)
	}
	angry := ids["expr_angry"]
	if angry.Emotion != "anger" {
		t.Fatalf("angry emotion wrong: %+v", angry)
	}
}

func TestBuildActionSkeletonWithoutModel3File(t *testing.T) {
	specs := buildActionSkeleton(t.TempDir(), live2DMeta{Model3: "model/none.model3.json"})
	if len(specs) != len(proceduralActions())+len(poseActions()) {
		t.Fatalf("want procedural+pose, got %d", len(specs))
	}
}

func TestSampleActionMemory(t *testing.T) {
	cases := []struct {
		roll  float64
		count int
		want  bool
	}{
		{0.10, 0, true},
		{0.30, 0, false},
		{0.10, 4, true},
		{0.10, 5, false},
		{0.99, 9, false},
	}
	for _, c := range cases {
		if got := sampleActionMemory(c.roll, c.count, 0.24, 5); got != c.want {
			t.Fatalf("roll=%.2f count=%d: got %v want %v", c.roll, c.count, got, c.want)
		}
	}
}

func TestActionStatsResetsOnNewDay(t *testing.T) {
	dir := t.TempDir()
	b, _ := json.Marshal(actionStats{Date: "2000-01-01", Count: 5})
	if err := os.WriteFile(filepath.Join(dir, live2DActionStatsFile), b, 0o644); err != nil {
		t.Fatal(err)
	}
	st := readActionStats(dir)
	if st.Count != 0 {
		t.Fatalf("stale stats must reset, got %+v", st)
	}
	writeActionStats(dir, 2)
	if got := readActionStats(dir); got.Count != 2 {
		t.Fatalf("write stats failed: %+v", got)
	}
}

func TestAppendActionLogRotates(t *testing.T) {
	dir := t.TempDir()
	big := make([]byte, live2DActionLogMaxBytes+10)
	os.WriteFile(filepath.Join(dir, live2DActionLogFile), big, 0o644)
	if err := appendActionLog(dir, map[string]any{"id": "nod"}); err != nil {
		t.Fatalf("append: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, live2DActionLogFile+".1")); err != nil {
		t.Fatal("expected rotated file")
	}
	fi, err := os.Stat(filepath.Join(dir, live2DActionLogFile))
	if err != nil || fi.Size() == 0 {
		t.Fatal("new log missing")
	}
}

func TestPoseActions(t *testing.T) {
	poses := poseActions()
	if len(poses) != 50 { // 49 姿态 + pose_none
		t.Fatalf("want 50 poses, got %d", len(poses))
	}
	seen := map[string]bool{}
	for _, p := range poses {
		if p.Class != "state" || p.Kind != "pose" {
			t.Fatalf("pose spec wrong: %+v", p)
		}
		if seen[p.ID] {
			t.Fatalf("duplicate pose id: %s", p.ID)
		}
		seen[p.ID] = true
	}
	if poses[0].ID != "pose_C_C" || poses[0].Label != "正视前方" {
		t.Fatalf("first pose wrong: %+v", poses[0])
	}
	if poses[49].ID != "pose_none" || poses[49].Preset != "none" {
		t.Fatalf("clear pose wrong: %+v", poses[49])
	}
	// 入侵过滤：头右满幅（E）时眼不可向左（W），头右时眼左组合应不存在。
	if seen["pose_E_W"] {
		t.Fatal("pose_E_W must be filtered by invasion formula")
	}
	if !seen["pose_E_C"] || !seen["pose_C_N"] {
		t.Fatal("pose_E_C / pose_C_N should exist")
	}
}

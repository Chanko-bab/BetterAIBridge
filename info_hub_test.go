package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

func mustRecordInfo(t *testing.T, k *Kernel, e HubEvent) string {
	t.Helper()
	id, ok, _ := k.recordRef(e)
	if !ok || id == "" {
		t.Fatalf("record failed: %+v", e)
	}
	return id
}

func findInfoEvent(events []HubEvent, id string) *HubEvent {
	for i := range events {
		if events[i].ID == id {
			cp := events[i]
			return &cp
		}
	}
	return nil
}

func dispatchQuery(t *testing.T, k *Kernel, msg WindowMessage, at time.Time) WindowDispatchResult {
	t.Helper()
	res, err := k.DispatchWindow(QueryWindow(), msg, at)
	if err != nil {
		t.Fatalf("query window dispatch failed: %v", err)
	}
	return res
}

// readGrayFile reads every leaf under entity/info/logs (the real folder tree)
// in global graySeq order. It deliberately does not read the legacy single
// gray.jsonl — tests assert that new writes only go to the tree.
func readGrayFile(t *testing.T, agentDir string) []InfoGrayEntry {
	t.Helper()
	root := filepath.Join(agentDir, "entity", "info", "logs")
	var out []InfoGrayEntry
	_ = filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil || info == nil || info.IsDir() || !strings.HasSuffix(strings.ToLower(info.Name()), ".jsonl") {
			return nil
		}
		f, err := os.Open(path)
		if err != nil {
			t.Fatalf("open gray leaf %s: %v", path, err)
		}
		defer f.Close()
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if line == "" {
				continue
			}
			var e InfoGrayEntry
			if err := json.Unmarshal([]byte(line), &e); err != nil {
				t.Fatalf("bad gray line %q in %s: %v", line, path, err)
			}
			out = append(out, e)
		}
		return nil
	})
	sort.SliceStable(out, func(i, j int) bool { return out[i].GraySeq < out[j].GraySeq })
	return out
}

func grayLeafPaths(t *testing.T, agentDir string) []string {
	t.Helper()
	root := filepath.Join(agentDir, "entity", "info", "logs")
	var out []string
	_ = filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err == nil && info != nil && !info.IsDir() && strings.HasSuffix(strings.ToLower(info.Name()), ".jsonl") {
			rel, rerr := filepath.Rel(root, path)
			if rerr != nil {
				t.Fatalf("rel %s: %v", path, rerr)
			}
			out = append(out, filepath.ToSlash(rel))
		}
		return nil
	})
	sort.Strings(out)
	return out
}

func TestInfoLineV2SingleTimeLocalSlotAndResultObject(t *testing.T) {
	a := Agent{Name: "小兰", UserNickname: "阿辰"}
	e := HubEvent{At: "2026-12-21 22:38:59", Format: InfoFormatV2, Project: ProjectBAB, Function: FuncChat, Actor: ActorAgent, Text: "你好"}
	if got, want := e.LineWith(a), "[2026-12-21 22:38][BAB][对话][我]：你好"; got != want {
		t.Fatalf("v2 line = %q, want %q", got, want)
	}
	mod := HubEvent{At: "2026-12-21 22:38", Format: InfoFormatV2, Project: "qq-bot", Function: "听见", Actor: ActorUser, Text: "在吗"}
	if got, want := mod.LineWith(a), "[2026-12-21 22:38][qq-bot][听见][阿辰]：在吗"; got != want {
		t.Fatalf("module line = %q, want %q", got, want)
	}
	res := HubEvent{At: "2026-12-21 22:39", Format: InfoFormatV2, Function: FuncTool, Actor: ActorResult, Text: "可用功能…"}
	if got, want := res.LineWith(a), "[2026-12-21 22:39][BAB][查询][结果]：可用功能…"; got != want {
		t.Fatalf("result line = %q, want %q", got, want)
	}
	// Old rows keep the legacy five-slot rendering and are not rewritten.
	old := HubEvent{At: "2026-12-21 22:38", Project: ProjectBAB, Function: FuncChat, Actor: ActorAgent, Text: "旧"}
	if got, want := old.LineWith(a), "[2026-12-21][22:38][BAB][对话][我]：旧"; got != want {
		t.Fatalf("legacy line = %q, want %q", got, want)
	}
	// Reserved labels cannot be produced by a user nickname.
	if got := slotLabel(Agent{UserNickname: "结果"}, ActorUser); got != ActorUser {
		t.Fatalf("nickname 结果 must fall back, got %q", got)
	}
}

func TestKernelChatRecordsAfterDisplayWithV2Lines(t *testing.T) {
	// 回复落盘在 finishReply 之后：用本地假模型走正常回复链路。
	k, _ := newToolTestKernel(t, chatTextResponse("收到。"))
	reply, err := k.Chat(context.Background(), "你好")
	if err != nil {
		t.Fatal(err)
	}
	// Before the frontend finishes showing the reply, the user event is active;
	// the agent reply is recorded on finishReply (actual display done). The
	// one-time meeting event may share the active set; it is not the reply.
	before := k.info.ActiveEntries()
	beforeUser := false
	for _, e := range before {
		if e.Actor == ActorUser && e.Function == FuncChat && e.Text == "你好" {
			beforeUser = true
		}
	}
	if !beforeUser {
		t.Fatalf("before display active = %+v", before)
	}
	finishReplyForTest(t, k, reply)
	after := k.info.ActiveEntries()
	var user, agent *HubEvent
	for i := range after {
		switch after[i].Actor {
		case ActorUser:
			if after[i].Function == FuncChat {
				user = &after[i]
			}
		case ActorAgent:
			if after[i].Function == FuncChat {
				agent = &after[i]
			}
		}
	}
	if user == nil || agent == nil {
		t.Fatalf("after display active = %+v", after)
	}
	if !strings.Contains(user.LineWith(k.agent), "][BAB][对话][阿辰]：你好") {
		t.Fatalf("user line = %s", user.LineWith(k.agent))
	}
	if !strings.Contains(agent.LineWith(k.agent), "][BAB][对话][我]：") {
		t.Fatalf("agent line = %s", agent.LineWith(k.agent))
	}
	live := k.liveContext(k.agent, time.Now())
	if !strings.Contains(live, "[BAB][对话][我]：") || strings.Contains(live, "[本地][") {
		t.Fatalf("live context = %q", live)
	}
}

func TestInfoPerFunctionQuotaGrayLogAndRestore(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	if err := k.info.SetLocalRule(FuncChat, true, 2); err != nil {
		t.Fatal(err)
	}
	id1 := mustRecordInfo(t, k, HubEvent{At: "2026-12-21 22:01", Function: FuncChat, Actor: ActorUser, Text: "一", Memory: MemoryWrite})
	id2 := mustRecordInfo(t, k, HubEvent{At: "2026-12-21 22:02", Function: FuncChat, Actor: ActorUser, Text: "二", Memory: MemoryWrite})
	id3 := mustRecordInfo(t, k, HubEvent{At: "2026-12-21 22:03", Function: FuncChat, Actor: ActorAgent, Text: "三", Memory: MemoryWrite})
	bodyID := mustRecordInfo(t, k, HubEvent{At: "2026-12-21 22:04", Function: FuncBody, Actor: ActorAgent, Text: "轻点头", Memory: MemorySkip, Visibility: VisibilityAgent})

	active := k.info.ActiveEntries()
	ids := map[string]bool{}
	for _, e := range active {
		ids[e.ID] = true
	}
	if ids[id1] || !ids[id2] || !ids[id3] || !ids[bodyID] {
		t.Fatalf("active ids wrong: %+v", ids)
	}
	gray := k.info.GrayEntries(k.agent)
	if len(gray) != 1 {
		t.Fatalf("expected one gray entry, got %d: %+v", len(gray), gray)
	}
	g := gray[0]
	if g.Event.ID != id1 || g.GrayReason != GrayReasonOverflow || g.Bucket != BucketWrite || g.Module != LocalModuleName || g.Function != FuncChat {
		t.Fatalf("gray entry wrong: %+v", g)
	}
	if !strings.Contains(g.Line, "][BAB][对话][阿辰]：一") {
		t.Fatalf("gray line wrong: %s", g.Line)
	}
	// The raw journal still has every event; gray does not delete it.
	raw := k.hub.Recent(50)
	if len(raw) < 4 {
		t.Fatalf("raw journal lost events: %d", len(raw))
	}
	// Gray log was written at the moment of gray.
	fileGray := readGrayFile(t, k.agentDir)
	if len(fileGray) != 1 || fileGray[0].Event.ID != id1 {
		t.Fatalf("gray file = %+v", fileGray)
	}
	if fileGray[0].Line == "" || fileGray[0].Bucket != BucketWrite || fileGray[0].Module != LocalModuleName ||
		fileGray[0].Function != FuncChat || fileGray[0].Object != "用户" || fileGray[0].GrayReason == "" || fileGray[0].GrayAt == "" {
		t.Fatalf("gray leaf entry fields incomplete: %+v", fileGray[0])
	}
	day := fileGray[0].GrayAt[:10]
	wantLeaf := filepath.Join(k.agentDir, "entity", "info", "logs", "写入记忆", "BAB", "对话", day+".jsonl")
	if _, err := os.Stat(wantLeaf); err != nil {
		t.Fatalf("real folder-tree leaf missing %s: %v", wantLeaf, err)
	}
	if _, err := os.Stat(k.info.legacyGrayPath()); !os.IsNotExist(err) {
		t.Fatalf("legacy single gray.jsonl must not be written: %v", err)
	}
	if got := grayLeafPaths(t, k.agentDir); len(got) != 1 || got[0] != "写入记忆/BAB/对话/"+day+".jsonl" {
		t.Fatalf("gray leaf paths = %+v", got)
	}
	// Tree: 写入记忆 → BAB → 对话, and nothing in the no-write bucket.
	tree := k.info.GrayTree(k.agent)
	if len(tree.Buckets) != 2 || tree.Buckets[0].Bucket != BucketWrite || tree.Buckets[0].Count != 1 || tree.Buckets[1].Count != 0 {
		t.Fatalf("gray tree = %+v", tree)
	}
	if len(tree.Buckets[0].Modules) != 1 || tree.Buckets[0].Modules[0].Module != LocalModuleName || tree.Buckets[0].Modules[0].Functions[0].Function != FuncChat {
		t.Fatalf("gray tree path = %+v", tree.Buckets[0])
	}
	// The memory-source view contains only the write-bucket gray entry.
	wm := k.info.WriteMemoryEntries(k.agent)
	if len(wm) != 1 || wm[0].Event.ID != id1 {
		t.Fatalf("write-memory view = %+v", wm)
	}
	// Context contains only the two active chat entries plus the active body.
	live, _ := k.info.ContextText(k.agent)
	if strings.Contains(live, "：一") || !strings.Contains(live, "：二") || !strings.Contains(live, "：三") || !strings.Contains(live, "：轻点头") {
		t.Fatalf("context text = %q", live)
	}
	// Raising the max does not revive the gray entry.
	if err := k.info.SetLocalRule(FuncChat, true, 3); err != nil {
		t.Fatal(err)
	}
	active = k.info.ActiveEntries()
	ids = map[string]bool{}
	for _, e := range active {
		ids[e.ID] = true
	}
	if ids[id1] || !ids[id2] || !ids[id3] {
		t.Fatalf("raising max revived or dropped wrong entries: %+v", ids)
	}
	// Rebuilding from the raw journal + gray log does not duplicate logs or
	// lose active entries.
	reloaded := NewInfoStore(k.agentDir, k.hub)
	if got := len(reloaded.GrayEntries(k.agent)); got != 1 {
		t.Fatalf("reload duplicated gray entries: %d", got)
	}
	if got := len(reloaded.ActiveEntries()); got != len(k.info.ActiveEntries()) {
		t.Fatalf("reload active count = %d, want %d", got, len(k.info.ActiveEntries()))
	}
	if got := readGrayFile(t, k.agentDir); len(got) != 1 {
		t.Fatalf("reload rewrote gray file: %d", len(got))
	}
	// Config survived the round trip.
	for _, s := range reloaded.Settings() {
		if s.Function == FuncChat && (!s.Include || s.Max != 3) {
			t.Fatalf("chat setting not persisted: %+v", s)
		}
	}
}

func TestInfoSettingsTurnOffAndApply(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	if err := k.info.SetLocalRule(FuncChat, true, 3); err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for i, text := range []string{"甲", "乙", "丙"} {
		ids = append(ids, mustRecordInfo(t, k, HubEvent{At: "2026-12-21 22:1" + string(rune('0'+i)), Function: FuncChat, Actor: ActorUser, Text: text, Memory: MemoryWrite}))
	}
	if err := k.info.SetLocalRule(FuncChat, false, 3); err != nil {
		t.Fatal(err)
	}
	for _, e := range k.info.ActiveEntries() {
		if e.Function == FuncChat {
			t.Fatalf("chat still active after include=false: %+v", e)
		}
	}
	gray := k.info.GrayEntries(k.agent)
	if len(gray) != 3 {
		t.Fatalf("expected 3 config-gray entries, got %d", len(gray))
	}
	for _, g := range gray {
		if g.GrayReason != GrayReasonConfig {
			t.Fatalf("gray reason = %q", g.GrayReason)
		}
	}
	// Re-enabling the function does not revive old entries; new events enter.
	if err := k.info.SetLocalRule(FuncChat, true, 3); err != nil {
		t.Fatal(err)
	}
	if got := len(k.info.ActiveEntries()); got != 0 {
		t.Fatalf("re-enable revived %d old entries", got)
	}
	newID := mustRecordInfo(t, k, HubEvent{At: "2026-12-21 22:20", Function: FuncChat, Actor: ActorUser, Text: "新", Memory: MemoryWrite})
	active := k.info.ActiveEntries()
	if len(active) != 1 || active[0].ID != newID {
		t.Fatalf("new event after re-enable = %+v", active)
	}
	// Validation errors do not mutate anything.
	if err := k.info.SetLocalRule("不存在", true, 1); err == nil {
		t.Fatal("unknown function should fail")
	}
	if err := k.info.SetLocalRule(FuncChat, true, -1); err == nil {
		t.Fatal("negative max should fail")
	}
	_ = ids
}

func TestQueryEventPairDismissPreviousAndCommandLog(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	t0 := time.Date(2026, 12, 21, 22, 30, 0, 0, time.Local)
	r1 := dispatchQuery(t, k, WindowMessage{Text: "我的功能有哪些？"}, t0)
	r2 := dispatchQuery(t, k, WindowMessage{Text: "我的模组有哪些？"}, t0.Add(time.Minute))
	if r1.Action != "query" || len(r1.Recorded) != 2 || r1.ResultID == "" {
		t.Fatalf("first window dispatch = %+v", r1)
	}
	if r2.Action != "query" || len(r2.Recorded) != 2 || r2.ResultID == "" {
		t.Fatalf("second window dispatch = %+v", r2)
	}
	var reqs, res []HubEvent
	for _, e := range k.hub.Recent(50) {
		if e.Function != FuncTool {
			continue
		}
		if e.Actor == ActorAgent && e.Source == "query-window" && e.QueryKind != "dismiss" {
			reqs = append(reqs, e)
		}
		if e.Actor == ActorResult {
			res = append(res, e)
		}
	}
	if len(reqs) != 2 || len(res) != 2 {
		t.Fatalf("expected 2 requests + 2 results, got %d/%d", len(reqs), len(res))
	}
	if reqs[0].Text != "我的功能有哪些？" || reqs[1].Text != "我的模组有哪些？" {
		t.Fatalf("request texts = %q / %q", reqs[0].Text, reqs[1].Text)
	}
	if !strings.HasPrefix(res[0].Text, "可用功能：") || !strings.Contains(res[0].Text, FuncChat) {
		t.Fatalf("function list result = %q", res[0].Text)
	}
	if !strings.Contains(res[1].Text, "可用模组") && !strings.Contains(res[1].Text, "还没有可用的模组") {
		t.Fatalf("module list result = %q", res[1].Text)
	}
	for i, r := range res {
		if !strings.HasSuffix(strings.TrimSpace(r.Text), QueryDismissHint) {
			t.Fatalf("result %d missing dismiss hint: %q", i, r.Text)
		}
		if len(r.References) != 1 || r.References[0] != reqs[i].ID {
			t.Fatalf("result %d references = %+v, want %s", i, r.References, reqs[i].ID)
		}
		if r.Format != InfoFormatV2 {
			t.Fatalf("result %d not v2", i)
		}
	}
	if !strings.Contains(res[0].LineWith(k.agent), "][BAB][查询][结果]：") {
		t.Fatalf("result line = %s", res[0].LineWith(k.agent))
	}

	// Dismiss in the query window: with two active results, it ends the
	// previous round (R1) and keeps the newest R2.
	dr := dispatchQuery(t, k, WindowMessage{Text: "停用"}, t0.Add(2*time.Minute))
	if dr.Action != "dismiss" || dr.DismissedID != res[0].ID {
		t.Fatalf("dismiss result = %+v, want dismissed %s", dr, res[0].ID)
	}
	gray := k.info.GrayEntries(k.agent)
	byID := map[string]InfoGrayEntry{}
	for _, g := range gray {
		byID[g.Event.ID] = g
	}
	g1, ok := byID[res[0].ID]
	if !ok || g1.GrayReason != GrayReasonDismiss || g1.Object != "结果" || g1.Bucket != BucketNone || g1.Module != LocalModuleName || g1.Function != FuncTool {
		t.Fatalf("R1 gray entry wrong: %+v", g1)
	}
	if _, ok := byID[res[1].ID]; ok {
		t.Fatal("newest result R2 must stay active")
	}
	active := k.info.ActiveEntries()
	activeIDs := map[string]bool{}
	var cmd *HubEvent
	for i := range active {
		activeIDs[active[i].ID] = true
	}
	for _, e := range k.hub.Recent(60) {
		if e.Source == "query-window" && e.QueryKind == "dismiss" {
			cp := e
			cmd = &cp
		}
	}
	if cmd == nil {
		t.Fatal("dismiss command was not recorded")
	}
	if activeIDs[cmd.ID] {
		t.Fatal("dismiss command should not stay in active context in this slice")
	}
	cmdGray, ok := byID[cmd.ID]
	if !ok || cmdGray.GrayReason != GrayReasonCommand || !strings.Contains(cmdGray.Line, "][BAB][查询][我]：停用") {
		t.Fatalf("dismiss command gray entry wrong: %+v", cmdGray)
	}
	if !activeIDs[reqs[0].ID] || !activeIDs[reqs[1].ID] || !activeIDs[res[1].ID] {
		t.Fatalf("dismiss touched request/newest result: %+v", activeIDs)
	}
	// Tree puts 查询 under 不写记忆 → BAB. The dismissed result is still readable.
	tree := k.info.GrayTree(k.agent)
	none := tree.Buckets[1]
	if none.Bucket != BucketNone || none.Count != 2 {
		t.Fatalf("no-write tree = %+v", none)
	}
	if len(none.Modules) != 1 || none.Modules[0].Module != LocalModuleName || none.Modules[0].Functions[0].Function != FuncTool {
		t.Fatalf("no-write path = %+v", none.Modules)
	}
	cmdLeaf := k.info.grayEntryPath(cmdGray)
	if _, err := os.Stat(cmdLeaf); err != nil {
		t.Fatalf("gray log leaf missing %s: %v", cmdLeaf, err)
	}
	if !strings.Contains(filepath.ToSlash(cmdLeaf), "/entity/info/logs/不写记忆/BAB/查询/") {
		t.Fatalf("dismiss command leaf is not in the real folder tree: %s", cmdLeaf)
	}
	if _, err := os.Stat(k.info.legacyGrayPath()); !os.IsNotExist(err) {
		t.Fatalf("legacy gray.jsonl should not be written: %v", err)
	}
	// After the first dismiss only R2 remains active; a second dismiss grays
	// that single remaining result (只有一条灰该条).
	dr2 := dispatchQuery(t, k, WindowMessage{Text: "停用"}, t0.Add(3*time.Minute))
	if dr2.Action != "dismiss" || dr2.DismissedID != res[1].ID {
		t.Fatalf("second dismiss = %+v, want dismissed %s", dr2, res[1].ID)
	}
	for _, e := range k.info.ActiveEntries() {
		if e.Actor == ActorResult {
			t.Fatalf("result should be gray after second dismiss: %+v", e)
		}
	}
	gray = k.info.GrayEntries(k.agent)
	byID = map[string]InfoGrayEntry{}
	for _, g := range gray {
		byID[g.Event.ID] = g
	}
	if g2, ok := byID[res[1].ID]; !ok || g2.GrayReason != GrayReasonDismiss {
		t.Fatalf("R2 gray entry wrong: %+v", g2)
	}
	// The dismiss command itself never appears as a visible context line.
	if live, _ := k.info.ContextText(k.agent); strings.Contains(live, "][查询][我]：停用") {
		t.Fatalf("dismiss command leaked into context: %q", live)
	}
}

func TestQuerySharedQuotaAndConfig(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	if err := k.info.SetLocalRule(FuncTool, true, 2); err != nil {
		t.Fatal(err)
	}
	t0 := time.Date(2026, 12, 21, 22, 40, 0, 0, time.Local)
	dispatchQuery(t, k, WindowMessage{Text: "我的功能有哪些？"}, t0)
	dispatchQuery(t, k, WindowMessage{Text: "我的模组有哪些？"}, t0.Add(time.Minute))
	var queryEvents []HubEvent
	for _, e := range k.hub.Recent(50) {
		if e.Function == FuncTool {
			queryEvents = append(queryEvents, e)
		}
	}
	// Q1, R1, Q2, R2 share max=2: Q1 overflowed by Q2, R1 overflowed by R2.
	if len(queryEvents) != 4 {
		t.Fatalf("query events = %d", len(queryEvents))
	}
	active := k.info.ActiveEntries()
	if len(active) != 2 || active[0].Text != "我的模组有哪些？" || active[1].Actor != ActorResult {
		t.Fatalf("query active set = %+v", active)
	}
	gray := k.info.GrayEntries(k.agent)
	if len(gray) != 2 {
		t.Fatalf("query gray = %d", len(gray))
	}
	for _, g := range gray {
		if g.GrayReason != GrayReasonOverflow || g.Bucket != BucketNone {
			t.Fatalf("query gray entry = %+v", g)
		}
	}
	// Other functions are not affected by query overflow.
	chatID := mustRecordInfo(t, k, HubEvent{At: "2026-12-21 22:42", Function: FuncChat, Actor: ActorUser, Text: "别的位置", Memory: MemoryWrite})
	for _, e := range k.info.ActiveEntries() {
		if e.ID == chatID {
			return
		}
	}
	t.Fatal("chat event was wrongly affected by query quota")
}

func TestQueryObjectRequeryEndsPreviousAndSameNamePending(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	st := &Store{Root: k.dataRoot}
	if _, err := st.UpsertRelationCard(k.slug, RelationCard{
		ID: "third:pbab:demo:friend", Display: "库容", Kind: "third", Relation: "熟人",
		Facts: []RelationFact{{Key: "爱喝", Value: "咖啡"}},
	}); err != nil {
		t.Fatal(err)
	}
	t0 := time.Date(2026, 12, 21, 22, 50, 0, 0, time.Local)
	// Structured call: window=查询, kind/target given by caller, no text label.
	dispatchQuery(t, k, WindowMessage{Query: &QueryCall{Kind: "object", Target: "库容"}}, t0)
	dispatchQuery(t, k, WindowMessage{Query: &QueryCall{Kind: "object", Target: "库容"}}, t0.Add(time.Minute))
	var res []HubEvent
	for _, e := range k.hub.Recent(50) {
		if e.Actor == ActorResult {
			res = append(res, e)
		}
	}
	if len(res) != 2 {
		t.Fatalf("object results = %d", len(res))
	}
	if res[0].QueryTarget != "third:pbab:demo:friend" || res[1].QueryTarget != "third:pbab:demo:friend" || res[0].QueryPending || res[1].QueryPending {
		t.Fatalf("object targets = %q/%q pending=%v/%v", res[0].QueryTarget, res[1].QueryTarget, res[0].QueryPending, res[1].QueryPending)
	}
	gray := k.info.GrayEntries(k.agent)
	if len(gray) != 1 || gray[0].Event.ID != res[0].ID || gray[0].GrayReason != GrayReasonRefreshed {
		t.Fatalf("same-object requery should gray only the older result: %+v", gray)
	}
	// After same-object re-query only the new result remains active; 停用 then
	// grays that single remaining result (只有一条灰该条).
	dr := dispatchQuery(t, k, WindowMessage{Text: "停用"}, t0.Add(2*time.Minute))
	if dr.DismissedID != res[1].ID {
		t.Fatalf("dismiss after requery = %+v, want %s", dr, res[1].ID)
	}
	for _, e := range k.info.ActiveEntries() {
		if e.Actor == ActorResult {
			t.Fatalf("new result should be gray after 停用: %+v", e)
		}
	}
	gray = k.info.GrayEntries(k.agent)
	if len(gray) != 3 {
		t.Fatalf("expected refreshed + command + dismissed gray entries, got %+v", gray)
	}
	foundDismiss := false
	for _, g := range gray {
		if g.Event.ID == res[1].ID && g.GrayReason == GrayReasonDismiss {
			foundDismiss = true
		}
	}
	if !foundDismiss {
		t.Fatalf("new result was not dismissed: %+v", gray)
	}

	// Same-name cards are recorded as pending and never auto-end one another.
	k2 := newTestKernel(t, "阿辰")
	st2 := &Store{Root: k2.dataRoot}
	for _, c := range []RelationCard{
		{ID: "third:a", Display: "小枫", Kind: "third", Relation: "朋友"},
		{ID: "third:b", Display: "小枫", Kind: "third", Relation: "认识"},
	} {
		if _, err := st2.UpsertRelationCard(k2.slug, c); err != nil {
			t.Fatal(err)
		}
	}
	dispatchQuery(t, k2, WindowMessage{Query: &QueryCall{Kind: "object", Target: "小枫"}}, t0)
	dispatchQuery(t, k2, WindowMessage{Query: &QueryCall{Kind: "object", Target: "小枫"}}, t0.Add(time.Minute))
	var res2 []HubEvent
	for _, e := range k2.hub.Recent(50) {
		if e.Actor == ActorResult {
			res2 = append(res2, e)
		}
	}
	if len(res2) != 2 {
		t.Fatalf("same-name results = %d", len(res2))
	}
	for _, r := range res2 {
		if !r.QueryPending || r.QueryTarget != "小枫" {
			t.Fatalf("same-name result should be pending: %+v", r)
		}
	}
	if len(k2.info.GrayEntries(k2.agent)) != 0 {
		t.Fatalf("same-name pending should not auto-gray: %+v", k2.info.GrayEntries(k2.agent))
	}
	// With two active pending results, 停用 still stops the previous old one and
	// keeps the newest; ambiguity is recorded, not silently merged.
	dr2 := dispatchQuery(t, k2, WindowMessage{Text: "停用"}, t0.Add(2*time.Minute))
	if dr2.DismissedID != res2[0].ID {
		t.Fatalf("pending dismiss = %+v, want previous %s", dr2, res2[0].ID)
	}
	for _, e := range k2.info.ActiveEntries() {
		if e.ID == res2[1].ID {
			goto pendingNewestActive
		}
	}
	t.Fatal("pending newest result was wrongly grayed")
pendingNewestActive:
}

func TestInfoContextHasNoHiddenCharacterOrRoundCap(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	if err := k.info.SetLocalRule(FuncChat, true, 30); err != nil {
		t.Fatal(err)
	}
	// 30 long entries exceed the old 16-round / 4500-rune / 2000-rune limits.
	first := "起点" + strings.Repeat("长", 160)
	last := "终点" + strings.Repeat("句", 160)
	for i := 0; i < 30; i++ {
		text := first
		if i == 29 {
			text = last
		} else {
			text = first + string(rune('A'+i))
		}
		mustRecordInfo(t, k, HubEvent{At: "2026-12-21 22:00", Function: FuncChat, Actor: ActorUser, Text: text, Memory: MemoryWrite})
	}
	live, n := k.info.ContextText(k.agent)
	if n != 30 {
		t.Fatalf("expected 30 active lines, got %d", n)
	}
	if !strings.Contains(live, first) || !strings.Contains(live, last) {
		t.Fatalf("context lost first/last entry under old caps")
	}
	p := BuildPromptWithMemoryLayers(k.agent, "我是小兰。", "", "", "", "", "", nil, live, "", "", time.Time{}, nil, time.Now())
	if !strings.Contains(p.System, first) || !strings.Contains(p.System, last) {
		t.Fatalf("prompt layer still truncates the information hub")
	}
}

// End-to-end by window: chat text that contains [查询]… remains ordinary
// dialogue; a structured query-window dispatch records the event pair with no
// model call; the next chat prompt sees it; 停用 in the query window grays the
// result and the next prompt no longer contains it.
func TestChatAndQueryWindowsAreIndependentEndToEnd(t *testing.T) {
	var bodies []string
	replies := []string{"[查询]我的功能有哪些？", "好。", "嗯。"}
	call := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(raw))
		content := ""
		if call < len(replies) {
			content = replies[call]
		}
		call++
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]string{"role": "assistant", "content": content}}},
		})
	}))
	defer server.Close()

	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "小兰", Style: "温柔共情", UserNickname: "阿辰"}, "你是小兰。", "test-key", server.URL+"/v1", "test-model")
	if err != nil {
		t.Fatal(err)
	}
	k, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	r1, err := k.Chat(context.Background(), "随便聊聊")
	if err != nil {
		t.Fatal(err)
	}
	if r1.Text != "[查询]我的功能有哪些？" || r1.Mode != "llm" {
		t.Fatalf("chat text with a query-like literal must stay chat: %+v", r1)
	}
	if call != 1 {
		t.Fatalf("chat must call the model once, got %d", call)
	}
	for _, e := range k.hub.Recent(20) {
		if e.Function == FuncTool {
			t.Fatalf("chat created a query event from text: %+v", e)
		}
	}
	// The agent now asks in its own query window. No model call, no user turn,
	// no second hop: the capability writes [查询][我] and [查询][结果].
	qr := dispatchQuery(t, k, WindowMessage{Text: "我的功能有哪些？"}, time.Now())
	if call != 1 {
		t.Fatalf("query window dispatch must not call the model, got %d calls", call)
	}
	if qr.ResultID == "" || len(qr.Recorded) != 2 {
		t.Fatalf("query dispatch = %+v", qr)
	}
	var reqText, resText string
	for _, e := range k.info.ActiveEntries() {
		if e.Function != FuncTool {
			continue
		}
		if e.Actor == ActorAgent {
			reqText = e.Text
		}
		if e.Actor == ActorResult {
			resText = e.Text
		}
	}
	if reqText != "我的功能有哪些？" || !strings.HasPrefix(resText, "可用功能：") || !strings.HasSuffix(strings.TrimSpace(resText), QueryDismissHint) {
		t.Fatalf("query events not active: req=%q res=%q", reqText, resText)
	}
	if strings.Contains(QueryDismissHint, "[查询]") {
		t.Fatalf("dismiss hint must use window semantics without a label: %q", QueryDismissHint)
	}

	// Next chat turn: active query request/result are in the information-hub
	// layer; the query never becomes a hidden assistant/user message pair.
	r2, err := k.Chat(context.Background(), "接着聊")
	if err != nil {
		t.Fatal(err)
	}
	if r2.Text != "好。" || call != 2 {
		t.Fatalf("second chat = %+v calls=%d", r2, call)
	}
	if len(bodies) < 2 {
		t.Fatalf("model bodies = %d", len(bodies))
	}
	second := bodies[1]
	if !strings.Contains(second, "[BAB][查询][我]：我的功能有哪些？") || !strings.Contains(second, "可用功能：") || !strings.Contains(second, QueryDismissHint) {
		t.Fatalf("active query request/result missing from next chat prompt: %s", second)
	}

	// Dismiss in the query window: only the (single remaining) result is
	// grayed; the command itself is invisible; requests stay active.
	dr := dispatchQuery(t, k, WindowMessage{Text: "停用"}, time.Now())
	if dr.Action != "dismiss" || dr.DismissedID == "" {
		t.Fatalf("dismiss dispatch = %+v", dr)
	}
	for _, e := range k.info.ActiveEntries() {
		if e.Actor == ActorResult {
			t.Fatalf("result should be gray after dismiss: %+v", e)
		}
	}
	gray := k.info.GrayEntries(k.agent)
	foundDismiss := false
	for _, g := range gray {
		if g.GrayReason == GrayReasonDismiss && g.Event.Actor == ActorResult {
			foundDismiss = true
		}
	}
	if !foundDismiss {
		t.Fatalf("dismiss did not gray the result: %+v", gray)
	}

	// Next chat prompt: the active request remains, the grayed result and its
	// hint are gone, and no visible 停用 command line exists.
	r3, err := k.Chat(context.Background(), "继续聊")
	if err != nil {
		t.Fatal(err)
	}
	if r3.Text != "嗯。" || call != 3 {
		t.Fatalf("third chat = %+v calls=%d", r3, call)
	}
	if len(bodies) < 3 {
		t.Fatalf("model bodies = %d", len(bodies))
	}
	last := bodies[2]
	if !strings.Contains(last, "[BAB][查询][我]：我的功能有哪些？") {
		t.Fatalf("active query request missing from next prompt: %s", last)
	}
	if strings.Contains(last, "可用功能：") || strings.Contains(last, QueryDismissHint) {
		t.Fatalf("grayed query result leaked into next prompt: %s", last)
	}
	if strings.Contains(last, "][查询][我]：停用") {
		t.Fatalf("dismiss command is visible in context: %s", last)
	}
}

// “同一对象再次查询自动结束旧结果” applies to every query kind, not only
// relationship-object queries: function list / module list re-asks end their
// own previous result.
func TestSameQueryRequeryEndsPreviousForAllKinds(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	t0 := time.Date(2026, 12, 21, 23, 0, 0, 0, time.Local)
	dispatchQuery(t, k, WindowMessage{Text: "我的功能有哪些？"}, t0)
	dispatchQuery(t, k, WindowMessage{Text: "我的功能有哪些？"}, t0.Add(time.Minute))
	dispatchQuery(t, k, WindowMessage{Text: "我的模组有哪些？"}, t0.Add(2*time.Minute))
	dispatchQuery(t, k, WindowMessage{Text: "我的模组有哪些？"}, t0.Add(3*time.Minute))

	var results []HubEvent
	for _, e := range k.hub.Recent(60) {
		if e.Actor == ActorResult {
			results = append(results, e)
		}
	}
	if len(results) != 4 {
		t.Fatalf("query results = %d, want 4", len(results))
	}
	gray := k.info.GrayEntries(k.agent)
	if len(gray) != 2 {
		t.Fatalf("expected 2 refreshed gray entries, got %+v", gray)
	}
	grayIDs := map[string]InfoGrayEntry{}
	for _, g := range gray {
		grayIDs[g.Event.ID] = g
	}
	for _, id := range []string{results[0].ID, results[2].ID} {
		g, ok := grayIDs[id]
		if !ok || g.GrayReason != GrayReasonRefreshed {
			t.Fatalf("old result %s should be auto-ended on requery: %+v", id, g)
		}
	}
	for _, e := range k.info.ActiveEntries() {
		if e.Actor == ActorAgent && e.Function == FuncTool && e.Source != "query-window" {
			t.Fatalf("unexpected agent query row: %+v", e)
		}
	}
	activeRes := map[string]bool{}
	for _, e := range k.info.ActiveEntries() {
		if e.Actor == ActorResult {
			activeRes[e.ID] = true
		}
	}
	if len(activeRes) != 2 || !activeRes[results[1].ID] || !activeRes[results[3].ID] {
		t.Fatalf("latest result per query kind should stay active: %+v", activeRes)
	}
}

// The window field selects the function; text never routes. Unknown/unsupported
// windows fail without recording. A label-like body in the query window is not
// a dismiss command; only the plain window command 停用 is.
func TestDispatchWindowValidationAndLabelTextIsNotRouting(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	t0 := time.Date(2026, 12, 21, 23, 10, 0, 0, time.Local)
	if _, err := k.DispatchWindow(FunctionWindow{Module: LocalModuleName, Function: "不存在"}, WindowMessage{Text: "我的功能有哪些？"}, t0); err == nil {
		t.Fatal("unknown function window should fail")
	}
	if _, err := k.DispatchWindow(LocalFunctionWindow(FuncChat), WindowMessage{Text: "停用"}, t0); err == nil {
		t.Fatal("unwired chat window should fail without recording")
	}
	if _, err := k.DispatchWindow(FunctionWindow{Module: "QQ", Function: FuncTool}, WindowMessage{Text: "我的功能有哪些？"}, t0); err == nil {
		t.Fatal("unwired module window should fail")
	}
	if _, err := k.DispatchWindow(QueryWindow(), WindowMessage{}, t0); err == nil {
		t.Fatal("empty query window message should fail")
	}
	if got := len(k.hub.Recent(20)); got != 0 {
		t.Fatalf("failed dispatch must not record events, got %d", got)
	}

	r := dispatchQuery(t, k, WindowMessage{Text: "我的功能有哪些？"}, t0)
	// "[查询]停用" is NOT the dismiss command; it is just query text and must not
	// gray the active result.
	qr := dispatchQuery(t, k, WindowMessage{Text: "[查询]停用"}, t0.Add(time.Minute))
	if qr.Action != "query" || qr.DismissedID != "" {
		t.Fatalf("label text was mistaken for window command: %+v", qr)
	}
	for _, e := range k.info.ActiveEntries() {
		if e.ID == r.ResultID {
			goto resultStillActive
		}
	}
	t.Fatal("label text in query window wrongly grayed the result")
resultStillActive:
	for _, g := range k.info.GrayEntries(k.agent) {
		if g.GrayReason == GrayReasonDismiss {
			t.Fatalf("label text produced an agent_dismiss gray entry: %+v", g)
		}
	}
	// Plain 停用 in the same window is the command (single active result → gray it).
	dr := dispatchQuery(t, k, WindowMessage{Text: " 停用。 "}, t0.Add(2*time.Minute))
	if dr.Action != "dismiss" || dr.DismissedID == "" {
		t.Fatalf("plain window 停用 not accepted: %+v", dr)
	}
}

// Old marker text is read-only compatibility for old data/tests; it is not the
// new protocol and is not wired into Chat or DispatchWindow.
func TestLegacyQueryMarkersRemainReadOnly(t *testing.T) {
	qi, cleaned, ok := legacyQueryIntentFromReply("〔关系网：库容〕我查查。")
	if !ok || qi.Kind != "object" || qi.Target != "库容" || cleaned != "我查查。" {
		t.Fatalf("legacy object marker = %+v cleaned=%q ok=%v", qi, cleaned, ok)
	}
	qi, _, ok = legacyQueryIntentFromReply("〔查询：功能 BAB〕")
	if !ok || qi.Kind != "function" || qi.Scope != "BAB" {
		t.Fatalf("legacy function marker = %+v ok=%v", qi, ok)
	}
	if _, _, ok := legacyQueryIntentFromReply("没有标记"); ok {
		t.Fatal("plain text must not be parsed as a legacy query")
	}
}

func TestSafeDirSegment(t *testing.T) {
	cases := map[string]string{
		"BAB":                   "BAB",
		"qq-bot":                "qq-bot",
		"qq:bot":                "qq_bot",
		`a/b\c`:                 "a_b_c",
		"听见?":                   "听见_",
		"  ":                    "未命名",
		"CON":                   "_CON",
		"con":                   "_con",
		"名字. ":                  "名字",
		strings.Repeat("长", 80): strings.Repeat("长", 64),
	}
	for in, want := range cases {
		if got := safeDirSegment(in); got != want {
			t.Fatalf("safeDirSegment(%q) = %q, want %q", in, got, want)
		}
	}
	if got := safeDirSegment("a<b>c:d\"e/f\\g|h?i*j"); got != "a_b_c_d_e_f_g_h_i_j" {
		t.Fatalf("unsafe chars = %q", got)
	}
}

// 灰日志按真实文件夹写入：写入记忆/不写记忆 → 模组 → 功能 → 日期.jsonl；
// 跨目录 graySeq 全局排序可恢复，重复灰幂等，write-only 视图只读写桶。
func TestGrayLogDirectoryTreeAcrossBucketsModulesFunctions(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	if err := k.info.SetLocalRule(FuncChat, false, 0); err != nil {
		t.Fatal(err)
	}
	if err := k.info.SetLocalRule(FuncTool, false, 0); err != nil {
		t.Fatal(err)
	}
	// Module windows enter the unified context by default; this test exercises
	// the gray tree, so explicitly opt these out.
	if err := k.info.SetRule("qq-bot", "听见", ContextRule{Include: false, Max: 0}); err != nil {
		t.Fatal(err)
	}
	idChat := mustRecordInfo(t, k, HubEvent{At: "2026-12-22 09:00", Function: FuncChat, Actor: ActorUser, Text: "BAB写入", Memory: MemoryWrite, Visibility: VisibilityAgent})
	idModWrite := mustRecordInfo(t, k, HubEvent{At: "2026-12-22 09:01", Project: "qq-bot", Function: "听见", Actor: ActorUser, Text: "模组写入", Memory: MemoryWrite, Visibility: VisibilityAgent})
	idQuery := mustRecordInfo(t, k, HubEvent{At: "2026-12-22 09:02", Function: FuncTool, Actor: ActorAgent, Text: "我的功能有哪些？", Memory: MemorySkip, Visibility: VisibilityAgent, QueryKind: "function", QueryTarget: "functions:全部"})
	idModNone := mustRecordInfo(t, k, HubEvent{At: "2026-12-22 09:03", Project: "qq-bot", Function: "听见", Actor: ActorUser, Text: "模组不写", Memory: MemorySkip, Visibility: VisibilityAgent})
	idPresence := mustRecordInfo(t, k, HubEvent{At: "2026-12-22 09:04", Function: FuncPresence, Actor: ActorUser, Text: "将自己的状态改为了离线", Memory: MemorySkip, Visibility: VisibilityAgent})

	gray := k.info.GrayEntries(k.agent)
	if len(gray) != 5 {
		t.Fatalf("gray entries = %d, want 5", len(gray))
	}
	byID := map[string]InfoGrayEntry{}
	for _, g := range gray {
		byID[g.Event.ID] = g
	}
	wantOrder := []string{idChat, idModWrite, idQuery, idModNone, idPresence}
	for i, id := range wantOrder {
		if gray[i].Event.ID != id || gray[i].GraySeq != int64(i+1) {
			t.Fatalf("gray order[%d] = %s seq=%d, want %s seq=%d", i, gray[i].Event.ID, gray[i].GraySeq, id, i+1)
		}
	}
	// Each bucket/module/function has its own real leaf file under the tree.
	relFor := func(id, bucket, module, function string) string {
		day := byID[id].GrayAt[:10]
		return filepath.ToSlash(filepath.Join(bucket, module, function, day+".jsonl"))
	}
	wantLeaves := map[string]bool{
		relFor(idChat, "写入记忆", "BAB", "对话"):        true,
		relFor(idModWrite, "写入记忆", "qq-bot", "听见"): true,
		relFor(idQuery, "不写记忆", "BAB", "查询"):       true,
		relFor(idModNone, "不写记忆", "qq-bot", "听见"):  true,
		relFor(idPresence, "不写记忆", "BAB", "状态"):    true,
	}
	gotLeaves := grayLeafPaths(t, k.agentDir)
	if len(gotLeaves) != len(wantLeaves) {
		t.Fatalf("gray leaf count = %d, want %d: %+v", len(gotLeaves), len(wantLeaves), gotLeaves)
	}
	for _, p := range gotLeaves {
		if !wantLeaves[p] {
			t.Fatalf("unexpected gray leaf %s", p)
		}
	}
	for rel := range wantLeaves {
		abs := filepath.Join(k.agentDir, "entity", "info", "logs", filepath.FromSlash(rel))
		if _, err := os.Stat(abs); err != nil {
			t.Fatalf("expected gray leaf missing %s: %v", abs, err)
		}
	}
	if _, err := os.Stat(k.info.legacyGrayPath()); !os.IsNotExist(err) {
		t.Fatalf("gray.jsonl must not be the write target: %v", err)
	}
	// File lines carry full InfoGrayEntry fields (event/line/bucket/module/function/
	// object/graySeq/grayReason/grayAt) and are readable directly.
	fileGray := readGrayFile(t, k.agentDir)
	if len(fileGray) != 5 {
		t.Fatalf("file gray entries = %d", len(fileGray))
	}
	for i, e := range fileGray {
		if e.Event.ID != wantOrder[i] || e.Event.Text == "" || e.Line == "" || e.GraySeq != int64(i+1) ||
			e.GrayReason == "" || e.GrayAt == "" || e.Bucket == "" || e.Module == "" || e.Function == "" || e.Object == "" {
			t.Fatalf("file gray entry[%d] incomplete: %+v", i, e)
		}
	}
	// Restart/reload: all leaves are read, merged and sorted by graySeq across
	// directories; write-only memory view contains only 写入记忆 entries.
	reloaded := NewInfoStore(k.agentDir, k.hub)
	got := reloaded.GrayEntries(k.agent)
	if len(got) != 5 {
		t.Fatalf("reloaded gray = %d", len(got))
	}
	for i, id := range wantOrder {
		if got[i].Event.ID != id || got[i].GraySeq != int64(i+1) {
			t.Fatalf("reloaded order[%d] = %+v, want %s", i, got[i], id)
		}
	}
	wm := reloaded.WriteMemoryEntries(k.agent)
	if len(wm) != 2 || wm[0].Event.ID != idChat || wm[1].Event.ID != idModWrite {
		t.Fatalf("write-only view after reload = %+v", wm)
	}
	tree := reloaded.GrayTree(k.agent)
	if len(tree.Buckets) != 2 || tree.Buckets[0].Count != 2 || tree.Buckets[1].Count != 3 {
		t.Fatalf("reloaded tree counts = %+v", tree)
	}
	// Repeated gray of the same event is idempotent (memory + files unchanged).
	k.info.grayLocked(gray[0].Event, GrayReasonOverflow)
	k.info.grayLocked(gray[0].Event, GrayReasonOverflow)
	if got := len(k.info.GrayEntries(k.agent)); got != 5 {
		t.Fatalf("duplicate gray appended in memory: %d", got)
	}
	if got := len(readGrayFile(t, k.agentDir)); got != 5 {
		t.Fatalf("duplicate gray appended to files: %d", got)
	}
}

// 旧单个 gray.jsonl 仅作只读兼容：能加载、能按 graySeq 合并/排序，但不被改写，
// 也不会阻止新的真实目录树写入。
func TestLegacySingleGrayFileReadOnlyFallback(t *testing.T) {
	dir := t.TempDir()
	legacy := filepath.Join(dir, "entity", "info", "gray.jsonl")
	if err := os.MkdirAll(filepath.Dir(legacy), 0o755); err != nil {
		t.Fatal(err)
	}
	eNewer := InfoGrayEntry{
		Event:  HubEvent{ID: "old-2", Seq: 2, At: "2026-12-21 10:00", Function: FuncChat, Actor: ActorAgent, Text: "旧二"},
		Bucket: BucketWrite, Module: LocalModuleName, Function: FuncChat, Object: "我",
		GraySeq: 2, GrayReason: GrayReasonOverflow, GrayAt: "2026-12-21T10:01:00+08:00",
	}
	eOlder := InfoGrayEntry{
		Event:  HubEvent{ID: "old-1", Seq: 1, At: "2026-12-21 09:00", Function: FuncPresence, Actor: ActorUser, Text: "旧一"},
		Bucket: BucketNone, Module: LocalModuleName, Function: FuncPresence, Object: "用户",
		GraySeq: 1, GrayReason: GrayReasonConfig, GrayAt: "2026-12-21T09:01:00+08:00",
	}
	b1, _ := json.Marshal(eNewer)
	b2, _ := json.Marshal(eOlder)
	before := append(append(append([]byte{}, b1...), '\n'), append(b2, '\n')...)
	if err := os.WriteFile(legacy, before, 0o644); err != nil {
		t.Fatal(err)
	}
	s := NewInfoStore(dir, nil)
	got := s.GrayEntries(Agent{Name: "小兰", UserNickname: "阿辰"})
	if len(got) != 2 || got[0].Event.ID != "old-1" || got[1].Event.ID != "old-2" {
		t.Fatalf("legacy load/sort = %+v", got)
	}
	if len(got[0].Line) == 0 {
		t.Fatalf("legacy entry line not rendered: %+v", got[0])
	}
	if wm := s.WriteMemoryEntries(Agent{}); len(wm) != 1 || wm[0].Event.ID != "old-2" {
		t.Fatalf("legacy write-only view = %+v", wm)
	}
	after, err := os.ReadFile(legacy)
	if err != nil || string(after) != string(before) {
		t.Fatalf("legacy gray.jsonl was rewritten: err=%v", err)
	}
	if _, err := os.Stat(s.grayRoot()); !os.IsNotExist(err) {
		t.Fatalf("reading legacy file should not create the new tree: %v", err)
	}
}

func TestAppServiceInfoContextAndGrayTree(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小岚")
	if err != nil {
		t.Fatal(err)
	}
	k := startTestKernel(t, st, a.Slug)
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	if err := svc.SetInfoContext(FuncChat, true, 1); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, s := range svc.InfoContextSettings() {
		if s.Function == FuncChat {
			found = true
			if !s.Include || s.Max != 1 {
				t.Fatalf("chat setting = %+v", s)
			}
		}
	}
	if !found {
		t.Fatal("chat setting missing")
	}
	mustRecordInfo(t, k, HubEvent{At: "2026-12-21 22:00", Function: FuncChat, Actor: ActorUser, Text: "一", Memory: MemoryWrite})
	mustRecordInfo(t, k, HubEvent{At: "2026-12-21 22:01", Function: FuncChat, Actor: ActorUser, Text: "二", Memory: MemoryWrite})
	tree := svc.InfoGrayTree()
	if len(tree.Buckets) != 2 || tree.Buckets[0].Count != 1 || tree.Buckets[0].Modules[0].Module != LocalModuleName {
		t.Fatalf("service gray tree = %+v", tree)
	}
	if logs := svc.InfoGrayLog(); len(logs) != 1 || !strings.Contains(logs[0].Line, "][BAB][对话][阿辰]") && !strings.Contains(logs[0].Line, "][BAB][对话][用户]") {
		t.Fatalf("service gray log = %+v", logs)
	}
}

// 写入记忆/不写记忆必须沿用已有记忆资格门槛，不另造一套判断。
func TestInfoBucketUsesMemoryWorthyGate(t *testing.T) {
	base := HubEvent{
		At: "2026-12-22 10:00", Function: FuncChat, Actor: ActorUser, Text: "值得记的话",
		Knowledge: KnowledgeObserved, Visibility: VisibilityAgent, Memory: MemoryWrite,
	}
	if got := infoBucket(base); got != BucketWrite {
		t.Fatalf("write material bucket = %q", got)
	}
	cases := []struct {
		name string
		edit func(*HubEvent)
	}{
		{"inferred", func(e *HubEvent) { e.Knowledge = KnowledgeInferred }},
		{"debug", func(e *HubEvent) { e.Visibility = VisibilityDebug }},
		{"empty", func(e *HubEvent) { e.Text = "  " }},
		{"skip", func(e *HubEvent) { e.Memory = MemorySkip }},
		{"digest", func(e *HubEvent) { e.Memory = MemoryDigest }},
	}
	for _, c := range cases {
		e := base
		c.edit(&e)
		if got := infoBucket(e); got != BucketNone {
			t.Errorf("%s bucket = %q, want none", c.name, got)
		}
	}
}

// 模组功能可以也叫“对话”；来源前缀优先，不能把它并进内置功能的同一位置。
func TestModuleFunctionWithBuiltinNameKeepsOwnScope(t *testing.T) {
	mod := HubEvent{Project: "qq-bot", Function: FuncChat, Source: "pbab:qq-bot", Text: "模组消息"}
	if got := infoModuleScope(mod); got != "qq-bot" {
		t.Fatalf("module scope = %q, want qq-bot", got)
	}
	local := HubEvent{Project: ProjectBAB, Function: FuncChat, Source: "chat", Text: "本地消息"}
	if got := infoModuleScope(local); got != LocalModuleName {
		t.Fatalf("local scope = %q", got)
	}
}

func TestInterimLocalGrayEntriesReadAsBAB(t *testing.T) {
	dir := t.TempDir()
	leaf := filepath.Join(dir, "entity", "info", "logs", "写入记忆", "本地", "对话", "2026-12-22.jsonl")
	if err := os.MkdirAll(filepath.Dir(leaf), 0o755); err != nil {
		t.Fatal(err)
	}
	entry := InfoGrayEntry{
		Event: HubEvent{ID: "legacy-local", Seq: 1, Format: InfoFormatV2, At: "2026-12-22 09:00",
			Project: ProjectBAB, Function: FuncChat, Actor: ActorUser, Text: "旧的本地区分"},
		Bucket: BucketWrite, Module: "本地", Function: FuncChat, Object: "用户",
		GraySeq: 1, GrayReason: GrayReasonOverflow, GrayAt: "2026-12-22T09:05:00+08:00",
	}
	b, err := json.Marshal(entry)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(leaf, append(b, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}
	store := NewInfoStore(dir, nil)
	entries := store.GrayEntries(Agent{})
	if len(entries) != 1 || entries[0].Module != ProjectBAB {
		t.Fatalf("interim local gray module = %+v", entries)
	}
	if tree := store.GrayTree(Agent{}); len(tree.Buckets[0].Modules) != 1 || tree.Buckets[0].Modules[0].Module != ProjectBAB {
		t.Fatalf("interim local gray tree = %+v", tree)
	}
}

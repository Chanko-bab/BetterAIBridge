package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

// --- helpers ---------------------------------------------------------------

func newReplySilenceTestKernel(t *testing.T) (*Kernel, *Store, Agent) {
	t.Helper()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "小兰", Style: "温柔共情", UserNickname: "阿辰"}, "你是小兰。", "sk-seed", "http://127.0.0.1:1/v1", "test-model")
	if err != nil {
		t.Fatal(err)
	}
	k, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(k.Stop)
	return k, st, a
}

// resetReplySilenceNannyFeed 让全局保姆栏缓存从干净状态开始，测试结束再还原一次，
// 避免把回复沉默的事实/推送记录带给别的测试（更新检查也先塞「刚查过」的缓存）。
func resetReplySilenceNannyFeed(t *testing.T) {
	t.Helper()
	reset := func() {
		nannyFeed.mu.Lock()
		nannyFeed.ok = true
		nannyFeed.at = time.Now()
		nannyFeed.info = UpdateInfo{Current: appVersion}
		nannyFeed.last = map[string]string{}
		nannyFeed.shown = ""
		nannyFeed.mu.Unlock()
	}
	reset()
	t.Cleanup(reset)
}

func replySilenceOnly(facts []NannyFact) []NannyFact {
	out := make([]NannyFact, 0, 1)
	for _, f := range facts {
		if strings.HasPrefix(f.ID, replySilenceIDPrefix) {
			out = append(out, f)
		}
	}
	return out
}

func replySilencePushWithID(pushes [][]NannyFact, id string) bool {
	for _, list := range pushes {
		for _, f := range list {
			if f.ID == id {
				return true
			}
		}
	}
	return false
}

func replySilenceDirNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		t.Fatal(err)
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name())
	}
	sort.Strings(names)
	return names
}

func replySilenceReadMaybe(path string) ([]byte, bool) {
	raw, err := os.ReadFile(path)
	return raw, err == nil
}

// --- TTL / fields / Clear --------------------------------------------------

func TestReplySilenceFactWithinTTLThenExpiresAndClears(t *testing.T) {
	k, st, a := newReplySilenceTestKernel(t)
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	resetReplySilenceNannyFeed(t)

	// 还没沉默：保姆栏没有这条。
	if f, ok := k.replySilenceFact(); ok {
		t.Fatalf("初始不该有沉默提示：%+v", f)
	}
	if got := replySilenceOnly(svc.NannyFacts()); len(got) != 0 {
		t.Fatalf("初始保姆栏不该有沉默提示：%+v", got)
	}

	base := time.Now()
	k.NoteReplySilence("evt-1", base)

	f, ok := k.replySilenceFact()
	if !ok {
		t.Fatal("TTL 内应返回沉默提示")
	}
	if f.ID != "reply-silence:1" || f.Level != "warn" || f.Title != "对方选择沉默" || f.sticky {
		t.Fatalf("fact = %+v", f)
	}
	if got := replySilenceOnly(svc.NannyFacts()); len(got) != 1 || got[0].ID != f.ID {
		t.Fatalf("保姆栏没挂上沉默提示：%+v", got)
	}
	if f.Note != replySilenceNote {
		t.Fatalf("Note = %q", f.Note)
	}

	// 状态文件在 <agentDir>/entity/state/reply_silence.json，字段齐全。
	path := filepath.Join(k.agentDir, "entity", "state", "reply_silence.json")
	if path != replySilencePath(k.agentDir) {
		t.Fatalf("状态文件路径 = %q", path)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("读状态文件: %v", err)
	}
	var disk map[string]any
	if err := json.Unmarshal(raw, &disk); err != nil {
		t.Fatalf("状态文件不是 JSON：%v\n%s", err, raw)
	}
	for _, key := range []string{"seq", "trigger_id", "window", "at"} {
		if _, ok := disk[key]; !ok {
			t.Fatalf("状态文件缺字段 %q：%s", key, raw)
		}
	}
	var stOnDisk replySilenceState
	if err := json.Unmarshal(raw, &stOnDisk); err != nil {
		t.Fatal(err)
	}
	if stOnDisk.Seq != 1 || stOnDisk.TriggerID != "evt-1" || stOnDisk.Window != replySilenceWindow {
		t.Fatalf("状态文件内容 = %+v", stOnDisk)
	}
	at, err := time.Parse(time.RFC3339Nano, stOnDisk.At)
	if err != nil || !at.Equal(base) {
		t.Fatalf("At = %q (err %v)，应为 %v", stOnDisk.At, err, base)
	}

	// TTL：14m59s 还在，正好 15 分钟起过期。
	if _, ok := k.replySilenceFactAt(base.Add(replySilenceTTL - time.Second)); !ok {
		t.Fatal("TTL 内（15 分钟差 1 秒）应还在")
	}
	if _, ok := k.replySilenceFactAt(base.Add(replySilenceTTL)); ok {
		t.Fatal("到 15 分钟应过期")
	}
	if _, ok := k.replySilenceFactAt(base.Add(replySilenceTTL + time.Second)); ok {
		t.Fatal("超过 15 分钟应过期")
	}

	// 用一条旧的沉默记录落盘：过了 TTL，保姆栏就看不到它。
	k.NoteReplySilence("evt-old", time.Now().Add(-replySilenceTTL-time.Minute))
	if f, ok := k.replySilenceFact(); ok {
		t.Fatalf("过期记录不该再出现：%+v", f)
	}
	if got := replySilenceOnly(svc.NannyFacts()); len(got) != 0 {
		t.Fatalf("过期记录不该进保姆栏：%+v", got)
	}

	// 新的一轮沉默照常出现，Seq 继续递增（旧记录也让位，不粘住）。
	k.NoteReplySilence("evt-new", time.Now())
	f, ok = k.replySilenceFact()
	if !ok || f.ID != "reply-silence:3" {
		t.Fatalf("新沉默应出现且 Seq 递增：ok=%v f=%+v", ok, f)
	}

	// Clear：fact 立刻消失；文件保留 Seq，只清掉本次的 TriggerID/Window/At。
	k.ClearReplySilence()
	if f, ok := k.replySilenceFact(); ok {
		t.Fatalf("Clear 后不该再有沉默提示：%+v", f)
	}
	if got := replySilenceOnly(svc.NannyFacts()); len(got) != 0 {
		t.Fatalf("Clear 后保姆栏不该有沉默提示：%+v", got)
	}
	stOnDisk = loadReplySilence(k.agentDir)
	if stOnDisk.Seq != 3 || stOnDisk.At != "" || stOnDisk.TriggerID != "" || stOnDisk.Window != "" {
		t.Fatalf("Clear 后状态 = %+v，应保留 Seq=3 并清空本次内容", stOnDisk)
	}

	// Clear 之后再沉默：Seq 4，是全新 ID。
	k.NoteReplySilence("evt-4", time.Now())
	if f, ok := k.replySilenceFact(); !ok || f.ID != "reply-silence:4" {
		t.Fatalf("Clear 后下一轮应是新 Seq：ok=%v f=%+v", ok, f)
	}
}

// --- dismissal is per round -------------------------------------------------

func TestReplySilenceDismissCurrentDoesNotHideNextRound(t *testing.T) {
	k, st, a := newReplySilenceTestKernel(t)
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	resetReplySilenceNannyFeed(t)
	var pushes [][]NannyFact
	svc.emitNanny = func(f []NannyFact) { pushes = append(pushes, append([]NannyFact(nil), f...)) }
	svc.NannyFacts() // 懒接上 onKeyChange → NotifyNanny

	// 第 1 轮沉默：NoteReplySilence 同步触发一次保姆栏刷新。
	k.NoteReplySilence("evt-1", time.Now())
	if !replySilencePushWithID(pushes, "reply-silence:1") {
		t.Fatalf("NoteReplySilence 没有推送保姆栏：%+v", pushes)
	}
	if got := replySilenceOnly(svc.NannyFacts()); len(got) != 1 || got[0].ID != "reply-silence:1" {
		t.Fatalf("第 1 轮沉默没出现：%+v", got)
	}

	// 用户清空保姆栏：非 sticky，本次消失，也不该出现在保留列表里。
	kept := svc.DismissNannyFacts()
	if got := replySilenceOnly(kept); len(got) != 0 {
		t.Fatalf("非 sticky 的沉默提示不该被清空保留：%+v", got)
	}
	if got := replySilenceOnly(svc.NannyFacts()); len(got) != 0 {
		t.Fatalf("清空本次后不该还显示：%+v", got)
	}
	if dismissed := readNannyDismissed(st.Root); dismissed["reply-silence:1"] != nannyFactSig(NannyFact{Level: "warn", Title: "对方选择沉默"}) {
		t.Fatalf("清空没有按 ID 落盘：%+v", dismissed)
	}

	// 用户没法把「对话沉默」这件事永久静音：下一轮新 Seq 仍要出现。
	k.NoteReplySilence("evt-2", time.Now())
	if !replySilencePushWithID(pushes, "reply-silence:2") {
		t.Fatalf("下一轮没有推送：%+v", pushes)
	}
	got := replySilenceOnly(svc.NannyFacts())
	if len(got) != 1 || got[0].ID != "reply-silence:2" {
		t.Fatalf("清空本次不应隐藏下一轮：%+v", got)
	}

	// 再清空一次，再一轮：仍然出现；ID 每轮唯一。
	svc.DismissNannyFacts()
	k.NoteReplySilence("evt-3", time.Now())
	got = replySilenceOnly(svc.NannyFacts())
	if len(got) != 1 || got[0].ID != "reply-silence:3" {
		t.Fatalf("再次清空后下一轮应出现：%+v", got)
	}

	seen := map[string]bool{}
	for i := 0; i < 4; i++ {
		k.NoteReplySilence("evt-loop", time.Now())
		f, ok := k.replySilenceFact()
		if !ok {
			t.Fatalf("第 %d 次循环没有 fact", i)
		}
		if seen[f.ID] {
			t.Fatalf("ID 重复：%q", f.ID)
		}
		seen[f.ID] = true
	}
}

// --- Clear + a fresh round --------------------------------------------------

func TestReplySilenceClearThenNewRoundStillShows(t *testing.T) {
	k, st, a := newReplySilenceTestKernel(t)
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	resetReplySilenceNannyFeed(t)

	svc.NannyFacts()
	k.NoteReplySilence("evt-1", time.Now())
	if got := replySilenceOnly(svc.NannyFacts()); len(got) != 1 || got[0].ID != "reply-silence:1" {
		t.Fatalf("第 1 轮沉默没出现：%+v", got)
	}

	// 用户先清空了本次保姆栏（按 reply-silence:1 记下）。
	svc.DismissNannyFacts()
	if got := replySilenceOnly(svc.NannyFacts()); len(got) != 0 {
		t.Fatalf("清空后不该还显示：%+v", got)
	}

	// 新用户对话回来：内核 ClearReplySilence；这次沉默被清掉。
	k.ClearReplySilence()
	if f, ok := k.replySilenceFact(); ok {
		t.Fatalf("Clear 后不该还有 fact：%+v", f)
	}
	if got := replySilenceOnly(svc.NannyFacts()); len(got) != 0 {
		t.Fatalf("Clear 后保姆栏不该有 fact：%+v", got)
	}
	if stOnDisk := loadReplySilence(k.agentDir); stOnDisk.Seq != 1 || stOnDisk.At != "" {
		t.Fatalf("Clear 应保留 Seq 并清空本次：%+v", stOnDisk)
	}

	// 新一轮又沉默：新的 Seq=2，不被上一轮「清空本次」的旧 ID 藏住。
	k.NoteReplySilence("evt-2", time.Now())
	got := replySilenceOnly(svc.NannyFacts())
	if len(got) != 1 || got[0].ID != "reply-silence:2" {
		t.Fatalf("Clear + 新 Seq 后应重新出现：%+v", got)
	}
}

// --- refresh wiring ---------------------------------------------------------

func TestReplySilenceNotifyPushesOnNoteAndClear(t *testing.T) {
	k, st, a := newReplySilenceTestKernel(t)
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	resetReplySilenceNannyFeed(t)
	var pushes [][]NannyFact
	svc.emitNanny = func(f []NannyFact) { pushes = append(pushes, append([]NannyFact(nil), f...)) }
	svc.NannyFacts()

	k.NoteReplySilence("evt-1", time.Now())
	if len(pushes) == 0 {
		t.Fatal("NoteReplySilence 应经 onKeyChange → NotifyNanny 推一次")
	}
	last := pushes[len(pushes)-1]
	if got := replySilenceOnly(last); len(got) != 1 || got[0].ID != "reply-silence:1" {
		t.Fatalf("推送里没有沉默提示：%+v", last)
	}
	// 状态没变不会重复推。
	n := len(pushes)
	svc.NotifyNanny()
	if len(pushes) != n {
		t.Fatalf("状态没变不该重复推送：%d → %d", n, len(pushes))
	}

	// Clear 也走同一条线：推送一次不含沉默提示的列表。
	k.ClearReplySilence()
	if len(pushes) != n+1 {
		t.Fatalf("Clear 应再推一次：%d → %d", n, len(pushes))
	}
	last = pushes[len(pushes)-1]
	if got := replySilenceOnly(last); len(got) != 0 {
		t.Fatalf("Clear 的推送不该还带沉默提示：%+v", last)
	}
	if f, ok := k.replySilenceFact(); ok {
		t.Fatalf("Clear 后 fact 应消失：%+v", f)
	}
}

// --- no side effects --------------------------------------------------------

func TestReplySilenceWritesNothingElse(t *testing.T) {
	k, st, a := newReplySilenceTestKernel(t)
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	resetReplySilenceNannyFeed(t)

	stateDir := filepath.Join(k.agentDir, "entity", "state")
	chatPath := filepath.Join(k.agentDir, "entity", "state", "chat.jsonl")
	hubPath := k.hub.path
	beforeChat, beforeChatOK := replySilenceReadMaybe(chatPath)
	beforeHub, beforeHubOK := replySilenceReadMaybe(hubPath)
	beforeHistory := len(k.History())
	beforeState := replySilenceDirNames(t, stateDir)
	if pending := k.TakeProactive(); len(pending) != 0 {
		t.Fatalf("前提：开局不该有待发气泡：%+v", pending)
	}

	// 沉默 → 清空 → 再沉默，并让保姆栏照常刷新（nanny_feed 在数据根，不在这里）。
	k.NoteReplySilence("evt-1", time.Now())
	_ = svc.NannyFacts()
	k.ClearReplySilence()
	k.NoteReplySilence("evt-2", time.Now())
	_ = svc.NannyFacts()

	if afterChat, afterOK := replySilenceReadMaybe(chatPath); afterOK != beforeChatOK || !bytes.Equal(afterChat, beforeChat) {
		t.Fatalf("reply silence 改了聊天文件：before=%q after=%q", beforeChat, afterChat)
	}
	if afterHub, afterOK := replySilenceReadMaybe(hubPath); afterOK != beforeHubOK || !bytes.Equal(afterHub, beforeHub) {
		t.Fatalf("reply silence 改了 hub：before=%q after=%q", beforeHub, afterHub)
	}
	if got := len(k.History()); got != beforeHistory {
		t.Fatalf("reply silence 改了历史：%d → %d", beforeHistory, got)
	}
	if pending := k.TakeProactive(); len(pending) != 0 {
		t.Fatalf("reply silence 不该排气泡/语音：%+v", pending)
	}
	k.replyMu.Lock()
	openReplies := len(k.replies)
	k.replyMu.Unlock()
	if openReplies != 0 {
		t.Fatalf("reply silence 不该开会话回复：%d", openReplies)
	}

	// 智能体状态目录里只允许新增 reply_silence.json（没有附件、TTS 缓存等）。
	afterState := replySilenceDirNames(t, stateDir)
	extra := make([]string, 0, len(afterState))
	for _, name := range afterState {
		if name == "reply_silence.json" {
			continue
		}
		found := false
		for _, old := range beforeState {
			if old == name {
				found = true
				break
			}
		}
		if !found {
			extra = append(extra, name)
		}
	}
	if len(extra) != 0 {
		t.Fatalf("reply silence 额外写了文件：%v（state=%v）", extra, afterState)
	}
}

// --- persistence across a kernel reload ------------------------------------

func TestReplySilencePersistsAcrossKernelReload(t *testing.T) {
	k, st, a := newReplySilenceTestKernel(t)
	resetReplySilenceNannyFeed(t)

	k.NoteReplySilence("evt-1", time.Now())
	k.Stop()

	k2, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(k2.Stop)
	svc2 := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k2}

	got := replySilenceOnly(svc2.NannyFacts())
	if len(got) != 1 || got[0].ID != "reply-silence:1" {
		t.Fatalf("重启后 TTL 内的沉默提示应还在：%+v", got)
	}
	k2.NoteReplySilence("evt-2", time.Now())
	f, ok := k2.replySilenceFact()
	if !ok || f.ID != "reply-silence:2" {
		t.Fatalf("重启后 Seq 应从文件续上：ok=%v f=%+v", ok, f)
	}
}

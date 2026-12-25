package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type roomKernelFake struct {
	mu          sync.Mutex
	reply       string
	replyStatus int
	ingestCalls []map[string]any
	replyCalls  []map[string]any
	block       chan struct{}
	started     chan struct{}
}

func (f *roomKernelFake) addIngest(body map[string]any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ingestCalls = append(f.ingestCalls, body)
}

func (f *roomKernelFake) addReply(body map[string]any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.replyCalls = append(f.replyCalls, body)
}

func (f *roomKernelFake) replySlugs() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]string, 0, len(f.replyCalls))
	for _, c := range f.replyCalls {
		out = append(out, fmt.Sprint(c["member"]))
	}
	return out
}

func (f *roomKernelFake) lastReply() map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.replyCalls) == 0 {
		return nil
	}
	return f.replyCalls[len(f.replyCalls)-1]
}

func newRoomKernelFake(t *testing.T, reply string) (*httptest.Server, *roomKernelFake) {
	t.Helper()
	f := &roomKernelFake{reply: reply, started: make(chan struct{}, 4)}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/health":
			w.WriteHeader(http.StatusOK)
		case "/v1/modules/ingest":
			var body struct {
				Events []struct {
					ID string `json:"id"`
				} `json:"events"`
			}
			var raw map[string]any
			_ = json.NewDecoder(r.Body).Decode(&raw)
			b, _ := json.Marshal(raw)
			_ = json.Unmarshal(b, &body)
			f.addIngest(raw)
			ids := map[string]string{}
			for _, ev := range body.Events {
				if ev.ID != "" {
					ids[ev.ID] = "hub-" + ev.ID
				}
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "ids": ids})
		case "/v1/modules/reply":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			f.addReply(body)
			select {
			case f.started <- struct{}{}:
			default:
			}
			if f.block != nil {
				<-f.block
			}
			if f.replyStatus != 0 {
				http.Error(w, `{"ok":false,"error":"测试故意失败"}`, f.replyStatus)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reply": f.reply, "id": "hub-reply", "refs": 1})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, f
}

type roomRoundEnv struct {
	st       *Store
	a, b     Agent
	instance string
	ka, kb   *roomKernelFake
	callback chan map[string]any
}

func newRoomRoundEnv(t *testing.T, aReply, bReply string) *roomRoundEnv {
	t.Helper()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	instance := seedRosterModule(t, st)
	a, _ := st.Create("阿枫")
	b, _ := st.Create("库容")
	if err := st.SetModuleMembers("room", []string{a.Slug, b.Slug}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("room", true, a.Slug); err != nil {
		t.Fatal(err)
	}
	if err := st.SetFunctionPermission("room", instance, "context", true); err != nil {
		t.Fatal(err)
	}
	kaSrv, ka := newRoomKernelFake(t, aReply)
	kbSrv, kb := newRoomKernelFake(t, bReply)
	if err := st.RegisterKernel(a.Slug, kaSrv.URL); err != nil {
		t.Fatal(err)
	}
	if err := st.RegisterKernel(b.Slug, kbSrv.URL); err != nil {
		t.Fatal(err)
	}
	cb := make(chan map[string]any, 8)
	modSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/run" {
			http.NotFound(w, r)
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		cb <- body
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	}))
	t.Cleanup(modSrv.Close)
	u, _ := url.Parse(modSrv.URL)
	port, _ := strconv.Atoi(u.Port())
	st.ports.set("room", port)
	return &roomRoundEnv{st: st, a: a, b: b, instance: instance, ka: ka, kb: kb, callback: cb}
}

func (e *roomRoundEnv) sendRound(t *testing.T, messageID, text string, mentions []string) *httptest.ResponseRecorder {
	t.Helper()
	body := map[string]any{
		"instance": e.instance, "messageId": messageID, "text": text,
		"mentions": mentions, "window": "测试房间", "at": "2026-12-25T21:20:00+08:00",
		"history": []map[string]any{
			{"id": messageID, "kind": "user", "actor": "用户", "text": text, "at": "2026-12-25T21:20:00+08:00"},
		},
	}
	return gatewayTestRequest(t, e.st.gatewayMux(), http.MethodPost, "/v1/modules/room-round", body)
}

func setRoomRoundTimings(t *testing.T, minWait, maxWait, mention time.Duration, randSeq ...float64) {
	t.Helper()
	oldMin, oldMax, oldMention := roomRoundWaitMin, roomRoundWaitMax, roomRoundMentionWait
	oldRand := roomRoundRandFn
	roomRoundWaitMin, roomRoundWaitMax, roomRoundMentionWait = minWait, maxWait, mention
	if len(randSeq) > 0 {
		i := 0
		roomRoundRandFn = func() float64 {
			v := randSeq[i%len(randSeq)]
			i++
			return v
		}
	}
	t.Cleanup(func() {
		roomRoundWaitMin, roomRoundWaitMax, roomRoundMentionWait = oldMin, oldMax, oldMention
		roomRoundRandFn = oldRand
	})
}

func waitRoomCallback(t *testing.T, ch chan map[string]any) map[string]any {
	t.Helper()
	select {
	case body := <-ch:
		return body
	case <-time.After(3 * time.Second):
		t.Fatal("等待 room-round 回传超时")
		return nil
	}
}

func TestRoomRoundDelayDefaults(t *testing.T) {
	oldMin, oldMax, oldMention := roomRoundWaitMin, roomRoundWaitMax, roomRoundMentionWait
	oldRand := roomRoundRandFn
	defer func() {
		roomRoundWaitMin, roomRoundWaitMax, roomRoundMentionWait = oldMin, oldMax, oldMention
		roomRoundRandFn = oldRand
	}()
	roomRoundWaitMin, roomRoundWaitMax, roomRoundMentionWait = 6*time.Second, 8*time.Second, time.Second
	roomRoundRandFn = func() float64 { return 0 }
	if got := roomRoundDelay(false); got != 6*time.Second {
		t.Fatalf("普通候选下界=%v，应为 6s", got)
	}
	roomRoundRandFn = func() float64 { return 1 }
	if got := roomRoundDelay(false); got != 8*time.Second {
		t.Fatalf("普通候选上界=%v，应为 8s", got)
	}
	if got := roomRoundDelay(true); got != time.Second {
		t.Fatalf("被提及候选=%v，应为 1s", got)
	}
}

func TestRoomRoundFirstDeadlineSpeaksAndCancelsOthers(t *testing.T) {
	setRoomRoundTimings(t, 35*time.Millisecond, 35*time.Millisecond, 5*time.Millisecond)
	e := newRoomRoundEnv(t, "A的回复", "B的回复")
	rec := e.sendRound(t, "m1", "大家好", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("room-round = %d %s", rec.Code, rec.Body.String())
	}
	cb := waitRoomCallback(t, e.callback)
	if cb["action"] != "room_round_result" || cb["outcome"] != "replied" || cb["messageId"] != "m1" {
		t.Fatalf("回传结果不对：%+v", cb)
	}
	if len(e.ka.replySlugs())+len(e.kb.replySlugs()) != 1 {
		t.Fatalf("先到点者发言后其他候选应取消：A=%v B=%v", e.ka.replySlugs(), e.kb.replySlugs())
	}
	// 入站先于等待：两位候选的信息统筹都收到本条消息。
	for name, k := range map[string]*roomKernelFake{"A": e.ka, "B": e.kb} {
		if len(k.ingestCalls) != 1 {
			t.Fatalf("%s 入站次数=%d 应为 1", name, len(k.ingestCalls))
		}
		evs, _ := k.ingestCalls[0]["events"].([]any)
		if len(evs) == 0 {
			t.Fatalf("%s 入站事件为空", name)
		}
	}
}

func TestRoomRoundMentionWinsWithinOneSecondWindow(t *testing.T) {
	setRoomRoundTimings(t, 120*time.Millisecond, 120*time.Millisecond, 8*time.Millisecond)
	e := newRoomRoundEnv(t, "A的回复", "B的回复")
	rec := e.sendRound(t, "m1", "@库容 你怎么看", []string{e.b.Slug})
	if rec.Code != http.StatusOK {
		t.Fatalf("room-round = %d %s", rec.Code, rec.Body.String())
	}
	cb := waitRoomCallback(t, e.callback)
	reply, _ := cb["reply"].(map[string]any)
	if reply == nil || reply["slug"] != e.b.Slug {
		t.Fatalf("被提及的成员应先发言：%+v", cb)
	}
	if len(e.kb.replySlugs()) != 1 || len(e.ka.replySlugs()) != 0 {
		t.Fatalf("只有被提及者应被调用：A=%v B=%v", e.ka.replySlugs(), e.kb.replySlugs())
	}
}

func TestRoomRoundSilentMemberFallsThroughToNext(t *testing.T) {
	setRoomRoundTimings(t, 15*time.Millisecond, 45*time.Millisecond, 5*time.Millisecond, 0, 1)
	e := newRoomRoundEnv(t, "", "B补位")
	rec := e.sendRound(t, "m1", "有人吗", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("room-round = %d %s", rec.Code, rec.Body.String())
	}
	cb := waitRoomCallback(t, e.callback)
	reply, _ := cb["reply"].(map[string]any)
	if cb["outcome"] != "replied" || reply == nil || reply["slug"] != e.b.Slug || reply["text"] != "B补位" {
		t.Fatalf("沉默后应让下一位补位：%+v", cb)
	}
	if got := e.ka.replySlugs(); len(got) != 1 || got[0] != e.a.Slug {
		t.Fatalf("A 应先被尝试：%v", got)
	}
	if got := e.kb.replySlugs(); len(got) != 1 || got[0] != e.b.Slug {
		t.Fatalf("B 应补位：%v", got)
	}
}

func TestRoomRoundFailedMemberFallsThroughToNext(t *testing.T) {
	setRoomRoundTimings(t, 15*time.Millisecond, 45*time.Millisecond, 5*time.Millisecond, 0, 1)
	e := newRoomRoundEnv(t, "A的回复", "B补位")
	e.ka.replyStatus = 500
	rec := e.sendRound(t, "m1", "有人吗", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("room-round = %d %s", rec.Code, rec.Body.String())
	}
	cb := waitRoomCallback(t, e.callback)
	reply, _ := cb["reply"].(map[string]any)
	if cb["outcome"] != "replied" || reply == nil || reply["slug"] != e.b.Slug {
		t.Fatalf("失败后应让下一位补位：%+v", cb)
	}
	errs, _ := cb["errors"].([]any)
	if len(errs) != 1 || errs[0].(map[string]any)["slug"] != e.a.Slug {
		t.Fatalf("失败成员应留在 errors：%+v", cb)
	}
}

func TestRoomRoundAllSilentEndsWithoutReply(t *testing.T) {
	setRoomRoundTimings(t, 10*time.Millisecond, 10*time.Millisecond, 5*time.Millisecond)
	e := newRoomRoundEnv(t, "", "")
	rec := e.sendRound(t, "m1", "在吗", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("room-round = %d %s", rec.Code, rec.Body.String())
	}
	cb := waitRoomCallback(t, e.callback)
	if cb["outcome"] != "silent" || cb["reply"] != nil {
		t.Fatalf("全员沉默结果不对：%+v", cb)
	}
	if len(e.ka.replySlugs())+len(e.kb.replySlugs()) != 2 {
		t.Fatalf("两位候选都应被尝试：A=%v B=%v", e.ka.replySlugs(), e.kb.replySlugs())
	}
}

func TestRoomRoundNewUserMessageCancelsOldInFlight(t *testing.T) {
	setRoomRoundTimings(t, 120*time.Millisecond, 120*time.Millisecond, 5*time.Millisecond)
	e := newRoomRoundEnv(t, "A的旧回复", "B的新回复")
	e.ka.block = make(chan struct{})
	// 第一句点名 A，让 A 先进入在途模型调用。
	rec := e.sendRound(t, "m1", "第一句 @阿枫", []string{e.a.Slug})
	if rec.Code != http.StatusOK {
		t.Fatalf("room-round m1 = %d %s", rec.Code, rec.Body.String())
	}
	select {
	case <-e.ka.started:
	case <-time.After(2 * time.Second):
		t.Fatal("第一轮没有进入在途调用")
	}
	// 用户发新消息：旧轮作废；点名 B 的新轮快速产生回复。
	rec = e.sendRound(t, "m2", "第二句 @库容", []string{e.b.Slug})
	if rec.Code != http.StatusOK {
		t.Fatalf("room-round m2 = %d %s", rec.Code, rec.Body.String())
	}
	cb := waitRoomCallback(t, e.callback)
	if cb["messageId"] != "m2" || cb["outcome"] != "replied" {
		t.Fatalf("应只回传新消息的结果：%+v", cb)
	}
	reply, _ := cb["reply"].(map[string]any)
	if reply == nil || reply["slug"] != e.b.Slug {
		t.Fatalf("新消息应由 B 回应：%+v", cb)
	}
	close(e.ka.block)
	time.Sleep(80 * time.Millisecond)
	select {
	case extra := <-e.callback:
		t.Fatalf("被取消的旧轮不应再回传：%+v", extra)
	default:
	}
}

func TestRoomRoundMultipleMentionsAllReply(t *testing.T) {
	setRoomRoundTimings(t, 200*time.Millisecond, 200*time.Millisecond, 8*time.Millisecond)
	e := newRoomRoundEnv(t, "A回复", "B回复")
	// 被多人点名：每位被点名且在线成员各回一次，互不取消。
	rec := e.sendRound(t, "m1", "你们都开口说话呀！", []string{e.a.Slug, e.b.Slug})
	if rec.Code != http.StatusOK {
		t.Fatalf("room-round = %d %s", rec.Code, rec.Body.String())
	}
	cb := waitRoomCallback(t, e.callback)
	if cb["outcome"] != "replied" {
		t.Fatalf("多人点名结果不对：%+v", cb)
	}
	replies, _ := cb["replies"].([]any)
	if len(replies) != 2 {
		t.Fatalf("两位被点名成员都应回应：%+v", cb)
	}
	slugs := map[string]bool{}
	for _, raw := range replies {
		if r, ok := raw.(map[string]any); ok {
			slugs[fmt.Sprint(r["slug"])] = true
		}
	}
	if !slugs[e.a.Slug] || !slugs[e.b.Slug] {
		t.Fatalf("replies 应覆盖两位成员：%+v", cb)
	}
	if len(e.ka.replySlugs()) != 1 || len(e.kb.replySlugs()) != 1 {
		t.Fatalf("每人只应被调用一次：A=%v B=%v", e.ka.replySlugs(), e.kb.replySlugs())
	}
}

func TestRoomRoundMentionOfflineDoesNotFallback(t *testing.T) {
	setRoomRoundTimings(t, 20*time.Millisecond, 20*time.Millisecond, 5*time.Millisecond)
	e := newRoomRoundEnv(t, "A回复", "B回复")
	c, _ := e.st.Create("不在线者")
	rec := e.sendRound(t, "m1", "叫一个不在线的人", []string{c.Slug})
	if rec.Code != http.StatusOK {
		t.Fatalf("room-round = %d %s", rec.Code, rec.Body.String())
	}
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	if out["outcome"] != "mention_offline" {
		t.Fatalf("被点名成员不在线不应改由别人回答：%+v", out)
	}
	time.Sleep(60 * time.Millisecond)
	if len(e.ka.replySlugs())+len(e.kb.replySlugs()) != 0 {
		t.Fatalf("不应调用未被点名的成员：A=%v B=%v", e.ka.replySlugs(), e.kb.replySlugs())
	}
}

func TestRoomRoundReplyCarriesNonUserObjectRelationPrompt(t *testing.T) {
	setRoomRoundTimings(t, 20*time.Millisecond, 20*time.Millisecond, 5*time.Millisecond)
	e := newRoomRoundEnv(t, "A回复", "B回复")
	m, err := e.st.getModule("room")
	if err != nil {
		t.Fatal(err)
	}
	list, _ := e.st.loadFunctionInstances("room")
	inst, ok := instanceByID(list, e.instance)
	if !ok {
		t.Fatal("missing room instance")
	}
	view, err := e.st.moduleRosterFor("room", e.instance)
	if err != nil {
		t.Fatal(err)
	}
	var memberA ModuleRosterMember
	for _, m := range view.Members {
		if m.Slug == e.a.Slug {
			memberA = m
			break
		}
	}
	if memberA.Slug == "" {
		t.Fatal("missing roster member A")
	}
	// 其他成员作为对象登记来源；关系网只保存简要摘要，功能对象提示词与页面同源。
	if err := e.st.observeModuleObjectAt(m, inst, e.a.Slug, ModuleObject{
		ID: e.b.Slug, Display: e.b.Name, HostRef: "agent:" + e.b.Slug,
	}, "共处聊天", "2026-12-26T01:00:00+08:00"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.st.UpdateRelationBrief(e.a.Slug, "agent:"+e.b.Slug, e.b.Name, "agent",
		"与我的关系", "放松", []string{"一起聊天", "互道晚安"}); err != nil {
		t.Fatal(err)
	}
	round := &roomRound{
		ModuleID: "room", InstanceID: e.instance, Window: "测试房间",
		MessageID: "m1", TriggerText: "在吗", TriggerAt: "2026-12-26T01:00:00+08:00",
		candidates: map[string]*roomRoundCandidate{
			e.a.Slug: {Member: memberA, TriggerHubID: "hub-m1"},
		},
		history: []moduleReplyEvent{
			{ID: "old", Kind: "member", Slug: e.b.Slug, Name: e.b.Name, Actor: e.b.Name, Text: "库容先前的话"},
			{ID: "m1", Kind: "user", Actor: "用户", Text: "在吗"},
		},
	}
	if _, err := e.st.callRoomRoundKernelReply(round, memberA); err != nil {
		t.Fatal(err)
	}
	body := e.ka.lastReply()
	if body == nil {
		t.Fatal("没有抓到内核回复请求")
	}
	relation, _ := body["objectRelation"].(string)
	for _, want := range []string{
		"对象：" + e.b.Name, "结识于 2026-12-26，来自 [room][共处聊天]",
		"与关系是：与我的关系", "对其的感觉是：放松", "有关的事件有：一起聊天；互道晚安",
	} {
		if !strings.Contains(relation, want) {
			t.Fatalf("回复时没有带入其他成员的同源对象内容 %q：%q", want, relation)
		}
	}
	if strings.Contains(relation, "我对") || strings.Contains(relation, "最近一次") || strings.Contains(relation, "知道的") || strings.Contains(relation, "库容先前的话") {
		t.Fatalf("回复时没有带入其他成员的对象关系提示：%q", relation)
	}
	if objs, _ := body["objects"].([]any); len(objs) != 1 {
		t.Fatalf("回复请求应把非用户对象交给后置关系观察器：%+v", body["objects"])
	} else if o, _ := objs[0].(map[string]any); o["id"] != "agent:"+e.b.Slug || o["display"] != e.b.Name {
		t.Fatalf("观察对象身份不对：%+v", objs[0])
	}
	for _, unwanted := range []string{"user:owner", "user:", "阿辰", "我自己"} {
		if strings.Contains(relation, unwanted) {
			t.Fatalf("对象关系提示不应包含用户/自己 %q：%q", unwanted, relation)
		}
	}
	if _, exists, _ := e.st.RelationCard(e.a.Slug, "user:owner"); exists {
		t.Fatal("用户不应被登记为模组功能对象")
	}
}

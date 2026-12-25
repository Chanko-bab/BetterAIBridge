package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestMiniChatPackageEndToEnd 真实安装/启动交付的 .pbab，用假内核走完：
// 固定 chat:fixed → 身份同步 → 模组页端口 → roster → 用户发言 → 两个内核依次收到上下文 → 房间显示回复。
func TestMiniChatPackageEndToEnd(t *testing.T) {
	src := filepath.Join("..", "Project For BAB", "共处模组", "MiniChat.pbab")
	if _, err := os.Stat(src); err != nil {
		t.Skipf("minichat package not built: %v", err)
	}
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("阿枫")
	if err != nil {
		t.Fatal(err)
	}
	b, err := st.Create("库容")
	if err != nil {
		t.Fatal(err)
	}
	check, err := st.CheckModuleSource(src)
	if err != nil || !check.OK {
		t.Fatalf("minichat 预检未通过：%+v err=%v", check, err)
	}
	view, err := st.InstallModule(src, false)
	if err != nil {
		t.Fatalf("install minichat: %v", err)
	}
	if view.ID != "minichat" || view.Name != "MiniChat" || view.Version != "1.0.0" ||
		view.Author.Name != "Deepseek" || view.App != "0.7.0" || view.Protocol != 2 {
		t.Fatalf("manifest fields unexpected: %+v", view.ModuleManifest)
	}
	if view.Class != string(ClassSharedCoexist) {
		t.Fatalf("应识别为共处类：%q", view.Class)
	}
	slots := resolvedPageSlots(view.ModuleManifest)
	if len(slots) == 0 || slots[0] != "view-chat" {
		t.Fatalf("模组页第一栏应为聊天视图：%v", slots)
	}
	for _, slot := range view.Page {
		if slot.Slot == "binding" && !slot.Hidden {
			t.Fatalf("protocol 2 清单 page 不应再显式声明旧 binding 栏：%+v", view.Page)
		}
	}
	if len(view.Views) != 1 || view.Views[0].Key != "chat" || view.Views[0].Kind != "iframe" || view.Views[0].Height != "fill" {
		t.Fatalf("聊天视图声明不对：%+v", view.Views)
	}
	// protocol 2：固定功能安装即存在，且没有旧的运行时 chat:main。
	instances, err := st.loadFunctionInstances("minichat")
	if err != nil {
		t.Fatal(err)
	}
	if len(instances) != 1 || instances[0].ID != "chat:fixed" || instances[0].Status != FunctionActive {
		t.Fatalf("固定 chat:fixed 应安装后即生效：%+v", instances)
	}

	if err := st.SetModuleMembers("minichat", []string{a.Slug, b.Slug}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("minichat", true, ""); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, slug: a.Slug, mode: "agent"}
	if _, err := st.StartModule("minichat", a.Slug); err != nil {
		t.Fatalf("start module: %v", err)
	}
	t.Cleanup(func() { _ = st.StopModule("minichat") })

	healthy := false
	var lastErr error
	for i := 0; i < 120; i++ {
		res, err := svc.ModuleCall("minichat", "health", nil)
		lastErr = err
		if err == nil && res.OK {
			healthy = true
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !healthy {
		t.Fatalf("minichat never healthy: %v", lastErr)
	}
	if err := st.SetFunctionPermission("minichat", "chat:fixed", "context", true); err != nil {
		t.Fatal(err)
	}
	// 等后台 host_context → sync_identities 完成；protocol 2 的宿主概览依赖它。
	identSynced := false
	for i := 0; i < 100; i++ {
		if len(st.loadModuleIdentities("minichat")) >= 4 {
			identSynced = true
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !identSynced {
		t.Fatalf("MiniChat 身份未同步：%+v", st.loadModuleIdentities("minichat"))
	}

	// 两个在线的假内核：实现入站信息统筹 /v1/modules/ingest 与回复 /v1/modules/reply。
	var gotA, gotB []map[string]any
	var ingestedA, ingestedB []map[string]any
	fakeKernel := func(reply string, got, ingested *[]map[string]any) *httptest.Server {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/health":
				w.WriteHeader(http.StatusOK)
			case "/v1/modules/ingest":
				var body map[string]any
				_ = json.NewDecoder(r.Body).Decode(&body)
				*ingested = append(*ingested, body)
				ids := map[string]string{}
				if evs, ok := body["events"].([]any); ok {
					for _, raw := range evs {
						if ev, ok := raw.(map[string]any); ok {
							if id, _ := ev["id"].(string); id != "" {
								ids[id] = "hub-" + id
							}
						}
					}
				}
				writeJSON(w, http.StatusOK, map[string]any{"ok": true, "ids": ids})
			case "/v1/modules/reply":
				var body map[string]any
				_ = json.NewDecoder(r.Body).Decode(&body)
				*got = append(*got, body)
				writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reply": reply, "id": "k", "refs": 1})
			default:
				http.NotFound(w, r)
			}
		}))
		t.Cleanup(srv.Close)
		return srv
	}
	srvA := fakeKernel("阿枫先回应", &gotA, &ingestedA)
	srvB := fakeKernel("库容接着说", &gotB, &ingestedB)
	if err := st.RegisterKernel(a.Slug, srvA.URL); err != nil {
		t.Fatal(err)
	}
	if err := st.RegisterKernel(b.Slug, srvB.URL); err != nil {
		t.Fatal(err)
	}

	mods, err := st.ListModules()
	if err != nil {
		t.Fatal(err)
	}
	port := 0
	for _, m := range mods {
		if m.ID == "minichat" {
			port = m.Port
			if !m.Running || port <= 0 {
				t.Fatalf("运行中的模组视图缺端口：running=%v port=%d", m.Running, port)
			}
		}
	}
	if port <= 0 {
		t.Fatal("没有找到运行中的 minichat")
	}
	base := "http://127.0.0.1:" + itoaTest(port)

	// iframe 首页（带新视图 query）与状态接口、名单（两个在线、无权限错误）。
	resp, err := http.Get(base + "/?view=chat")
	if err != nil {
		t.Fatalf("GET /?view=chat: %v", err)
	}
	html, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(html), "MiniChat") ||
		strings.Contains(string(html), "停止本轮") || strings.Contains(string(html), "清空房间") {
		t.Fatalf("聊天首页不对（status=%d）：%.120s", resp.StatusCode, html)
	}
	state := fetchChatState(t, base)
	if state.RoomName != "MiniChat" || !state.SnowEnabled {
		t.Fatalf("默认房间名/画面开关不对：%+v", state)
	}
	if state.RosterError != "" || state.OnlineCount != 2 || len(state.Participants) != 2 {
		t.Fatalf("room state before send = %+v", state)
	}
	if len(state.Messages) != 0 {
		t.Fatalf("新房间不该有消息：%+v", state.Messages)
	}

	// 用户从这里发言。宿主先入站到两位候选的信息统筹，再按先到点者发言；
	// 用短计时跑完等待路径（生产默认 6–8 秒，由 TestRoomRoundDelayDefaults 覆盖）。
	oldMin, oldMax, oldMention := roomRoundWaitMin, roomRoundWaitMax, roomRoundMentionWait
	roomRoundWaitMin, roomRoundWaitMax, roomRoundMentionWait = 30*time.Millisecond, 80*time.Millisecond, 10*time.Millisecond
	defer func() { roomRoundWaitMin, roomRoundWaitMax, roomRoundMentionWait = oldMin, oldMax, oldMention }()
	// 不带点名的普通消息仍按“先到点者一人发言”验证；“你们都…”是群体点名（另测）。
	req, _ := http.NewRequest(http.MethodPost, base+"/api/send", bytes.NewReader([]byte(`{"text":"你好"}`)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-MiniChat-UI", "1")
	req.Header.Set("Origin", base)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/send = %d", resp.StatusCode)
	}
	deadline := time.Now().Add(8 * time.Second)
	for {
		state = fetchChatState(t, base)
		if len(state.Messages) >= 2 && !state.Busy {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("等待房间回复超时：%+v", state)
		}
		time.Sleep(80 * time.Millisecond)
	}
	var texts []string
	for _, m := range state.Messages {
		texts = append(texts, m.Text)
	}
	if len(texts) != 2 || texts[0] != "你好" || (texts[1] != "阿枫先回应" && texts[1] != "库容接着说") {
		t.Fatalf("房间消息顺序不对：%v", texts)
	}
	if len(gotA)+len(gotB) != 1 {
		t.Fatalf("先到点者发言后其他候选应取消：A=%d B=%d", len(gotA), len(gotB))
	}
	for name, ing := range map[string][]map[string]any{"A": ingestedA, "B": ingestedB} {
		if len(ing) != 1 {
			t.Fatalf("%s 应收到一次入站信息统筹请求：%d", name, len(ing))
		}
		evs, _ := ing[0]["events"].([]any)
		foundUser := false
		for _, raw := range evs {
			if ev, ok := raw.(map[string]any); ok && ev["kind"] == "user" && ev["text"] == "你好" {
				foundUser = true
			}
		}
		if !foundUser {
			t.Fatalf("%s 的信息统筹入站缺少用户原话：%v", name, evs)
		}
	}
	var winnerSlug, winnerName string
	var winnerBody map[string]any
	if len(gotA) == 1 {
		winnerSlug, winnerName, winnerBody = a.Slug, a.Name, gotA[0]
	} else {
		winnerSlug, winnerName, winnerBody = b.Slug, b.Name, gotB[0]
	}
	if winnerBody["member"] != winnerSlug || winnerBody["source"] != "minichat" {
		t.Fatalf("宿主归属字段未覆盖：%v", winnerBody)
	}
	// protocol 2 宿主唯一概览：规则/身份来自宿主，而不是模组自填 prompt/identity。
	overview, _ := winnerBody["overview"].(string)
	if !strings.Contains(overview, "minichat") || !strings.Contains(overview, "你在这里的名字是「"+winnerName+"」") {
		t.Fatalf("宿主概览未带 MiniChat 身份：%q", overview)
	}
	if _, ok := winnerBody["prompt"]; ok {
		t.Fatalf("protocol 2 不应再转发旧的 prompt：%v", winnerBody)
	}
	if _, ok := winnerBody["identity"]; ok {
		t.Fatalf("protocol 2 不应再转发旧的 identity：%v", winnerBody)
	}
	events, _ := winnerBody["events"].([]any)
	if len(events) == 0 {
		t.Fatalf("回复触发应带一条 Hub 引用事件：%v", winnerBody)
	}
	if ev, ok := events[0].(map[string]any); !ok || !strings.HasPrefix(ev["id"].(string), "hub-") {
		t.Fatalf("回复事件的引用 id 应为入站后的 Hub id：%v", events)
	}
	// 房间历史必须落在稳定状态根，而不是程序包目录。
	stateFile := filepath.Join(st.ModuleStateDir("minichat"), "data", "room", "room.json")
	if _, err := os.Stat(stateFile); err != nil {
		t.Fatalf("房间历史应写到稳定数据根：%v", err)
	}
	if _, err := os.Stat(filepath.Join(st.ModuleDir("minichat"), "data", "room", "room.json")); err == nil {
		t.Fatal("房间历史不应写进程序包目录")
	}
}

func itoaTest(v int) string {
	b, _ := json.Marshal(v)
	return string(b)
}

type chatStateSnapshot struct {
	Messages []struct {
		Text   string `json:"text"`
		Sender string `json:"sender"`
	} `json:"messages"`
	Participants []struct {
		Slug   string `json:"slug"`
		Name   string `json:"name"`
		Online bool   `json:"online"`
		Status string `json:"status"`
	} `json:"participants"`
	OnlineCount int    `json:"onlineCount"`
	Busy        bool   `json:"busy"`
	RosterError string `json:"rosterError"`
	RoomName    string `json:"roomName"`
	SnowEnabled bool   `json:"snowEnabled"`
}

func fetchChatState(t *testing.T, base string) chatStateSnapshot {
	t.Helper()
	resp, err := http.Get(base + "/api/state")
	if err != nil {
		t.Fatalf("GET /api/state: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(resp.Body)
		t.Fatalf("GET /api/state = %d %s", resp.StatusCode, raw)
	}
	var out chatStateSnapshot
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatalf("decode state: %v", err)
	}
	return out
}

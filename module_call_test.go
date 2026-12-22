package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"testing"
	"time"
)

func TestParseCallToken(t *testing.T) {
	cases := []struct {
		name       string
		reply      string
		wantClean  string
		wantAction string
		wantParams map[string]any
	}{
		{"无标记", "有空。", "有空。", "", nil},
		{"带参数", "有空。\n<<call:join {\"group\":\"12345\"}>>", "有空。", "join", map[string]any{"group": "12345"}},
		{"无参数", "好。\n<<call:sync>>", "好。", "sync", nil},
		{"参数坏了不执行", "好。\n<<call:join {oops}>>", "好。\n<<call:join {oops}>>", "", nil},
		{"不是最后一行不执行", "<<call:join>>\n好。", "<<call:join>>\n好。", "", nil},
		{"只有标记不执行", "<<call:join>>", "<<call:join>>", "", nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			clean, action, params := parseCallToken(c.reply)
			if clean != c.wantClean || action != c.wantAction {
				t.Fatalf("得到 clean=%q action=%q", clean, action)
			}
			if c.wantParams == nil {
				if params != nil {
					t.Fatalf("不该有参数：%v", params)
				}
				return
			}
			for k, v := range c.wantParams {
				if params[k] != v {
					t.Fatalf("参数 %s=%v，应为 %v", k, params[k], v)
				}
			}
		})
	}
}

// TestCallTokenActionThenReply 覆盖 P5 收尾的动作链路：
// 回复末尾带 <<call:join ...>> 时，先调一次 run 执行动作（收回注册建议 → 生成待审批实例），
// 再把去掉标记的正文回传模组一次。
func TestCallTokenActionThenReply(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}

	kernel := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":    true,
			"id":    "hub-2",
			"reply": "我去群里说。\n<<call:join {\"group\":\"12345\"}>>",
		})
	}))
	defer kernel.Close()
	st.SetKernelURL(kernel.URL)

	var mu sync.Mutex
	var runs []map[string]any
	module := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]any
		_ = json.NewDecoder(r.Body).Decode(&payload)
		mu.Lock()
		runs = append(runs, payload)
		mu.Unlock()
		if payload["action"] == "join" {
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "register": []map[string]any{
				{"kind": "msg", "local": "12345", "name": "家人群"},
			}})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	}))
	defer module.Close()

	dir := filepath.Join(root, "modules", "act")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := `{"app":"0.7.0","id":"act","name":"动作模组","version":"0.1.0",
		"entry":"x.cmd","registration":"approval",
		"functions":[{"key":"msg","name":"发消息","aggregate":{"windowMs":60,"maxBatch":20}}]}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(module.URL)
	port, _ := strconv.Atoi(u.Port())
	st.ports.set("act", port)

	st.enqueueModuleEvent("act", "动作模组", "msg", "msg:g1", "e1", ActorUser, "拉我进群", "", 1, "", "module", "演示群", "")
	time.Sleep(400 * time.Millisecond)

	mu.Lock()
	got := append([]map[string]any(nil), runs...)
	mu.Unlock()
	if len(got) != 2 {
		t.Fatalf("应依次收到动作与正文两次 run，实际 %d：%+v", len(got), got)
	}
	if got[0]["action"] != "join" {
		t.Fatalf("第一次应是动作：%+v", got[0])
	}
	params, _ := got[0]["params"].(map[string]any)
	if params["group"] != "12345" {
		t.Fatalf("动作参数丢了：%+v", params)
	}
	if got[1]["reply"] != "我去群里说。" {
		t.Fatalf("回传正文应去掉动作标记：%+v", got[1])
	}
	refs, _ := got[1]["references"].([]any)
	if len(refs) != 1 {
		t.Fatalf("回传引用不对：%+v", refs)
	}

	// 注册建议应落成待审批实例（approval 清单）。
	raw, err := os.ReadFile(filepath.Join(dir, "functions.json"))
	if err != nil {
		t.Fatalf("没有生成实例清单：%v", err)
	}
	var fn functionFile
	if err := json.Unmarshal(raw, &fn); err != nil {
		t.Fatal(err)
	}
	if len(fn.Instances) != 1 || fn.Instances[0].ID != "msg:12345" || fn.Instances[0].Status != "pending" {
		t.Fatalf("注册建议没落成待审批：%+v", fn.Instances)
	}
}

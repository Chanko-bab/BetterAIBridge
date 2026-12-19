package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// P6 硬化 H3：429 真机压测。起真 socket（网关 mux + 内核），10 秒内把同一
// 「模组|实例」打到 120 条以上，确认：
//   - 超出的返回 429，hub 不落行；
//   - /health 仍 200（豁免在限流判断之前）；
//   - 网关不会因为内核慢而卡死（并发健康检查一直有响应）。

func newPressureKernel(t *testing.T, st *Store, root string) (*Kernel, *httptest.Server) {
	t.Helper()
	agentDir := filepath.Join(root, "agents", "agent-x")
	if err := os.MkdirAll(agentDir, 0o755); err != nil {
		t.Fatal(err)
	}
	k := &Kernel{
		agentDir: agentDir,
		agent:    Agent{Slug: "agent-x", Name: "库蓉"},
		hub:      NewHub(agentDir),
		mem:      NewMemStore(agentDir),
	}
	srv := httptest.NewServer(http.HandlerFunc(k.handleModuleEvent))
	st.SetKernelURL(srv.URL)
	return k, srv
}

func TestGateway429Pressure(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	seedEventModule(t, st)
	k, kernelSrv := newPressureKernel(t, st, root)
	defer kernelSrv.Close()

	gw := httptest.NewServer(st.gatewayMux())
	defer gw.Close()
	client := &http.Client{Timeout: 5 * time.Second}

	const total = 200
	var okN, tooMany, other atomic.Int64
	var maxReq atomic.Int64 // 纳秒
	var wg sync.WaitGroup
	start := time.Now()

	post := func(i int) {
		body := fmt.Sprintf(`{"instance":"msg:g1","actor":"user","text":"压测第 %d 条"}`, i)
		req, _ := http.NewRequest(http.MethodPost, gw.URL+"/v1/modules/event", bytes.NewReader([]byte(body)))
		req.Header.Set(moduleGatewayHeader, ModuleToken())
		req.Header.Set(moduleHeader, "evt")
		req.Header.Set("Content-Type", "application/json")
		t0 := time.Now()
		resp, err := client.Do(req)
		d := time.Since(t0).Nanoseconds()
		for {
			cur := maxReq.Load()
			if d <= cur || maxReq.CompareAndSwap(cur, d) {
				break
			}
		}
		if err != nil {
			other.Add(1)
			return
		}
		defer resp.Body.Close()
		switch resp.StatusCode {
		case http.StatusOK:
			okN.Add(1)
		case http.StatusTooManyRequests:
			tooMany.Add(1)
		default:
			other.Add(1)
		}
	}

	// 并发健康检查：压测期间每 10ms 打一次 /health，记录是否有失败/变慢。
	stopHealth := make(chan struct{})
	var healthChecks, healthBad atomic.Int64
	var maxHealth atomic.Int64
	var hwg sync.WaitGroup
	hwg.Add(1)
	go func() {
		defer hwg.Done()
		for {
			select {
			case <-stopHealth:
				return
			default:
			}
			req, _ := http.NewRequest(http.MethodGet, gw.URL+"/health", nil)
			req.Header.Set(moduleGatewayHeader, ModuleToken())
			t0 := time.Now()
			resp, err := client.Do(req)
			d := time.Since(t0).Nanoseconds()
			healthChecks.Add(1)
			if err != nil || resp.StatusCode != http.StatusOK {
				healthBad.Add(1)
				if resp != nil {
					resp.Body.Close()
				}
			} else {
				resp.Body.Close()
			}
			for {
				cur := maxHealth.Load()
				if d <= cur || maxHealth.CompareAndSwap(cur, d) {
					break
				}
			}
			time.Sleep(10 * time.Millisecond)
		}
	}()

	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := g; i < total; i += 8 {
				post(i)
			}
		}(g)
	}
	wg.Wait()
	close(stopHealth)
	hwg.Wait()
	elapsed := time.Since(start)

	if elapsed > 30*time.Second {
		t.Fatalf("压测耗时 %v，网关可能卡死", elapsed)
	}
	if other.Load() != 0 {
		t.Fatalf("出现非 200/429 响应：%d", other.Load())
	}
	if okN.Load()+tooMany.Load() != total {
		t.Fatalf("响应数对不上：ok=%d 429=%d", okN.Load(), tooMany.Load())
	}
	if okN.Load() < 120 {
		t.Fatalf("10 秒内应至少放行 120 条，实际 %d", okN.Load())
	}
	if tooMany.Load() == 0 {
		t.Fatalf("200 条应触发 429，实际 0")
	}
	if got := len(k.hub.Recent(1000)); int64(got) != okN.Load() {
		t.Fatalf("hub 行数应等于放行数：hub=%d ok=%d", got, okN.Load())
	}
	if healthChecks.Load() < 5 {
		t.Fatalf("健康检查次数太少：%d", healthChecks.Load())
	}
	if healthBad.Load() != 0 {
		t.Fatalf("压测期间 /health 失败 %d 次", healthBad.Load())
	}
	if maxHealth.Load() > int64(2*time.Second) {
		t.Fatalf("/health 最慢 %v，超过 2s", time.Duration(maxHealth.Load()))
	}
	if maxReq.Load() > int64(5*time.Second) {
		t.Fatalf("单条事件最慢 %v，超过 5s", time.Duration(maxReq.Load()))
	}

	mv := st.metricsSnapshot("evt", "演示")
	if mv.Events != total || mv.Rejected != tooMany.Load() {
		t.Fatalf("指标对不上：%+v（429=%d）", mv, tooMany.Load())
	}
	t.Logf("压测完成：ok=%d 429=%d 用时=%v hub=%d health=%d 次（最慢 %v）单条最慢 %v",
		okN.Load(), tooMany.Load(), elapsed.Round(time.Millisecond),
		len(k.hub.Recent(1000)), healthChecks.Load(),
		time.Duration(maxHealth.Load()).Round(time.Millisecond),
		time.Duration(maxReq.Load()).Round(time.Millisecond))

	// 429 响应体应说清楚原因（给模组作者看，不落 hub 正文）。
	extra, _ := http.NewRequest(http.MethodPost, gw.URL+"/v1/modules/event",
		strings.NewReader(`{"instance":"msg:g1","actor":"user","text":"再来一条"}`))
	extra.Header.Set(moduleGatewayHeader, ModuleToken())
	extra.Header.Set(moduleHeader, "evt")
	extra.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(extra)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("超额后应继续 429，实际 %d", resp.StatusCode)
	}
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	if msg, _ := out["error"].(string); !strings.Contains(msg, "每分钟") {
		t.Fatalf("429 文案没说清额度：%q", msg)
	}
}

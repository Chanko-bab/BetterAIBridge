package main

import (
	"fmt"
	"net/http"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

// module_lifecycle.go：自动停止、启用事务与删除智能体后的引用清理。

// moduleReadyTimeout 可被测试缩短；协议 2 启动后必须在此时间内 /health 200。
var moduleReadyTimeout = 8 * time.Second

// stopModuleProcessTree 可被测试替换；默认是强制结束进程树。
var stopModuleProcessTree = func(pid int) error {
	cmd := exec.Command("taskkill", "/PID", fmt.Sprint(pid), "/T", "/F")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return cmd.Run()
}

// waitModuleReady 等协议 2 模组的 /health 返回 200；未就绪的进程不算启用成功。
func (s *Store) waitModuleReady(id string, timeout time.Duration) error {
	port := s.ports.get(id)
	if port <= 0 {
		return fmt.Errorf("模组「%s」没有可用端口", id)
	}
	deadline := time.Now().Add(timeout)
	client := &http.Client{Timeout: 500 * time.Millisecond}
	url := fmt.Sprintf("http://127.0.0.1:%d/health", port)
	last := "没有响应"
	for time.Now().Before(deadline) {
		req, err := http.NewRequest(http.MethodGet, url, nil)
		if err == nil {
			req.Header.Set(moduleGatewayHeader, ModuleToken())
			req.Header.Set(moduleHeader, id)
			resp, err := client.Do(req)
			if err == nil {
				resp.Body.Close()
				if resp.StatusCode == http.StatusOK {
					return nil
				}
				last = fmt.Sprintf("HTTP %d", resp.StatusCode)
			} else {
				last = err.Error()
			}
		}
		time.Sleep(120 * time.Millisecond)
	}
	return fmt.Errorf("模组「%s」启动后未就绪（health 检查失败：%s）", id, last)
}

// pruneModuleIdentities 剔除已不再属于该模组的宿主身份绑定。
// valid 为空时从当前绑定重新计算（绑定类主人 / 共享类成员）。
func (s *Store) pruneModuleIdentities(id string, valid []string) {
	if valid == nil {
		if m, err := s.getModule(id); err == nil {
			valid = moduleParticipants(m, s.loadBindings()[id])
		}
	}
	allowed := map[string]bool{}
	for _, slug := range valid {
		allowed["agent:"+slug] = true
		allowed["user:"+slug] = true
	}
	list := s.loadModuleIdentities(id)
	if len(list) == 0 {
		return
	}
	out := list[:0]
	for _, it := range list {
		if allowed[it.HostRef] {
			out = append(out, it)
		}
	}
	if len(out) != len(list) {
		_ = s.saveModuleIdentities(id, out)
	}
}

// cleanupDeletedAgent 在智能体已从索引删除后清掉模组引用，并自动停用无人可用的模组。
func (s *Store) cleanupDeletedAgent(slug string) error {
	bindings := s.loadBindings()
	changed := false
	stopIDs := map[string]bool{}
	for id, b := range bindings {
		if b.Agent == slug {
			b.Agent = ""
			b.Enabled = false
			b.Permissions = nil
			bindings[id] = b
			changed = true
			stopIDs[id] = true
			continue
		}
		if containsSlug(b.Members, slug) {
			keep := make([]string, 0, len(b.Members))
			for _, m := range b.Members {
				if m != slug {
					keep = append(keep, m)
				}
			}
			b.Members = keep
			if len(keep) == 0 && b.Enabled {
				b.Enabled = false
				stopIDs[id] = true
			}
			bindings[id] = b
			changed = true
		}
	}
	var firstErr error
	if changed {
		if err := s.saveBindings(bindings); err != nil {
			return err
		}
	}
	for id := range stopIDs {
		if err := s.StopModule(id); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	for id, b := range bindings {
		if m, err := s.getModule(id); err == nil && m.Class() == ClassSharedCoexist {
			presence := intersect(b.Members, s.readPresence(id, b.Members))
			if err := s.writePresence(id, presence); err != nil && firstErr == nil {
				firstErr = err
			}
		}
	}
	for id := range bindings {
		s.pruneModuleIdentities(id, nil)
	}
	if err := s.pruneGateAdopters(); err != nil && firstErr == nil {
		firstErr = err
	}
	return firstErr
}

// EnableModule 是模组页唯一「启用」入口：启用并拉起进程，只有 health 通过才算成功。
// 失败时完整回滚启用位、门占用、运行记录与进程，不留“已启用但没运行”。
func (s *AppService) EnableModule(id string) (ModuleView, error) {
	unlock, err := s.store.lockLifecycle()
	if err != nil {
		return ModuleView{}, err
	}
	defer unlock()
	target := s.startSlugFor(id)
	m, err := s.store.getModule(id)
	if err != nil {
		return ModuleView{}, err
	}
	if target == "" && !(m.Class() == ClassUnbound && len(m.Gates) > 0) {
		return ModuleView{}, fmt.Errorf("当前没有智能体")
	}
	if err := s.store.SetModuleEnabled(id, true, target); err != nil {
		return ModuleView{}, err
	}
	v, err := s.store.StartModule(id, target)
	if err != nil {
		// 新协议必须等 health；旧开发样例起不来时也回滚，避免二段状态。
		_ = s.store.StopModule(id)
		_ = s.store.SetModuleEnabled(id, false, target)
		return ModuleView{}, fmt.Errorf("启用失败：%w", err)
	}
	s.NotifyNanny()
	return v, nil
}

// DisableModule 停进程、释放门占用并置为未启用。
func (s *AppService) DisableModule(id string) error {
	unlock, err := s.store.lockLifecycle()
	if err != nil {
		return err
	}
	defer unlock()
	if err := s.store.SetModuleEnabled(id, false, ""); err != nil {
		return err
	}
	s.NotifyNanny()
	return nil
}

func containsDeleted(binding ModuleBinding, slug string) bool {
	return strings.TrimSpace(binding.Agent) == slug || containsSlug(binding.Members, slug)
}

package main

// archive_service.go — 存档相关的 AppService 方法：导出（带进度/冷却）、预检、导入。
// 进度用轮询读取，不依赖 Wails 事件：导出一个 GB 级包时前端每 300ms 读一次。

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// ImportResult 是给前端的导入结果：新智能体 + 报告。
type ImportResult struct {
	Agent             AgentView          `json:"agent"`
	Report            ImportReport       `json:"report"`
	PersonaCorrection *PersonaCorrection `json:"personaCorrection,omitempty"`
}

var archiveProgressState = struct {
	sync.Mutex
	p ArchiveProgress
}{}

func setArchiveProgress(p ArchiveProgress) {
	archiveProgressState.Lock()
	archiveProgressState.p = p
	archiveProgressState.Unlock()
}

// ArchiveProgress 返回当前导出/导入进度，前端轮询用。
func (s *AppService) ArchiveProgress() ArchiveProgress {
	archiveProgressState.Lock()
	defer archiveProgressState.Unlock()
	return archiveProgressState.p
}

// archiveExportCooldown 是同一智能体两次导出之间的最短间隔：5 分钟内不能
// 二次导出。只在 AppService（用户实际走的导出入口）上强制，Store 层的
// ExportAgentArchive 不做限制，避免误伤批量备份与既有测试。
const archiveExportCooldown = 5 * time.Minute

// archiveExportClock 可在测试里替换，用来推进冷却时间。
var archiveExportClock = time.Now

// archiveExportGate 记录每个智能体最近一次导出占位的时间（键是「数据根|slug」，
// 不同数据根互不影响）。开始导出时就占位，失败时撤销，所以并发双击也只会
// 有一个真正打包。成功后时间戳另存到数据根的 archive_export_gate.json，重启
// BAB主页后仍能拦住 5 分钟内的二次导出。
var archiveExportGate = struct {
	sync.Mutex
	last map[string]time.Time
}{last: map[string]time.Time{}}

// archiveExportGateFile 放在数据根，绝不放进智能体目录，因此不会被收进存档。
const archiveExportGateFile = "archive_export_gate.json"

func archiveExportGatePath(root string) string {
	return filepath.Join(root, archiveExportGateFile)
}

// archiveExportGateKey 用数据根 + slug 做键：同一进程里不同数据根（例如测试
// 各自 temp store）不会串冷却；同一数据根换一个 Store/AppService 仍共享。
func archiveExportGateKey(root, slug string) string {
	return filepath.Clean(root) + "|" + slug
}

// archiveExportGateDoc 是 archive_export_gate.json 的内容：每个 slug 上次成功
// 导出的时间（RFC3339Nano）。文件损坏/不存在按「没有记录」处理，不阻断导出；
// 进程内占位仍会兜住同一进程的并发。
type archiveExportGateDoc struct {
	Last map[string]time.Time `json:"last"`
}

// readArchiveExportGate 读数据根里的冷却时间戳；读不到或格式坏时返回空表。
func readArchiveExportGate(root string) map[string]time.Time {
	out := map[string]time.Time{}
	raw, err := os.ReadFile(archiveExportGatePath(root))
	if err != nil {
		return out
	}
	var doc archiveExportGateDoc
	if json.Unmarshal(raw, &doc) != nil || doc.Last == nil {
		return out
	}
	for slug, at := range doc.Last {
		if !at.IsZero() {
			out[slug] = at
		}
	}
	return out
}

// writeArchiveExportGate 把时间戳原子写回数据根（先写 .tmp 再改名）。
func writeArchiveExportGate(root string, last map[string]time.Time) error {
	raw, err := json.MarshalIndent(archiveExportGateDoc{Last: last}, "", "  ")
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	path := archiveExportGatePath(root)
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

// archiveExportWaitText 把剩余冷却时间写成「4 分 30 秒」这样的人话。
func archiveExportWaitText(d time.Duration) string {
	sec := int64((d + time.Second - 1) / time.Second)
	if sec < 1 {
		sec = 1
	}
	mins := sec / 60
	sec %= 60
	switch {
	case mins > 0 && sec > 0:
		return fmt.Sprintf("%d 分 %d 秒", mins, sec)
	case mins > 0:
		return fmt.Sprintf("%d 分钟", mins)
	default:
		return fmt.Sprintf("%d 秒", sec)
	}
}

// ExportAgentArchive 打包并返回 .babpak 路径。includeKey=false 是默认口径；
// 导出范围固定为备份口径（core+chat+assets，不带观测数据），不再有模板导出
// 或分组选项。同一智能体 5 分钟内不能二次导出，超限时返回可读的错误文案。
// 冷却时间戳持久化在数据根 archive_export_gate.json（不在 agent 目录/存档里）：
// 每次导出开始都先读盘，重启BAB主页也绕不过去；成功才写盘，失败撤销占位。
func (s *AppService) ExportAgentArchive(slug string, includeKey bool) (string, error) {
	slug = strings.TrimSpace(slug)
	if slug == "" {
		return "", fmt.Errorf("没有指定智能体")
	}
	a, err := s.store.Get(slug)
	if err != nil {
		return "", err
	}
	root := s.store.Root
	key := archiveExportGateKey(root, slug)
	now := archiveExportClock()
	archiveExportGate.Lock()
	// 每次开始都从数据根读一次（启动/首次导出时自然读到；另一进程或手动改过
	// 文件也能立刻生效）；再与进程内占位取较晚者，避免占用中的并发请求漏过。
	last := readArchiveExportGate(root)[slug]
	if mem, ok := archiveExportGate.last[key]; ok && mem.After(last) {
		last = mem
	}
	if !last.IsZero() {
		if remain := archiveExportCooldown - now.Sub(last); remain > 0 {
			archiveExportGate.Unlock()
			setArchiveProgress(ArchiveProgress{Phase: "error"})
			return "", fmt.Errorf("「%s」刚刚导出过存档，%s内不能重复导出，请 %s后再试", a.Name, archiveExportWaitText(archiveExportCooldown), archiveExportWaitText(remain))
		}
	}
	archiveExportGate.last[key] = now
	archiveExportGate.Unlock()

	opts := ArchiveExportOptions{IncludeKey: includeKey, Groups: append([]string(nil), backupArchiveGroups...)}
	setArchiveProgress(ArchiveProgress{Phase: "start", Total: 1})
	path, _, err := s.store.ExportAgentArchive(slug, opts, setArchiveProgress)
	if err != nil {
		// 失败撤销进程内占位；盘上的成功时间戳不动（之前若成功过仍按它算冷却）。
		archiveExportGate.Lock()
		if mem, ok := archiveExportGate.last[key]; ok && mem.Equal(now) {
			delete(archiveExportGate.last, key)
		}
		archiveExportGate.Unlock()
		setArchiveProgress(ArchiveProgress{Phase: "error"})
		return "", err
	}
	// 成功：保留占位，并把这次导出时间写到数据根。写盘失败不让已成功的导出
	// 变成失败（进程内占位仍然有效），只记一条调试日志。
	archiveExportGate.Lock()
	persisted := readArchiveExportGate(root)
	// 过期条目顺手清掉，文件不会无限增长。
	for k, at := range persisted {
		if now.Sub(at) >= archiveExportCooldown {
			delete(persisted, k)
		}
	}
	if prev, ok := persisted[slug]; !ok || now.After(prev) {
		persisted[slug] = now
		if werr := writeArchiveExportGate(root, persisted); werr != nil {
			debugLog(s.store, "archive export gate: persist %s: %v", slug, werr)
		}
	}
	archiveExportGate.Unlock()
	return path, nil
}

// PickArchive 让用户选一个存档并立刻预检。取消选择时返回 nil, nil。
func (s *AppService) PickArchive() (*ArchiveInfo, error) {
	if s.pickArchive == nil {
		return nil, fmt.Errorf("当前窗口不能导入存档")
	}
	path, err := s.pickArchive()
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(path) == "" {
		return nil, nil
	}
	info, err := s.store.InspectArchive(path)
	if err != nil {
		return nil, err
	}
	return &info, nil
}

// InspectArchivePath 给已经拿到路径的调用方（测试/命令行）用。
func (s *AppService) InspectArchivePath(path string) (ArchiveInfo, error) {
	return s.store.InspectArchive(path)
}

// ImportArchive 导入预检过的存档；返回新智能体与报告。导入前强制验证 API Key：
// 没有 Key、Key 无效或无法验证时直接失败，不会创建智能体，也不会写 setup.json。
func (s *AppService) ImportArchive(path string) (ImportResult, error) {
	return s.importArchiveValidated(path, nil)
}

// ImportArchiveWithDraft 导入存档，并在用户于纸面向导里改过字段时只应用改动过的键。
// patch 的键是 camelCase（name/gender/race/.../apiKey/avatarData 等）；空 patch 等于普通导入。
// 验证通过后如果 patch 应用失败，会把刚创建的新智能体回滚，不留下半成品。
func (s *AppService) ImportArchiveWithDraft(path string, patch map[string]string) (ImportResult, error) {
	return s.importArchiveValidated(path, patch)
}

// CompleteArchiveSetup 补全旧版「待补全」智能体的留白字段（名字/昵称/称呼/关系/Key）。
// 新导入不再产生 setup.json；这里只用于兼容修复升级前留下的旧智能体。
func (s *AppService) CompleteArchiveSetup(slug string, patch ArchiveProfilePatch) (AgentView, error) {
	a, err := s.store.CompleteImportedAgent(slug, patch)
	if err != nil {
		return AgentView{}, err
	}
	return s.agentView(a), nil
}

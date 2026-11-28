package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// 保姆是启动器这一侧的看护者，不是小脑、也不是聊天模型。
//
// 它只报「启动器看得见的事实」：内核起没起、模型配没配、记忆到没到该整理的
// 体积、模组进程是否还在、桥注册有没有问题、语音开关是否只是个空开关。
// 它不读聊天内容、不进提示词、不写记忆。
const (
	nannyLevelOK   = "ok"
	nannyLevelWarn = "warn"
	nannyLevelBad  = "bad"

	nannyMemoryBusyBytes = 450_000
	nannyLogWarnBytes    = 5 << 20
)

// NannyCheck is one line in the report.
type NannyCheck struct {
	ID     string `json:"id"`
	Level  string `json:"level"`
	Title  string `json:"title"`
	Detail string `json:"detail"`
}

// NannyReport is a snapshot; it is computed on demand and never stored.
type NannyReport struct {
	At      string       `json:"at"`
	Summary string       `json:"summary"`
	Checks  []NannyCheck `json:"checks"`
}

func (s *AppService) nannyDir() (string, error) {
	if s.slug == "" {
		return "", fmt.Errorf("只有控制面板能打开保姆")
	}
	return s.store.AgentDir(s.slug), nil
}

// NannyReport runs the cheap checks behind the 保姆窗口.
func (s *AppService) NannyReport() NannyReport {
	now := time.Now()
	report := NannyReport{At: now.Format(time.RFC3339), Checks: []NannyCheck{}}
	add := func(id, level, title, detail string) {
		report.Checks = append(report.Checks, NannyCheck{ID: id, Level: level, Title: title, Detail: detail})
	}

	dir, err := s.nannyDir()
	if err != nil {
		add("context", nannyLevelBad, "不在控制面板里", "保姆窗口需要从某个智能体的控制面板打开。")
		report.Summary = "看不到这个智能体的目录，先什么都不检查。"
		return report
	}

	info := s.RuntimeInfo()
	// 1. 内核
	switch {
	case info.KernelPort <= 0:
		add("kernel", nannyLevelBad, "内核没起来", "聊天、记忆、情绪都还没开始工作。先看服务页的错误。")
	case info.KernelState == "online":
		add("kernel", nannyLevelOK, "内核在线", fmt.Sprintf("端口 %d，模型 %s。", info.KernelPort, info.KernelModel))
	case info.KernelState == "no_key":
		add("kernel", nannyLevelOK, "内核在线", fmt.Sprintf("端口 %d 已经起来，只是还没填 Key；填了就能说话。", info.KernelPort))
	default:
		add("kernel", nannyLevelWarn, "内核状态不对", fmt.Sprintf("端口 %d 开着，但状态是 %s。", info.KernelPort, info.KernelState))
	}

	// 2. 模型
	cfg, cfgErr := s.GetLLMConfig()
	switch {
	case cfgErr != nil:
		add("model", nannyLevelWarn, "读不到模型配置", cfgErr.Error())
	case !info.KernelHasKey:
		add("model", nannyLevelWarn, "还没填 API Key", fmt.Sprintf("Base URL %s，模型 %s；填了 Key 才能真的说话。", cfg.BaseURL, cfg.Model))
	default:
		add("model", nannyLevelOK, "模型已配置", fmt.Sprintf("%s · %s", cfg.Model, cfg.BaseURL))
	}

	// 3. 记忆
	mem := NewMemStore(dir)
	stats := mem.Stats()
	switch {
	case stats.Files == 0:
		add("memory", nannyLevelOK, "还没有记忆", "聊过的话会按天记进 entity/memory。")
	case stats.Bytes >= nannyMemoryBusyBytes:
		add("memory", nannyLevelWarn, "记忆该整理了",
			fmt.Sprintf("%d 天 %d 行，%s；到 450 KB 就该让小脑压一次。", stats.Files, stats.Lines, humanBytes(stats.Bytes)))
	default:
		digest := mem.LatestDigest(200)
		detail := fmt.Sprintf("%d 天 %d 行，%s。", stats.Files, stats.Lines, humanBytes(stats.Bytes))
		if digest == "" {
			detail += "还没有摘要。"
		} else {
			detail += fmt.Sprintf("最近摘要 %d 字。", len([]rune(digest)))
		}
		add("memory", nannyLevelOK, "记忆在账上", detail)
	}

	// 4. 模组
	if mods, err := s.ListModules(); err == nil {
		running, dead := 0, 0
		for _, m := range mods {
			if !m.Running {
				continue
			}
			running++
			if m.PID > 0 && !pidAlive(m.PID) {
				dead++
			}
		}
		switch {
		case dead > 0:
			add("modules", nannyLevelBad, "有模组掉了",
				fmt.Sprintf("%d 个在跑，其中 %d 个进程已经不在了；去模组页看日志。", running, dead))
		case running > 0:
			add("modules", nannyLevelOK, "模组在跑", fmt.Sprintf("%d 个模组进程活着。", running))
		default:
			add("modules", nannyLevelOK, "没有模组在跑", "装了的模组都在休息。")
		}
	}

	// 5. 桥
	catalog := s.BridgeCatalog()
	if catalog != nil {
		if issues, ok := catalog["issues"].([]BridgeIssue); ok && len(issues) > 0 {
			first := issues[0]
			detail := fmt.Sprintf("%d 条声明不合法；第一条：%s %s。模组桥还没接，现在只做登记和校验。", len(issues), first.Module, first.Message)
			for _, issue := range issues[1:] {
				if len([]rune(detail)) > 120 {
					break
				}
				detail = strings.TrimSuffix(detail, "。") + "；" + issue.Module + " " + issue.Message + "。"
			}
			add("bridge", nannyLevelWarn, "桥注册有问题", detail)
		} else {
			add("bridge", nannyLevelOK, "桥登记正常", "内置功能齐全，模组声明没有冲突。")
		}
	}

	// 6. 语音
	voice := loadVoiceConfig(dir)
	if voice.Enabled {
		add("voice", nannyLevelWarn, "语音只是个开关",
			"你开了语音，但 TTS / ASR 引擎还没接进来，现在不会出声。")
	} else {
		add("voice", nannyLevelOK, "语音关着", "没开语音，不会打扰。")
	}

	// 7. 日志
	if file, err := os.Open(filepath.Join(s.store.Root, "debug.log")); err == nil {
		if info, statErr := file.Stat(); statErr == nil && info.Size() > nannyLogWarnBytes {
			add("logs", nannyLevelWarn, "日志有点大",
				fmt.Sprintf("debug.log 已经 %s，必要时可以清一下。", humanBytes(info.Size())))
		}
		_ = file.Close()
	}

	bad, warn := 0, 0
	for _, c := range report.Checks {
		switch c.Level {
		case nannyLevelBad:
			bad++
		case nannyLevelWarn:
			warn++
		}
	}
	switch {
	case bad > 0:
		report.Summary = fmt.Sprintf("%d 件要处理，%d 件留意。", bad, warn)
	case warn > 0:
		report.Summary = fmt.Sprintf("都还转着，有 %d 件可以留意。", warn)
	default:
		report.Summary = "都还正常，没发现要处理的。"
	}
	return report
}

// OpenNannyWindow asks the agent window to show the 保姆 window.
func (s *AppService) OpenNannyWindow() error {
	if s.onNannyWindow == nil {
		return fmt.Errorf("当前窗口不能打开保姆")
	}
	s.onNannyWindow()
	return nil
}

func humanBytes(n int64) string {
	switch {
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.1f KB", float64(n)/(1<<10))
	default:
		return fmt.Sprintf("%d B", n)
	}
}

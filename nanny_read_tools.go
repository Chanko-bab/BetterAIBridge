package main

// 职责：保姆只读工具的函数声明与参数分发（list_dir / read_file / search_files）。
// 边界：工具只能经 nannyReader 读两个根；这里不写盘、不执行命令、不调模型。

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
)

func nannyReadToolDefs() []map[string]any {
	return []map[string]any{
		nannyToolDef("list_dir",
			"列出一个允许根内的目录。path 用虚拟路径 program、program/子目录、agent 或 agent/子目录；depth 为 1~3，默认 1。",
			map[string]any{
				"path":  map[string]any{"type": "string", "description": "虚拟路径：program/... 或 agent/..."},
				"depth": map[string]any{"type": "integer", "description": "展开层数 1~3，默认 1"},
			}, "path"),
		nannyToolDef("read_file",
			"分段读一个文本文件（返回带行号的内容）。先看 list_dir/search_files 的结果再决定读哪个文件；文件很长时用 start_line 接着读。二进制、密钥文件不读，密钥字段显示为 [已隐藏]。",
			map[string]any{
				"path":       map[string]any{"type": "string", "description": "虚拟路径：program/... 或 agent/..."},
				"start_line": map[string]any{"type": "integer", "description": "从第几行开始读（从 1 起，默认 1）"},
				"max_lines":  map[string]any{"type": "integer", "description": "本次最多读多少行（默认 200，最大 500）"},
			}, "path"),
		nannyToolDef("search_files",
			"在允许根内按关键词搜索文本文件（不区分大小写），返回 虚拟路径:行号: 行内容。path 可以是 program、program/子目录、agent 或 agent/子目录；max_hits 默认 30，最大 50。",
			map[string]any{
				"path":     map[string]any{"type": "string", "description": "虚拟路径：program/... 或 agent/..."},
				"query":    map[string]any{"type": "string", "description": "要找的关键词（不区分大小写）"},
				"max_hits": map[string]any{"type": "integer", "description": "最多返回多少条命中，默认 30，最大 50"},
			}, "path", "query"),
	}
}

func nannyToolDef(name, description string, properties map[string]any, required ...string) map[string]any {
	params := map[string]any{
		"type":       "object",
		"properties": properties,
	}
	if len(required) > 0 {
		params["required"] = required
	}
	return map[string]any{
		"type": "function",
		"function": map[string]any{
			"name":        name,
			"description": description,
			"parameters":  params,
		},
	}
}

func decodeNannyToolArgs(raw string, dst any) error {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		raw = "{}"
	}
	if err := json.Unmarshal([]byte(raw), dst); err != nil {
		return fmt.Errorf("参数不是合法 JSON：%w", err)
	}
	return nil
}

// callNannyReadTool 永远返回一段文本（成功结果或中文错误说明），让模型可以自行纠正。
func callNannyReadTool(ctx context.Context, reader *nannyReader, name, rawArgs string) string {
	if reader == nil {
		return "读取失败：只读工具没装好。"
	}
	switch strings.TrimSpace(name) {
	case "list_dir":
		var args struct {
			Path  string `json:"path"`
			Depth int    `json:"depth"`
		}
		if err := decodeNannyToolArgs(rawArgs, &args); err != nil {
			return "读取失败：" + err.Error()
		}
		out, err := reader.listDir(ctx, args.Path, args.Depth)
		if err != nil {
			return "读取失败：" + err.Error()
		}
		return out
	case "read_file":
		var args struct {
			Path      string `json:"path"`
			StartLine int    `json:"start_line"`
			MaxLines  int    `json:"max_lines"`
		}
		if err := decodeNannyToolArgs(rawArgs, &args); err != nil {
			return "读取失败：" + err.Error()
		}
		out, err := reader.readFile(ctx, args.Path, args.StartLine, args.MaxLines)
		if err != nil {
			return "读取失败：" + err.Error()
		}
		return out
	case "search_files":
		var args struct {
			Path    string `json:"path"`
			Query   string `json:"query"`
			MaxHits int    `json:"max_hits"`
		}
		if err := decodeNannyToolArgs(rawArgs, &args); err != nil {
			return "读取失败：" + err.Error()
		}
		out, err := reader.searchFiles(ctx, args.Path, args.Query, args.MaxHits)
		if err != nil {
			return "读取失败：" + err.Error()
		}
		return out
	default:
		return fmt.Sprintf("没有这个只读工具：%s。可用的只有 list_dir、read_file、search_files。", name)
	}
}

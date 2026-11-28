package main

import (
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// ModuleRequires is the optional "what must exist on this machine" block in
// module.json. Everything here is declared by the module author; the launcher
// only checks it, it never installs anything.
type ModuleRequires struct {
	Python      string   `json:"python,omitempty"`
	Node        string   `json:"node,omitempty"`
	Executables []string `json:"executables,omitempty"`
	Ports       []int    `json:"ports,omitempty"`
	Files       []string `json:"files,omitempty"`
}

// ModuleRequirement is one checked line shown before install and before start.
type ModuleRequirement struct {
	Kind     string `json:"kind"` // python / node / exe / port / file
	Name     string `json:"name"` // executable name, port number, relative path
	Need     string `json:"need,omitempty"`
	Have     string `json:"have,omitempty"`
	OK       bool   `json:"ok"`
	Blocking bool   `json:"blocking"`
	Message  string `json:"message,omitempty"`
	Hint     string `json:"hint,omitempty"`
}

type requireReport struct {
	Items    []ModuleRequirement
	Blocking []string
}

func (r requireReport) blockingSummary() string {
	if len(r.Blocking) == 0 {
		return ""
	}
	return strings.Join(r.Blocking, "；")
}

func entryInterpreter(entry string) string {
	switch strings.ToLower(filepath.Ext(strings.TrimSpace(entry))) {
	case ".py":
		return "python"
	case ".js", ".mjs", ".cjs":
		return "node"
	case ".ps1":
		return "powershell"
	case ".sh":
		return "bash"
	}
	return ""
}

// checkModuleRequires inspects the machine. A missing interpreter or
// executable blocks the install; a busy port or a not-yet-created runtime file
// only warns. Results are cached per call so `python --version` runs once.
type reqProbe struct {
	versions map[string]string
	missing  map[string]bool
}

func newReqProbe() *reqProbe {
	return &reqProbe{versions: map[string]string{}, missing: map[string]bool{}}
}

func (p *reqProbe) version(bin string) (string, bool) {
	if v, ok := p.versions[bin]; ok {
		return v, v != ""
	}
	if p.missing[bin] {
		return "", false
	}
	path, err := exec.LookPath(bin)
	if err != nil {
		p.missing[bin] = true
		p.versions[bin] = ""
		return "", false
	}
	out, err := exec.Command(path, "--version").Output()
	if err != nil {
		// Some tools print the version on stderr; retry once with CombinedOutput.
		out, err = exec.Command(path, "--version").CombinedOutput()
	}
	text := strings.TrimSpace(string(out))
	if err != nil && text == "" {
		p.missing[bin] = true
		return "", false
	}
	p.versions[bin] = text
	return text, true
}

func parseVersion(text string) []int {
	var digits []int
	current := ""
	flush := func() {
		if current == "" {
			return
		}
		n, err := strconv.Atoi(current)
		if err == nil {
			digits = append(digits, n)
		}
		current = ""
	}
	for _, r := range text {
		if r >= '0' && r <= '9' {
			current += string(r)
			continue
		}
		flush()
		if len(digits) >= 3 {
			break
		}
	}
	flush()
	return digits
}

// versionAtLeast compares "3.12.1" against a requirement like ">=3.10" or
// "3.10". Missing segments count as zero, so 3.10 satisfies >=3.10.0.
func versionAtLeast(have string, need string) bool {
	need = strings.TrimSpace(need)
	need = strings.TrimPrefix(need, ">=")
	need = strings.TrimPrefix(need, "=")
	need = strings.TrimSpace(need)
	if need == "" {
		return true
	}
	h := parseVersion(have)
	w := parseVersion(need)
	if len(h) == 0 {
		return false
	}
	for i := 0; i < len(w); i++ {
		hv := 0
		if i < len(h) {
			hv = h[i]
		}
		if hv != w[i] {
			return hv > w[i]
		}
	}
	return true
}

func checkModuleRequires(dir string, m ModuleManifest) requireReport {
	report := requireReport{}
	probe := newReqProbe()

	add := func(item ModuleRequirement) {
		report.Items = append(report.Items, item)
		if !item.OK && item.Blocking {
			report.Blocking = append(report.Blocking, item.Message)
		}
	}

	interpreter := entryInterpreter(m.Entry)
	if m.Requires != nil {
		if strings.TrimSpace(m.Requires.Python) != "" && interpreter != "python" {
			interpreter = "python"
		}
	}

	if interpreter == "python" || (m.Requires != nil && strings.TrimSpace(m.Requires.Python) != "") {
		need := ""
		if m.Requires != nil {
			need = strings.TrimSpace(m.Requires.Python)
		}
		have, ok := probe.version("python")
		item := ModuleRequirement{Kind: "python", Name: "python", Need: need, Have: have, OK: ok, Blocking: true}
		if !ok {
			item.Message = "这台机器上找不到 python"
			item.Hint = "装 Python 3.10+ 并勾选 Add to PATH，然后重试"
		} else if need != "" {
			item.OK = versionAtLeast(have, need)
			if !item.OK {
				item.Message = fmt.Sprintf("python 版本不够：需要 %s，现在是 %s", need, have)
				item.Hint = "升级 Python 后重试"
			}
		}
		add(item)
	}

	if m.Requires != nil && strings.TrimSpace(m.Requires.Node) != "" {
		need := strings.TrimSpace(m.Requires.Node)
		have, ok := probe.version("node")
		item := ModuleRequirement{Kind: "node", Name: "node", Need: need, Have: have, OK: ok, Blocking: true}
		if !ok {
			item.Message = "这台机器上找不到 node"
			item.Hint = "装 Node.js 18+ 后重试"
		} else if need != "" && !versionAtLeast(have, need) {
			item.OK = false
			item.Message = fmt.Sprintf("node 版本不够：需要 %s，现在是 %s", need, have)
			item.Hint = "升级 Node.js 后重试"
		}
		add(item)
	} else if interpreter == "node" {
		have, ok := probe.version("node")
		item := ModuleRequirement{Kind: "node", Name: "node", Have: have, OK: ok, Blocking: true}
		if !ok {
			item.Message = "入口是 .js，但这台机器上找不到 node"
			item.Hint = "装 Node.js 18+ 后重试"
		}
		add(item)
	}

	if m.Requires != nil {
		for _, name := range m.Requires.Executables {
			name = strings.TrimSpace(name)
			if name == "" {
				continue
			}
			_, err := exec.LookPath(name)
			item := ModuleRequirement{Kind: "exe", Name: name, OK: err == nil, Blocking: true}
			if err != nil {
				item.Message = "找不到可执行文件 " + name
				item.Hint = "安装它并把它加进 PATH，或改用包内自带的副本"
			}
			add(item)
		}
		for _, port := range m.Requires.Ports {
			if port <= 0 || port > 65535 {
				add(ModuleRequirement{Kind: "port", Name: strconv.Itoa(port), OK: false, Blocking: false, Message: fmt.Sprintf("端口 %d 不合法，已忽略", port)})
				continue
			}
			free := portFree(port)
			item := ModuleRequirement{Kind: "port", Name: strconv.Itoa(port), OK: free, Blocking: false}
			if !free {
				item.Message = fmt.Sprintf("端口 %d 已经被占用，模组可能起不来", port)
				item.Hint = "关掉占用端口的程序，或让模组作者改默认端口"
			}
			add(item)
		}
		for _, rel := range m.Requires.Files {
			rel = strings.TrimSpace(rel)
			if rel == "" {
				continue
			}
			target := filepath.Join(dir, filepath.FromSlash(rel))
			_, err := os.Stat(target)
			item := ModuleRequirement{Kind: "file", Name: rel, OK: err == nil, Blocking: false}
			if err != nil {
				item.Message = "包内缺少 " + rel + "，可能要到第一次运行才生成"
				item.Hint = "如果启动后报缺文件，重新下载完整包"
			}
			add(item)
		}
	}
	return report
}

func portFree(port int) bool {
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return false
	}
	_ = ln.Close()
	time.Sleep(1 * time.Millisecond)
	return true
}

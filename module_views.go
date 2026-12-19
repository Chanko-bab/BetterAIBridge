package main

// W4-T2：读模组包内的视图片段（views/<key>.html），只给已声明的视图，路径必须封闭在 views/ 下。

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const moduleViewMaxBytes = 512 << 10

var moduleViewKeyRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// ModuleViewHTML 读 views/<key>.html 的原文；key 只允许 [A-Za-z0-9_-]，且必须在清单里声明过。
func (s *Store) ModuleViewHTML(id, key string) (string, error) {
	id = strings.TrimSpace(id)
	key = strings.TrimSpace(key)
	if id == "" {
		return "", fmt.Errorf("模组 id 为空")
	}
	if !moduleViewKeyRe.MatchString(key) {
		return "", fmt.Errorf("视图 key 非法：%s", key)
	}
	m, err := s.getModule(id)
	if err != nil {
		return "", err
	}
	declared := false
	for _, v := range m.Views {
		if v.Key == key {
			declared = true
			break
		}
	}
	if !declared {
		return "", fmt.Errorf("未声明的视图：%s", key)
	}
	dir := filepath.Join(s.ModuleDir(id), "views")
	path := filepath.Join(dir, key+".html")
	clean := filepath.Clean(path)
	if clean != path || !strings.HasPrefix(clean, dir+string(os.PathSeparator)) {
		return "", fmt.Errorf("视图路径越界：%s", key)
	}
	st, err := os.Stat(clean)
	if err != nil {
		return "", fmt.Errorf("视图不存在：%s", key)
	}
	if st.IsDir() {
		return "", fmt.Errorf("视图是目录：%s", key)
	}
	if st.Size() > moduleViewMaxBytes {
		return "", fmt.Errorf("视图超过 %d 字节：%s", moduleViewMaxBytes, key)
	}
	raw, err := os.ReadFile(clean)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

// AppService.ModuleViewHTML 给前端 iframe/inline 读取视图片段用。
func (s *AppService) ModuleViewHTML(id, key string) (string, error) {
	return s.store.ModuleViewHTML(id, key)
}

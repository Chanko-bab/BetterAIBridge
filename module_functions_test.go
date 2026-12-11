package main

import (
	"os"
	"path/filepath"
	"testing"
)

func writeManifest(t *testing.T, body string) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestModuleFunctionsParse(t *testing.T) {
	dir := writeManifest(t, `{
		"id": "qq-bridge",
		"name": "QQ 桥",
		"version": "1.0.0",
		"functions": [
			{"key": " send ", "name": " 发消息 ", "endpoint": "RUN"},
			{"key": "detail", "name": "看详情", "endpoint": ""}
		]
	}`)
	m, err := readManifest(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(m.Functions) != 2 {
		t.Fatalf("functions=%d", len(m.Functions))
	}
	if m.Functions[0].Key != "send" || m.Functions[0].Name != "发消息" || m.Functions[0].Endpoint != "run" {
		t.Fatalf("归一化不对：%+v", m.Functions[0])
	}
	if m.Functions[1].Endpoint != "" {
		t.Fatalf("空 endpoint 应保持空：%+v", m.Functions[1])
	}
}

func TestModuleFunctionsRejectsBadEntries(t *testing.T) {
	cases := map[string]string{
		"缺 name":  `{"id":"a","name":"A","functions":[{"key":"k"}]}`,
		"key 重复": `{"id":"a","name":"A","functions":[{"key":"k","name":"1"},{"key":"k","name":"2"}]}`,
		"坏动词":    `{"id":"a","name":"A","functions":[{"key":"k","name":"1","endpoint":"delete"}]}`,
	}
	for label, body := range cases {
		dir := writeManifest(t, body)
		if _, err := readManifest(dir); err == nil {
			t.Fatalf("%s 应报错", label)
		}
	}
}

// 老包没有 functions 字段：照常读，功能表为空。
func TestModuleFunctionsOptional(t *testing.T) {
	dir := writeManifest(t, `{"id":"old","name":"旧包","version":"0.1.0"}`)
	m, err := readManifest(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(m.Functions) != 0 {
		t.Fatalf("旧包不该有功能表：%+v", m.Functions)
	}
}

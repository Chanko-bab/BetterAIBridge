package main

import (
	"strings"
	"testing"

	"encoding/json"
	"os"
)

func TestModuleInboundEntersInfoStoreAndDedupes(t *testing.T) {
	k := newTestKernel(t, "库容")
	events := []moduleReplyEvent{
		{ID: "m1", Kind: "user", Actor: "用户", Text: "用户原话：今晚做什么", At: "2026-12-25T21:03:49+08:00"},
		{ID: "m2", Kind: "member", Slug: "afeng", Name: "阿枫", Actor: "阿枫", Text: "阿枫说的话", At: "2026-12-25T21:03:50+08:00"},
		{ID: "m3", Kind: "member", Slug: k.slug, Name: k.agent.Name, Actor: k.agent.Name, Text: "我自己的旧回复"},
	}
	ids, err := k.ingestModuleEvents("minichat", "MiniChat", "chat:fixed", "pbab:minichat", k.slug, events)
	if err != nil {
		t.Fatal(err)
	}
	if ids["m1"] == "" || ids["m2"] == "" {
		t.Fatalf("用户/其他成员消息应入账并返回 Hub id：%+v", ids)
	}
	if ids["m3"] != "" {
		t.Fatalf("自己的旧回复不应重复入账：%+v", ids)
	}
	active := k.info.ActiveEntries()
	var userLines, memberLines, ownLines int
	for _, e := range active {
		if e.Project != "minichat" || e.Function != "MiniChat" {
			continue
		}
		switch e.Text {
		case "用户原话：今晚做什么":
			userLines++
			if e.Actor != ActorUser {
				t.Fatalf("用户行 Actor 应为用户角色：%+v", e)
			}
		case "阿枫说的话":
			memberLines++
			if e.Actor != "阿枫" {
				t.Fatalf("其他成员行应显示成员名字，不能写成“我”：%+v", e)
			}
		case "我自己的旧回复":
			ownLines++
		}
	}
	if userLines != 1 || memberLines != 1 || ownLines != 0 {
		t.Fatalf("信息统筹活动集不对：user=%d member=%d own=%d entries=%+v", userLines, memberLines, ownLines, active)
	}
	// 同一快照重复推、内核重启后再推：返回同一 Hub id，不重复入账。
	again, err := k.ingestModuleEvents("minichat", "MiniChat", "chat:fixed", "pbab:minichat", k.slug, events)
	if err != nil {
		t.Fatal(err)
	}
	if again["m1"] != ids["m1"] || again["m2"] != ids["m2"] {
		t.Fatalf("重复快照应返回旧 Hub id：first=%+v again=%+v", ids, again)
	}
	k2, err := NewKernel(k.store, k.slug)
	if err != nil {
		t.Fatal(err)
	}
	restarted, err := k2.ingestModuleEvents("minichat", "MiniChat", "chat:fixed", "pbab:minichat", k.slug, events)
	if err != nil {
		t.Fatal(err)
	}
	if restarted["m1"] != ids["m1"] || restarted["m2"] != ids["m2"] {
		t.Fatalf("重启后应继续去重：first=%+v restarted=%+v", ids, restarted)
	}
	count := 0
	for _, e := range k2.info.ActiveEntries() {
		if e.Project == "minichat" && (e.Text == "用户原话：今晚做什么" || e.Text == "阿枫说的话") {
			count++
		}
	}
	if count != 2 {
		t.Fatalf("重复/重启不应增加信息统筹行，实际 %d", count)
	}
	if _, err := os.Stat(k.moduleIngestFile()); err != nil {
		t.Fatalf("去重表应落盘：%v", err)
	}
}

func TestModuleInboundRejectsMissingScope(t *testing.T) {
	k := newTestKernel(t, "库容")
	if _, err := k.ingestModuleEvents("", "MiniChat", "chat:fixed", "", k.slug, []moduleReplyEvent{{ID: "m1", Text: "x"}}); err == nil {
		t.Fatal("缺少模组/功能/实例应拒绝")
	}
	if _, err := k.ingestModuleEvents("minichat", "MiniChat", "chat:fixed", "", k.slug, []moduleReplyEvent{{ID: "m1", Kind: "user", Text: "x"}}); err != nil {
		t.Fatalf("合法入站不应失败：%v", err)
	}
	// 不能退化成把 events 正文拼进 system 的第二份上下文。
	sys := moduleReplySystemForBridge("BASE", "概览", "MiniChat", "", []moduleReplyEvent{{ID: "e1", Actor: "用户", Text: "不该出现在这里"}})
	if strings.Contains(sys, "不该出现在这里") {
		t.Fatalf("events 正文不应再拼进 system：%s", sys)
	}
	_ = json.Marshal
}

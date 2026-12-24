package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBodyActionPromptAndParseWithAutoDetails(t *testing.T) {
	req := BodyActionRequest{
		Window:  []BodyActionLine{{Role: "user", Text: "好害羞"}},
		Actions: []BodyActionInfo{{Action: "轻点头", Description: "应和"}},
		Details: []BodyActionDetailInfo{{Detail: "脸红", States: []string{"开", "关"}}},
	}
	system, user := buildBodyActionPrompt(req)
	all := system + "\n" + user
	for _, want := range []string{"可选细节", "脸红", "开/关", "detail", "state", "短暂", "自动恢复"} {
		if !strings.Contains(all, want) {
			t.Fatalf("auto detail prompt 缺 %q:\n%s", want, all)
		}
	}
	for _, banned := range []string{"key1", "Clothes1", "Param111", "脸红.exp3"} {
		if strings.Contains(all, banned) {
			t.Fatalf("auto detail prompt 泄露内部信息 %q:\n%s", banned, all)
		}
	}
	actions := map[string]bool{"轻点头": true}
	details := map[string]map[string]bool{"脸红": {"开": true, "关": true, "默认": true}}
	for _, raw := range []string{
		`{"action":"轻点头","detail":"脸红","state":"开"}`,
		`{"action":"none","detail":"脸红","state":"开"}`,
		`{"action":"轻点头"}`,
	} {
		if _, ok := parseBodyActionChoice(raw, actions, details); !ok {
			t.Fatalf("应接受 %s", raw)
		}
	}
	if got, ok := parseBodyActionChoice(`{"action":"轻点头","detail":"脸红","state":"开"}`, actions, details); !ok || got.Detail != "脸红" || got.State != "开" {
		t.Fatalf("detail parse=%+v ok=%v", got, ok)
	}
	for _, raw := range []string{
		`{"action":"轻点头","detail":"key1","state":"开"}`,
		`{"action":"轻点头","detail":"脸红","state":"不存在"}`,
		`{"action":"轻点头","detail":"脸红"}`,
		`{"action":"none","detail":"脸红","state":"关","extra":1}`,
	} {
		if _, ok := parseBodyActionChoice(raw, actions, details); ok {
			t.Fatalf("应拒绝 %s", raw)
		}
	}
}

func TestAutoDetailWhitelistExcludesLongTermOutfit(t *testing.T) {
	root := newDetailFixture(t)
	d := (&AppService{store: &Store{Root: root}}).Live2DDetails("t")
	info := autoBodyDetailInfos(d)
	labels := map[string]bool{}
	for _, it := range info {
		labels[it.Detail] = true
	}
	if !labels["落泪"] || !labels["细节选择"] {
		t.Fatalf("应允许表现型细节: %+v", info)
	}
	for _, banned := range []string{"黑脸", "长短裙切换", "大小变"} {
		if labels[banned] {
			t.Fatalf("长期外观 %q 不应自动可写: %+v", banned, info)
		}
	}
}

func TestBodyDirectorAutoDetailCommandIsTransient(t *testing.T) {
	k := directorTestKernel(t)
	copyDetailFixtureForKernel(t, newDetailFixture(t), k.store.Root, k.slug)
	d := k.bodyDirector
	d.chooseAction = func(_ context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		foundDetail := false
		for _, it := range req.Details {
			if it.Detail == "落泪" {
				foundDetail = true
			}
		}
		if !foundDetail {
			t.Errorf("auto request 缺可选细节表: %+v", req.Details)
		}
		return BodyActionChoice{Action: "轻点头", Detail: "落泪", State: "开"}, true
	}
	sink := installBodyCommandSink(k)
	trigger := HubEvent{Function: FuncChat, Actor: ActorUser, Visibility: VisibilityAgent, Text: "有点想哭", At: "2026-12-24 21:00"}
	seedInfoActive(t, k, trigger)
	d.HandleHubEvent(trigger)
	cmds := sink.snapshot()
	var detailCmd *BodyCommand
	for i := range cmds {
		if cmds[i].Kind == "detail" {
			detailCmd = &cmds[i]
		}
	}
	if detailCmd == nil {
		t.Fatalf("没有下发 auto detail: %+v", cmds)
	}
	if detailCmd.ID != "key2" || detailCmd.Value != "on" || detailCmd.Source != "body-auto" || detailCmd.AutoRevertMs != autoDetailRevertMs {
		t.Fatalf("auto detail 命令不对: %+v", *detailCmd)
	}
	if _, err := os.Stat(filepath.Join(k.store.Root, "live2d", k.slug, live2DDetailStateFileName)); !os.IsNotExist(err) {
		t.Fatalf("auto detail 不应写持久状态文件: %v", err)
	}
}

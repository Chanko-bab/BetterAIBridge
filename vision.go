package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
)

// VisionModule — 看图的独立模型分支。
//
// 聊天里的图片不直接塞进主模型：先由这里解析「本轮用哪个视觉模型」，把原图
// 交给它读，读出的描述再进入主模型上下文。这样主模型是纯文本也能看图。
//
// 默认模型：
//  1. 配置里显式写了 vision_model → 用它；
//  2. DeepSeek（base 或主模型名带 deepseek）→ deepseek-flash（Flash 能识图，
//     不需要用户再配置 vision_model）；
//  3. 其它 OpenAI 兼容服务 → 沿用主模型（旧行为；多模态主模型可直接用）。
//
// 管理员仍可在模型设置里改「视觉模型」覆盖这个默认。
const (
	visionReadTimeout = 45 * time.Second
)

// visionModelForConfig resolves the effective vision model for one config.
func visionModelForConfig(cfg KernelConfig) string {
	if m := strings.TrimSpace(cfg.VisionModel); m != "" {
		return m
	}
	base := strings.ToLower(strings.TrimSpace(cfg.BaseURL))
	main := strings.ToLower(strings.TrimSpace(cfg.Model))
	if strings.Contains(base, "deepseek") || strings.HasPrefix(main, "deepseek") {
		return defaultDeepSeekModel
	}
	return strings.TrimSpace(cfg.Model)
}

// visionReadImageBytes sends one image to the resolved vision model and returns
// its description. It is the single vision seam for chat attachments and later
// the agent's own folder viewer.
func visionReadImageBytes(ctx context.Context, cfg KernelConfig, model, name, systemPrompt string, raw []byte) (string, error) {
	if strings.TrimSpace(cfg.APIKey) == "" {
		return "", errors.New("还没有配置模型")
	}
	model = strings.TrimSpace(model)
	if model == "" {
		model = visionModelForConfig(cfg)
	}
	if model == "" {
		return "", errors.New("没有可用的视觉模型")
	}
	callCtx, cancel := context.WithTimeout(ctx, visionReadTimeout)
	defer cancel()
	desc, err := callChatCompletionVision(callCtx, cfg, model, systemPrompt,
		fmt.Sprintf("请描述这张图片（文件名：%s）。", name), [][]byte{raw})
	if err != nil {
		return "", err
	}
	desc = chatSanitizeText(desc)
	if desc == "" {
		return "", errors.New("视觉模型没有返回图片描述")
	}
	return desc, nil
}

// visionReadImageFile reads a local image and hands it to the vision module.
// Used by chat files today and by the still-pending folder viewer later.
func visionReadImageFile(ctx context.Context, cfg KernelConfig, abs, name, systemPrompt string) (string, error) {
	raw, err := os.ReadFile(abs)
	if err != nil {
		return "", fmt.Errorf("读取图片失败：%w", err)
	}
	return visionReadImageBytes(ctx, cfg, visionModelForConfig(cfg), name, systemPrompt, raw)
}

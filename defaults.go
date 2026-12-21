package main

// DeepSeek 默认连接：新建向导草稿、旧存档导入缺值、保姆调用空模型时共用。
// 只作为“没有填”时的回退；已经保存的 llm.json 不改写、不迁移。
// 通用 OpenAI/第三方路径的回退仍在 kernel.go（Base URL 默认 api.openai.com，
// 模型默认 gpt-4o-mini），不要混用这里的 DeepSeek 模型。
const (
	defaultDeepSeekBaseURL = "https://api.deepseek.com/v1"
	defaultDeepSeekModel   = "deepseek-flash"
)

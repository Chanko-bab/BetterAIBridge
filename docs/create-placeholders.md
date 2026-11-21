# 创建向导：占位符与落盘位置

更新时间：2026-11-18  
范围：`frontend/src/main.ts` 的 `renderCreate()` 五步向导，以及 `nanny.go` / `store.go` 的落盘逻辑。

> 原则：向导里的内容先只在内存 `CreateDraft` 中；点「完成」并成功创建后才写盘。取消/关闭创建窗不落盘。

## 1. 第一步：先让我接上大脑

| 界面占位符 | 字段 | 落盘位置 | 说明 |
|---|---|---|---|
| `昵称、网名、代号，必填。` | `userNickname` | `<agent>/agent.json` 的 `userNickname`；同时写进 `persona.md` 的「我和你的关系」 | 使用者希望智能体怎么称呼自己 |
| `sk-...` | `apiKey` | `<agent>/entity/config/llm.json` 的 `api_key` | 只在确认创建时写；`TestNanny` 不落盘 |
| `https://api.deepseek.com/v1` | `baseUrl` | `<agent>/entity/config/llm.json` 的 `base_url` | 空值回退默认地址 |
| `deepseek-chat` | `model` | `<agent>/entity/config/llm.json` 的 `model` | 空值回退默认模型 |

第一步的「先验证一下」只调用 `POST {baseUrl}/chat/completions` 发一个最小请求，不写文件；验证成功弹 toast「Key 验证通过，可以继续。」。

## 2. 第二步：名字 / 性别 / 自称

| 界面占位符 | 字段 | 落盘位置 | 说明 |
|---|---|---|---|
| `例：小满、阿岚、Echo` | `name` | `<agent>/agent.json` 的 `name`；`persona.md` 第一行 | 必填 |
| 性别下拉：`女（她）/ 男（他）/ 无性别（它）/ 不设定（祂）` | `gender` | `<agent>/agent.json` 的 `gender` | **存裸值** `女/男/无性别/不设定`；括号只用于界面提示 |
| `我 / 本人 / 本小姐` | `selfName` | `<agent>/agent.json` 的 `selfName`；`persona.md` 的「我是谁」 | 可多个，用 `/` 分隔 |
| 选择头像 | 不进入 `CreateDraft` | 创建成功后 `SetAvatar(slug, dataURL)` 写 `<agent>/avatar` | 3 MB 上限；创建失败不写 |

## 3. 第三步：详细资料（可跳过）

| 界面占位符 | 字段 | 落盘位置 | 说明 |
|---|---|---|---|
| 年龄（无占位符） | `age` | `<agent>/agent.json` 的 `age`；`persona.md` 的「我的资料」 | 可空 |
| `cm` | `height` | `<agent>/agent.json` 的 `height` | 可空 |
| `kg` | `weight` | `<agent>/agent.json` 的 `weight` | 可空 |
| `喜欢的东西、常做的事` | `likes` | `<agent>/agent.json` 的 `likes`；`persona.md` 的「我的资料」 | 可空 |
| `经历、说话习惯、禁忌，或者直接粘一段设定` | `supplement` | `<agent>/agent.json` 的 `supplement`；提交给保姆时作为「补充资料（用户原文）」 | 可空；不要写成性格关键词 |

整页可点「跳过」；跳过时不要求任何字段。

## 4. 第四步：关系 / 称呼

| 界面占位符 | 字段 | 落盘位置 | 说明 |
|---|---|---|---|
| 关系下拉：陌生/主人/朋友/家人/恋人/搭档/老师/自定义（默认「陌生」） | `relation` | `<agent>/agent.json` 的 `relation`（默认 `陌生`）；`persona.md` 的「我和你的关系」只在非陌生时生成 | 陌生 = 还不认识，不是「没填」；选「自定义」后才能写下一行 |
| 自定义关系输入框 | `relation` | 同上 | 仅「自定义」时需要，自由文本 |
| `您 / 大人 / 昵称，可写多个` | `userTitle` | `<agent>/agent.json` 的 `userTitle`；`persona.md` 的称呼规则 | 可空；旧字段 `ownerTitle` 读旧写新 |
| 勾选「对，就是这样」 | 不落盘 | 仅前端确认 | 可勾可不勾，不再强制 |

## 5. 第五步：性格底子 / 声音 / 保姆整理

| 界面占位符 | 字段 | 落盘位置 | 说明 |
|---|---|---|---|
| 16 种底子下拉 | `style` | `<agent>/agent.json` 的 `style`；`persona.md` 的「我的性格」 | 见 `emotion-style-map.md` |
| `脾气、说话习惯、被夸/被冷落时怎么反应、忌讳什么…` | `customStyle` | `<agent>/agent.json` 的 `customStyle` | 仅 `自定义` 时需要，至少 30 字 |
| 5 个声音下拉 | `voice` | `<agent>/agent.json` 的 `voice` | 当前只保存，TTS 尚未接入 |
| 「让保姆整理」生成的可编辑人格 | `persona` | `<agent>/entity/persona/persona.md` | 确认创建时写；`CreateWithProfile` 是唯一提交点 |

点「完成」时若人格为空，前端弹 toast「人物还没生成，先让保姆整理。」，不会写任何文件。

## 6. 创建提交与回滚

- `CreateAgentFromDraft(req, persona)` → `Store.CreateWithProfile(a, persona, apiKey, baseURL, model)`。
- 只有这里会：
  1. 建 `agents/<slug>/`
  2. 写 `agent.json`
  3. 写 `entity/persona/persona.md`
  4. 写 `entity/config/llm.json`
  5. 写 `agents.json` 索引
- 任一步失败：删除刚建的目录、从索引移除，不留半成品。
- 创建成功后不自动打开控制面板；启动器刷新出带 `NEW` 的头像。

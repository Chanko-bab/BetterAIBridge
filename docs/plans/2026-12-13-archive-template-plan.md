# 存档模板化与导入补全（2026-12-13）

> 定位：存档从「整机备份」扩展为「可分发的高质量智能体模板」。模板由作者准备人格、记忆、关系网、自我档案；**用户侧信息与智能体名字可以留白**，导入时用一张卡片补全。体积与旧档兼容同轮处理。

## 进度

| W | 状态 | 完成时间 | 门禁 |
|---|---|---|---|
| W1 模板导出 | **已完成** | 2026-12-13 18:53 | `go test -run TestExportTemplate` PASS |
| W2 预算/截断 | **已完成** | 2026-12-13 19:00 | 模板/预算定向测试 PASS |
| W3 缺失判定 | **已完成** | 2026-12-13 19:03 | 模板/普通包缺失判定测试 PASS |
| W4 补全接口 | **已完成** | 2026-12-13 19:06 | `TestImportTemplateThenComplete` PASS |
| W5 导入向导 | **已完成** | 2026-12-13 19:14 | `tsc` 0；vitest 52/52；build 18,179,584 B |
| W6 v1 fixture/门禁 | **已完成** | 2026-12-13 19:50 | `go test` 603 个 17.8s 全绿；build 18,181,120 B；真机模板导出→导入→补全闭环 |

## 0. 结论先行

- 导出新增「作为模板导出」：清空 `Name`、`UserNickname`、`UserTitle`、`Relation`、`APIKey`，保留人格/记忆/关系网/自我档案。
- 存档格式**仍是 `bab-archive/2`**，只加字段：`manifest.template`、`manifest.blank[]`、`sections[].bytes`；旧版导入路径不动。
- 导入完成即弹「补全卡片」：模板包**必填** 名字/昵称/称呼/关系/Key；普通包可「稍后填」，落 `needsSetup` 并在列表与聊天页提示。
- 体积：导出前按分区估算、四组勾选（核心/聊天/观测/资产）、观测数据按规则截断（hub 7 天、braineval 500 轮、self/versions 5 份、mine 1 年）。
- 兼容：`bab-archive/1` 继续读，补全规则一致；新增真实旧包 fixture 锁映射。

## 1. 名词与决策

| # | 决策 | 理由 |
|---|---|---|
| D1 | 格式只加字段，不改语义，不升 v3 | 旧启动器读新包属可接受损失；反向兼容不值得 |
| D2 | 留白集合固定：`agentName / userNickname / userTitle / relation / apiKey` | 这五项都该由使用者决定；模板作者不该替用户定 |
| D3 | 模板包必须有 `persona.md`（≥20 字），否则拒绝导出 | 没有稳定人格就不算模板 |
| D4 | 模板包导入强制补全；普通包允许「稍后」 | 赞助品要一次成型；自用备份不该被卡 |
| D5 | 补全向导复用 `create.ts` 的步骤组件，不新写表单 | 字段与校验同源，避免两套逻辑漂移 |
| D6 | 多包连续导入合并成一个向导，带「应用到本次全部」 | 避免每个包弹一次 |
| D7 | `needsSetup` 以 `entity/config/setup.json` 为准（导入时写，补全后删） | 页面刷新、重启都能继续提醒 |

## 2. W1 模板导出（留白）

**Files:** `archive.go`、`archive_test.go`、`docs/archive.md`

**Interfaces:**
- `ArchiveExportOptions{ IncludeKey bool; AsTemplate bool; Groups []string }`
- `ArchiveManifest{ Template bool; Blank []string }`

- [ ] Step 1: `AsTemplate` 时写 `template=true`、`blank=[agentName,userNickname,userTitle,relation,apiKey]`；`agent.json` 的这五项写空；`llm.json` 剥 Key；`persona/relation/memory/self/notes` 原样。
- [ ] Step 2: 包内 `manifest.name` 允许为空；导出文件名回退为 `BAB-模板-<时间>`。
- [ ] Step 3: 校验：模板包 `persona` 缺失或过短 → 导出失败并给原因；测试覆盖「模板包可被导入且补齐后完整」。

## 3. W2 体积预算与截断

**Files:** `archive.go`、`archive_test.go`

- [ ] Step 1: `sections` 从 `[]string` 升级为 `[]ArchiveSection{Name,Bytes,Compressed}`；预检与导出结果都带字节数。
- [ ] Step 2: 导出四组勾选：`core`（身份/人格/连接/关系/记事/自我/记忆）、`chat`（14 天窗口）、`observation`（hub/braineval/emotion events）、`assets`（头像/背景）。默认 `core+chat`。
- [ ] Step 3: 截断规则：`message_hub.jsonl` 只取最近 7 天；`braineval.jsonl` 最近 500 轮；`self/versions` 最近 5 份；`mine.jsonl` 最近 1 年。被截断时在 manifest 记 `truncated[]`。
- [ ] Step 4: 导入前预检：解压后大小、目标盘剩余空间（< 解压后 ×1.2 拒绝）、成员数/压缩比限制沿用；测试各阈值边界。

## 4. W3 缺失判定与预检

**Files:** `archive.go`、`archive_test.go`

**Interfaces:**
- `func (s *Store) missingProfileFields(agentDir string) []string`
- `ArchiveInfo{ Missing []string }`、`ImportReport{ Missing []string; NeedsSetup bool }`

- [ ] Step 1: 判定规则：空串 / 占位（`未知`、`未命名`、`undefined`、`-`、`—`）/ `llm.apiKey` 空 / `persona` 缺失。
- [ ] Step 2: 模板包：`missing` 至少包含 `agentName,userNickname,userTitle,relation,apiKey`；普通包按实际算。
- [ ] Step 3: v1 包（无这些字段）按同规则判缺；测试 v1/v2/模板三种包。

## 5. W4 补全接口

**Files:** `archive.go`、`appservice_archive.go`、`bindings` 重生

**Interfaces:**
- `func (s *Store) CompleteImportedAgent(slug string, p ProfilePatch) (Agent, error)`
- `ProfilePatch{ Name, UserNickname, UserTitle, Relation, SelfName, Gender, Age, Height, Weight, Likes, Supplement, BaseURL, Model, APIKey string }`

- [ ] Step 1: 白名单更新 `agent.json`；`APIKey` 走现有 `SaveKernelConfig`（0600/加密，日志不打印）；`BaseURL/Model` 空=不改。
- [ ] Step 2: 校验：名字 1–20、昵称 1–20、称呼 1–20、关系 1–12；重名给提示不阻断；错误按字段返回（W3 红框样式）。
- [ ] Step 3: 成功后清 `needsSetup/missingFields`；`AppService` 暴露绑定并重生 TS。

## 6. W5 导入补全向导

**Files:** `frontend/src/create.ts`（抽步骤）、`frontend/src/archive.ts`（导入流程）、新增 `frontend/src/profile-setup.ts`、`public/style.css`、vitest

- [ ] Step 1: 把 `create.ts` 的资料/身份/关系/连接四步抽成可复用函数（`renderProfileStep` 等），创建与补全共用。
- [ ] Step 2: 导入成功 → 弹模态向导：只显示 `missing` 涉及的步骤；模板包隐藏「稍后」，普通包保留；字段级红框；「应用到本次全部」勾选。
- [ ] Step 3: 保存后刷新列表；「稍后」写 `needsSetup`，智能体卡与聊天页顶部出提示，点开同一向导。
- [ ] Step 4: 预填：昵称/称呼默认取本机最近使用的智能体，减少重复输入。
- [ ] Step 5: vitest：按 `missing` 选步骤、必填校验、稍后关闭后的提示。

## 7. W6 兼容、测试与验收

- [ ] 旧包 fixture：真实 Python 版导出物一枚，锁 `legacyTarget` 映射与 v1 导入。
- [ ] 模板包 fixture：留白包导入 → 必须弹卡 → 补齐 → 关系网/记忆可读。
- [ ] 大包 fixture：10 万行 hub → 导出后 ≤7 天；versions ≤5。
- [ ] 文档：`docs/archive.md` 补「模板导出/补全/截断」；`docs/信息统筹` 不动。
- [ ] 门禁：`go vet`、`go test`、`tsc`、`vitest`、`tools/build.ps1`；台账追加。

## 8. 验收标准

1. 模板导出：包内无 Key、无昵称/称呼/关系/名字；人格/记忆/关系网完整；导入后必弹卡。
2. 补全前：智能体可见但聊天页提示「资料未补全」，不进入对话；补全后立即可用。
3. 普通包：可稍后；标记与提示可恢复。
4. 体积：按默认组导出，观测数据被截断且 manifest 记录；导入前有预估与空间检查。
5. 兼容：v1 包导入仍通过，字段按 legacy 映射。

## 9. 风险

| 风险 | 处理 |
|---|---|
| 模板包名字留空后 slug 冲突 | slug 由导入生成 `agent-<时间戳>`，名字只作显示 |
| 人格正文里仍写着旧名字 | 不自动改，向导里提示「人格可能仍用旧名，可稍后编辑」 |
| 关系留白但记忆里出现「主人」称呼 | 补全后按新称呼渲染；旧文本不改写 |
| Key 输入泄漏 | 输入框 type=password，日志/错误串不打印 |
| 多包导入重复填写 | 「应用到本次全部」+ 预填最近使用 |

## 10. 实施顺序

W1 → W2 → W3 → W4 → W5 → W6，每步独立可测；W5 完成即可真机验收模板包全流程，W6 收尾兼容与文档。

# 6 种生物基质（Brain）实施方案

> 状态：方案，未写代码。上游定稿在 `emotion-substrate-design.md`（§3 基质、§4 矩阵、§5 理智、§9 旧 flybrain、§11 已拍板）。
> 本文只回答一件事：**怎么把它落进现在的 Go 内核，且不改变已经跑起来的 12 情绪 + 理智**。

## 0. 一句话

基质是六个体内慢变量（ach/glu/gaba/da/5ht/oa），纯规则、0 token、不进提示词、不进 UI；它们只改情绪与理智的**幅度、半衰期、基线**，不改任何阈值。

## 1. 范围

做：

- `brain.go`：6 个基质的推进、事件增量、增益/半衰期/基线/脱敏系数、持久化、迁移。
- `emotion.go` 三处接线：`sensitivity`（增益）、`halfLife`（半衰期）、`applyReasonLocked`（理智幅度与恢复）。
- `brain_test.go`：≥12 例；一次回放脚本（用现成 `chat.jsonl`）。

不做（本轮）：

- 小脑的模型调用（摘要、写记忆）——那是 `SmallBrain`，单独排期。
- 情绪/基质面板、`/emotion` 返回变化——基质按要求隐藏。
- 参数最终定稿——v1 先用 `emotion-substrate-design.md` §3.1 的数值跑，回放后再调。

不变量：

1. 基质数值永远不进提示词、不进聊天回复、不进 `/emotion` 的 JSON（只留在 `entity/brain/brain_state.json` 与诊断日志）。
2. 基质不改 12 情绪的阈值、不改理智阈值（±30 / ±70 迟滞都不动）。
3. 基质不参与「小脑 ↔ 大脑」的文本交换；它只在本进程内存里影响计算。
4. 大脑（聊天模型）不知道基质存在；小脑将来读的也只是情绪状态文件，不读基质数值。

## 2. 数据模型

文件：`<agent>/entity/brain/brain_state.json`

```json
{
  "schema": 1,
  "updated_at": "2026-11-20T11:30:00+08:00",
  "substrates": {
    "ach": 0.30, "glu": 0.30, "gaba": 0.30,
    "da": 0.30, "5ht": 0.30, "oa": 0.30
  },
  "last_event": "owner_msg",
  "repeat_count": 0
}
```

Go 侧：

```go
const (
    substrateRest  = 0.30
    substrateMin   = 0.0
    substrateMax   = 1.0
    substrateStep  = 0.15 // 单条事件对单个基质的最大改变
)

type Substrates struct {
    Ach, Glu, Gaba, Da, Ht5, Oa float64
}

type BrainState struct {
    Schema      int           `json:"schema"`
    UpdatedAt   time.Time     `json:"updated_at"`
    Substrates  map[string]float64 `json:"substrates"`
    LastEvent   string        `json:"last_event,omitempty"`
    RepeatCount int           `json:"repeat_count,omitempty"`
}

type Brain struct {
    mu     sync.Mutex
    dir    string
    st     BrainState
    dirty  bool
}
```

- 缺文件、坏 JSON、值不在 0–1：一律回落到全 0.30（坏文件改名 `.bak` 留诊断），不阻塞启动。
- 键集合固定六个；多出来的键忽略，少的补 0.30。
- `schema` 不等于 1 时只读不写，等迁移命令处理。

## 3. 算法

### 3.1 时间推进（无事件也要回过静息）

```go
// 对每个基质：s += (0.30 - s) * (1 - exp(-dt/τ))
func (b *Brain) advanceLocked(now time.Time) {
    dt := now.Sub(b.st.UpdatedAt).Seconds()
    if dt <= 0 { return }
    for key, tau := range substrateTau {   // 120/60/180/90/3600/45
        s := b.st.Substrates[key]
        s += (substrateRest - s) * (1 - math.Exp(-dt/tau))
        b.st.Substrates[key] = clamp(s, substrateMin, substrateMax)
    }
    b.st.UpdatedAt = now
}
```

- 惰性推进：任何读/写入口先 `advanceLocked(now)`，不额外起 goroutine。
- 情绪本身也是按时间衰减（`decayLocked`），两边都用真实 `time.Now()`，不会互相等。

### 3.2 事件增量

```go
type SubstrateEvent int
const (
    EvOwnerMsg SubstrateEvent = iota
    EvPraise
    EvConflict
    EvThreat
    EvNeglect
    EvComfort
    EvRepeat
    EvNight
)

func (b *Brain) Apply(ev SubstrateEvent, now time.Time) {
    b.mu.Lock(); defer b.mu.Unlock()
    b.advanceLocked(now)
    d, ok := substrateDelta[ev]   // [6]float64，见 §3.3
    if !ok { return }
    n := 1
    if ev == EvRepeat { n = b.repeat(now) } // 同一刺激连续次数
    for i, key := range substrateKeys {
        v := d[i]
        if ev == EvRepeat { v *= float64(n) }
        v = clamp(v * b.habitScale(key), -substrateStep, substrateStep)
        b.st.Substrates[key] = clamp(b.st.Substrates[key]+v, substrateMin, substrateMax)
    }
    b.st.LastEvent = eventName(ev)
    b.dirty = true
}
```

- 单条事件对单个基质最多 ±0.15（重复刺激同样按 ±0.15 封顶，避免 3 连击打满）。
- `habitScale`：`da` 越高，同一刺激的增量衰减越快（`× (1 - 0.25·d_da)`，clamp 0.5–1.0）。
- `repeat`：连续同事件（间隔 < 5 分钟）计数，最大 3；换事件或超时清零。

### 3.3 增量表（`substrateDelta`，v1 定稿）

| 事件 | ach | glu | gaba | da | 5ht | oa |
|---|---:|---:|---:|---:|---:|---:|
| EvOwnerMsg 用户发消息 | +0.08 | +0.03 | -0.02 | +0.05 | 0 | 0 |
| EvPraise 被夸/被谢 | +0.02 | +0.02 | 0 | +0.10 | +0.04 | 0 |
| EvConflict 被骂/冲突 | +0.02 | +0.08 | -0.05 | -0.04 | -0.05 | +0.12 |
| EvThreat 威胁/恐怖 | +0.03 | +0.06 | -0.04 | -0.02 | -0.03 | +0.15 |
| EvNeglect 被冷落 | -0.03 | -0.02 | +0.06 | -0.03 | -0.02 | -0.05 |
| EvComfort 安慰/陪伴 | 0 | -0.03 | +0.05 | +0.03 | +0.08 | -0.04 |
| EvRepeat 重复刺激 | — | — | — | -0.05 | — | -0.02 |
| EvNight 久坐/深夜 | -0.02 | -0.03 | +0.04 | -0.02 | 0 | -0.03 |

与 `emotion-substrate-design.md` §3.1 一致；改数值 = 升 `substrate-model-v2`。

## 4. 乘到情绪上（三处接线）

对情绪 `i`，`d_j = s_j - 0.30`（静息为 0，范围约 −0.3…+0.7，代码里 clamp 到 −1…+1）：

```
gain_i = clamp(Π_j (1 + G_ij·d_j), 0.5, 2.0)
half_i = clamp(Π_j (1 + H_ij·d_j), 0.5, 2.0)
base_i = clamp(5000 + Σ_j B_ij·d_j, 4400, 5600)
habit_i = habit_base_i × (1 + 0.5·d_da)
```

接线点（都在 `emotion.go`，不改调用方）：

| 现有函数 | 现状 | 改法 |
|---|---|---|
| `sensitivity(key)` | 性格表里的敏感度 | `return base * e.brain.Gain(key)` |
| `halfLife(key)` | 表里的半衰期 | `return base / e.brain.Half(key)`（半衰期缩短 = 回落更快） |
| `habitFactor(key, now)` | 重复刺激脱敏 | 额外乘 `e.brain.Habit(key)` |
| `blank()` / `seedLocked()` | 基线 5000 | 基线取 5000，初始化时不加偏移；偏移在读取时算进 `base_i`（见下） |

`base_i` 不落盘：`applyLocked` 里目标基线 = `base_i`，用「把当前值往基线轻微拉」的方式（每秒 0.02 的漂移）实现长期偏移；这样不用改 `state.json` 的结构，也不影响已经存下来的数据。

`decayLocked` 里用 `halfLife(key)`，所以 H 矩阵自动生效；`base_i` 只在漂移里用。

G/H/B 矩阵常量放在 `brain.go` 的表里（12 行 × 6 列），从 `emotion-substrate-design.md` §4.1–4.3 抄；`B` 只有三条非零：`anxiety×oa +300`、`sadness×5ht −250`、`joy×da +200`。

例：`oa=0.6, glu=0.55` 时，`anger` 的 `d_oa=+0.30`、`d_glu=+0.25`，`gain = 1 × (1+0.25×0.25) × (1+0.25×0.10)`——数值很小是刻意的：基质是「调味」，不是「开关」。

## 5. 乘到理智上

`applyReasonLocked(delta, …)` 里：

```go
d := e.brain.Deltas() // -1…+1
if delta < 0 {
    delta *= clamp(1+0.4*d.Oa+0.3*d.Glu, 0.5, 1.8)
} else if delta > 0 {
    delta *= clamp(1+0.4*d.Da+0.3*d.Ht5, 0.5, 1.8)
}
```

恢复（`decayLocked` 里往 `reason_home` 回的那段）：

```go
rate := clamp(1+0.6*d.Ht5-0.4*d.Oa, 0.4, 1.6)
```

其余不变：单次显著事件 ±1–±3、跨 ±70 的 3–5 点迟滞、`reason_home` 是种子。理智依旧不进提示词。

## 6. 事件映射（现有情绪事件 → 基质事件）

| 现有来源 | 现有名字 | 基质事件 |
|---|---|---|
| `NoteMessage(_, true)` | `owner_msg` | `EvOwnerMsg` |
| `NoteMessage(_, false)` | `other_msg` | 不触发（外部消息只轻微改情绪） |
| 关键词规则命中「被夸/谢谢/喜欢」 | `praise` 类 | `EvPraise` |
| 关键词规则命中「滚/烦/闭嘴/讨厌」 | `insult` 类 | `EvConflict` |
| `ApplyStimulus("threat")` / 恐怖内容 | `threat` | `EvThreat` |
| `ApplyStimulus("neglect")` | `neglect` | `EvNeglect` |
| `ApplyStimulus("comfort")` / 被道歉 | `comfort` | `EvComfort` |
| 同一规则连续命中 | — | `EvRepeat`（计数在 `Brain` 内） |
| 本地时间 23:00–05:00 且距上次消息 > 30 分钟 | — | `EvNight`（每条消息最多一次） |

映射放在 `emotion.go` 的 `NoteMessage` / `ApplyEvent` / `ApplyStimulus` 入口，不新开线程。

## 7. 持久化与故障

- 写盘：`Apply` 后置 `dirty`；`Save()` 由现有情绪保存路径或每 5 分钟检查一次触发（谁方便谁调，不新增定时器）；原子写（临时文件 + rename）。
- `NewEmotionEngine` 时 `LoadBrain(agentDir)`；失败只记日志，基质全 0.30，情绪照常。
- 读旧 `entity/emotion/state.json` 不动结构；基质是独立文件，删掉它 = 回到出厂状态。
- 进程退出不强制 flush（最多丢 5 分钟衰减，值本来就慢）。

## 8. 迁移旧 flybrain

```bash
BetteraIBridge.exe --migrate-brain <slug> --from "C:\...\WiseEntity\entity" [--apply]
```

- 源：`<from>/brain/flybrain_state.json`（旧 6 个调质值 0–1）+ `flybrain_events.jsonl`（只计数，不迁）。
- 目标：`entity/brain/brain_state.json` 的 6 个键，值 `clamp(旧值, 0, 1)`。
- 旧 7 维情绪（joy/curiosity/affection/fear/sadness/boredom/energy）与战斗状态机**不迁**，源文件只读。
- 默认 dry-run 打印「读到 6 个值、将写 1 个文件」；`--apply` 才写；重跑幂等。

## 9. 不越界检查（写进测试）

1. `--print-prompt` 的输出里不出现 `ach/glu/gaba/da/5ht/oa` 六个词和任何 0–1 数值。
2. `StateView()`（`/emotion`）的 JSON 键集合与今天一致（12 情绪 + reason + 元数据），不含基质。
3. `grep -r "substrate" --include=*.go` 只出现在 `brain.go`、`brain_test.go`、`emotion.go` 的接线处。

## 10. 测试清单（`brain_test.go`）

1. 无事件 1 小时后 6 值都回到 0.30（误差 < 0.01）。
2. 单条事件不超过 ±0.15。
3. 0.0 / 1.0 边界不越界。
4. `EvRepeat` 连续 3 次增量递减（`da` 的 habitScale 生效）。
5. `gain` 在极端基质下被 clamp 到 0.5 / 2.0。
6. `half` 在极端基质下被 clamp 到 0.5 / 2.0。
7. `base` 被 clamp 到 4400–5600。
8. 理智负向事件的放大倍数在 0.5–1.8。
9. 理智恢复速率在 0.4–1.6。
10. 基质不改变 `promptEnter/reasonGates` 常量。
11. 坏 JSON → 全 0.30 且 `state.json.bak` 存在。
12. 迁移 dry-run 不写文件、`--apply` 后重跑 written=0。
13. 回放：用 `devdata5/agents/xiaolan/entity/state/chat.jsonl` 200 轮，断言没有情绪长期贴顶（>9500 占比 < 10%）。

## 11. 实施顺序

| 批次 | 内容 | 验收 |
|---|---|---|
| B1 | `brain.go` 数据结构、advance、Apply、增量表、Save/Load | 单测 1–4、11 绿；`go test .` |
| B2 | G/H/B 矩阵 + `Gain/Half/Habit/Deltas` 访问器 | 单测 5–7 绿 |
| B3 | 接进 `emotion.go` 三处（增益/半衰期/理智） | 单测 8–10 绿；回放 13 绿 |
| B4 | `--migrate-brain`、文档、进度 | 单测 12 绿；`wails3 build` 成功 |

工作量估计：B1 约 250 行 + 测试 150 行；B2 约 120 行（矩阵表占大头）；B3 约 40 行改动；B4 约 80 行。总计一天内的量，不引入新依赖。

## 12. 调参路线

1. v1 先按本文数值上线，只跑回放，不调。
2. 回放 200 轮后看三件事：`anger` 是否常驻 9000+；`joy` 是否长期低迷；`5ht` 是否整天贴 0。
3. 只调 §3.3 的增量和 §4 的 G/H 对角项，一次只动一列，保留回放数据对比。
4. 调参升 `substrate-model-vN`，`brain_state.json` 的 `schema` 跟着升；旧文件只读。

## 13. 还没定的

1. `EvNight` 的判定要不要读 `chat.jsonl` 的最后时间——建议读，但只读最后一行的时间戳。
2. 基质要不要写进 `emotion/events.jsonl`（建议不写，避免审计文件被 0–1 数值污染）。
3. 面板是否给「诊断模式」显示六个值——默认不给；真要看，走日志开关。

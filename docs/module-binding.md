# 模组绑定（三态）

模组装在 `<数据根>/modules/<id>/`，是**启动器全局**的：同一个数据根下，每个智能体的模组页看到的是同一份列表，区别只在「这个模组和谁绑着」。

## 1. 绑定存在哪

`<数据根>/bindings.json`，只记独占绑定：

```json
{ "bili-demo": "xiaolan" }
```

- `exclusive`（独占）：写入 `模组ID → 智能体slug`，同一时间只能绑一个。
- `shared`（共享）、`service`（服务）：不写绑定项（所以文件里没有它们）。
- 读取时容忍 UTF-8 BOM（记事本保存过也不会丢绑定）。

## 2. 智能体模组页看到的三态

| 模组声明 | 当前智能体 | 别的智能体 |
|---|---|---|
| `exclusive` 绑给我 | 徽章「被绑定」· 按钮「解绑」 | 「已被「阿苗」占用」，启动禁用 |
| `exclusive` 未绑定 | 「未绑定」· 按钮「绑定给我」 | 同上（未绑定） |
| `exclusive` 绑别人 | 「已被「阿苗」占用」，启动禁用 | 绑给自己时显示「被绑定」 |
| `shared` | 「全绑定（共享）」，无绑定按钮 | 同左 |
| `service` | 「无绑定（服务）」，无绑定按钮 | 同左 |

- 界面显示智能体**名字**（`boundName`），不显示 slug；找不到智能体时回落到 slug。
- 独占模组被别的智能体占着时，启动按钮变灰，提示里带占用者名字。

## 3. 接口

- `AppService.ListModules()`：补 `boundName`（智能体名）与 `boundToMe`（是否绑给当前智能体）。
- `AppService.BindModule(id)`：绑给当前智能体（只对 `exclusive` 生效）。
- `AppService.UnbindModule(id)`：解绑独占模组（共享/服务本来没有绑定项，调用是空操作）。

## 4. 还没做

- `shared` 的「各自独立数据」：现在模组启动只拿到 `BAB_AGENT_ROOT`/`BAB_ENTITY`，`config.json` 仍是全局一份；要真正隔离，需要给 shared 模组加 per-agent 数据目录（`modules/<id>/data/<slug>/`，通过 `BAB_MODULE_DATA` 传入）。
- 存档里的绑定快照（导入时自动绑回）：等绑定设计稳定后再加；现在存档不带模组，也不带绑定。

## 5. 测试

`module_test.go`：安装/绑定/独占拒绝第二个智能体、`ListModules` 三态字段（绑我 / 绑别人 / shared / service）、解绑、`bindings.json` 带 BOM 仍能读。
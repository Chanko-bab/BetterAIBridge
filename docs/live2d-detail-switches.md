# Live2D 模型细节开关（P1）

目标：模型导入后能拿到皮套作者定义的细节开关，在立绘信息卡和调试区手动控制，并为以后主智能体/动作模型使用留同一套 Go 侧目录与状态 API。

## 数据来源

- `model3.json → FileReferences.DisplayInfo` 指向 `*.cdi3.json`；解析 `ParameterGroups / Parameters / Parts`。
- 分隔/水印伪参数（`Divider*`、`---`、`===…===`、`下面是按键` 等）标记为 `pseudo`，只在调试目录出现，不进开关。
- cdi3 只给名字，不给开关语义；开关定义由作者自带的 VTube `ToggleExpression` + `Exp3/*.exp3.json` 写入值推导：
  - 单热键、单参数 → `toggle`（off 默认 / on 作者写入值）；
  - 多热键共享参数 → `choice`（如 `key3..6` 眼睛样式、`Clothes2` 体型）；
  - `TriggerAnimation`（如 Movement 狗尾草/抚胸/竖食指）不是参数开关，不进信息卡；调试目录仍可看到原始参数。
- 大肥鱼得到 15 个可控开关：13 个 key 相关的 toggle/choice + Clothes1/3/4/5 toggle + Clothes2 choice。
- 没有 `开关` 组的模型（如小幽灵）回退到 `表情/手势/服装/服饰/配饰/饰品/道具/特效/细节` 组，但仍只认 VTS `ToggleExpression` + exp3 有写入证据的单一参数：小幽灵自动得到 18 个开关（叉叉眼、大小变、头纱、星星眼、泪光、火球、灰瞳、爱心眼、犯困、生气、疑问、白眼、脸红、袜子、键盘、飞头、黑眼圈、喝水）；`隐藏水印`（未分组）、`大前倾`（九轴）、空名/数字编号的 `按下` 均排除。无 VTS/exp3 证据的模型仍不显示开关；信息卡仍只显示已校准项。

## 状态与写入

- 状态按 **智能体 slug + moc3 内容 hash** 存 `live2d/<slug>/detail-state.json`（只存非默认项）；换模型自动忽略旧状态，同模型重装 hash 相同保留；`ResetLive2DSwitches` 删除状态文件。
- Go API：`Live2DDetails(slug)`、`SetLive2DSwitch(slug, id, option)`、`ResetLive2DSwitches(slug)`；状态变更通过 `live2d:details` 事件广播。
- 前端细节层 `frontend/src/live2d/stage/details.ts`：
  - `advance()` 末尾写入（在 tether/expression/voice 之后、`frameWrites` 采样之前），随后 `beforeModelUpdate` 的 `reapply()` 再写一次；
  - 非默认项受管期间每帧绝对写；**回默认写引擎真实默认值**（由 `probe.info().def` 提供；如 Clothes1/Clothes5 默认是 1，不是 0），只补写一帧后释放；
  - 参数已被提线/表情/嘴型/标定占用时跳过并记录冲突；
  - 独立窗通过最终参数帧自动同步。
- 目录与括号/范围：运行时用 `probe.info` 读 min/max/default；`debugParam` 读当前值。P1 仅操作参数型开关。

## 界面

- **立绘信息卡**：`.l2d-info` 之后、档位之前新增“细节开关”折叠区（2 列、已开数、重置）；`toggle` 显示为开关，`choice` 显示下拉；仅展示已校准开关。
- **调试区**：立绘信息标题旁“调试”入口；或聊天栏整行输入 `/live2d debug`（切立绘页并打开；不进聊天/记忆/模型）。右侧抽屉显示：
  - 细节开关（同源 controller，可切换）；
  - 原始参数（搜索、ID/中文名/组/min~max/默认/当前值，只读）；
  - 目录（cdi3 全部分组与参数，含伪参数）；
  - 部件（Parts，只读）；
  - 运行时状态（细节层状态/冲突、form、headBudget/heldHead/headBand、tether 快照）。
- 新 UI 类名使用 `l2d-detail-*`，不恢复已删除的旧调试 UI；旧清理契约测试保持通过。

## 未做 / 后续

- 手工校准编辑器（没有 VTS/exp3 证据的模型）：调试区仍只读展示候选/原始参数，后续再支持人工提升为开关；有作者 VTS 的模型已通过上面的回退规则自动校准。
- PartOpacity 开关：P1 只读展示 cdi Parts，不持久化；若要做需扩展镜像帧（部件不透明度不进参数帧）。
- 自动机 P3（见下）：自动动作模型可在动作之外选一个**瞬时**表现型细节；只白名单、不持久化、6 秒自动恢复。意识模型仍未接入；`ActiveBodyActions` 不变，自动动作模型动作表不变。
- 本实现按需解析 cdi3/exp3（不新增 `details.json` 缓存），保证换模型或手改 cdi 立即生效。

## P2：主智能体 `body_detail`（仅主动机）

- 工具 `body_detail({detail, state})`，只在 `BodyModeActive` 且当前模型有开关时提供；自动/意识模型不提供。
- `detail`/`state` 只使用作者标签：toggle 用 `开/关`，choice 用选项名（如 `细节选择=圈圈眼`、`大小变=体型1`）；**原始参数 id/数值不进工具、prompt、聊天或记忆**。
- `runBodyDetailTool` 在 Go 侧解析标签 → 内部开关/选项 id，再经 `BodyCommand{kind:"detail", id, value, source:"detail-tool"}` 交立绘页；页面的 `body:command` 监听调用 `AppService.SetLive2DSwitch` 落盘并广播，细节层/信息卡/调试区随 `live2d:details` 更新。
- 不占动作槽、不走 ActionCueGate、不写 Hub/记忆/聊天记录；只做显式 set，不做 toggle 或 read-then-write（工具结果不回灌模型）。
- 主动机条件提示在原有 `## [身体]` 后追加短 `## 细节开关` 段：只写当前非默认项 + 调用约束；可用细节/状态表只放在 `body_detail` 的 description 里，避免 prompt 膨胀。
- 测试：`live2d_details_test.go` 增标签解析、工具定义不泄露内部 id、主动机 prompt/工具与 detail 命令、原始参数名拒绝。

## P3：自动动作模型的瞬时细节（默认白名单、自动恢复）

- `BodyActionRequest.Details` 只带 `AutoWritable` 的少量表现型细节标签（不含服装/体型/配饰等长期外观，不含原始参数 id/数值）；无白名单细节时 prompt 与旧版完全一致。
- 自动动作模型输出可带可选字段 `detail`/`state`（也允许 `action:"none"` + 一个细节；不要求细节时只需 `action`）；严格 JSON，非法 detail/state 整条拒绝。
- 当前白名单（按作者标签）：大肥鱼 `脸红/落泪/大牙/流冷汗/细节选择`（眼睛样式）；小幽灵 `脸红/泪光/叉叉眼/星星眼/爱心眼/生气/犯困/疑问/白眼/黑眼圈`。`黑脸/长短裙/大小变/头套/袜子/配饰` 等不自动开放。
- 下发 `BodyCommand{kind:"detail", source:"body-auto", autoRevertMs:6000}`；立绘页 detail 模块用 `transient` 叠加层显示/写参，到点恢复用户或主动机原有状态，**不调用 SetLive2DSwitch、不写 detail-state.json、不写 Hub/记忆**；用户在瞬时时手动点开关会抢先清除该瞬时值并正常持久化。
- 最终 dispatch 重新校验 mode/epoch/seq、当前模型白名单与标签，失效则忽略细节但仍可执行同回合动作；自动动作模型单次最多一个 detail。
- 测试：Go 新增 auto prompt/严格解析、白名单排除长期外观、BodyDirector 下发瞬时 detail 且不落盘；前端契约测试覆盖 autoRevertMs 分支与瞬时时状态；全量 vitest 106 文件/799 项、Go 全量通过。
- 意识模型（conscious/natural）仍不接入细节；后续若接入需先补 BodyMode 门禁与瞬时白名单。

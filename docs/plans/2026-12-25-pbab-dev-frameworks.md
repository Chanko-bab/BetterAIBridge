# PBAB 开发者框架改造为新系统（protocol 2）

> 日期：2026-12-25。用户确认：四类全部；新系统主线示范；先备份旧包再覆盖原四个 `.pbab`；文案面向模组开发者，`.pbab` 必须可装卸检查。

## 1. 范围

- 改造 `Project For BAB` 下四个开发者框架：`绑定模组/绑定框架.pbab`、`共用模组/共用框架.pbab`、`共处模组/共处框架.pbab`、`门模组/门框架.pbab`，ID 不变，版本升为 `2.0.0`、`protocol=2`。
- 旧包先原样备份到 `Project For BAB/旧框架备份-20261225/<原目录>/<原文件>`（逐个 SHA256 校验）后覆盖原路径。
- 新源码在 `Project For BAB/开发者框架源码-v2/`，含 `build_frameworks.py`、四份自带 `pbab_sdk` 的可读项目、生成/打包脚本说明。
- 不动：`共处聊天.pbab` 及源码、四个 TTS 门模组包、`TTS门模组说明.md`、`_run-data/framework-src/`。

## 2. 新系统主线口径

- 清除旧式 `framework.py` 本地 helper、庞大 `framework` 默认块、旧 `binding` page 栏、模块级 `agentPrompt`、运行时 `register_function/update_objects/register_late` 演示。
- 固定功能写 `functions`（安装即存在）；动态功能写 `sources` 完整快照（新增条目待批准）；身份用 `host_context → sync_identities`；对象只用昵称 + `hostRef`，关系内容交给宿主关系网。
- 每包 `server.py` 用 `PBABApp` + `Launcher`，启动后台线程同步身份/来源，失败短重试不阻塞 `/health`；处理函数热读取配置。
- 页面 `page` 不再声明 `binding`；固定第一栏由宿主自动显示。`views.overview` 是开发者说明，`height:"tall"`、`kind:"html"`（新 sandbox 静态片段）。

## 3. 四类示范

| 框架 | 固定功能 | 来源（待批准示例） | 数据示范 | 设置 |
| --- | --- | --- | --- | --- |
| 绑定框架 | `clock`（ping/now/status） | `reminders` | `data/state.json` 私有状态 | `clock_label / auto_note / max_items` |
| 共用框架 | `alarm`（write_member/read_member/pool_status） | `pool`（不含成员名单） | `data/pool/counter.json` + `data/members/<slug>/alarm.json` | `default_ring / max_items` |
| 共处框架 | `room`（post_room/list_room/presence/write_member_slice） | `topics`（objects 列成员昵称） | `data/room/room.json` + `data/members/<slug>/note.json` | `room_name / max_items` |
| 门框架 | 无（unbound） | 无 | 三门 handler，无业务状态 | `engine_note / stt_prefix` |

四类身份都由 `host_context.agents` 派生 `agent-<slug>` / `user-<slug>`，昵称采用 `<名字>·<框架名>` 形式，演示模组侧昵称与宿主名可不同。门框架声明并实现 `stt / tools.web / prompt.layer` 三门，不注册功能。

## 4. 验收

- 四个旧包备份哈希与改造前一致；原四个路径为新包；无关文件未动。
- 四个新包过 `pbab check` 和宿主预检；真实安装→绑定/选中/采用→启用→health→固定功能与身份/来源同步→来源待批准→批准→类专属 `run` 或三门调用→卸载，进程停止/功能状态归档/门占用释放。
- `framework_packages_test.go` 改为主流断言（不再依赖 `register_late`）；全量 Go、Python、前端、`go vet`、构建通过。

## 5. 实施记录

- 旧包备份（改造前 SHA256）：绑定 `DA341A1C…3087A`、共用 `F5C5BE2F…536E2`、共处 `FAD350AF…4FFA4`、门 `CD7A67CF…5FFB83A`。
- 新包：四个均为 `2.0.0`/`protocol 2`、12 个文件、约 20KB；`pbab check` 归档检查全部通过。
- `framework_packages_test.go` 重写为真实新框架流程；Go 定向 e2e 3.76s 全通过（4 个子测试）。
- 新包 SHA256：绑定 `6F0B7809…AAA7E`、共用 `BD0F4F61…34124`、共处 `BF66643A…60640`、门 `133BD99E…69A7`；备份哈希与改造前一致。
- 全量验证：`go test -count=1 -ldflags '-X betteraibridge.appVersion=0.7.0' .` 51.624s 全绿（含框架 e2e 与 Python 工具箱 e2e）；Python 31 项 71.164s 通过；前端 112 文件 / 873 项通过；`go vet .`、`tools/build.ps1` 通过；exe 29,224,448 B / 2026-12-25 18:58:34。

# BAB（BetterAIBridge）0.7.0（开发版）

Windows 上的本地优先 AI 陪伴程序。0.7.0 是 Go + Wails v3 重写版：BAB主页 + 每个智能体一个独立进程 + 托盘常驻。

> 用词先看 [docs/术语表.md](docs/术语表.md)：产品叫 **BAB**（全名 BetterAIBridge），首屏叫 **BAB主页**，不再说“启动器/选择器”。

## 代码从哪读起

- **先看路径总览**：[docs/开发树.md](docs/开发树.md)（哪是哪、要改去哪、要加放哪）；
- 前端入口 `frontend/src/main.ts`（按 URL 决定 BAB主页 / 面板 / 新建 / 详情 / 保姆），面板装配在 `frontend/src/panel/router.ts`；
- 立绘舞台入口 `frontend/src/live2d-stage.ts`，概念模块都在 `frontend/src/live2d/`（一个文件一个概念）；
- 完整地图：[docs/README.md](docs/README.md) → [docs/panel-frontend.md](docs/panel-frontend.md) → [docs/概念地图.md](docs/概念地图.md)；
- 写代码前先读 [../文档/开发约定.md](../文档/开发约定.md)（文件大小闸门、docblock、分区规则）。

## 怎么用（便携版）

1. 解压到一个空目录，双击 `BetterAIBridge.exe`。
2. 首次打开是 BAB主页：点「新建智能体」，按五步填模型、Key、资料、细节、人格。
3. 选一个智能体进入控制面板；关窗只是收进托盘，托盘右键可以看状态、开保姆、退出。

数据默认在 `%LOCALAPPDATA%\BetterAIBridgeNext`；想放到别处，用环境变量 `BAB_DATA_ROOT` 或启动参数 `--data <目录>`。

## 这一版有什么

- BAB主页：列表、五步创建、详情、删除、导入导出、单实例置前、选完自退、安装/卸载/更新。
- 控制面板：聊天、服务、模组、设置、外观、日志，外加托盘与保姆窗口。
- 内核：Go 内置 HTTP 内核，`/health /state /chat /history /emotion /prompt /background`；人格、时间感、对方状态、情绪与理智、六种基质、五维内驱都在提示词里按层拼装。
- 记忆：一天一个文件、只追加不覆盖；小脑按容量（450 KB 起，之后每 +200 KB）压摘要；「你还记得…」走回忆，回答记成一次事件总结。
- 信息统筹：`[日期][时间][项目][功能][对象]：事件`，聊天/回忆/大脑/小脑/系统五个功能，只读视图 + 记忆分级（写记忆/只归档/内部）。
- 模组：装 `.pbab`（先检查再装）、启停、设置（按 `config_schema` 渲染）、日志（GBK 自动识别）、卸载（先备份配置）、安装前依赖检查。
- 外观：主题三态、字体字号、背景图册。

## 还没做

- 模组桥本体（能力授权、事件长轮询、聚合）——现在只有登记与校验。
- 语音合成 / 语音识别 / 耳朵（按钮只记选择，引擎未接入）。
- 教程、驱动力以外的能力扩展。

## 需要

Windows 10/11 x64；WebView2 运行时（安装包会检查并提示）。

## 数据与隐私

全部在本机。记忆摘要只发给你自己填的那个模型接口，结果写回本机；不上传到任何第三方。

## 命令行

```
BetterAIBridge.exe                       # BAB（BAB主页）
BetterAIBridge.exe --agent <slug>        # 直接开某个智能体的控制面板
BetterAIBridge.exe --print-prompt <slug> # 打印这个人当前的完整提示词
BetterAIBridge.exe --migrate-memory <slug> --from <旧 entity> [--apply]
BetterAIBridge.exe --migrate-brain  <slug> --from <旧 entity> [--apply]
BetterAIBridge.exe --digest-memory  <slug>
BetterAIBridge.exe --hub-stats <slug> [--days 7]
```

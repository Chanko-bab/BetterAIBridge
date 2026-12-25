# BAB（BetterAIBridge）0.7.0（开发版）

Windows 上的本地优先 AI 陪伴程序。0.7.0 是 Go + Wails v3 重写版：BAB主页 + 每个智能体一个独立进程 + 托盘常驻。

> 用词先看 [docs/术语表.md](docs/术语表.md)：产品叫 **BAB**（全名 BetterAIBridge），首屏叫 **BAB主页**，不再说“启动器/选择器”。

## 代码从哪读起

- **先看路径总览**：[docs/开发树.md](docs/开发树.md)（哪是哪、要改去哪、要加放哪）；
- 前端入口 `frontend/src/main.ts`（按 URL 决定 BAB主页 / 面板 / 新建 / 详情 / 保姆），面板装配在 `frontend/src/panel/shell/router.ts`；
- 立绘舞台入口 `frontend/src/live2d-stage.ts`，概念模块都在 `frontend/src/live2d/` 与 `frontend/src/emotion-visual/`（一个文件一个概念）；
- 完整地图：[docs/README.md](docs/README.md) → [docs/panel-frontend.md](docs/panel-frontend.md) → [docs/概念地图.md](docs/概念地图.md)；
- 写代码前先读 [../文档/开发约定.md](../文档/开发约定.md)（文件大小闸门、docblock、分区规则）。

## 怎么用（便携版）

1. 解压到一个空目录，双击 `BetterAIBridge.exe`。
2. 首次打开是 BAB主页：点「新建智能体」，按向导填模型、Key、资料、细节、人格。
3. 选一个智能体进入控制面板；关窗只是收进托盘，托盘右键可以看状态、开保姆、退出。

数据默认在 `%LOCALAPPDATA%\BetterAIBridgeNext`；想放到别处，用环境变量 `BAB_DATA_ROOT` 或启动参数 `--data <目录>`。

## 这一版有什么

- **BAB主页**：智能体卡片、创建、详情、删除、导入/导出、卸载、BAB 自身设置与开机自启、检查更新、单实例置前。
- **智能体控制面板**：聊天、关系网、记事本、文件夹、立绘、PBAB、设置、外观界面、日志，以及每个模组自己的模组页。
- **聊天**：分段回复、打断、文件发送、朗读/按住说话、表情/动作指令、保姆栏（只读事实）。
- **内核与记忆**：Go 内置 HTTP 内核（`/health /state /chat /history /emotion /prompt /background` 等）；人格、时间感、在场、情绪/理智、驱力都在提示词里按层拼装；记忆按天追加、小脑按容量压摘要，回忆与信息统筹共用事件。
- **信息统筹**：`[日期][时间][项目][功能][对象]：事件`；内置功能与模组功能的上下文进入开关/条数设置（模组在模组页设置），日志页只读查看与搜索。
- **模组（PBAB）**：装 `.pbab`（预检/依赖/版本检查）、卸载（备份配置）、绑定/解绑、共用/共处选中/换选、门换选；四类框架（绑定 / 共用 / 共处 / 门）；模组页的「启用/停用」（启用会同时拉起进程）、测试调用、配置、日志、上下文设置、功能与实例权限；动态功能/对象与模组身份；门按选中的使用者路由。
- **立绘**：Live2D 模型导入、标定/接线、三档风格、情绪神/动态形/动作形/说话形叠加、动作形随机延迟 1–3 秒起势、独立透明立绘窗。
- **语音**：Windows 自带 TTS/ASR（零下载）与 OpenAI 兼容的 TTS/ASR；Key 只进不出。
- **外观与窗口**：主题三态、字体与字号（100%/110%/120%）、背景图册；窗口「紧凑 / 标准 / 宽屏 / 全屏」预设；以全屏 1920×1080 排版为基准等比缩放，禁止拖边改窗口大小；外观页字号放大时整页仍在窗口内。

## 当前限制

- Edge 在线语音、离线语音包下载器还没接入；相关选项会明确报错/提示，不会静默失败（见 [docs/voice.md](docs/voice.md)）。
- 0.7.0 正式安装包与发布说明以发布页为准；本 README 随开发版更新。

## 需要

Windows 10/11 x64；WebView2 运行时（安装包会检查并提示）。

## 数据与隐私

全部在本机。聊天内容只发给你自己填的模型接口；记忆、情绪、关系、模组数据留在本机。不上传到任何第三方。

## 开源许可与第三方声明

程序内「说明 → 认识 BAB → 开源致谢」列出了随程序使用的开源组件；完整的组件版本、版权声明与许可证原文见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。便携版与安装包会随附该文件。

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

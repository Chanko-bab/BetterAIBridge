# 文档索引

这个目录存两类东西：**代码地图**（读代码前先看）和**设计与计划**（为什么这么做）。按下面的分组找，不要从头翻。

## 1. 先看这四份

| 文档 | 用途 |
|---|---|
| [开发树.md](开发树.md) | **路径目录详解**：整棵仓库树 + "改哪/加哪"路由 + 产物与源码边界（第一入口） |
| [panel-frontend.md](panel-frontend.md) | 前端结构地图：入口模式、选择器四页、面板壳 / 路由 / 七个页、舞台概念模块表 |
| [概念地图.md](概念地图.md) | 每个文件对应哪个概念、子概念与含义；含内核（Go）的概念分组与已知死路径 |
| [../文档/开发约定.md](../文档/开发约定.md) | 文件大小闸门、文件头 docblock、分区与依赖方向（写代码前必读） |
| [plans/2026-12-11-live2d-stage-split.md](plans/2026-12-11-live2d-stage-split.md) | 立绘舞台拆分的执行记录：任务 0–6、验收方式、实测行数 |

## 2. 界面与交互

- 面板页面：`appearance.md`、`settings.md`、`tray.md`
- 保姆栏：`nanny-bar.md`、`nanny-window.md`
- 模组（PBAB）：`module-protocol.md`（清单与功能表契约）、`packs.md`、`module-binding.md`、`module-log.md`、`module-requires.md`、`module-settings.md`
- 新建与占位：`placeholder-design.md`、`create-placeholders.md`
- 主动消息与打断：`proactive.md`、`interrupt.md`

## 3. 内核、记忆与提示词

- 信息统筹：`info-hub.md`、`hub-v2.md`
- 记忆：`memory-layers.md`、`memory-store-design.md`、`recall-design.md`
- 小脑与大脑：`smallbrain-design.md`、`brain-substrate-plan.md`
- 提示词：`prompt-layers.md`、`prompt-preview.md`
- 消息协调：`message-coordination-design.md`

## 4. 情绪

`emotion-profile.md`、`emotion-style-map.md`、`emotion-substrate-design.md`、`emotion-tuning.md`

## 5. 立绘与语音

- 立绘：`eye-line-design.md`
- 语音：`voice.md`、`tts-options.md`

## 6. 数据、归档与迁移

`archive.md`、`change-plan.md`、`drives.md`

## 7. 计划与历史

- `plans/`：已批准的设计稿与执行计划（`2026-12-11-live2d-concept-map.md` 概念边界、`2026-12-11-live2d-stage-split.md` 拆分步骤、`2026-12-11-task4-space-tether.md` 任务 4 细节）
- `superpowers/plans/`：更早的方案稿
- `legacy/`：**不参与构建**的历史实现备份（`live2d-offline-ui-2026-12-10.ts`、`capability-2026-12-11.ts`）

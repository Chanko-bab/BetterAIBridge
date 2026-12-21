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
- 提线完整框架：`提线完整框架.md`（27 DOF、动态拟真、表情/口型/资产与冲突约束）
- 神态与形态：`神态-形态表.md`（神/形/脸/语义表情与 27 DOF 的对照表，含后续扩充约定）
- 12 类神与形设计稿：`plans/2026-12-15-12类神与形设计稿.md`（12 神 / 20 形 / 2 脸，含共存互斥矩阵与完整目标表）
- 试跑记录：`plans/2026-12-15-12神20形试跑记录.md`（12 神 / 20 形 / 2 脸实机扫测、高风险组合与任务 5 建议）
- 下位神名单：`plans/2026-12-15-下位神名单.md`（12 神下的 49 姿态 + 神之表情，按“神:下位神……”排列）
- 形三段与无形切换设计：`plans/2026-12-15-形三段与无形切换设计.md`（已落地骨架与 `chin_raise` 样例：进入形/处于形/离开形、无形连接态）
- 提线总设计梳理与理解：`plans/2026-12-15-提线总设计梳理与理解.md`（皮套档位 / 神 / 下位神姿态与表情 / 形三段 / 调试抽屉的分层与当前差距）
- 后期安排（回归神形主线）：`plans/2026-12-15-后期安排-回归神形主线.md`（夜间思考稿：进入形/处于形/退出形、神形调度优先级与后续路线）
- 立绘收尾与界面修复交接：`plans/2026-12-20-立绘收尾与界面修复交接记录.md`（已确认、待开工：说话幅度微缩、逐页状态、调试区清理、严格提示词与联合提示、独立窗口）
- 全模型提示词清单与四类规范重审：`prompts/README.md`、`prompts/00-按四类模型重审.md`（2026-12-21 当前源码全量实况；重审按智能体、脑模型、动作模型、保姆四类及智能体四类提示词，指出旧结构与新规范差距，不是改稿）
- 全量提示词总集（单文档）：`prompts/BAB全量提示词总集.md`（2026-12-21 只放当前源码实际发送给模型的提示词正文，按四类归属编排去重；不含审计说明、旧死稿或空白槽，不是改稿）
- 四类模型逻辑重构方案：`plans/2026-12-21-四类模型逻辑重构方案.md`（2026-12-21 待确认，不实施：先统一角色/分支/来源归属、上下文、记忆链与动作协议；五份子代理方案为附件；暂不改提示词）
- 逻辑修复后的提示词位属、移除与空白：`prompts/05-提示词归属与空白总表.md`（2026-12-21 只清点不改字；逐角色 A/B/M/N 明细与 G 缺口在 `prompts/migration-map/`）
- 智能体系统层提示词分析：`plans/2026-12-21-智能体系统层提示词分析.md`（2026-12-21 只分析：信息统筹 `[时间][模组][功能][对象]`、功能说明、自动注入 `[我]`、查询/身体回复的现状差异与待定口径；不改稿）
- 设计分诊与子代理预定：`plans/2026-12-21-已定设计分诊与子代理预定.md`（2026-12-21 把已定设计交办任务，未定全的部分留“继续讨论”，完全未展开标“未定”；不改源码/现役提示词）
- 22:38 用户补充口径：`plans/2026-12-21-22点38分用户补充口径.md`（查询停用/对象两步查询/功能层次/状态事实/自启；回复信封、时间、本地模组槽、记录时点四答；先修 BUG 和最早主题的优先级）
- 语音：`voice.md`、`tts-options.md`

## 6. 数据、归档与迁移

`archive.md`、`change-plan.md`、`drives.md`

## 7. 计划与历史

- `plans/`：已批准的设计稿与执行计划（`2026-12-11-live2d-concept-map.md` 概念边界、`2026-12-11-live2d-stage-split.md` 拆分步骤、`2026-12-11-task4-space-tether.md` 任务 4 细节、`2026-12-13-module-platform-v2-design.md` 模组平台 v2 设计、`2026-12-13-module-platform-v2-plan.md` 对应实施计划）
- `superpowers/plans/`：更早的方案稿
- `legacy/`：**不参与构建**的历史实现备份（`live2d-offline-ui-2026-12-10.ts`、`capability-2026-12-11.ts`）

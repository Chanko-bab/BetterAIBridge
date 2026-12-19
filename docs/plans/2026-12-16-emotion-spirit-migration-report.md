# 情绪神迁移报告（2026-12-16）

- 输入：`C:\Users\杨智\Desktop\按图拍表\归类清单.csv`（61 行）
- 导入 lowerSpirit：52 条
- 补写 authored lowerSpirit：9 条
- 目录参数 case 总数：66（旧 61 + 补写 5）
- 情绪分组：calm=2, pride=4, disgust=9, confusion=4, shame=4, joy=8, anxiety=8, fear=6, sadness=7, love=3, anger=2, surprise=2, envy=2
- 跳过（舍弃）：19_alert__pose_C_N.png, 20_alert__pose_C_NE.png, 21_alert__pose_C_E.png, 23_alert__pose_C_NW.png, 29_lazy__expr_lazy.png, 44_focused__pose_SE_E.png, 45_focused__expr_focused.png, 55_playful__pose_W_NW.png, 60_blank__pose_W_W.png
- 未匹配：无
- 空情绪初始补齐：anger / fear / envy / surprise 各 1 条默认表情；shame 追加 1 条默认表情。
- 命名：lowerSpirit id = `<emotionId>_<caseId>`，同情绪同 case 的第二解读追加 `_2`；本次无重复 case。
- 维度一致：visualDimension 始终等于 technicalDimension；姿态名称统一以“姿态”结尾。

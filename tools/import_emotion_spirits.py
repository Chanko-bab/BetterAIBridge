#!/usr/bin/env python3
"""把按图拍表的 61 条视觉归类导入身体目录的 emotionSpirits / lowerSpirits，并补齐 5 个表情。

一次性迁移脚本：输出固化到 tether/body-catalog.json；运行时只读目录。
"""
from __future__ import annotations

import csv
import json
import re
import subprocess
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / "tether" / "body-catalog.json"
CSV_PATH = Path(r"C:\Users\杨智\Desktop\按图拍表\归类清单.csv")
REPORT = ROOT / "docs" / "plans" / "2026-12-16-emotion-spirit-migration-report.md"

EMOTIONS = [
    ("joy", "喜悦", "playful", "bouncy_sway", "joy_expr_playful", "joy_pose_NE_NE"),
    ("love", "爱意", "intimate", "tender_sway", "love_expr_intimate", "love_pose_W_C"),
    ("pride", "自豪", "confident", "firm_breath", "pride_expr_confident", "pride_pose_N_C"),
    ("anger", "愤怒", "confident", "firm_breath", "anger_expr_anger", "anger_pose_N_NE"),
    ("anxiety", "焦虑", "defensive", "guarded_brace", "anxiety_expr_defensive", "anxiety_pose_E_E"),
    ("fear", "恐惧", "defensive", "guarded_brace", "fear_expr_fear", "fear_pose_E_S"),
    ("sadness", "悲伤", "tired", "weary_droop", "sadness_expr_tired", "sadness_pose_S_S"),
    ("shame", "羞赧", "pleasing", "eager_lean", "shame_expr_shame", "shame_pose_SE_C"),
    ("disgust", "厌恶", "arrogant", "aloof_drift", "disgust_expr_arrogant", "disgust_pose_N_W"),
    ("envy", "嫉妒", "arrogant", "aloof_drift", "envy_expr_envy", "envy_pose_NE_C"),
    ("surprise", "惊讶", "alert", "vigil_tense", "surprise_expr_surprise", "surprise_pose_C_NE"),
    ("confusion", "困惑", "blank", "vacant_drift", "confusion_expr_blank", "confusion_pose_E_SE"),
    ("calm", "平静（状态）", "neutral", "natural_flow", "calm_expr_neutral", "calm_pose_C_C"),
]

AUTHORED = [
    {
        "emotionId": "anger",
        "styleId": "confident",
        "caseId": "expr_anger",
        "label": "愤怒·压眉冷脸的表情",
        "caseLabel": "压眉冷脸",
        "targets": {
            "BrowLine.L": -0.28,
            "BrowLine.R": -0.28,
            "MouthCornerLine.corner": -0.38,
            "FaceRedLine.red": 0.10,
        },
    },
    {
        "emotionId": "fear",
        "styleId": "defensive",
        "caseId": "expr_fear",
        "label": "恐惧·惊惶屏息的表情",
        "caseLabel": "惊惶屏息",
        "targets": {
            "BrowLine.L": 0.18,
            "BrowLine.R": -0.30,
            "SmileEyeLine.L": -0.15,
            "SmileEyeLine.R": -0.15,
            "MouthCornerLine.corner": -0.45,
        },
    },
    {
        "emotionId": "surprise",
        "styleId": "alert",
        "caseId": "expr_surprise",
        "label": "惊讶·挑眉睁眼的表情",
        "caseLabel": "挑眉睁眼",
        "targets": {
            "BrowLine.L": 0.30,
            "BrowLine.R": 0.30,
            "SmileEyeLine.L": -0.20,
            "SmileEyeLine.R": -0.20,
            "MouthCornerLine.corner": -0.08,
        },
    },
    {
        "emotionId": "envy",
        "styleId": "arrogant",
        "caseId": "expr_envy",
        "label": "嫉妒·压眉斜睨的表情",
        "caseLabel": "压眉斜睨",
        "targets": {
            "BrowLine.L": 0.15,
            "BrowLine.R": -0.20,
            "MouthCornerLine.corner": -0.25,
        },
    },
    {
        "emotionId": "shame",
        "styleId": "pleasing",
        "caseId": "expr_shame",
        "label": "羞赧·含羞泛红的表情",
        "caseLabel": "含羞泛红",
        "targets": {
            "BrowLine.L": 0.18,
            "BrowLine.R": 0.18,
            "SmileEyeLine.L": 0.15,
            "SmileEyeLine.R": 0.15,
            "MouthCornerLine.corner": 0.10,
            "FaceRedLine.red": 0.35,
        },
    },
]

# 原 61 条目录里 anger/fear/envy/surprise 没有姿态样本；
# 这里只引用已有旧风格的姿态 case，不新造参数曲线。
AUTHORED_POSTURES = [
    {"emotionId": "anger", "styleId": "confident", "caseId": "pose_N_NE", "label": "愤怒·压眉冷视的姿态"},
    {"emotionId": "fear", "styleId": "defensive", "caseId": "pose_E_S", "label": "恐惧·缩后侧望的姿态"},
    {"emotionId": "envy", "styleId": "arrogant", "caseId": "pose_NE_C", "label": "嫉妒·侧目斜睨的姿态"},
    {"emotionId": "surprise", "styleId": "alert", "caseId": "pose_C_NE", "label": "惊讶·凝神侧望的姿态"},
]

DIR_TO_EMOTION = {
    "情绪不强": "calm",
    "基础情绪/喜悦": "joy",
    "基础情绪/爱意": "love",
    "基础情绪/自豪": "pride",
    "基础情绪/愤怒": "anger",
    "基础情绪/焦虑": "anxiety",
    "基础情绪/恐惧": "fear",
    "基础情绪/悲伤": "sadness",
    "基础情绪/羞赧": "shame",
    "基础情绪/厌恶": "disgust",
    "基础情绪/嫉妒": "envy",
    "基础情绪/惊讶": "surprise",
    "基础情绪/困惑": "confusion",
    "复合情绪/喜悦": "joy",
    "复合情绪/爱意": "love",
    "复合情绪/自豪": "pride",
    "复合情绪/愤怒": "anger",
    "复合情绪/焦虑": "anxiety",
    "复合情绪/恐惧": "fear",
    "复合情绪/悲伤": "sadness",
    "复合情绪/羞赧": "shame",
    "复合情绪/厌恶": "disgust",
    "复合情绪/嫉妒": "envy",
    "复合情绪/惊讶": "surprise",
    "复合情绪/困惑": "confusion",
}

# 2026-12-19 平静清理：平静只保留中心姿态和中性表情；
# 有归属的转给恐惧/悲伤，转归或转形的条目不再作为下位神。
CALM_CASE_POLICY: dict[str, tuple[str, str] | None] = {
    "pose_C_N": None,
    "pose_C_NE": None,
    "pose_C_E": None,
    "pose_C_NW": None,
    "pose_S_E": ("fear", "恐惧·垂眼回避的姿态"),
    "pose_S_SE": ("fear", "恐惧·垂眸逃避的姿态"),
    "pose_S_SW": ("fear", "恐惧·垂首躲藏的姿态"),
    "pose_S_W": ("fear", "恐惧·垂眸侧望的姿态"),
    "pose_C_S": ("sadness", "悲伤·低眼失落的姿态"),
    "pose_SE_E": None,
    "pose_W_NW": None,
    "pose_W_W": None,
}
CALM_REMOVE_EXPRESSIONS = {"expr_lazy", "expr_focused"}


def main() -> None:
    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    styles = {g["id"]: g for g in catalog["spirits"]}
    cases = {
        (g["id"], c["id"]): c
        for g in catalog["spirits"]
        for c in g.get("cases", [])
    }

    # 每次脚本执行都从原 61 条 cases 开始，避免重复追加 authored 表情。
    authored_case_ids = {(item["styleId"], item["caseId"]) for item in AUTHORED}
    for g in catalog["spirits"]:
        g["cases"] = [c for c in g.get("cases", []) if (g["id"], c["id"]) not in authored_case_ids]
    for item in AUTHORED:
        style = styles[item["styleId"]]
        style.setdefault("cases", []).append(
            {
                "id": item["caseId"],
                "label": item["caseLabel"],
                "dimension": "expression",
                "targets": item["targets"],
            }
        )
        cases[(item["styleId"], item["caseId"])] = style["cases"][-1]

    rows = list(csv.DictReader(CSV_PATH.open(encoding="utf-8-sig")))
    lower_spirits: list[dict] = []
    by_emotion: dict[str, list[str]] = {e[0]: [] for e in EMOTIONS}
    used_ids: dict[str, int] = {}
    skipped: list[str] = []
    missing: list[str] = []

    for row in rows:
        raw_name = row["原文件名"].strip()
        new_name = row["新名称"].strip()
        source_dir_raw = row["归档目录"].strip()
        source_dir = source_dir_raw.replace("\\", "/")
        if source_dir.startswith("舍弃"):
            skipped.append(raw_name)
            continue
        m = re.match(r"^\d+_([a-z]+)__(.+)\.png$", raw_name)
        if not m:
            missing.append(raw_name)
            continue
        style_id, case_id = m.group(1), m.group(2)
        case = cases.get((style_id, case_id))
        emotion_id = DIR_TO_EMOTION.get(source_dir)
        if not case or not emotion_id:
            missing.append(f"{raw_name} ({source_dir})")
            continue
        label = re.sub(r"\.png$", "", new_name, flags=re.IGNORECASE)
        if emotion_id == "calm":
            if case["dimension"] == "posture":
                if case_id != "pose_C_C":
                    if case_id not in CALM_CASE_POLICY or CALM_CASE_POLICY[case_id] is None:
                        skipped.append(raw_name)
                        continue
                    emotion_id, label = CALM_CASE_POLICY[case_id]  # type: ignore[misc]
            elif case["dimension"] == "expression" and case_id in CALM_REMOVE_EXPRESSIONS:
                skipped.append(raw_name)
                continue
        base_id = f"{emotion_id}_{case_id}"
        used_ids[base_id] = used_ids.get(base_id, 0) + 1
        lower_id = base_id if used_ids[base_id] == 1 else f"{base_id}_{used_ids[base_id]}"
        technical = case["dimension"]
        visual = technical
        if technical == "posture" and label.endswith("的表情"):
            label = label[:-2] + "姿态"
        entry = {
            "id": lower_id,
            "label": label,
            "emotionId": emotion_id,
            "styleId": style_id,
            "caseId": case_id,
            "visualDimension": visual,
            "technicalDimension": technical,
            "provenance": "directory",
            "sourceDir": source_dir,
            "sourceFile": raw_name,
        }
        lower_spirits.append(entry)
        by_emotion[emotion_id].append(lower_id)

    for item in AUTHORED:
        lower_id = f"{item['emotionId']}_{item['caseId']}"
        entry = {
            "id": lower_id,
            "label": item["label"],
            "emotionId": item["emotionId"],
            "styleId": item["styleId"],
            "caseId": item["caseId"],
            "visualDimension": "expression",
            "technicalDimension": "expression",
            "provenance": "authored",
        }
        lower_spirits.append(entry)
        by_emotion[item["emotionId"]].append(lower_id)

    for item in AUTHORED_POSTURES:
        lower_id = f"{item['emotionId']}_{item['caseId']}"
        entry = {
            "id": lower_id,
            "label": item["label"],
            "emotionId": item["emotionId"],
            "styleId": item["styleId"],
            "caseId": item["caseId"],
            "visualDimension": "posture",
            "technicalDimension": "posture",
            "provenance": "authored",
        }
        lower_spirits.append(entry)
        by_emotion[item["emotionId"]].append(lower_id)

    emotion_spirits = []
    for emotion_id, label, base_style, default_dynamic, default_expression, default_posture in EMOTIONS:
        emotion_spirits.append(
            {
                "id": emotion_id,
                "label": label,
                "kind": "calm" if emotion_id == "calm" else "emotion",
                "baseStyle": base_style,
                "defaultDynamic": default_dynamic,
                "defaultExpression": default_expression,
                "defaultPosture": default_posture,
                "lowerSpirits": by_emotion[emotion_id],
            }
        )

    stack_spirits = []
    lower_by_emotion: dict[str, list[dict]] = {e[0]: [] for e in EMOTIONS}
    for lower in lower_spirits:
        lower_by_emotion[lower["emotionId"]].append(lower)
    for emotion_id, label, _base_style, _default_dynamic, _default_expression, _default_posture in EMOTIONS:
        postures = [l for l in lower_by_emotion[emotion_id] if l["technicalDimension"] == "posture"]
        expressions = [l for l in lower_by_emotion[emotion_id] if l["technicalDimension"] == "expression"]
        for posture in postures:
            for expression in expressions:
                def short(value: str) -> str:
                    return value.split("·", 1)[1] if "·" in value else value
                stack_spirits.append(
                    {
                        "id": f"{emotion_id}_stack_{posture['caseId']}_{expression['caseId']}",
                        "label": f"{label}·{short(posture['label'])} × {short(expression['label'])}",
                        "emotionId": emotion_id,
                        "postureId": posture["id"],
                        "expressionId": expression["id"],
                        "tags": [emotion_id, posture["technicalDimension"], expression["technicalDimension"]],
                    }
                )

    catalog["emotionSpirits"] = emotion_spirits
    catalog["lowerSpirits"] = lower_spirits
    catalog["stackSpirits"] = stack_spirits
    CATALOG.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    counts = Counter(e["emotionId"] for e in lower_spirits)
    unique_cases = len(cases)
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text(
        "# 情绪神迁移报告（2026-12-16）\n\n"
        f"- 输入：`{CSV_PATH}`（{len(rows)} 行）\n"
        f"- 导入 lowerSpirit：{sum(1 for e in lower_spirits if e['provenance'] == 'directory')} 条\n"
        f"- 补写 authored lowerSpirit：{sum(1 for e in lower_spirits if e['provenance'] == 'authored')} 条\n"
        f"- 目录参数 case 总数：{unique_cases}（旧 {unique_cases - len(AUTHORED)} + 补写 {len(AUTHORED)}）\n"
        f"- 情绪分组：{', '.join(f'{k}={v}' for k, v in counts.items())}\n"
        f"- 跳过（舍弃）：{', '.join(skipped) or '无'}\n"
        f"- 未匹配：{', '.join(missing) or '无'}\n"
        "- 空情绪初始补齐：anger / fear / envy / surprise 各 1 条默认表情；shame 追加 1 条默认表情。\n"
        "- 命名：lowerSpirit id = `<emotionId>_<caseId>`，同情绪同 case 的第二解读追加 `_2`；本次无重复 case。\n"
        "- 维度一致：visualDimension 始终等于 technicalDimension；姿态名称统一以“姿态”结尾。\n",
        encoding="utf-8",
    )
    print(
        f"emotionSpirits={len(emotion_spirits)} lowerSpirits={len(lower_spirits)} stackSpirits={len(stack_spirits)} cases={unique_cases} "
        f"counts={dict(counts)} skipped={skipped} missing={missing}"
    )


if __name__ == "__main__":
    main()

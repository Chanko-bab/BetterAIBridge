// #提线 · #接线
/**
 * 接线的提示词：prompt.md 全文（设计文档 §5.5 原文，改动须同步文档）。
 * 只有一处真相，UI 与后端都用这一份。
 */

export const WIRING_PROMPT = `# 任务
你在给一张 Live2D 立绘做「提线参数接线」。机器已经为每个自由度拍了对照图：
一张图里左边是把候选参数写到量程低点、右边是写到量程高点（中间白线分开）。
你要判断：左→右的变化，是否符合这一行「内部值增大时画面应该怎么动」的期望，
以及候选参数是否正确。

# 输入
- manifest.json：模型参数清单 + 21 行自由度（cn/std/range/candidate/pair）。
- base.jpg：没有写任何探测值的参考帧。
- shots/<index>-pair.jpg：该行的左右对照图。

# 判断方法（按顺序）
1. 先看 pair 图：左右两半有没有稳定、可指认的差别（哪个部位移动/转动/张开）。
   差别只在头发丝、闪光、抖动上，算“看不出”。
2. 差别与「range 的正方向」比：
   - 画面变化方向与“参数值增大”一致 → negate=false（不加负号）。
   - 画面变化方向与“参数值增大”相反 → negate=true（加负号）。
   只判“要不要加负号”，不要写“正/反”“左/右”这类结论词。
3. 判断候选参数是否讲得通：例如「头线·x」写 ParamAngleX 后，头部应该转；
   若写的是手臂/身体参数，看图就能否掉 → param="", doubt="候选不匹配"。
4. 一行拿不准：confidence ≤ 0.3，并在 doubt 里写清缺什么证据。不要凑答案。

# 硬规则
- 只输出一个 JSON 对象，不要 Markdown 代码块以外的任何段落。
- 必须覆盖 manifest 里全部 dofs 的 index，一个不少。
- param 只能取 params 里的 id 或空串 ""，拼写必须一致。
- 不许修改 range / low / high，不许新增或删除行。
- evidence 只写“在图上看到了什么”（部位 + 方向 + 依据），不写推断过程。
- 输出语言：中文。

# 输出格式
{
  "schema": 1,
  "rows": [
    {"index": 0, "param": "translation.x", "negate": false, "confidence": 0.8,
     "evidence": "低→高：整个人物整体右移约 2cm，与屏幕右向一致", "doubt": ""},
    {"index": 4, "param": "ParamAngleZ", "negate": false, "confidence": 0.55,
     "evidence": "低→高：头部绕鼻尖顺时针倾斜（画面右肩下沉）", "doubt": "倾斜幅度小"}
  ]
}`;

export function buildPrompt(): string {
    return WIRING_PROMPT;
}

package main

import (
	"encoding/json"
	"math/rand"
	"regexp"
	"strings"
	"sync"
	"time"
)

// recallgate.go —— 「要不要回忆」的判断。
//
// 旧版只看句子里有没有「记得 / 以前 / 上次」：说「我不记得了」「记得带伞」
// 都会去翻旧事，只说「回忆」两个字也会把整天的流水倒出来。
// 这里拆成两层：
//
//	第一层 PlanRecall：纯规则，分出 skip / clarify / direct / maybe
//	第二层 classifyRecall（kernel.go）：只有 maybe 才请小脑看一眼，判断指哪件事
//
// 词表保留，但只当闸门和兜底，不再当最终判断。

// RecallPlan 是一次回忆判断的结果。
type RecallPlan struct {
	Kind string // skip / clarify / direct / maybe
	When string // 原句里的时间词，如「上周」「2026年11月29日」
	Arg  string // 原句里的人物/对象提示（不含时间与线索词）
	From string // rule / model
	Why  string
}

var recallNegations = []string{
	"不记得", "忘记了", "忘了", "想不起来", "记不清", "记不得",
	"别翻", "别提", "算了过去", "不想回忆", "没什么好回忆",
}

// 提醒句：「记得带伞」「别忘了关灯」不是问记忆。
var recallReminderRe = regexp.MustCompile(`(记得|别忘了|别忘记|记住)(带|吃|喝|买|关|拿|穿|锁|交|还|做|写|睡|回|打|说|看|听)`)

var recallCues = []string{
	"记不记得", "还记不记得", "还记得", "记得吗", "记得么", "记得嘛",
	"记得不", "想得起来", "想得起", "回忆", "想想", "想一想", "想起",
}

var recallQuestionRe = regexp.MustCompile(`[?？]|吗|呢|么|嘛|怎么样|如何|后来|还好`)

var recallTimeRes = []*regexp.Regexp{
	regexp.MustCompile(`\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*[日号]`),
	regexp.MustCompile(`\d{1,2}\s*月\s*\d{1,2}\s*[日号]`),
	regexp.MustCompile(`大前天|前天|昨天|今天|昨晚|今早`),
	regexp.MustCompile(`上上周|上周|这周|本周|上个月|上上个月|这个月`),
	regexp.MustCompile(`前年|去年|今年|那年|当年`),
	regexp.MustCompile(`小时候|那时候|当时|那天|那次|那回`),
}

// recallStopTerms 去掉没有信息量的词。
var recallStopTerms = map[string]bool{
	"那件": true, "件事": true, "事情": true, "东西": true, "以前": true,
	"时候": true, "回忆": true, "想想": true, "想起": true, "记得": true,
	"什么": true, "怎么": true, "那个": true, "这个": true, "我们": true,
	"你还": true, "还记": true, "得吗": true, "记得吗": true, "一件": true,
	"还有": true, "说过": true, "告诉": true, "一个": true, "那次": true,
}

// PlanRecall 只做规则判断，不花钱。
func PlanRecall(text string) RecallPlan {
	t := strings.TrimSpace(text)
	p := RecallPlan{Kind: "skip", From: "rule"}
	if t == "" {
		return p
	}
	for _, n := range recallNegations {
		if strings.Contains(t, n) {
			p.Why = "negation:" + n
			return p
		}
	}
	// 提醒句必须是祈使句；带问号或「还记得」的，是在问记忆。
	if recallReminderRe.MatchString(t) && !recallQuestionRe.MatchString(t) && !containsAny(t, recallCues) {
		p.Why = "reminder"
		return p
	}
	p.When = recallTimeOf(t)
	arg := recallArgOf(t)
	hasSubstance := p.When != "" || arg != ""
	hasCue := false
	for _, c := range recallCues {
		if strings.Contains(t, c) {
			hasCue = true
			break
		}
	}
	switch {
	case hasCue && hasSubstance:
		p.Kind = "direct"
		p.Arg = arg
		p.Why = "cue+substance"
	case hasCue:
		p.Kind = "clarify"
		p.Why = "cue-only"
	case hasSubstance && recallQuestionRe.MatchString(t):
		// 有时间或实体，又是问句：交小脑判断是不是在问过去的事。
		p.Kind = "maybe"
		p.Arg = arg
		p.Why = "question"
	}
	return p
}

func recallTimeOf(text string) string {
	for _, re := range recallTimeRes {
		if m := re.FindString(text); m != "" {
			return strings.Join(strings.Fields(m), "")
		}
	}
	return ""
}

// recallArgOf 抽人物/对象提示：先看引号里的词，再找不含虚词的两字实词。
func recallArgOf(text string) string {
	for _, pair := range [][2]string{{"「", "」"}, {"“", "”"}, {"\"", "\""}} {
		if i := strings.Index(text, pair[0]); i >= 0 {
			if j := strings.Index(text[i+len(pair[0]):], pair[1]); j > 0 {
				v := strings.TrimSpace(text[i+len(pair[0]) : i+len(pair[0])+j])
				if len([]rune(v)) >= 2 {
					return v
				}
			}
		}
	}
	clean := text
	for _, re := range recallTimeRes {
		clean = re.ReplaceAllString(clean, " ")
	}
	for _, t := range mineTerms(clean) {
		if recallStopTerms[t] || strings.ContainsAny(t, "的了呢吧啊吗是我你他她它") {
			continue
		}
		return t
	}
	return ""
}

// ---------- 澄清句：十二句轮换，最近四句不重复 ----------

var recallClarifyLines = []string{
	"你想让我回忆哪件事？提一句，我可能就想起来了。",
	"我一时没对上号。给我个由头？",
	"你说的是哪一回？我脑子里有几件事在打转。",
	"我好像有点印象，但抓不住。再提一句？",
	"哪件事？说个时间或者名字，我好翻。",
	"我这儿没立刻翻到。你给个线索吧。",
	"你想听哪一段？我记着不少，但不知道你指哪件。",
	"提示我一下？哪怕一个词也行。",
	"我记性没那么好，你说个具体点的，我就能想起来。",
	"是哪次的事？我慢慢想。",
	"我脑子里有点影子，但还差一点。再说一句？",
	"你提个开头，我接着往下想。",
}

var recallClarifyState = struct {
	sync.Mutex
	recent []int
}{}

// PickRecallClarifyLine 随机挑一句，最近用过的四句先排除。
func PickRecallClarifyLine() string {
	recallClarifyState.Lock()
	defer recallClarifyState.Unlock()
	used := map[int]bool{}
	for _, i := range recallClarifyState.recent {
		used[i] = true
	}
	var pool []int
	for i := range recallClarifyLines {
		if !used[i] {
			pool = append(pool, i)
		}
	}
	if len(pool) == 0 {
		recallClarifyState.recent = nil
		for i := range recallClarifyLines {
			pool = append(pool, i)
		}
	}
	idx := pool[rand.Intn(len(pool))]
	recallClarifyState.recent = append(recallClarifyState.recent, idx)
	if len(recallClarifyState.recent) > 4 {
		recallClarifyState.recent = recallClarifyState.recent[1:]
	}
	return recallClarifyLines[idx]
}

// ---------- 第二层：小脑闸门 ----------

const recallGateSystem = `你是一个回忆判断器。看清这一句是不是在让智能体回想过去的事，以及到底指哪件事。

只输出一个 JSON 对象，不要解释、不要代码块：
{"recall": true 或 false, "when": "原句里的时间词，没有就空", "about": "要回忆的那件事，两三个词", "why": "一句话理由"}

规则：
- 只是随口说「记得带伞」「别忘了吃饭」这类提醒，recall 为 false。
- 句子在说「我不记得了」「想不起来了」，recall 为 false。
- 只有真的在问过去的事，才 recall 为 true。
- about 必须是句子或材料里能对上的东西，不能自己编；对不上就留空。
- when 只能抄原句里出现的时间词，不能推算、不能补。
- 不要重复用户原句，不要把整句抄进 about。`

type recallGateOutput struct {
	Recall bool   `json:"recall"`
	When   string `json:"when"`
	About  string `json:"about"`
	Why    string `json:"why"`
}

// parseRecallGate 把模型输出收成 RecallPlan；坏输出按原计划走。
func parseRecallGate(raw string, base RecallPlan) RecallPlan {
	out := base
	out.From = "model"
	start := strings.Index(raw, "{")
	end := strings.LastIndex(raw, "}")
	if start < 0 || end <= start {
		return out
	}
	var got recallGateOutput
	if err := json.Unmarshal([]byte(raw[start:end+1]), &got); err != nil {
		return out
	}
	if !got.Recall {
		out.Kind = "skip"
		out.Why = "model:no"
		return out
	}
	about := strings.TrimSpace(got.About)
	if len([]rune(about)) < 2 || recallStopTerms[about] {
		out.Kind = "clarify"
		out.Why = "model:thin"
		return out
	}
	when := strings.TrimSpace(got.When)
	if len([]rune(when)) > 20 {
		when = ""
	}
	if when == "" {
		when = base.When
	}
	out.Kind = "direct"
	out.When = when
	out.Arg = about
	out.Why = "model:" + strings.TrimSpace(got.Why)
	return out
}

// recallGate 缓存同一句话的判断，避免重复调用。
type recallGate struct {
	mu    sync.Mutex
	cache map[string]RecallPlan
	order []string
}

func newRecallGate() *recallGate {
	return &recallGate{cache: map[string]RecallPlan{}}
}

func (g *recallGate) get(key string) (RecallPlan, bool) {
	if g == nil {
		return RecallPlan{}, false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	p, ok := g.cache[key]
	return p, ok
}

func (g *recallGate) put(key string, p RecallPlan) {
	if g == nil {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if _, ok := g.cache[key]; !ok {
		g.order = append(g.order, key)
		if len(g.order) > 256 {
			old := g.order[0]
			g.order = g.order[1:]
			delete(g.cache, old)
		}
	}
	g.cache[key] = p
}

// recallQuery 把判断结果变成检索用的查询串。
func recallQuery(p RecallPlan) string {
	parts := make([]string, 0, 2)
	if p.When != "" {
		parts = append(parts, p.When)
	}
	if p.Arg != "" {
		parts = append(parts, p.Arg)
	}
	return strings.Join(parts, " ")
}

// recallClarifyNotice 是落日志用的标题；正文由调用方决定。
func recallClarifyNotice() string {
	return "（我一时没想起来，问了一句是哪件事。）"
}

var _ = time.Now

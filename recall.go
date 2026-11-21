package main

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

// recallBudgetRunes 是一次回忆最多翻出多少字。它比常驻摘要大，但仍然有限：
// 回忆是「翻到一段」，不是把整库塞进提示词。
const recallBudgetRunes = 1200

// RecallWindow 是用户这句话里提到的时间段。闭区间，按自然日对齐。
type RecallWindow struct {
	From  time.Time
	To    time.Time
	Label string
}

var (
	reFullDate = regexp.MustCompile(`(\d{4})[年.\-/](\d{1,2})[月.\-/](\d{1,2})[日号]?`)
	reMonthDay = regexp.MustCompile(`(\d{1,2})月(\d{1,2})[日号]`)
	reRecentN  = regexp.MustCompile(`最近(\d{1,3})天`)
	reDaysAgo  = regexp.MustCompile(`(\d{1,3})天前`)
)

var recallIntentWords = []string{
	"记得", "还记得", "回忆", "想起来", "想起", "以前", "上次", "那次", "那天", "当时", "之前",
}

// DetectRecall 判断这句话是不是在让她回忆，并解析提到的时段。
// 没有提到时间时，默认最近三天——这和常驻提示词只放最近三日摘要的口径一致。
func DetectRecall(text string, now time.Time) (RecallWindow, bool) {
	if !containsAny(text, recallIntentWords) {
		return RecallWindow{}, false
	}
	loc := now.Location()
	startOfDay := func(t time.Time) time.Time {
		return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, loc)
	}
	endOfDay := func(t time.Time) time.Time {
		return time.Date(t.Year(), t.Month(), t.Day(), 23, 59, 59, 0, loc)
	}
	day := func(offset int) RecallWindow {
		d := now.AddDate(0, 0, offset)
		return RecallWindow{From: startOfDay(d), To: endOfDay(d), Label: d.Format("2006-01-02")}
	}

	// 1) 明确日期：2026年11月18日 / 2026.11.18 / 11月18日
	if dates := parseDates(text, now); len(dates) >= 2 {
		from, to := dates[0], dates[1]
		if to.Before(from) {
			from, to = to, from
		}
		return RecallWindow{From: startOfDay(from), To: endOfDay(to),
			Label: from.Format("2006-01-02") + " 到 " + to.Format("2006-01-02")}, true
	} else if len(dates) == 1 {
		return RecallWindow{From: startOfDay(dates[0]), To: endOfDay(dates[0]),
			Label: dates[0].Format("2006-01-02")}, true
	}

	// 2) 相对日：今天 / 昨天 / 前天 / 大前天
	switch {
	case strings.Contains(text, "大前天"):
		return day(-3), true
	case strings.Contains(text, "前天"):
		return day(-2), true
	case strings.Contains(text, "昨天") || strings.Contains(text, "昨晚"):
		return day(-1), true
	case strings.Contains(text, "今天") || strings.Contains(text, "今早") || strings.Contains(text, "今晚"):
		return day(0), true
	}

	// 3) 最近 N 天 / N 天前
	if m := reRecentN.FindStringSubmatch(text); len(m) == 2 {
		n, _ := strconv.Atoi(m[1])
		if n < 1 {
			n = 1
		}
		to := now
		from := startOfDay(now.AddDate(0, 0, -(n - 1)))
		return RecallWindow{From: from, To: to, Label: "最近" + m[1] + "天"}, true
	}
	if m := reDaysAgo.FindStringSubmatch(text); len(m) == 2 {
		n, _ := strconv.Atoi(m[1])
		return day(-n), true
	}

	// 4) 这几天 / 这周 / 上周 / 这个月 / 上个月
	switch {
	case strings.Contains(text, "这几天"), strings.Contains(text, "最近几天"):
		return RecallWindow{From: startOfDay(now.AddDate(0, 0, -2)), To: now, Label: "这几天"}, true
	case strings.Contains(text, "这周"), strings.Contains(text, "本周"):
		return RecallWindow{From: startOfDay(now.AddDate(0, 0, -6)), To: now, Label: "这周"}, true
	case strings.Contains(text, "上周"):
		return RecallWindow{From: startOfDay(now.AddDate(0, 0, -13)), To: endOfDay(now.AddDate(0, 0, -7)), Label: "上周"}, true
	case strings.Contains(text, "这个月"), strings.Contains(text, "本月"):
		from := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, loc)
		return RecallWindow{From: from, To: now, Label: "这个月"}, true
	case strings.Contains(text, "上个月"), strings.Contains(text, "上月"):
		from := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, loc).AddDate(0, -1, 0)
		to := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, loc).Add(-time.Second)
		return RecallWindow{From: from, To: to, Label: "上个月"}, true
	}

	// 5) 只说了「上次/那天」但没给时间：按最近三天翻。
	return RecallWindow{From: startOfDay(now.AddDate(0, 0, -2)), To: now, Label: "最近三天"}, true
}

// parseDates 按出现顺序收集句子里的日期，年份缺省时取今年（若月份比现在大，算去年）。
func parseDates(text string, now time.Time) []time.Time {
	type hit struct {
		at int
		t  time.Time
	}
	var hits []hit
	for _, m := range reFullDate.FindAllStringSubmatchIndex(text, -1) {
		y, _ := strconv.Atoi(text[m[2]:m[3]])
		mo, _ := strconv.Atoi(text[m[4]:m[5]])
		d, _ := strconv.Atoi(text[m[6]:m[7]])
		if mo < 1 || mo > 12 || d < 1 || d > 31 {
			continue
		}
		hits = append(hits, hit{at: m[0], t: time.Date(y, time.Month(mo), d, 0, 0, 0, 0, now.Location())})
	}
	if len(hits) == 0 {
		for _, m := range reMonthDay.FindAllStringSubmatchIndex(text, -1) {
			mo, _ := strconv.Atoi(text[m[2]:m[3]])
			d, _ := strconv.Atoi(text[m[4]:m[5]])
			if mo < 1 || mo > 12 || d < 1 || d > 31 {
				continue
			}
			y := now.Year()
			if time.Month(mo) > now.Month() {
				y--
			}
			hits = append(hits, hit{at: m[0], t: time.Date(y, time.Month(mo), d, 0, 0, 0, 0, now.Location())})
		}
	}
	if len(hits) > 2 {
		hits = hits[:2]
	}
	out := make([]time.Time, 0, len(hits))
	for _, h := range hits {
		out = append(out, h.t)
	}
	return out
}

func containsAny(text string, words []string) bool {
	for _, w := range words {
		if strings.Contains(text, w) {
			return true
		}
	}
	return false
}

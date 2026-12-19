package main

import (
	"fmt"
	"strings"
)

// The placeholder engine is the only way program text reaches a model. A
// template names what it needs; if a value is missing the sentence around it
// disappears instead of leaving a hole or a made-up default.
//
// Two forms are supported:
//
//	{{key}}              replaced by the value, empty when missing
//	{{?key}}...{{/key}}  kept only when the value is non-empty
//
// Nested conditionals are rejected: one level is enough for every template we
// ship, and a flat grammar stays reviewable.
var placeholderKeys = map[string]struct{}{
	"user":     {},
	"agent":    {},
	"relation": {},
	"address":  {},
	"time":     {},
	"date":     {},
	"mood":     {},
	"drive":    {},
	"summary":  {},
	"ability":  {},
	"project":  {},
	"function": {},
	"actor":    {},
	"text":     {},
}

// Render fills a template. It is an error to use an unregistered key or to
// leave an unrendered {{ behind: both mean the template was written wrong.
func Render(tpl string, vals map[string]string) (string, error) {
	out, err := renderTemplate(tpl, vals, 0)
	if err != nil {
		return "", err
	}
	if strings.Contains(out, "{{") {
		return "", fmt.Errorf("占位符没有渲染干净：%q", out)
	}
	return out, nil
}

// Validate checks a template without needing real values.
func Validate(tpl string) error {
	vals := make(map[string]string, len(placeholderKeys))
	for k := range placeholderKeys {
		vals[k] = "x"
	}
	_, err := Render(tpl, vals)
	return err
}

// RenderValues is the convenience form used by block builders: it renders and
// turns a template error into an empty block (a bad template must not break a
// chat turn; tests catch it earlier via Validate).
func renderBlock(tpl string, vals map[string]string) string {
	out, err := Render(tpl, vals)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

func renderTemplate(tpl string, vals map[string]string, depth int) (string, error) {
	if depth > 4 {
		return "", fmt.Errorf("占位符条件段嵌套过深")
	}
	var b strings.Builder
	rest := tpl
	for {
		open := strings.Index(rest, "{{")
		if open < 0 {
			b.WriteString(rest)
			break
		}
		b.WriteString(rest[:open])
		rest = rest[open:]
		switch {
		case strings.HasPrefix(rest, "{{?"):
			key, body, tail, err := splitConditional(rest)
			if err != nil {
				return "", err
			}
			if _, ok := placeholderKeys[key]; !ok {
				return "", fmt.Errorf("未登记的占位符：%q", key)
			}
			if strings.Contains(body, "{{?") {
				return "", fmt.Errorf("条件段不支持嵌套：%q", key)
			}
			if strings.TrimSpace(vals[key]) != "" {
				inner, err := renderTemplate(body, vals, depth+1)
				if err != nil {
					return "", err
				}
				b.WriteString(inner)
			}
			rest = tail
		case strings.HasPrefix(rest, "{{/"):
			return "", fmt.Errorf("多余的结束标签：%q", rest)
		default:
			end := strings.Index(rest, "}}")
			if end < 0 {
				return "", fmt.Errorf("占位符没有闭合：%q", rest)
			}
			key := strings.TrimSpace(rest[2:end])
			if _, ok := placeholderKeys[key]; !ok {
				return "", fmt.Errorf("未登记的占位符：%q", key)
			}
			b.WriteString(vals[key])
			rest = rest[end+2:]
		}
	}
	return b.String(), nil
}

func splitConditional(s string) (key, body, tail string, err error) {
	end := strings.Index(s, "}}")
	if end < 0 {
		return "", "", "", fmt.Errorf("条件段没有闭合：%q", s)
	}
	key = strings.TrimSpace(s[3:end])
	if key == "" {
		return "", "", "", fmt.Errorf("条件段缺少键名")
	}
	start := end + 2
	closeTag := "{{/" + key + "}}"
	stop := strings.Index(s[start:], closeTag)
	if stop < 0 {
		return "", "", "", fmt.Errorf("条件段 %q 缺少结束标签", key)
	}
	body = s[start : start+stop]
	tail = s[start+stop+len(closeTag):]
	return key, body, tail, nil
}

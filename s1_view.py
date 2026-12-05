import io
p = r"live2d_view.go"
s = io.open(p, encoding="utf-8").read()

s = s.replace("""	ExprWeight float64 `json:"exprWeight"`
	AmpScale   float64 `json:"ampScale"`
}""", """	ExprWeight float64 `json:"exprWeight"`
	AmpScale   float64 `json:"ampScale"`
	// IdleMotion 是「微动」开关：呼吸式的位置漂移与随机眨眼、视线。
	IdleMotion *bool `json:"idleMotion,omitempty"`
}""")

s = s.replace("""	return Live2DView{Scale: 1, OffsetX: 0, OffsetY: 0, ExprWeight: 1, AmpScale: 1}""",
"""	on := true
	return Live2DView{Scale: 1, OffsetX: 0, OffsetY: 0, ExprWeight: 1, AmpScale: 1, IdleMotion: &on}""")

s = s.replace("""	if out.AmpScale < 0.6 || out.AmpScale > 1.5 {
		out.AmpScale = 1
	}
	return out""", """	if out.AmpScale < 0.6 || out.AmpScale > 1.5 {
		out.AmpScale = 1
	}
	if out.IdleMotion == nil {
		on := true
		out.IdleMotion = &on
	}
	return out""")

s = s.replace("""	out.AmpScale = clampViewFloat(out.AmpScale, 0.6, 1.5)
	return out""", """	out.AmpScale = clampViewFloat(out.AmpScale, 0.6, 1.5)
	if out.IdleMotion == nil {
		on := true
		out.IdleMotion = &on
	}
	return out""")

io.open(p, "w", encoding="utf-8", newline="\n").write(s)
print("view ok")

p2 = r"live2d_view_test.go"
t = io.open(p2, encoding="utf-8").read()
t = t.replace("""	if got.Scale != 1.1 || got.OffsetX != 10 {""", """	if got.Scale != 1.1 || got.OffsetX != 10 {""")
io.open(p2, "w", encoding="utf-8", newline="\n").write(t)

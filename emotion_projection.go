package main

import "math"

// 情绪投射：小脑只选一个主情绪档位，代码按静态关系图把这次变化一次性
// 投射到相关情绪。关系权重是固定的语义常量，不是新的运行时状态。
//
// 约束：
//   - 只做一层，派生目标不再触发第二次投射；
//   - 推动的增量不得超过主情绪增量，最终值不得超过主情绪最终值；
//   - 压制可以超过主情绪增量，只受目标 0 下界约束；
//   - 目标已有的 Delta 只乘一次，HalfLife/Seeds 仍由原有衰减逻辑负责。

const (
	projectionBandMaxUnits = 2700.0 // 主情绪 5 档对应的内部单位
	projectionPower        = 2.0    // 二次曲线：低档影响小，高档明显变陡

	reasonEffectKnee = 30.0 // 离开中性区后开始连续变陡
	reasonEffectSpan = 70.0 // 从 30 到 100
	reasonWallStart  = 70.0 // 从这里起，理智继续向极端走越来越难
	reasonWallSpan   = 30.0 // 70 → 100
)

type emotionProjectionLink struct {
	Target string
	Weight float64
}

type emotionProjectionRule struct {
	Push     []emotionProjectionLink
	Suppress []emotionProjectionLink
}

var emotionProjectionRules = map[string]emotionProjectionRule{
	"joy": {
		Push:     []emotionProjectionLink{{"love", 0.45}, {"pride", 0.40}},
		Suppress: []emotionProjectionLink{{"sadness", 0.60}},
	},
	"love": {
		Push:     []emotionProjectionLink{{"joy", 0.40}, {"pride", 0.25}},
		Suppress: []emotionProjectionLink{{"anger", 0.60}, {"fear", 0.45}},
	},
	"pride": {
		Push:     []emotionProjectionLink{{"joy", 0.30}},
		Suppress: []emotionProjectionLink{{"shame", 0.55}, {"fear", 0.25}},
	},
	"anger": {
		Push:     []emotionProjectionLink{{"disgust", 0.40}, {"envy", 0.25}},
		Suppress: []emotionProjectionLink{{"anxiety", 0.50}},
	},
	"anxiety": {
		Push:     []emotionProjectionLink{{"fear", 0.45}, {"shame", 0.25}},
		Suppress: []emotionProjectionLink{{"joy", 0.20}, {"pride", 0.25}},
	},
	"fear": {
		Push:     []emotionProjectionLink{{"anxiety", 0.45}, {"shame", 0.20}},
		Suppress: []emotionProjectionLink{{"joy", 0.25}, {"anger", 0.25}},
	},
	"sadness": {
		Push:     []emotionProjectionLink{{"shame", 0.35}, {"anxiety", 0.25}},
		Suppress: []emotionProjectionLink{{"joy", 0.30}, {"pride", 0.20}},
	},
	"shame": {
		Push:     []emotionProjectionLink{{"sadness", 0.40}},
		Suppress: []emotionProjectionLink{{"anger", 0.55}},
	},
	"disgust": {
		Push:     []emotionProjectionLink{{"anger", 0.45}},
		Suppress: []emotionProjectionLink{{"love", 1.20}, {"joy", 0.25}},
	},
	"envy": {
		Push:     []emotionProjectionLink{{"anger", 0.35}, {"shame", 0.25}},
		Suppress: []emotionProjectionLink{{"pride", 0.25}},
	},
	"surprise": {
		Push: []emotionProjectionLink{{"confusion", 0.40}, {"fear", 0.30}},
	},
	"confusion": {
		Push:     []emotionProjectionLink{{"anxiety", 0.30}},
		Suppress: []emotionProjectionLink{{"pride", 0.35}, {"joy", 0.15}},
	},
}

// reasonEffectFactor 是理智对“情绪变化幅度”和“情绪半衰期”的共同乘数。
// 30 以内保持中性；之外用连续的二次曲线向两极变陡，没有平台段。
// +100 只趋近极小可动值，-100 达到最大的加速值。
func reasonEffectFactor(reason float64) float64 {
	r := clamp(reason, reasonMin, reasonMax)
	if r > reasonEffectKnee {
		u := (r - reasonEffectKnee) / reasonEffectSpan
		return 1 - 0.95*u*u
	}
	if r < -reasonEffectKnee {
		u := (-r - reasonEffectKnee) / reasonEffectSpan
		return 1 + 1.40*u*u
	}
	return 1
}

// moveReasonOnSlope 计算从 start（|start| >= 70）向外尝试 effort 点后，
// 实际还能走多远。该段阻力 B(x) = ((100-x)/30)^2，沿距离积分得到
//
//	effort = ∫_start^end dx / B(x)
//
// 因此越接近 100，需要的尝试量越大；有限 effort 只能渐近 100。
func moveReasonOnSlope(start, effort float64) float64 {
	if effort <= 0 {
		return math.Max(start, reasonWallStart)
	}
	if start < reasonWallStart {
		start = reasonWallStart
	}
	if start >= reasonMax {
		return reasonMax
	}
	denom := 1/(reasonMax-start) + effort/(reasonWallSpan*reasonWallSpan)
	if denom <= 0 || math.IsInf(denom, 0) || math.IsNaN(denom) {
		return start
	}
	end := reasonMax - 1/denom
	return clamp(end, start, reasonMax)
}

// attenuateReasonOutward 只削减“继续远离 0、朝 ±100 走”的理智增量；
// 向中性方向恢复不打折。跨过 70 的大步会拆成两段，不能一步跳过坡。
func attenuateReasonOutward(current, delta float64) float64 {
	if delta == 0 {
		return 0
	}
	dir := 1.0
	if delta < 0 {
		dir = -1.0
	}
	curAbs := math.Abs(current)
	want := math.Abs(delta)

	// 同号向外：70 以内全走，超过 70 的部分才进入坡。
	if (current >= 0 && delta > 0) || (current <= 0 && delta < 0) {
		if curAbs < reasonWallStart {
			room := reasonWallStart - curAbs
			if want <= room {
				return delta
			}
			end := moveReasonOnSlope(reasonWallStart, want-room)
			return dir * ((reasonWallStart - curAbs) + (end - reasonWallStart))
		}
		end := moveReasonOnSlope(curAbs, want)
		return dir * (end - curAbs)
	}

	// 朝中性走。普通情况完整保留；只有跨过 0 后还一路冲到另一侧 70 以外，才处理尾部。
	endpoint := current + delta
	if current*endpoint >= 0 {
		return delta
	}
	zeroTravel := curAbs
	remain := want - zeroTravel
	if remain <= reasonWallStart {
		return delta
	}
	end := moveReasonOnSlope(reasonWallStart, remain-reasonWallStart)
	return dir * (zeroTravel + reasonWallStart + (end - reasonWallStart))
}

// emotionProjectionAmount 返回一次投射的未封顶幅度（内部单位）。
// D 是主情绪实际增量。比例 D/U × D 使强度呈二次变陡，而非线性固定比例。
func emotionProjectionAmount(weight, targetDelta, mainChange float64) float64 {
	if weight <= 0 || targetDelta <= 0 || mainChange <= 0 {
		return 0
	}
	s := mainChange / projectionBandMaxUnits
	return weight * targetDelta * mainChange * math.Pow(s, projectionPower-1)
}

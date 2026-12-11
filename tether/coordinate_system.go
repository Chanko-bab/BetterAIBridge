// Package tether 的消费层外壳（Go）。
// 事实源 = coordinate-system.json（与前端同一份），编译期嵌入。
// 见 提线底层二维坐标系-消费层-设计.md §1 / §5 / §6.2 / §7。
package tether

import (
	_ "embed"
	"encoding/json"
	"fmt"
)

//go:embed coordinate-system.json
var coordinateSystemJSON []byte

// Vec2 二维坐标/尺寸（du）。
type Vec2 struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// FrameSpec 框。
type FrameSpec struct {
	ID     string `json:"id"`
	CN     string `json:"cn"`
	Center Vec2   `json:"center"`
	Size   Vec2   `json:"size"`
}

// ParamRef 模型映射。
type ParamRef struct {
	Target string `json:"target"` // "param" | "stage"
	Std    string `json:"std"`
	Pol    int    `json:"pol,omitempty"`  // 坐标正方向与参数正方向同向 = 1
	Pair   string `json:"pair,omitempty"` // 成对参数（如 ParamEyeLOpen / ParamEyeROpen）
}

// Dof 自由度。
type Dof struct {
	Key      string      `json:"key"`
	Kind     string      `json:"kind"`
	Range    [2]float64  `json:"range"`
	Positive string      `json:"positive"`
	Param    ParamRef    `json:"param"`
}

// LineSpec 线。
type LineSpec struct {
	ID        string `json:"id"`
	CN        string `json:"cn"`
	Shape     string `json:"shape"`
	// Size 形状尺寸：圆/点=半径（数字）、矩形=宽×高（{x,y}）、横杆=宽（数字）；臂链/边缘条缺省。
	Size      any    `json:"size,omitempty"`
	Container string `json:"container"`
	Dofs      []Dof  `json:"dofs"`
}

// CoordSystem 坐标系整体。
type CoordSystem struct {
	Version int                  `json:"version"`
	Unit    string               `json:"unit"`
	Origin  Vec2                 `json:"origin"`
	Frames  map[string]FrameSpec `json:"frames"`
	Lines   []LineSpec           `json:"lines"`
}

// LoadCoordinateSystem 从嵌入的 JSON 加载坐标系，并在加载期完成校验（§7）。
func LoadCoordinateSystem() (*CoordSystem, error) {
	var cs CoordSystem
	if err := json.Unmarshal(coordinateSystemJSON, &cs); err != nil {
		return nil, err
	}
	if err := cs.Validate(); err != nil {
		return nil, err
	}
	return &cs, nil
}

// Validate 校验坐标系的结构不变量（§7）：失败即报错，不静默降级。
func (cs *CoordSystem) Validate() error {
	if cs.Version != 1 {
		return fmt.Errorf("version: 期望 1，实际 %d", cs.Version)
	}
	if cs.Unit != "du" {
		return fmt.Errorf("unit: 期望 du，实际 %q", cs.Unit)
	}
	ids := make(map[string]bool, len(cs.Frames)+len(cs.Lines))
	for id := range cs.Frames {
		ids[id] = true
	}
	for _, line := range cs.Lines {
		ids[line.ID] = true
	}
	for _, line := range cs.Lines {
		if !validShape(line.Shape) {
			return fmt.Errorf("%s: shape %q 非法", line.ID, line.Shape)
		}
		if !ids[line.Container] {
			return fmt.Errorf("%s: container %q 不存在", line.ID, line.Container)
		}
		if len(line.Dofs) == 0 {
			return fmt.Errorf("%s: 自由度为空", line.ID)
		}
		for _, dof := range line.Dofs {
			if !validDofKind(dof.Kind) {
				return fmt.Errorf("%s.%s: kind %q 非法", line.ID, dof.Key, dof.Kind)
			}
			if dof.Param.Target != "param" && dof.Param.Target != "stage" {
				return fmt.Errorf("%s.%s: target %q 必须是 param|stage", line.ID, dof.Key, dof.Param.Target)
			}
			if !(dof.Range[0] < dof.Range[1]) {
				return fmt.Errorf("%s.%s: range 非法 [%v, %v]", line.ID, dof.Key, dof.Range[0], dof.Range[1])
			}
			if dof.Param.Target == "stage" && dof.Param.Std != "translation.x" && dof.Param.Std != "translation.y" {
				return fmt.Errorf("%s.%s: target=stage 但 std=%q 不是 translation.x/y", line.ID, dof.Key, dof.Param.Std)
			}
			if dof.Param.Target == "param" && dof.Param.Std == "" {
				return fmt.Errorf("%s.%s: target=param 但 std 为空", line.ID, dof.Key)
			}
		}
	}
	return nil
}

func validShape(s string) bool {
	switch s {
	case "circle", "rect", "dot", "bar", "arm-chain", "edge":
		return true
	}
	return false
}

func validDofKind(k string) bool {
	switch k {
	case "position", "size", "angle", "slide":
		return true
	}
	return false
}

// 稳定 ID 常量（与线定义一一对应）。
const (
	LineCaptureLine  = "CaptureLine"
	LineHeadLine     = "HeadLine"
	LineEyeLine      = "EyeLine"
	LineBodyLine     = "BodyLine"
	LineShoulderLine = "ShoulderLine"
	LineArmLine      = "ArmLine"
	LineBreathLine   = "BreathLine"
	LineBlinkLine    = "BlinkLine"
)

// #提线 · #坐标系
// ────────────────────────────────────────────────────────────
// 提线底层二维坐标系 · 基础层（纯类型定义）
//
// 依据：E:/MyProgram/BetterAIbridge-GO版/提线底层二维坐标系-设计.md
// 定位：只定义「坐标系 + 框 + 线（几何/移动/包含）+ 参数映射」的类型；
//       唯一事实源 = tether/coordinate-system.json（由消费层 coordinateSystem.ts 加载校验）。
// 单位：du（design unit）；原点 = 活线中心；x 右正、y 上正。
// ────────────────────────────────────────────────────────────

export type FrameId = "ActiveFrame" | "AuxFrame";   // LockFrame 本轮仅命名

export type LineId =
  | "CaptureLine" | "HeadLine" | "EyeLine"
  | "BodyLine" | "ShoulderLine" | "ArmLine"
  | "BreathLine" | "LeftEyeLine" | "RightEyeLine" | "MouthLine"
  // 提线层（无图形，直接映射参数；追加不改十线几何框架）
  | "BrowLine" | "SmileEyeLine" | "MouthCornerLine" | "FaceRedLine";

export interface Vec2 { x: number; y: number; }     // du

export interface FrameSpec {
  id: FrameId;
  cn: string;          // 中文名
  center: Vec2;        // 中心（相对原点）
  size: Vec2;          // 宽 × 高（du）
}

/** 自由度移动方式 */
export type DofKind = "position" | "size" | "angle" | "slide";

/** 输出目标：stage = 舞台平移（非参数）；param = Live2D 参数 */
export type DofTarget = "stage" | "param";

export interface ParamRef {
  target: DofTarget;
  std: string;         // target="param" = Live2D 标准参数名；"stage" = "translation.x"|"translation.y"
  pol?: 1 | -1;        // 极性：几何正方向 → 目标正方向（默认 1）
  pair?: string;       // 成对同值参数（眨眼线 EyeLOpen/EyeROpen）
}

export interface Dof {
  key: string;                        // 自由度名
  kind: DofKind;
  range: [number, number];            // 几何量程（du 或归一）
  positive: string;                   // 正方向语义（面向屏幕）
  param: ParamRef;
}

export type LineShape = "circle" | "rect" | "dot" | "bar" | "arm-chain" | "edge";

export interface LineSpec {
  id: LineId;
  cn: string;                        // 中文名
  shape: LineShape;
  size?: number | Vec2;              // 圆=半径，矩形=宽×高，横杆=宽，点=半径；臂链/边缘条由渲染层定尺寸
  container: FrameId | LineId;       // 包含关系：框 id 或线 id（眼线⊂头线）
  dofs: Dof[];
}

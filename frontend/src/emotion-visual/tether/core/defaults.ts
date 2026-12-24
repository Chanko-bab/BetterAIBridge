// #提线 · #坐标系
/**
 * 提线默认几何映射与静止值（27 DOF 静态回退表）。
 * 只含静态表与纯换算；标定、动态层状态与宿主写入在 runtime.ts。
 */

/** 27 DOF 静态 gain 回退表（§5.1）：gain = 参数跨度，使归一化 [0,1] 映满参数量程。 */
export const DEFAULT_GAINS: Record<string, number> = {
  "CaptureLine.depth": 60,   // ParamBodyAngleY ±30
  "CaptureLine.tilt": 60,    // ParamAngleZ ±30
  "HeadLine.x": 60,          // ParamAngleX ±30
  "HeadLine.y": 60,          // ParamAngleY ±30
  // 提线层（无图形，2026-12-10 追加 22–24 行）：几何 [-1,1] 直映参数 [-1,1]。
  "BrowLine.L": 2,           // ParamBrowLY ±1
  "BrowLine.R": 2,           // ParamBrowRY ±1
  "SmileEyeLine.L": 2,       // ParamEyeLSmile 0..1（负值由引擎钳到 0）
  "SmileEyeLine.R": 2,       // ParamEyeRSmile 0..1
  "MouthCornerLine.corner": 2, // ParamMouthForm ±1
  "FaceRedLine.red": 2,      // ParamCheek 0..1（负值由引擎钳到 0；0=不脸红）
  "EyeLine.x": 2,            // ParamEyeBallX ±1
  "EyeLine.y": 2,            // ParamEyeBallY ±1
  "BodyLine.x": 20,          // ParamBodyAngleX ±10
  "BodyLine.y": 20,          // ParamBodyAngleZ ±10
  "ShoulderLine.y": 2,       // ParamShoulderY ±1
  "ArmLine.elbowL": 1,       // ParamArmLA [0,1]
  "ArmLine.wristL": 2,       // ParamArmLB：几何 [-1,1] → 参数 [0,1]（中心=静止）
  "ArmLine.handL": 2,        // ParamHandL [-1,1]
  "ArmLine.elbowR": 1,       // ParamArmRA [0,1]
  "ArmLine.wristR": 2,       // ParamArmRB：同上
  "ArmLine.handR": 2,        // ParamHandR [-1,1]
  "BreathLine.y": 2,         // ParamBreath ±1（呼吸幅度；旧 0.4 太弱）
  "LeftEyeLine.y": 2,         // ParamEyeLOpen [0,1]：y=-40→0 闭 / y=0→1 正好睁开 / y=40→2（模型夹到 1 瞪大）
  "RightEyeLine.y": 2,        // ParamEyeROpen 同上（左右眼线各独立）
  "MouthLine.open": 1,        // ParamMouthOpenY 0..1：几何 -1=闭 / 0=半张 / 1=全张（缺省闭）
};

/** 27 DOF 静态 offset 回退表：offset = 参数最小值，使几何中点 → 0（对称参数不漂移）。 */
export const DEFAULT_OFFSETS: Record<string, number> = {
  "CaptureLine.depth": -30,
  "CaptureLine.tilt": -30,
  "HeadLine.x": -30,
  "HeadLine.y": -30,
  "BrowLine.L": -1,
  "BrowLine.R": -1,
  "SmileEyeLine.L": -1,
  "SmileEyeLine.R": -1,
  "MouthCornerLine.corner": -1,
  "FaceRedLine.red": -1,
  "EyeLine.x": -1,
  "EyeLine.y": -1,
  "BodyLine.x": -10,
  "BodyLine.y": -10,
  "ShoulderLine.y": -1,
  "ArmLine.elbowL": 0,
  "ArmLine.wristL": -1,
  "ArmLine.handL": -1,
  "ArmLine.elbowR": 0,
  "ArmLine.wristR": -1,
  "ArmLine.handR": -1,
  "BreathLine.y": -1,
  "LeftEyeLine.y": 0,
  "RightEyeLine.y": 0,
  "MouthLine.open": 0,
};

/** 静止几何值：嘴型线缺省闭合（range 最小端），其余 0 在量程内取 0，否则最近边界。 */
export function restGeometry(lineId: string, dofKey: string, range: readonly [number, number]): number {
  if (lineId === "MouthLine" && dofKey === "open") return range[0];
  const [lo, hi] = range;
  return lo <= 0 && 0 <= hi ? 0 : 0 < lo ? lo : hi;
}

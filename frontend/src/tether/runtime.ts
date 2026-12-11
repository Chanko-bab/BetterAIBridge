/**
 * 提线运行时（框架层）。
 * `coordinateSystem.ts` 的唯一消费者：持有 CoordState → resolve() → 宿主写参/位移。
 * 见 提线底层二维坐标系-运行时接线-设计.md §3.1。
 *
 * 本阶段：无平滑、无治理，直接写值；gain/offset 用静态回退表（§5.1）。
 * pol 一律来自 JSON（当前全 1），标定是后续环节（方向语义文档 §6）。
 */
import { cs, resolve, type CoordState, type DofCalib } from "./coordinateSystem";
import type { LineId } from "./types";

/** 宿主最小契约（沿用旧 TetherHost 语义，去掉 width/height）。 */
export interface RuntimeHost {
  hasParam(id: string): boolean;
  writeParam(id: string, value: number): void;
  /** 捕线 x/y（target="stage"）走这里；宿主无 Position 参数时用它做位移。 */
  setOffset?(x: number, y: number): void;
}

/** 19 DOF 静态 gain 回退表（§5.1）：gain = 参数跨度，使归一化 [0,1] 映满参数量程。 */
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
};

/** 19 DOF 静态 offset 回退表：offset = 参数最小值，使几何中点 → 0（对称参数不漂移）。 */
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
};

export class CoordRuntime {
  private readonly gains: Record<string, number>;
  private readonly offsets: Record<string, number>;
  private coordState: CoordState = {};
  /**
   * 标定表（每模型一份）：lineId.dofKey → {e,f,g,pol}。
   * 空 = 走旧增益/偏移；非空 = resolve 走分段仿射（几何三档落参数三档）。
   * 探测完成后由 live2d-stage 实参注入，可热替换（不用重建运行时）。
   */
  private calib: Record<string, DofCalib>;

  constructor(
    private readonly host: RuntimeHost,
    gains: Record<string, number> = DEFAULT_GAINS,
    offsets: Record<string, number> = DEFAULT_OFFSETS,
    /** 标定表（每模型一份）：lineId.dofKey → {e,f,g,pol}；有则 resolve 走分段仿射。 */
    calib: Record<string, DofCalib> = {},
  ) {
    this.gains = gains;
    this.offsets = offsets;
    this.calib = calib;
    // 静止锁：19 个 DOF 全部预置到静止值（0 在量程内取 0，否则取最近边界）。
    // 每帧 tick 写全部参数 → 模型自带 idle/物理不再自由漂移（限制留待「动态拟真」）。
    for (const line of cs.lines) {
      for (const dof of line.dofs) {
        const [lo, hi] = dof.range;
        const rest = lo <= 0 && 0 <= hi ? 0 : 0 < lo ? lo : hi;
        (this.coordState[line.id] ??= {})[dof.key] = rest;
      }
    }
  }

  /** 设置单个 DOF 的几何值（夹到该 DOF 的 range）。 */
  setDof(lineId: LineId, dofKey: string, value: number): void {
    const line = cs.lines.find((l) => l.id === lineId);
    const dof = line?.dofs.find((d) => d.key === dofKey);
    if (!dof) return;
    const [lo, hi] = dof.range;
    const v = value < lo ? lo : value > hi ? hi : value;
    (this.coordState[lineId] ??= {})[dofKey] = v;
  }

  /** 批量设置几何值。 */
  setMany(partial: Record<string, Record<string, number>>): void {
    for (const [lineId, dofs] of Object.entries(partial)) {
      for (const [dofKey, value] of Object.entries(dofs)) {
        this.setDof(lineId as LineId, dofKey, value);
      }
    }
  }

  /** resolve + 写参/位移（§3.1）。 */
  tick(): void {
    const out = resolve(this.coordState, { gains: this.gains, offsets: this.offsets, calib: this.calib });
    let ox: number | undefined;
    let oy: number | undefined;
    for (const line of cs.lines) {
      for (const dof of line.dofs) {
        if (dof.param.target === "stage") {
          if (dof.param.std === "translation.x") ox = out[dof.param.std];
          else if (dof.param.std === "translation.y") oy = out[dof.param.std];
          continue;
        }
        const value = out[dof.param.std];
        if (value === undefined) continue;
        // 人工接线：校准行可指定实际写入的参数名（别名/改绑），缺省仍用冻结表 std。
        const name = this.calib[`${line.id}.${dof.key}`]?.param || dof.param.std;
        if (this.host.hasParam(name)) this.host.writeParam(name, value);
        if (dof.param.pair) {
          const pairValue = out[dof.param.pair];
          if (pairValue !== undefined && this.host.hasParam(dof.param.pair)) {
            this.host.writeParam(dof.param.pair, pairValue);
          }
        }
      }
    }
    if (this.host.setOffset && (ox !== undefined || oy !== undefined)) {
      this.host.setOffset(ox ?? 0, oy ?? 0);
    }
  }

  /** 当前几何状态（只读快照）。 */
  state(): CoordState {
    return this.coordState;
  }

  /** 热替换标定表（探测完成 / 切模型时调）；传空对象即退回旧增益模式。 */
  setCalib(calib: Record<string, DofCalib>): void {
    this.calib = calib ?? {};
  }

  /** 当前标定表的浅拷贝（调试/落盘用）。 */
  getCalib(): Record<string, DofCalib> {
    return { ...this.calib };
  }

  /** 是否已注入标定（未注入时 tick 仍走旧增益+偏移）。 */
  get calibrated(): boolean {
    return Object.keys(this.calib).length > 0;
  }
}

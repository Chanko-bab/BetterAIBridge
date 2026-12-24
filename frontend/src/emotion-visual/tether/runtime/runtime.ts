// #提线 · #运行时
/**
 * 提线运行时（框架层）。
 * `coordinateSystem.ts` 的唯一消费者：持有几何状态 → resolve() → 宿主写参/位移。
 * 见 提线底层二维坐标系-运行时接线-设计.md §3.1。
 *
 * 语义目标与执行输出分离：
 *   - 语义层（神/形/自动机、头捕、眼线）调用 setTarget / setTargets / setMany 设置目标 S；
 *   - 注入 DynamicsLayer 时，每帧由动态拟真层把 S + 残差经弹簧-耦合落到几何输出；
 *   - 未注入动态层，或调试叠层/探针接管（setDynamicsEnabled(false)）时，目标即输出，
 *     保持旧版「直接写值」语义。
 * 动态真源唯一：神和形都只给目标 S，不自己做常驻运动。
 */
import { cs, resolve, type CoordState, type DofCalib } from "../core/coordinateSystem";
import {
  DynamicsLayer,
  type DynamicsDebug,
  type DynamicsHeadBand,
  type DynamicsHeadBandAxis,
  type DynamicsMods,
  type ProfileName,
} from "../dynamics";
import type { LineId } from "../core/types";
import { DEFAULT_GAINS, DEFAULT_OFFSETS, restGeometry } from "../core/defaults";
import {
  resolveDofCapability,
  type DofCapability,
  type MappedAlias,
} from "../core/capability";
import { DirectOutputLayer } from "../core/direct-layer";

export { DEFAULT_GAINS, DEFAULT_OFFSETS, restGeometry } from "../core/defaults";
export type { DofCapability, DofCapabilitySource, MappedAlias } from "../core/capability";
export { capabilityDiagnostics } from "../core/capability";

/** 宿主最小契约（沿用旧 TetherHost 语义，去掉 width/height）。 */
export interface RuntimeHost {
  hasParam(id: string): boolean;
  writeParam(id: string, value: number): void;
  /** 捕线 x/y（target="stage"）走这里；宿主无 Position 参数时用它做位移。 */
  setOffset?(x: number, y: number): void;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 规整运行时的头线带轴：非有限、min>max 或缺失的轴丢弃。 */
function sanitizeHeadBandAxis(axis: DynamicsHeadBandAxis | undefined): DynamicsHeadBandAxis | null {
  if (!axis || !Number.isFinite(axis.min) || !Number.isFinite(axis.max) || axis.min > axis.max) return null;
  return { min: axis.min, max: axis.max };
}

export class CoordRuntime {
  private readonly gains: Record<string, number>;
  private readonly offsets: Record<string, number>;
  /** 执行输出（几何值）：每帧动态层的最终值，或接管模式下的人工值。 */
  private coordState: CoordState = {};
  /** 语义目标 S（几何值）：只由 setTarget / setTargets / setMany 修改。 */
  private semanticTargets: CoordState = {};
  /**
   * 标定表（每模型一份）：lineId.dofKey → {e,f,g,pol}。
   * 空 = 走旧增益/偏移；非空 = resolve 走分段仿射（几何三档落参数三档）。
   * 探测完成后由 live2d-stage 实参注入，可热替换（不用重建运行时）。
   */
  private calib: Record<string, DofCalib>;
  /** 动态拟真层。null = 旧版直写模式（脚本/测试默认）。 */
  private dynamicsLayer: DynamicsLayer | null;
  private dynamicsOn: boolean;
  private dynamicsProfile: ProfileName | null = null;
  private dynamicsMods: DynamicsMods = {};
  private dynamicsMotionGain = 1;
  private dynamicsMotionHeadGain = 1;
  private dynamicsHeadBand: DynamicsHeadBand | null = null;
  private dynamicsAuthority: Record<string, number> = {};
  private driversEnabled = true;
  private lastDynamics: DynamicsDebug | null = null;
  private lastFrameAt: number | null = null;
  private readonly directLayer: DirectOutputLayer;

  constructor(
    private readonly host: RuntimeHost,
    gains: Record<string, number> = DEFAULT_GAINS,
    offsets: Record<string, number> = DEFAULT_OFFSETS,
    /** 标定表（每模型一份）：lineId.dofKey → {e,f,g,pol}；有则 resolve 走分段仿射。 */
    calib: Record<string, DofCalib> = {},
    /** 动态拟真层；省略时保持旧版「目标即输出」。 */
    dynamics: DynamicsLayer | null = null,
  ) {
    this.gains = gains;
    this.offsets = offsets;
    this.calib = calib;
    this.dynamicsLayer = dynamics;
    this.dynamicsOn = !!dynamics;
    // 静止锁：全部 DOF 预置到静止值（0 在量程内取 0，否则取最近边界；嘴型线缺省闭合）。
    // 每帧 tick 写全部参数 → 模型自带 idle/物理不再自由漂移。
    for (const line of cs.lines) {
      for (const dof of line.dofs) {
        const rest = restGeometry(line.id, dof.key, dof.range);
        (this.coordState[line.id] ??= {})[dof.key] = rest;
        (this.semanticTargets[line.id] ??= {})[dof.key] = rest;
      }
    }
    if (this.dynamicsLayer) this.snapDynamics();
    this.directLayer = new DirectOutputLayer({
      targetNorm: (lineId, dofKey, range) => {
        const geom = this.semanticTargets[lineId]?.[dofKey] ?? restGeometry(lineId, dofKey, range);
        return this.dofNorm(lineId, dofKey, geom, range);
      },
      snap: (key, norm) => {
        if (this.dynamicsLayer && this.dynamicsOn) this.dynamicsLayer.snapDof(key, norm);
      },
    });
  }

  /** 设置语义目标（几何值，夹到 range）。不立即改输出；动态层下一帧把它经弹簧落下去。 */
  setTarget(lineId: LineId, dofKey: string, value: number): void {
    const line = cs.lines.find((l) => l.id === lineId);
    const dof = line?.dofs.find((d) => d.key === dofKey);
    if (!dof) return;
    const v = clamp(value, dof.range[0], dof.range[1]);
    (this.semanticTargets[lineId] ??= {})[dofKey] = v;
    if (!this.dynamicsLayer || !this.dynamicsOn) {
      (this.coordState[lineId] ??= {})[dofKey] = v;
    }
  }

  /** 批量设置语义目标。 */
  setTargets(partial: Record<string, Record<string, number>>): void {
    for (const [lineId, dofs] of Object.entries(partial)) {
      for (const [dofKey, value] of Object.entries(dofs)) {
        this.setTarget(lineId as LineId, dofKey, value);
      }
    }
  }

  /** 旧名：批量设置语义目标（无动态层时即刻生效，兼容旧脚本）。 */
  setMany(partial: Record<string, Record<string, number>>): void {
    this.setTargets(partial);
  }

  /**
   * 人工直写单个 DOF（调试滑条 / 旧脚本）：语义目标与输出同步到该值；
   * 动态层开启时同时把该 DOF 的弹簧状态钉到目标，避免下一次 tick 从旧值弹回。
   */
  setDof(lineId: LineId, dofKey: string, value: number): void {
    const line = cs.lines.find((l) => l.id === lineId);
    const dof = line?.dofs.find((d) => d.key === dofKey);
    if (!dof) return;
    this.directLayer.remove(`${lineId}.${dofKey}`);
    const v = clamp(value, dof.range[0], dof.range[1]);
    (this.semanticTargets[lineId] ??= {})[dofKey] = v;
    (this.coordState[lineId] ??= {})[dofKey] = v;
    if (this.dynamicsLayer && this.dynamicsOn) {
      this.dynamicsLayer.snapDof(`${lineId}.${dofKey}`, this.dofNorm(lineId, dofKey, v, dof.range));
    }
  }

  /** 姿态 case 等差值直写：key=lineId.dofKey，值归一化 [-1,1]；动态输出后覆盖。 */
  setDirectNorms(values: Record<string, number>, blendResiduals = false): void {
    this.directLayer.set(values, blendResiduals);
  }

  /** 单键直写（换神强制眨眼等）：保留其他直写键，值为 null 时只释放该键并钉住弹簧。 */
  setDirectNorm(key: string, value: number | null): void {
    if (value === null) {
      this.directLayer.remove(key);
      return;
    }
    const next = this.directLayer.entries();
    next[key] = clamp(value, -1, 1);
    this.directLayer.set(next, true);
  }

  /**
   * 推进一帧并写参/位移。dt 省略时按 performance.now() 计算帧间隔。
   * 动态层关闭（无层/调试叠层打开/探针接管）时直接把当前输出 resolve 写参。
   */
  tick(dt?: number): void {
    const layer = this.dynamicsLayer;
    let residual: Record<string, number> | undefined;
    if (layer && this.dynamicsOn) {
      let stepDt = dt;
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      if (stepDt === undefined) {
        stepDt = this.lastFrameAt === null ? 0 : Math.max(0, (now - this.lastFrameAt) / 1000);
      }
      this.lastFrameAt = now;
      const frame = layer.step(stepDt, {
        targets: this.targetNorms(),
        authority: this.dynamicsAuthority,
        profile: this.dynamicsProfile ?? undefined,
        mods: this.dynamicsMods,
        drivers: this.driversEnabled,
        motionChainGain: this.dynamicsMotionGain,
        motionHeadGain: this.dynamicsMotionHeadGain,
        headBand: this.dynamicsHeadBand ?? undefined,
      });
      this.applyDynamicsValues(frame.values);
      residual = frame.residual;
      this.lastDynamics = {
        enabled: true,
        profile: frame.profile,
        time: frame.time,
        values: { ...frame.values },
        residual: { ...frame.residual },
        desired: { ...frame.desired },
        authority: { ...frame.authority },
        drivers: frame.drivers,
        motionHeadGain: this.dynamicsMotionHeadGain,
        headBand: this.dynamicsHeadBand,
      };
    } else {
      this.lastFrameAt = null;
    }
    this.directLayer.apply(this.coordState, residual);
    // 直写层在动态层之后覆盖输出：调试快照的 values 反映最终输出（无直写时保持动态层原值）。
    if (this.dynamicsOn && this.lastDynamics && Object.keys(this.directLayer.entries()).length > 0) {
      this.lastDynamics = { ...this.lastDynamics, values: this.currentNorms() };
    }
    this.writeAll();
  }

  /** 调试/叠层接管：关闭时把当前输出冻结为语义目标，重新开启时从当前姿态钉住继续。 */
  setDynamicsEnabled(enabled: boolean): void {
    if (!this.dynamicsLayer) return;
    if (enabled === this.dynamicsOn) return;
    this.semanticTargets = this.cloneCoord(this.coordState);
    this.dynamicsOn = enabled;
    this.lastFrameAt = null;
    if (enabled) this.snapDynamics();
  }

  setDynamicsProfile(profile: ProfileName): void {
    this.dynamicsProfile = profile;
  }

  setDynamicsAuthority(authority: Record<string, number>): void {
    this.dynamicsAuthority = { ...authority };
  }

  setDynamicsMods(mods: DynamicsMods): void {
    this.dynamicsMods = { ...mods };
  }

  setDynamicsMotionGain(gain: number): void {
    this.dynamicsMotionGain = Number.isFinite(gain) ? Math.min(2, Math.max(0, gain)) : 1;
  }

  /** 头线 MotionChain 增益：finite -> clamp(0,1)，否则 1。 */
  setDynamicsMotionHeadGain(gain: number): void {
    this.dynamicsMotionHeadGain = Number.isFinite(gain) ? clamp(gain, 0, 1) : 1;
  }

  /** 头线输出允许带：null 清除；非有限、min>max 或空轴丢弃；无有效轴视为清除。 */
  setDynamicsHeadBand(band: DynamicsHeadBand | null): void {
    const x = sanitizeHeadBandAxis(band?.x);
    const y = sanitizeHeadBandAxis(band?.y);
    if (!x && !y) {
      this.dynamicsHeadBand = null;
      return;
    }
    this.dynamicsHeadBand = {
      ...(x ? { x } : {}),
      ...(y ? { y } : {}),
    };
  }

  /** 常驻驱动开关（呼吸/眨眼/视线/重心）。 */
  setDriversEnabled(enabled: boolean): void {
    this.driversEnabled = enabled;
  }

  isDriversEnabled(): boolean {
    return this.driversEnabled;
  }

  /** 重新播种驱动并回到语义目标（切模型/重启）。 */
  resetDynamics(): void {
    this.semanticTargets = this.cloneCoord(this.coordState);
    this.lastFrameAt = null;
    if (this.dynamicsLayer) {
      this.dynamicsLayer.reset();
      this.snapDynamics();
    }
  }

  /** 动态层调试快照（归一化空间）。没有动态层时返回 null；values 为含直写层覆盖后的最终输出。 */
  debugDynamics(): DynamicsDebug | null {
    if (!this.dynamicsLayer) return null;
    if (this.dynamicsOn && this.lastDynamics) return this.lastDynamics;
    const values = this.currentNorms();
    return {
      enabled: this.dynamicsOn,
      profile: this.dynamicsProfile ?? this.lastDynamics?.profile ?? this.dynamicsLayer.defaultProfile,
      time: this.lastDynamics?.time ?? 0,
      values,
      residual: {},
      desired: { ...values },
      authority: { ...this.dynamicsAuthority },
      drivers: {},
      motionHeadGain: this.dynamicsMotionHeadGain,
      headBand: this.dynamicsHeadBand,
    };
  }

  /** 当前几何输出（只读快照）。 */
  state(): CoordState {
    return this.coordState;
  }

  /** 当前语义目标（只读快照）。 */
  targetState(): CoordState {
    return this.semanticTargets;
  }

  /** 热替换标定表（探测完成 / 切模型时调）；传空对象即退回旧增益模式。 */
  setCalib(calib: Record<string, DofCalib>): void {
    this.calib = calib ?? {};
  }

  /**
   * 当前模型下每个 DOF 的参数绑定能力（按 显式 calib.param → std → 冻结别名表 解析）。
   * 纯查询，不缓存：切模型/换标定后立即反映真实绑定。
   */
  dofCapabilities(): DofCapability[] {
    const out: DofCapability[] = [];
    for (const line of cs.lines) {
      for (const dof of line.dofs) {
        out.push(this.capabilityOf(line.id, dof.key, dof.param.target, dof.param.std));
      }
    }
    return out;
  }

  /** 是否可写（舞台位移行视为可用）；支持 key 或 lineId+dofKey 两种调用。 */
  isDofAvailable(keyOrLineId: string, dofKey?: string): boolean {
    const key = dofKey === undefined ? keyOrLineId : `${keyOrLineId}.${dofKey}`;
    for (const line of cs.lines) {
      for (const dof of line.dofs) {
        if (`${line.id}.${dof.key}` !== key) continue;
        return this.capabilityOf(line.id, dof.key, dof.param.target, dof.param.std).available;
      }
    }
    return false;
  }

  /** 当前模型缺失的参数类 DOF（舞台位移不计）。 */
  missingDofs(): string[] {
    return this.dofCapabilities()
      .filter((item) => item.source === "missing")
      .map((item) => item.key);
  }

  /** 当前通过别名/标定改绑的 DOF。 */
  mappedAliases(): MappedAlias[] {
    return this.dofCapabilities()
      .filter((item) => item.source === "alias")
      .map((item) => ({ key: item.key, std: item.std, param: item.paramId }));
  }

  /** 当前标定表的浅拷贝（调试/落盘用）。 */
  getCalib(): Record<string, DofCalib> {
    return { ...this.calib };
  }

  /** 是否已注入标定（未注入时 tick 仍走旧增益+偏移）。 */
  get calibrated(): boolean {
    return Object.keys(this.calib).length > 0;
  }

  private cloneCoord(src: CoordState): CoordState {
    const out: CoordState = {};
    for (const line of cs.lines) {
      for (const dof of line.dofs) {
        (out[line.id] ??= {})[dof.key] = src[line.id]?.[dof.key] ?? restGeometry(line.id, dof.key, dof.range);
      }
    }
    return out;
  }

  private dofNorm(lineId: string, dofKey: string, geom: number, range: readonly [number, number]): number {
    const mid = (range[0] + range[1]) / 2;
    const half = (range[1] - range[0]) / 2;
    if (half <= 0) return 0;
    return clamp((geom - mid) / half, -1, 1);
  }

  private targetNorms(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const line of cs.lines) {
      for (const dof of line.dofs) {
        const geom = this.semanticTargets[line.id]?.[dof.key] ?? restGeometry(line.id, dof.key, dof.range);
        out[`${line.id}.${dof.key}`] = this.dofNorm(line.id, dof.key, geom, dof.range);
      }
    }
    return out;
  }

  /** 当前几何输出换算回归一化 DOF 空间。 */
  private currentNorms(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const line of cs.lines) {
      for (const dof of line.dofs) {
        const geom = this.coordState[line.id]?.[dof.key] ?? restGeometry(line.id, dof.key, dof.range);
        out[`${line.id}.${dof.key}`] = this.dofNorm(line.id, dof.key, geom, dof.range);
      }
    }
    return out;
  }

  private snapDynamics(): void {
    if (!this.dynamicsLayer) return;
    this.dynamicsLayer.snap(this.targetNorms(), this.dynamicsHeadBand ?? undefined);
    this.lastFrameAt = null;
  }

  private applyDynamicsValues(values: Record<string, number>): void {
    for (const line of cs.lines) {
      for (const dof of line.dofs) {
        const n = clamp(values[`${line.id}.${dof.key}`] ?? 0, -1, 1);
        const mid = (dof.range[0] + dof.range[1]) / 2;
        const half = (dof.range[1] - dof.range[0]) / 2;
        (this.coordState[line.id] ??= {})[dof.key] = clamp(mid + half * n, dof.range[0], dof.range[1]);
      }
    }
  }

  private capabilityOf(
    lineId: string,
    dofKey: string,
    target: "stage" | "param",
    std: string,
  ): DofCapability {
    return resolveDofCapability(lineId, dofKey, target, std, this.calib, (id) => this.host.hasParam(id));
  }

  private writeAll(): void {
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
        // 显式标定 → std → 冻结别名表；模型缺参时跳过，不把值写到不存在的参数上。
        const binding = this.capabilityOf(line.id, dof.key, dof.param.target, dof.param.std);
        if (!binding.available) continue;
        this.host.writeParam(binding.paramId, value);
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
}

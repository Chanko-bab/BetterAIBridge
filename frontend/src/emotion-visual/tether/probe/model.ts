// #提线 · #探测
// 探测表的数据形态：一行 = 一个 DOF 的"冻结事实"；表 = 一次提取的完整产物。
// 只放类型与不变式（summary 由行状态算出），不含测量与渲染。
import type {LineId} from "../core/types";


/** 表结构版本。4 = 头线 x 改为语义行（轮廓质心判向不可靠），旧表（≤3）须重测。 */
export const PROBE_SCHEMA = 5;

/** 一帧像素（RGBA，4 字节/像素）。 */
export interface Shot {
  px: Uint8Array;
  w: number;
  h: number;
}

/** 核心层读到的单个参数元信息。 */
export interface ParamInfo {
  id: string;
  min: number;
  max: number;
  def: number;
}

export type RowStatus = "ok" | "alias" | "missing" | "stage";
/** 像素分析用哪种观测量：silhouette=轮廓质心（整体平移/倾斜），track=局部模板（部件内部位移）。 */
export type SignalMode = "auto" | "silhouette" | "track";
/** pol 的来源：design=帧换算设计值；measured=像素实测；semantic=Cubism 标准方向约定（屏幕不可判）；manual=人工接线；ai=保姆看图。 */
export type PolSource = "design" | "measured" | "semantic" | "manual" | "ai";

/** 方向信号（b 相对 a 的可见位移）。 */
export interface DirSignal {
  /** 水平整像素位移（>0 = 右移）。 */
  dx: number;
  /** 垂直整像素位移（>0 = 下移）。 */
  dy: number;
  /** 上半区/下半区水平位移之差（>0 = 顶右倒）。 */
  roll: number;
  /** 上/下半区变化能量之差归一（>0 = 上半区变化更大）。 */
  morph: number;
  /** 强信号判据：|dx|、|dy|、|roll|、|morph| 里最大的那个够不够大。 */
  strong: boolean;
}

export interface ProbeRow {
  /** lineId.dofKey */
  key: string;
  lineId: LineId;
  dofKey: string;
  cn: string;
  /** 冻结表标准参数名（不许改）。 */
  std: string;
  /** 实际绑定到的参数名（别名/缺失时为空串）。 */
  actual: string;
  status: RowStatus;
  target: "param" | "stage";
  /** 参数低点 / 定义点（静止姿态）/ 高点。stage 行固定 0/0.5/1（归一化位移）。 */
  e: number;
  f: number;
  g: number;
  /** 参数声明量程（stage 行为几何量程）。 */
  range: [number, number];
  pol: 1 | -1;
  polSource: PolSource;
  /** 满幅可见变化率 0..1；-1 = 没测。 */
  vis: number;
  /** 深提取才有：方向信号 + 该 DOF 期望的屏幕方向（人话）。 */
  signal?: { dx: number; dy: number; roll: number; morph: number; expect: string };
  note: string;
}

/// 参数名 → 参数元信息（核心层查询函数的形状）。
export type ParamLookup = (id: string) => ParamInfo | null;

export interface ProbeTable {
  schema: number;
  slug: string;
  modelHash: string;
  generatedAt: string;
  /** pre=只读了参数（pol 未实测）；deep=跑过像素实测；manual=人工接线；ai=人工/AI 接线后应用（未跑像素实测）。 */
  mode: "pre" | "deep" | "manual" | "ai";
  rows: ProbeRow[];
  summary: {
    total: number;
    ok: number;
    alias: number;
    missing: number;
    stage: number;
    measured: number;
    semantic: number;
  };
}

export function finalize(table: Omit<ProbeTable, "summary"> & { summary?: ProbeTable["summary"] }): ProbeTable {
  const rows = table.rows;
  const count = (pred: (row: ProbeRow) => boolean) => rows.filter(pred).length;
  return {
    ...table,
    summary: {
      total: rows.length,
      ok: count((r) => r.status === "ok"),
      alias: count((r) => r.status === "alias"),
      missing: count((r) => r.status === "missing"),
      stage: count((r) => r.status === "stage"),
      measured: count((r) => r.polSource === "measured"),
      semantic: count((r) => r.polSource === "semantic"),
    },
  };
}

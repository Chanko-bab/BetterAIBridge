// #提线 · #探测
// 把测量结果写回表，并把表压成运行时标定字典；再逐行验证"几何极值 → 参数极值"。
import {cs} from "../core/schema";
import {resolve, type CoordState, type DofCalib} from "../core/resolve";
import {finalize, type DirSignal, type ProbeRow, type ProbeTable} from "./model";
import {MIN_VIS, SCREEN_EXPECT, UNMEASURABLE} from "./facts";


/** 把一次深提取结果写回表（不可变，返回新表）。 */
export function applyMeasurement(
  table: ProbeTable,
  key: string,
  result: { signal: DirSignal; vis: number; pol: 1 | -1 | null; via?: "high" | "low" },
): ProbeTable {
  const expect = SCREEN_EXPECT[key] ?? null;
  const vis = Math.round(result.vis * 10000) / 10000;
  const rows = table.rows.map((row): ProbeRow => {
    if (row.key !== key) return row;
    const next: ProbeRow = {
      ...row,
      vis,
      signal: {
        dx: result.signal.dx,
        dy: result.signal.dy,
        roll: result.signal.roll,
        morph: Math.round(result.signal.morph * 1000) / 1000,
        expect: expect ? `${expect.axis}${expect.sign > 0 ? "+" : "−"}（${expect.why}）` : "屏幕不可判",
      },
    };
    const forced = UNMEASURABLE[key];
    if (forced) {
      next.polSource = "semantic";
      next.note = forced;
    } else if (vis < MIN_VIS) {
      // 画面上几乎没动：极值之间那点差别就是噪声，不能让「实测」把噪声写成方向。
      next.note = `写极值画面几乎无变化（vis=${vis}）：模型没给这个 DOF 做变形，pol 保留设计值`;
    } else if (result.pol !== null) {
      next.pol = result.pol;
      next.polSource = "measured";
      // 写低点反推的行必须标出来：信号是「低点相对定义点」的，不是高点的。
      const at = result.via === "low" ? "（写低点反推）" : "";
      next.note = expect ? `实测${at} ${expect.axis}=${result.signal[expect.axis]}` : row.note;
    } else if (expect === null) {
      next.polSource = "semantic";
      next.note = "方向不可判（形变/旋转型），pol 取 Cubism 约定/冻结表设计值";
    } else {
      next.note = `方向信号太弱（${expect.axis}）：保留设计值，需人工确认`;
    }
    return next;
  });
  return finalize({ ...table, mode: "deep", rows });
}

/** 表 → resolve 用的标定字典（缺参行不进表，运行期自动跳过）。 */
export function toCalib(table: ProbeTable): Record<string, DofCalib> {
  const out: Record<string, DofCalib> = {};
  for (const row of table.rows) {
    if (row.status === "missing") continue;
    out[row.key] = { e: row.e, f: row.f, g: row.g, pol: row.pol, param: row.actual || undefined };
  }
  return out;
}

/** 对接验证：几何极值必须落到参数极值，中点必须落到定义点。 */
export interface CalibCheck {
  key: string;
  cn: string;
  actual: string;
  geometry: [number, number, number];
  want: [number, number, number];
  got: [number, number, number];
  ok: boolean;
  detail: string;
}

export function checkCalib(table: ProbeTable): CalibCheck[] {
  const calib = toCalib(table);
  const checks: CalibCheck[] = [];
  for (const line of cs.lines) {
    for (const dof of line.dofs) {
      const key = `${line.id}.${dof.key}`;
      const row = table.rows.find((r) => r.key === key);
      if (!row || row.status === "missing") continue;
      const [lo, hi] = dof.range;
      const mid = (lo + hi) / 2;
      const state: CoordState = { [line.id]: { [dof.key]: lo } };
      const atLo = resolve(state, { calib })[dof.param.std];
      state[line.id][dof.key] = mid;
      const atMid = resolve(state, { calib })[dof.param.std];
      state[line.id][dof.key] = hi;
      const atHi = resolve(state, { calib })[dof.param.std];
      const wantLo = row.pol > 0 ? row.e : row.g;
      const wantHi = row.pol > 0 ? row.g : row.e;
      const near = (x: number, y: number) => Math.abs(x - y) <= Math.max(1e-6, Math.abs(y) * 1e-6);
      const ok = near(atLo, wantLo) && near(atMid, row.f) && near(atHi, wantHi);
      checks.push({
        key,
        cn: row.cn,
        actual: row.actual,
        geometry: [lo, mid, hi],
        want: [wantLo, row.f, wantHi],
        got: [atLo, atMid, atHi],
        ok,
        detail: ok ? "" : `几何 [${lo},${mid},${hi}] 应落 [${wantLo},${row.f},${wantHi}]，实际 [${atLo},${atMid},${atHi}]`,
      });
    }
  }
  return checks;
}

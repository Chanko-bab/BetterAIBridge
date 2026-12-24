// #提线 · #探测
// 预提取：只读参数元信息（不渲染），按 21 个 DOF 绑定标准名/别名并填 e/f/g；
// 同时给出深提取的作业清单（顺序 = 先位移干净的，后形变类）。
import {cs} from "../core/schema";
import {finalize, PROBE_SCHEMA, type ParamLookup, type ProbeRow, type ProbeTable} from "./model";
import {MEASURE_ORDER, STD_ALIASES} from "./facts";


function finite(n: unknown): number | null {
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}


/**
 * 预提取：只读核心层，不渲染。
 * - 绑定：标准名精确命中 → ok；别名命中 → alias（并记录实际名）；都不中 → missing。
 * - e/f/g：取参数声明量的 [min, max] 与 default（定义点），并夹到量程内。
 * - pol：先填 JSON 的设计值（stage 行按帧换算：x=−1、y=+1），深提取再覆盖。
 */
export function preExtract(input: {
  slug: string;
  modelHash: string;
  lookup: ParamLookup;
  now?: string;
  mode?: "pre" | "deep";
}): ProbeTable {
  const rows: ProbeRow[] = [];
  for (const line of cs.lines) {
    for (const dof of line.dofs) {
      const std = dof.param.std;
      const key = `${line.id}.${dof.key}`;
      if (dof.param.target === "stage") {
        // 舞台位移：不读参数，e/f/g 用归一化 [0,0.5,1]，pol 由帧换算定死。
        rows.push({
          key,
          lineId: line.id,
          dofKey: dof.key,
          cn: `${line.cn}·${dof.key}`,
          std,
          actual: std,
          status: "stage",
          target: "stage",
          e: 0,
          f: 0.5,
          g: 1,
          range: [dof.range[0], dof.range[1]],
          // 舞台行：translation.x/y 已经是舞台空间（+ = 屏幕上/右），镜像在帧换算/消费层做，
          // resolve 层不再翻 → pol 取 JSON 的冻结值（Hiyori 与当前 JSON 都是 +1）。
          pol: dof.param.pol ?? 1,
          polSource: "design",
          vis: -1,
          note: "舞台位移（帧换算），pol 由设计定死，深提取不参与",
        });
        continue;
      }
      const aliases = STD_ALIASES[std] ?? [];
      const info = input.lookup(std);
      let alias: ReturnType<ParamLookup> = null;
      if (!info) {
        for (const name of aliases) {
          const found = input.lookup(name);
          if (found) {
            alias = found;
            break;
          }
        }
      }
      const hit = info ?? alias;
      if (!hit) {
        rows.push({
          key,
          lineId: line.id,
          dofKey: dof.key,
          cn: `${line.cn}·${dof.key}`,
          std,
          actual: "",
          status: "missing",
          target: "param",
          e: 0,
          f: 0,
          g: 0,
          range: [dof.range[0], dof.range[1]],
          pol: dof.param.pol ?? 1,
          polSource: "design",
          vis: -1,
          note: `模型无 ${std}${aliases.length ? ` 与别名 ${aliases.join("/")}` : ""}，该 DOF 运行期跳过`,
        });
        continue;
      }
      const lo = Math.min(hit.min, hit.max);
      const hi = Math.max(hit.min, hit.max);
      const def = finite(hit.def) ?? 0;
      rows.push({
        key,
        lineId: line.id,
        dofKey: dof.key,
        cn: `${line.cn}·${dof.key}`,
        std,
        actual: hit.id,
        status: info ? "ok" : "alias",
        target: "param",
        e: lo,
        f: Math.min(hi, Math.max(lo, def)),
        g: hi,
        range: [lo, hi],
        pol: dof.param.pol ?? 1,
        polSource: "design",
        vis: -1,
        note: info ? "" : `标准名 ${std} 不存在，别名绑到 ${hit.id}`,
      });
    }
  }
  return finalize({
    schema: PROBE_SCHEMA,
    slug: input.slug,
    modelHash: input.modelHash,
    generatedAt: input.now ?? new Date().toISOString(),
    mode: input.mode ?? "pre",
    rows,
  });
}

/** 深提取的作业清单（按顺序）：所有可测的 param 行。 */
export function measureJobs(table: ProbeTable): ProbeRow[] {
  const byKey = new Map(table.rows.map((row) => [row.key, row]));
  const out: ProbeRow[] = [];
  for (const key of MEASURE_ORDER) {
    const row = byKey.get(key);
    if (row && row.status !== "missing" && row.status !== "stage") {
      out.push(row);
      byKey.delete(key);
    }
  }
  // 表里新增但顺序表没列的 DOF（冻结表扩展后）也要测。
  for (const row of byKey.values()) {
    if (row.status !== "missing" && row.status !== "stage") out.push(row);
  }
  return out;
}

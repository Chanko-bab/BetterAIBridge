// #提线 · #探测
// 表的持久化与展示：解析缓存文本（schema/哈希不符即视为过期）、人话摘要、Markdown 对照表。
import {PROBE_SCHEMA, type PolSource, type ProbeRow, type ProbeTable} from "./model";


/** 解析缓存文本；schema/模型哈希不符 → null（视为过期，重测）。 */
export function parseProbeTable(text: string, expectedHash?: string): ProbeTable | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as Partial<ProbeTable>;
    if (parsed?.schema !== PROBE_SCHEMA) return null;
    if (typeof parsed.modelHash !== "string" || !Array.isArray(parsed.rows)) return null;
    if (expectedHash && parsed.modelHash && parsed.modelHash !== expectedHash) return null;
    // 旧表可能没有新枚举值：mode/polSource 收敛到白名单，未知来源按设计值。
    const mode = parsed.mode === "deep" ? "deep" : parsed.mode === "manual" ? "manual" : "pre";
    const known: PolSource[] = ["design", "measured", "semantic", "manual", "ai"];
    const rows = (parsed.rows as ProbeRow[]).map((r) => ({
      ...r,
      polSource: known.includes(r.polSource) ? r.polSource : "design",
    }));
    return { ...(parsed as ProbeTable), mode, rows };
  } catch {
    return null;
  }
}

/** pol 来源的人话（UI/Markdown 共用）。 */
export function polSourceLabel(src: PolSource): string {
  return src === "measured" ? "实测" : src === "semantic" ? "约定" : src === "manual" ? "人工" : src === "ai" ? "AI" : "设计";
}

/** 人话摘要（写日志/UI 用）。 */
export function summarize(table: ProbeTable): string {
  const s = table.summary;
  const head = table.mode === "deep" ? "深提取" : table.mode === "manual" ? "人工接线" : "预提取";
  const manual = table.rows.filter((r) => r.polSource === "manual").length;
  const ai = table.rows.filter((r) => r.polSource === "ai").length;
  const tail = manual + ai > 0 ? `；人工 ${manual}、AI ${ai}` : "";
  return `${head}：${s.total} 行，可用 ${s.ok + s.alias}（别名 ${s.alias}）、舞台 ${s.stage}、缺失 ${s.missing}；负号实测 ${s.measured}、约定 ${s.semantic}${tail}`;
}

/** 标定表（Markdown，21 行），直接贴进 `提线探测-标定表-*.md`。 */
export function toMarkdown(table: ProbeTable): string {
  const lines: string[] = [];
  const head = table.mode === "deep" ? "深提取" : table.mode === "manual" ? "人工接线" : "预提取";
  lines.push(`### ${table.slug || "未命名"} · ${head}标定表`);
  lines.push("");
  lines.push(`- 模型哈希：\`${table.modelHash}\``);
  lines.push(`- 生成时间：${table.generatedAt}`);
  lines.push(`- 摘要：${summarize(table)}`);
  lines.push("");
  lines.push("| # | 线·DOF | 标准参数 | 实际绑定 | 状态 | e（低） | f（定义点） | g（高） | 负号 | 负号来源 | 满幅可见 | 信号 dx/dy/roll/morph | 备注 |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  table.rows.forEach((row, i) => {
    const sig = row.signal
      ? `${row.signal.dx}/${row.signal.dy}/${row.signal.roll}/${row.signal.morph}`
      : "—";
    const polSrc = polSourceLabel(row.polSource);
    const vis = row.vis < 0 ? "—" : row.vis.toFixed(3);
    const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(3));
    lines.push(
      `| ${i + 1} | ${row.cn} | ${row.std} | ${row.actual || "—"} | ${row.status} | ${num(row.e)} | ${num(row.f)} | ${num(row.g)} | ${row.pol > 0 ? "+1" : "−1"} | ${polSrc} | ${vis} | ${sig} | ${row.note} |`,
    );
  });
  return lines.join("\n");
}

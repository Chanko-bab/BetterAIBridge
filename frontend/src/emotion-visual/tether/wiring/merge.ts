// #提线 · #接线
/**
 * 分析落库：把保姆回传的 JSON 抠成行，再按「置信度 / 实测优先」并回标定表。
 * 只改参数、负号、来源与证据；量程与像素值一律不动。
 */
import type {ProbeRow} from "../probe/index";
import type {WiringManifest} from "./manifest";

/** AI 回来的一行建议（对应设计文档 §6 WiringRow）。 */
export interface WiringRow {
    index: number;
    param: string;
    negate: boolean;
    confidence?: number;
    evidence?: string;
    doubt?: string;
}

/** 从模型输出里抠 rows 数组（容忍代码块包裹与前后废话）。 */
export function parseWiringResult(
    text: string,
    manifest: WiringManifest,
): {rows: WiringRow[]; rejected: Array<{index: number; why: string}>} {
    const raw = String(text ?? "").trim();
    const candidates = [raw];
    const fence = raw.indexOf("```");
    if (fence >= 0) {
        let body = raw.slice(fence + 3);
        if (body.toLowerCase().startsWith("json")) body = body.slice(4);
        const end = body.indexOf("```");
        if (end >= 0) body = body.slice(0, end);
        candidates.push(body);
    }
    let parsed: {rows?: unknown} | null = null;
    for (const clean of candidates) {
        const start = clean.indexOf("{");
        const stop = clean.lastIndexOf("}");
        if (start < 0 || stop <= start) continue;
        try {
            parsed = JSON.parse(clean.slice(start, stop + 1)) as {rows?: unknown};
            break;
        } catch {
            // 试下一个候选
        }
    }
    if (!parsed) return {rows: [], rejected: []};
    const known = new Set(manifest.params.map((p) => p.id));
    const byIndex = new Map(manifest.dofs.map((d) => [d.index, d]));
    const rows: WiringRow[] = [];
    const rejected: Array<{index: number; why: string}> = [];
    for (const raw of Array.isArray(parsed.rows) ? parsed.rows : []) {
        const r = raw as Record<string, unknown>;
        const index = Number(r?.index);
        if (!byIndex.has(index)) {
            rejected.push({index, why: "清单里没有这一行"});
            continue;
        }
        const param = String(r?.param ?? "").trim();
        if (param && !known.has(param)) {
            rejected.push({index, why: `参数「${param}」不在模型里`});
            continue;
        }
        const rawConf = Number(r?.confidence);
        const confidence = Number.isFinite(rawConf) ? Math.max(0, Math.min(1, rawConf)) : 0;
        rows.push({
            index,
            param,
            negate: r?.negate === true,
            confidence,
            evidence: String(r?.evidence ?? "").trim(),
            doubt: String(r?.doubt ?? "").trim(),
        });
    }
    return {rows, rejected};
}

/** AI 建议的最低采纳置信度（低于它的只作提示，不改表）。 */
export const AI_ADOPT_CONFIDENCE = 0.65;

/** 把 AI 行并回表：只改「参数 / 负号 / 来源 / 证据」，量程与像素值一律不动。
 *  - 置信度 < AI_ADOPT_CONFIDENCE：不采纳，只在备注里留下建议与理由；
 *  - 原来源是「实测」且 AI 结论相反：保留实测（实测比看图更硬），备注记冲突；
 *  - 其余采纳，来源记 ai。
 */
export function mergeWiringRows(seed: ProbeRow[], rows: WiringRow[]): ProbeRow[] {
    const byIndex = new Map(rows.map((r) => [r.index, r]));
    return seed.map((row, index) => {
        const ai = byIndex.get(index);
        if (!ai) return row;
        if (row.status === "stage" || !ai.param) {
            return ai.doubt ? {...row, note: ai.doubt} : row;
        }
        const pct = Math.round((ai.confidence ?? 0) * 100);
        const pol: 1 | -1 = ai.negate ? -1 : 1;
        const head = ai.evidence ? `AI ${pct}%：${ai.evidence}` : `AI ${pct}%`;
        if ((ai.confidence ?? 0) < AI_ADOPT_CONFIDENCE) {
            const tail = ai.doubt ? `（另有疑虑：${ai.doubt}）` : "";
            return {...row, note: `${head}（置信不足，未采纳）${tail}`};
        }
        if (row.polSource === "measured" && row.pol !== pol) {
            const tail = ai.doubt ? `（另有疑虑：${ai.doubt}）` : "";
            return {...row, note: `AI ${pct}% 与实测相反，保留实测。${tail}`};
        }
        const tail = ai.doubt ? `（另有疑虑：${ai.doubt}）` : "";
        return {...row, actual: ai.param, pol, polSource: "ai", note: `${head}${tail}`};
    });
}

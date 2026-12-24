// #提线 · #接线
/**
 * 接线探测包的清单（manifest）：模型参数表 + 每个自由度的候选/量程/低高点。
 * 只描述"拍什么、怎么写盘"，不做像素与拼图。
 */
import type {ParamInfo, ProbeTable} from "../probe/index";

/** manifest 里一行自由度的形状（见设计文档 §5.3）。 */
export interface WiringDof {
    index: number;
    lineId: string;
    cn: string;
    std: string;
    range: [number, number];
    target: "param" | "stage";
    candidate: string;
    current: {param: string; negate: boolean};
    pair: string | null;
    low: number;
    high: number;
}

export interface WiringManifest {
    schema: 1;
    modelHash: string;
    slug: string;
    modelFile: string;
    vision: {model: string; note: string};
    params: Array<{id: string; min: number; def: number; max: number}>;
    dofs: WiringDof[];
}

/** 模型文件名 → 目录安全的短哈希（sha1 前 12 位十六进制）。 */
export async function hashModel(modelFile: string): Promise<string> {
    const bytes = new TextEncoder().encode(modelFile);
    if (globalThis.crypto?.subtle) {
        const digest = await crypto.subtle.digest("SHA-1", bytes);
        return Array.from(new Uint8Array(digest))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("")
            .slice(0, 12);
    }
    // 老 WebView 兜底：FNV-1a，同样只产小写字母数字。
    let h = 0x811c9dc5;
    for (const b of bytes) {
        h ^= b;
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0").slice(0, 12);
}

export function buildManifest(
    table: ProbeTable,
    params: ParamInfo[],
    meta: {slug: string; modelHash: string; modelFile: string},
    visionModel: string,
): WiringManifest {
    const dofs: WiringDof[] = table.rows.map((row, index) => {
        const candidate = row.actual || row.std;
        const info = candidate ? params.find((p) => p.id === candidate) : undefined;
        return {
            index,
            lineId: row.lineId,
            cn: row.cn,
            std: row.std,
            range: [row.e, row.g],
            target: row.status === "stage" ? "stage" : "param",
            candidate: info ? candidate : "",
            current: {param: row.actual, negate: row.pol < 0},
            pair: null,
            low: info ? info.min : row.e,
            high: info ? info.max : row.g,
        };
    });
    return {
        schema: 1,
        modelHash: meta.modelHash,
        slug: meta.slug,
        modelFile: meta.modelFile,
        vision: {model: visionModel, note: "由保姆调用"},
        params: params.map((p) => ({id: p.id, min: p.min, def: p.def, max: p.max})),
        dofs,
    };
}

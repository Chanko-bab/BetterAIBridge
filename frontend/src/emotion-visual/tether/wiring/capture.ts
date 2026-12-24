// #提线 · #接线
/**
 * 拍探测包：每行拍低点/高点两帧，按差分峰值裁一块，拼成左右对照图；另拍一张参考帧。
 * 只做像素与拼图，不碰清单结构（在 manifest.ts）与分析逻辑（在 merge.ts）。
 */
import type {ParamInfo, ProbeTable, Shot} from "../probe/index";
import type {ProbeDevice} from "../probe/runner";
import {buildManifest, hashModel} from "./manifest";
import type {WiringManifest} from "./manifest";

interface PairShot {
    index: number;
    path: string;
    low: number;
    high: number;
    dataURL: string;
}

export interface PairResult {
    baseDataURL: string;
    pairs: PairShot[];
    manifest: WiringManifest;
}

const canvasOf = (w: number, h: number): HTMLCanvasElement => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
};

const imageOf = (shot: Shot): ImageData => {
    const data = new Uint8ClampedArray(shot.px);
    return new ImageData(data, shot.w, shot.h);
};

/** 差分峰值点（两帧差最大的位置），用来决定裁哪一块。 */
const peakOf = (a: Shot, b: Shot): {x: number; y: number} => {
    const {w, h} = a;
    let bx = 0;
    let by = 0;
    let best = -1;
    for (let y = 0; y < h; y += 2) {
        for (let x = 0; x < w; x += 2) {
            const i = (y * w + x) * 4;
            const d =
                Math.abs(a.px[i] - b.px[i]) + Math.abs(a.px[i + 1] - b.px[i + 1]) + Math.abs(a.px[i + 2] - b.px[i + 2]);
            if (d > best) {
                best = d;
                bx = x;
                by = y;
            }
        }
    }
    return {x: bx, y: by};
};

/** 把一帧缩放后贴到目标 canvas 的指定位置。 */
const blit = (
    target: CanvasRenderingContext2D,
    shot: Shot,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
): void => {
    const src = canvasOf(shot.w, shot.h);
    src.getContext("2d")?.putImageData(imageOf(shot), 0, 0);
    target.fillStyle = "#ffffff";
    target.fillRect(dx, dy, dw, dh);
    target.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
};

/**
 * 拍探测包：每行 2 帧（低点/高点）拼成一张左右对照图，另拍一张参考帧。
 * 裁剪 = 差分峰值点 ±140px；整体缩放让拼图最长边 ≤ 900。
 */
export async function capturePairs(
    device: ProbeDevice,
    table: ProbeTable,
    meta: {slug: string; modelFile: string; visionModel: string},
    onProgress?: (done: number, total: number) => void,
): Promise<PairResult> {
    const modelHash = await hashModel(meta.modelFile);
    const params = device
        .ids()
        .map((id) => device.info(id))
        .filter((p): p is ParamInfo => p !== null);
    const manifest = buildManifest(table, params, {slug: meta.slug, modelHash, modelFile: meta.modelFile}, meta.visionModel);

    const yieldFrame = (): Promise<void> =>
        new Promise((resolve) => {
            if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
            else setTimeout(resolve, 0);
        });

    let pairs: PairShot[] = [];
    let baseDataURL = "";
    device.begin();
    try {
        // 参考帧：不写任何值。
        const baseShot = device.shot({});
        {
            const w = 512;
            const h = Math.max(1, Math.round((baseShot.h / baseShot.w) * w));
            const c = canvasOf(w, h);
            const ctx = c.getContext("2d");
            if (ctx) blit(ctx, baseShot, 0, 0, baseShot.w, baseShot.h, 0, 0, w, h);
            baseDataURL = c.toDataURL("image/jpeg", 0.78);
        }

        const total = table.rows.length;
        for (let index = 0; index < total; index += 1) {
            const row = table.rows[index];
            const param = row.actual;
            const info = param ? device.info(param) : null;
            const dof = manifest.dofs[index];
            if (!param || !info || row.status === "stage" || row.status === "missing") {
                dof.pair = null;
                onProgress?.(index + 1, total);
                await yieldFrame();
                continue;
            }
            const lowShot = device.shot({[param]: info.min});
            const highShot = device.shot({[param]: info.max});
            const peak = peakOf(lowShot, highShot);
            const pad = 140;
            const cw = Math.min(280, lowShot.w);
            const ch = Math.min(280, lowShot.h);
            const sx = Math.max(0, Math.min(lowShot.w - cw, peak.x - pad));
            const sy = Math.max(0, Math.min(lowShot.h - ch, peak.y - pad));

            const gap = 4;
            const pairW = cw * 2 + gap;
            const scale = Math.min(1, 900 / Math.max(pairW, ch));
            const outW = Math.max(2, Math.round(pairW * scale));
            const outH = Math.max(1, Math.round(ch * scale));
            const gapW = Math.max(2, outW - 2 * Math.round((outW - gap * scale) / 2));
            const half = Math.floor((outW - gapW) / 2);
            const c = canvasOf(outW, outH);
            const ctx = c.getContext("2d");
            if (ctx) {
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(0, 0, outW, outH);
                blit(ctx, lowShot, sx, sy, cw, ch, 0, 0, half, outH);
                blit(ctx, highShot, sx, sy, cw, ch, half + gapW, 0, outW - half - gapW, outH);
            }
            const path = `shots/${String(index).padStart(2, "0")}-pair.jpg`;
            pairs = [...pairs, {index, path, low: info.min, high: info.max, dataURL: c.toDataURL("image/jpeg", 0.78)}];
            dof.pair = path;
            dof.low = info.min;
            dof.high = info.max;
            onProgress?.(index + 1, total);
            await yieldFrame();
        }
    } finally {
        device.end();
    }
    return {baseDataURL, pairs, manifest};
}

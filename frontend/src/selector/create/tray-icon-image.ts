// #BAB主页 · #创建 · #托盘图标
/**
 * 职责：把头像 data URL 或用户图片裁成 64×64 PNG data URL。
 * 边界：不认识选择状态、Wails 或 DOM 结构；只做解码、居中裁方、缩放、PNG 编码。
 * 依赖：浏览器 Image / Canvas。
 * 被谁调用：tray-icon.ts 的异步压缩；squareCrop 可直接单测。
 */

export const TRAY_ICON_PNG_SIZE = 64;
export const TRAY_ICON_UPLOAD_BYTES = 3 * 1024 * 1024;
const TRAY_ICON_MIMES = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp"]);

/** 居中裁成正方形的源区域（宽高取较小值）。不碰 DOM，便于单测。 */
export function squareCrop(width: number, height: number): {sx: number; sy: number; size: number} {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        throw new Error("这张图片没有有效尺寸");
    }
    const size = Math.min(width, height);
    return {sx: (width - size) / 2, sy: (height - size) / 2, size};
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.decoding = "async";
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("这张图片读不出来，请换一张 PNG、JPG 或 WebP"));
        img.src = src;
    });
}

/** 把已解码的图像居中裁方，逐级缩到 64×64，输出无损 PNG data URL。 */
function drawTrayPng(source: CanvasImageSource, width: number, height: number): string {
    const crop = squareCrop(width, height);
    let drawSource = source;
    let sx = crop.sx;
    let sy = crop.sy;
    let side = crop.size;
    // 大图先缩到 128：直接 3000px→64px 在 Canvas 里容易锯齿/丢细节。
    if (side > 128) {
        const stage = document.createElement("canvas");
        stage.width = 128;
        stage.height = 128;
        const sctx = stage.getContext("2d");
        if (!sctx) throw new Error("当前环境无法压缩图片");
        sctx.imageSmoothingEnabled = true;
        sctx.imageSmoothingQuality = "high";
        sctx.drawImage(source, sx, sy, side, side, 0, 0, 128, 128);
        drawSource = stage;
        sx = 0;
        sy = 0;
        side = 128;
    }
    const canvas = document.createElement("canvas");
    canvas.width = TRAY_ICON_PNG_SIZE;
    canvas.height = TRAY_ICON_PNG_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("当前环境无法压缩图片");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, TRAY_ICON_PNG_SIZE, TRAY_ICON_PNG_SIZE);
    ctx.drawImage(drawSource, sx, sy, side, side, 0, 0, TRAY_ICON_PNG_SIZE, TRAY_ICON_PNG_SIZE);
    return canvas.toDataURL("image/png");
}

/** 自定义上传：≤3 MB 的 PNG/JPEG/WebP → 64×64 PNG。 */
export async function compressTrayFile(file: File): Promise<string> {
    if (!file.size) throw new Error("图片是空的");
    if (file.size > TRAY_ICON_UPLOAD_BYTES) throw new Error("图片不能超过 3 MB");
    if (file.type && !TRAY_ICON_MIMES.has(file.type.toLowerCase())) {
        throw new Error("只支持 PNG、JPG 或 WebP 图片");
    }
    const url = URL.createObjectURL(file);
    try {
        const img = await loadImageElement(url);
        if (!img.naturalWidth || !img.naturalHeight) throw new Error("这张图片没有有效尺寸");
        return drawTrayPng(img, img.naturalWidth, img.naturalHeight);
    } catch (err) {
        if (err instanceof Error && err.message) throw err;
        throw new Error("图片压缩失败，请换一张试试");
    } finally {
        URL.revokeObjectURL(url);
    }
}

/** 智能体头像（data URL，第 2 页已校验过 ≤3 MB）→ 64×64 PNG。 */
export async function compressTrayAvatar(dataUrl: string): Promise<string> {
    if (!dataUrl.startsWith("data:image/")) throw new Error("头像不是可读取的图片");
    const img = await loadImageElement(dataUrl);
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("头像没有有效尺寸");
    return drawTrayPng(img, img.naturalWidth, img.naturalHeight);
}

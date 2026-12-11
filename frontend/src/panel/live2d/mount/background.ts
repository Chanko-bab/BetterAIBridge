// 立绘页「背景」侧栏：按智能体存背景图/视频，渲染在皮套之下的 .l2d-bg 层。
// 只改 DOM 样式，不动渲染引擎，也不跟随模型缩放。
import {AppService} from "../../../../bindings/betteraibridge";
import {toast} from "../../core";

export type BgCfg = { bg?: string; bgType?: string; fit?: string; opacity?: number; enabled?: boolean };

export const bgUrlOf = (target: string, name: string) => `/live2d/${encodeURIComponent(target)}/bg/${encodeURIComponent(name)}`;

export const paintBackground = (host: HTMLElement | null, target: string, cfg: BgCfg) => {
    if (!host) return;
    let layer = host.querySelector<HTMLElement>(".l2d-bg");
    if (!layer) {
        layer = document.createElement("div");
        layer.className = "l2d-bg";
        host.prepend(layer);
    }
    const layerEl = layer;
    const has = !!cfg.bg;
    const visible = has && cfg.enabled !== false;
    layerEl.style.display = visible ? "" : "none";
    layerEl.style.opacity = String(cfg.opacity && cfg.opacity > 0 ? cfg.opacity : 1);
    const old = layerEl.querySelector<HTMLVideoElement>("video.l2d-bg-video");
    if (!has) {
        layerEl.style.backgroundImage = "";
        if (old) {
            old.pause();
            old.remove();
        }
        return;
    }
    const url = bgUrlOf(target, cfg.bg!);
    if (cfg.bgType === "video") {
        let video = old;
        if (!video) {
            video = document.createElement("video");
            video.className = "l2d-bg-video";
            video.muted = true;
            video.loop = true;
            video.autoplay = true;
            video.playsInline = true;
            video.setAttribute("muted", "");
            video.setAttribute("playsinline", "");
            layerEl.appendChild(video);
        }
        if (video.dataset.src !== url) {
            video.dataset.src = url;
            video.src = url;
        }
        video.style.objectFit = cfg.fit === "contain" ? "contain" : "cover";
        layerEl.style.backgroundImage = "";
        if (visible) void video.play().catch(() => undefined);
        else video.pause();
        return;
    }
    if (old) {
        old.pause();
        old.remove();
    }
    layerEl.style.backgroundImage = `url("${url}")`;
    layerEl.style.backgroundSize = cfg.fit === "contain" ? "contain" : "cover";
    layerEl.style.backgroundPosition = "center center";
    layerEl.style.backgroundRepeat = "no-repeat";
};

export const mountBackgroundBox = async (deps: {
    side: HTMLElement;
    target: string;
    stageEl: HTMLElement;
    token: number;
    isCurrent: (token: number) => boolean;
}) => {
    const {side, target, stageEl, token, isCurrent} = deps;
    if (side.querySelector("[data-bg-box]")) return;
    const box = document.createElement("div");
    box.className = "l2d-motion-box l2d-bg-box";
    box.dataset.bgBox = "1";
    box.innerHTML = `
            <div class="l2d-motion-head">背景</div>
            <div class="l2d-bg-row">
                <button class="btn" data-bg-pick>替换背景</button>
                <label class="l2d-bg-toggle"><input type="checkbox" data-bg-on> 显示</label>
            </div>
            <div class="l2d-bg-row">
                <span class="l2d-bg-label">不透明度</span>
                <input type="range" min="0.05" max="1" step="0.01" value="1" data-bg-opacity>
                <select data-bg-fit><option value="cover">铺满</option><option value="contain">完整</option></select>
            </div>`;
    side.insertBefore(box, side.querySelector(".l2d-actions"));
    let cfg: BgCfg = {};
    try {
        const got = (await AppService.Live2DView(target)) as unknown as Record<string, unknown>;
        cfg = {
            bg: (got.bg as string) || "",
            bgType: (got.bgType as string) === "video" ? "video" : "image",
            fit: (got.bgFit as string) || "cover",
            opacity: typeof got.bgOpacity === "number" ? (got.bgOpacity as number) : 1,
            enabled: got.bgEnabled !== false,
        };
    } catch {
        // 读不到就用空背景。
    }
    if (!isCurrent(token) || !box.isConnected) return;
    const on = box.querySelector<HTMLInputElement>("[data-bg-on]")!;
    const op = box.querySelector<HTMLInputElement>("[data-bg-opacity]")!;
    const fit = box.querySelector<HTMLSelectElement>("[data-bg-fit]")!;
    const sync = () => {
        on.checked = cfg.enabled !== false;
        on.disabled = !cfg.bg;
        op.disabled = !cfg.bg;
        fit.disabled = !cfg.bg;
        op.value = String(cfg.opacity ?? 1);
        fit.value = cfg.fit === "contain" ? "contain" : "cover";
        paintBackground(stageEl, target, cfg);
    };
    sync();
    const save = () => {
        void (async () => {
            try {
                const cur = (await AppService.Live2DView(target)) as unknown as Record<string, unknown>;
                Object.assign(cur, {
                    bg: cfg.bg ?? "",
                    bgType: cfg.bgType === "video" ? "video" : "image",
                    bgFit: cfg.fit ?? "cover",
                    bgOpacity: cfg.opacity ?? 1,
                    bgEnabled: cfg.enabled !== false,
                });
                await AppService.SaveLive2DView(target, cur as never);
            } catch {
                // 存不下只影响下次启动，不阻塞当前画面。
            }
        })();
    };
    box.querySelector("[data-bg-pick]")?.addEventListener("click", async () => {
        const name = await AppService.PickLive2DBackground(target).catch((err) => {
            toast(String(err));
            return "";
        });
        if (!name) return;
        cfg = { ...cfg, bg: name, bgType: /\.mp4$/i.test(name) ? "video" : "image", enabled: true };
        sync();
        save();
        toast(/\.mp4$/i.test(name) ? "背景视频已替换（静音循环）" : "背景已替换");
    });
    on.addEventListener("change", () => {
        cfg.enabled = on.checked;
        sync();
        save();
    });
    op.addEventListener("input", () => {
        cfg.opacity = Number(op.value);
        paintBackground(stageEl, target, cfg);
    });
    op.addEventListener("change", save);
    fit.addEventListener("change", () => {
        cfg.fit = fit.value;
        sync();
        save();
    });
};

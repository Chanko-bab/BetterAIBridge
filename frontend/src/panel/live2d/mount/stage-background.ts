// #控制面板 · #立绘
// 立绘页「舞台背景」：立绘舞台自己的图册（导入/选图/删除/无背景/浓淡），独立于外观页。
// 复用外观背景的交互逻辑与后端校验（PNG/JPEG/GIF、≥320×240、≤24MB、最多24张、浓淡 30–100%），
// 但存的是独立图库 entity/live2d-bg/ + entity/config/live2d_bg.json，不动 appearance。
import {AppService} from "../../../../bindings/betteraibridge";
import {esc, toast} from "../../shell/core";
import {
    applyStageBackground,
    normalizeStageBackground,
    stageBackgroundUrl,
    type StageBackgroundState,
} from "../../../live2d/view/stage-background";

type GalleryItem = {name: string; size: number; updatedAt: string; active?: boolean};

export const mountStageBackground = (deps: {
    side: HTMLElement;
    target: string;
}): {dispose: () => void} => {
    const {side, target} = deps;
    const page = side.closest<HTMLElement>(".live2d-page") ?? side.parentElement;
    let state: StageBackgroundState = normalizeStageBackground(null);
    let items: GalleryItem[] = [];
    let disposed = false;

    const box = document.createElement("div");
    box.className = "l2d-motion-box l2d-stage-bg-box";
    box.dataset.stageBgBox = "1";
    box.innerHTML = `
        <div class="l2d-motion-head l2d-stage-bg-head">
            <span>舞台背景</span>
            <span class="l2d-stage-bg-current" data-stage-bg-current>当前：无背景</span>
        </div>
        <div class="l2d-stage-bg-gallery" data-stage-bg-gallery></div>
        <div class="l2d-stage-bg-controls">
            <button type="button" class="btn" data-stage-bg-import>导入图片</button>
            <label class="l2d-stage-bg-opacity">浓淡
                <input type="range" min="30" max="100" step="5" value="100" data-stage-bg-opacity aria-label="舞台背景浓淡">
                <span data-stage-bg-opacity-val>100%</span>
            </label>
        </div>
        <p class="l2d-tip">PNG / JPEG / GIF，至少 320×240，单张 ≤24 MB，最多 24 张。只改立绘舞台与独立窗，不改「外观界面」背景。</p>
        <input type="file" accept="image/png,image/jpeg,image/gif" data-stage-bg-file hidden>`;
    side.insertBefore(box, side.querySelector(".l2d-actions"));

    const galleryEl = box.querySelector<HTMLElement>("[data-stage-bg-gallery]")!;
    const currentEl = box.querySelector<HTMLElement>("[data-stage-bg-current]")!;
    const opacityInput = box.querySelector<HTMLInputElement>("[data-stage-bg-opacity]")!;
    const opacityVal = box.querySelector<HTMLElement>("[data-stage-bg-opacity-val]")!;
    const fileInput = box.querySelector<HTMLInputElement>("[data-stage-bg-file]")!;
    const apply = () => {
        applyStageBackground(page, target, state);
        if (disposed) return;
        currentEl.textContent = state.hasImage ? "当前：已选背景" : "当前：无背景";
        const value = Math.round(state.opacity * 100);
        opacityInput.value = String(value);
        opacityVal.textContent = `${value}%`;
    };
    const paintGallery = () => {
        const cells: string[] = [];
        cells.push(`
            <div class="l2d-stage-bg-cell">
                <button type="button" class="l2d-stage-bg-tile${state.hasImage ? "" : " is-active"}" data-stage-bg-pick="" aria-pressed="${state.hasImage ? "false" : "true"}" title="无背景（舞台/独立窗透明）">
                    <span>无背景</span>
                </button>
            </div>`);
        for (const it of items) {
            const on = state.hasImage && state.image === it.name;
            const src = stageBackgroundUrl(target, {hasImage: true, image: it.name, version: it.updatedAt});
            cells.push(`
                <div class="l2d-stage-bg-cell">
                    <button type="button" class="l2d-stage-bg-tile${on ? " is-active" : ""}" data-stage-bg-pick="${esc(it.name)}" aria-pressed="${on ? "true" : "false"}" title="${esc(it.name)}">
                        <img src="${esc(src)}" alt="舞台背景" loading="lazy"/>
                    </button>
                    <button type="button" class="l2d-stage-bg-del" data-stage-bg-del="${esc(it.name)}" title="从舞台图册删除">×</button>
                </div>`);
        }
        galleryEl.innerHTML = cells.join("");
        galleryEl.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
            img.addEventListener("error", () => {
                const cell = img.closest<HTMLElement>(".l2d-stage-bg-cell");
                if (cell) cell.classList.add("failed");
            });
        });
    };
    const load = async () => {
        try {
            const [rawState, rawItems] = await Promise.all([
                AppService.StageBackground(),
                AppService.StageBackgroundGallery(),
            ]);
            if (disposed) return;
            state = normalizeStageBackground(rawState);
            items = (Array.isArray(rawItems) ? rawItems : []) as unknown as GalleryItem[];
            apply();
            paintGallery();
        } catch (err) {
            if (!disposed) toast(`读取舞台背景失败：${String(err)}`);
        }
    };
    const refresh = async () => {
        await load();
    };

    galleryEl.addEventListener("click", async (ev) => {
        const targetEl = ev.target as HTMLElement;
        const del = targetEl.closest<HTMLElement>("[data-stage-bg-del]");
        if (del) {
            ev.stopPropagation();
            const name = del.dataset.stageBgDel || "";
            if (!name || !window.confirm("从舞台背景图册里删掉这张图？外观页不受影响。")) return;
            try {
                await AppService.DeleteStageBackground(name);
                await refresh();
                toast("已删除舞台背景图");
            } catch (err) {
                toast(String(err));
            }
            return;
        }
        const pick = targetEl.closest<HTMLElement>("[data-stage-bg-pick]");
        if (!pick) return;
        const name = pick.dataset.stageBgPick || "";
        try {
            await AppService.UseStageBackground(name);
            await refresh();
            toast(name ? "舞台背景已切换" : "已设为无背景（透明）");
        } catch (err) {
            toast(String(err));
            await refresh();
        }
    });
    box.querySelector("[data-stage-bg-import]")?.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        if (file.size > 24 * 1024 * 1024) {
            toast("图片太大，上限 24 MB");
            fileInput.value = "";
            return;
        }
        const reader = new FileReader();
        reader.onload = async () => {
            try {
                await AppService.SaveStageBackground(String(reader.result || ""), state.opacity);
                await refresh();
                toast("已加入舞台图册并切换");
            } catch (err) {
                toast(String(err));
            }
            fileInput.value = "";
        };
        reader.readAsDataURL(file);
    });
    opacityInput.addEventListener("input", () => {
        const value = Number(opacityInput.value);
        opacityVal.textContent = `${value}%`;
        // 拖动只预览（CSS 变量），松手才写盘；不碰外观页的 --bg-opacity。
        applyStageBackground(page, target, {...state, opacity: value / 100});
    });
    opacityInput.addEventListener("change", async () => {
        const value = Math.max(0.3, Math.min(1, Number(opacityInput.value) / 100));
        try {
            await AppService.SetStageBackgroundOpacity(value);
            await refresh();
        } catch (err) {
            toast(String(err));
            await refresh();
        }
    });

    apply();
    void load();
    return {
        dispose() {
            disposed = true;
            box.remove();
        },
    };
};

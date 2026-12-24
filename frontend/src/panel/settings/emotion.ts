// #控制面板 · #设置
// 设置 · 情绪底色：只有 style=自定义 的智能体有这一区，数值由保姆生成、界面只读。
import {AppService} from "../../../bindings/betteraibridge";
import {EMOTION_LABELS, esc, toast} from "../shell/core";
import {formatSeedValue} from "../../emotion-visual/ui/emotion-display";
import type {SettingsCtx} from "./context";
import type {CustomStyleProfile} from "../shell/types";

const styleOf = (ctx: SettingsCtx): string => String((ctx.agent as unknown as {style?: string})?.style || "");

export const emotionSection = (ctx: SettingsCtx): string => {
    const hidden = styleOf(ctx) === "自定义" ? "" : ' style="display:none"';
    return `
        <div class="card" id="style-profile-card"${hidden}>
            <h2 class="card-title">情绪底色</h2>
            <div id="style-profile-body"><p class="muted">读取中…</p></div>
        </div>`;
};

const paintProfile = (box: HTMLElement, slug: string, p: CustomStyleProfile | null): void => {
    if (!p) {
        box.innerHTML = `<p class="muted">还没有情绪底色：让保姆生成一次（需要模型）。</p>
            <div class="form-actions"><button class="btn" id="sp-gen">生成</button></div>`;
    } else {
        box.innerHTML = `
            <p class="sp-summary">${esc(p.summary || "")}</p>
            ${p.logic ? `<p class="sp-line">${esc(p.logic)}</p>` : ""}
            <div class="sp-grid">${Object.keys(EMOTION_LABELS).map((key) => {
                const shown = formatSeedValue(Number(p.seeds?.[key] ?? 5000));
                return `<div class="sp-cell"><span>${EMOTION_LABELS[key]}</span><b>${shown}</b></div>`;
            }).join("")}</div>
            <p class="sp-line">理智基线 <b>${p.reasonHome > 0 ? "+" + p.reasonHome : p.reasonHome}</b>
                ${p.rationale ? `　${esc(p.rationale)}` : ""}</p>
            <div class="form-actions"><button class="btn ghost" id="sp-gen">重新生成</button>
                <span class="muted">生成的数值不能在界面里改；要改就自己开存档文件。</span></div>`;
    }
    document.getElementById("sp-gen")!.addEventListener("click", async () => {
        const btn = document.getElementById("sp-gen") as HTMLButtonElement;
        btn.disabled = true;
        btn.textContent = "保姆在想…";
        try {
            const p2 = await AppService.RegenerateCustomStyle(slug) as unknown as CustomStyleProfile;
            paintProfile(box, slug, p2);
            toast("情绪底色已重新生成");
        } catch (err) {
            btn.disabled = false;
            btn.textContent = "重新生成";
            toast(String(err));
        }
    });
};

export const bindEmotion = (ctx: SettingsCtx): void => {
    void (async () => {
        const card = document.getElementById("style-profile-card");
        const box = document.getElementById("style-profile-body");
        if (!card || !box) return;
        if (styleOf(ctx) !== "自定义") {
            card.style.display = "none";
            return;
        }
        card.style.display = "";
        try {
            const p = await AppService.GetCustomStyle(ctx.agent!.slug) as unknown as CustomStyleProfile | null;
            paintProfile(box, ctx.agent!.slug, p);
        } catch (err) {
            box.innerHTML = `<p class="muted">${esc(String(err))}</p>`;
        }
    })();
};

// 设置 · 「查看详情」内联页：这是「看现在」表面，只读状态，从不写回，也不进提示词。
// 返回设置由调用方传入的 reload 完成，避免本文件反向依赖 page.ts。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, fmtBytes, settle} from "../core";
import {emotionBarGeometry, formatSigned, rawToEmotionDisplay} from "../../emotion-visual/ui/emotion-display";
import type {PanelCtx} from "../shell";
import {bindDebug, debugSection} from "./detail-debug";

export const showSettingsDetail = async (ctx: PanelCtx, reload: () => void): Promise<void> => {
    const {body, pageActions, runtime, name} = ctx;
    // 旧版的做法：详情就在设置页原位展开，不再开第二个窗口或遮罩。
    pageActions.innerHTML = `<button class="btn ghost" id="detail-back">返回设置</button>`;
    document.getElementById("detail-back")!.addEventListener("click", reload);
    body.innerHTML = `<div class="detail-inline"><p class="detail-sub">读取中…</p></div>`;

    const [emo, mem, cfg, dr] = await Promise.all([
        settle(AppService.EmotionState()),
        settle(AppService.MemoryStats()),
        settle(AppService.GetLLMConfig()),
        settle(AppService.DrivesState()),
    ]);
    const driveValues = (dr?.values as Array<Record<string, any>>) || [];
    const currentID = String(dr?.currentId || "");
    const currentText = String(dr?.currentText || "").trim();
    const driveRows = driveValues
        .map((item) => {
            const value = Math.round(Math.max(0, Math.min(100, Number(item.value ?? 0))));
            const urgency = Number(item.urgency ?? 0);
            const cooled = Boolean(item.cooled);
            const hot = String(item.id) === currentID && urgency > 0 ? " hot" : cooled ? " cooled" : "";
            return `<div class="drive-row${hot}"><span class="drive-name">${esc(String(item.name || item.id))}</span><span class="drive-bar"><i style="width:${value}%"></i></span><b class="drive-val">${value}</b></div>`;
        })
        .join("");
    const names = (emo?.names as Record<string, string>) || {};
    const values = (emo?.values as Record<string, number>) || {};
    const levels = (emo?.levels as Record<string, number>) || {};
    const displays = (emo?.display as Record<string, number>) || {};
    const displayOf = (key: string): number => {
        const shown = displays[key];
        return typeof shown === "number" ? shown : rawToEmotionDisplay(Number(values[key] ?? 5000));
    };
    const pct = (v: number, min: number, max: number): number =>
        Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100));
    const basicKeys = ["joy", "sadness", "anger", "fear", "disgust", "surprise"];
    const compoundKeys = ["love", "pride", "anxiety", "shame", "envy", "confusion"];
    const meter = (key: string, label: string): string => {
        const v = displayOf(key);
        const bar = emotionBarGeometry(v);
        const band = Math.max(0, Math.min(4, Number(levels[key] ?? 0)));
        const dim = bar.dim ? " dim" : "";
        return `<div class="meter-row"><span class="meter-name">${esc(label)}</span><span class="meter b${band}${dim}"><i style="width:${bar.width.toFixed(2)}%"></i></span><b class="meter-val">${formatSigned(v, 0)}</b></div>`;
    };

    const stats = (mem?.stats as Record<string, any>) || {};
    const digest = typeof mem?.digest === "string" ? (mem.digest as string).trim() : "";
    const reason = Math.round(Number(emo?.reason ?? 0));
    const style = String(emo?.style || "");
    const started = Boolean(emo?.started);
    const keyState = cfg?.hasKey ? (cfg?.keyHint ? `已保存（${esc(String(cfg.keyHint))}）` : "已保存") : "未填写";
    const kernelPort = runtime?.kernelPort ? Number(runtime.kernelPort) : 0;
    const online = Boolean(kernelPort) && String(runtime?.kernelState || "") !== "离线";
    const model = String(cfg?.model || runtime?.kernelModel || "未设置");

    const top = [...basicKeys, ...compoundKeys]
        .map((key) => ({ key, v: displayOf(key) }))
        .filter((item) => Math.abs(item.v) >= 10)
        .sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
    const head = style ? `性格「${esc(style)}」` : "";
    let emoNow = "";
    if (!started) {
        emoNow = "还没开始——人格配好、说第一句话之后，这几栏才开始动。";
    } else if (top.length) {
        const list = top.slice(0, 3).map((item) => `${esc(names[item.key] || item.key)}（${formatSigned(item.v, 0)}）`).join("、");
        emoNow = (head ? head + "　·　" : "") + "现在最明显：" + list;
    } else {
        emoNow = (head ? head + "　·　" : "") + "现在没什么特别强的情绪。";
    }

    const gateClass = online ? "on" : "off";
    const reasonWidth = pct(reason, -100, 100).toFixed(1);

    const sheet = body.querySelector(".detail-inline") as HTMLElement;
    sheet.innerHTML = `
        <div class="detail-sheet-head">
            <div>
                <h2>${esc(name)} · 现在</h2>
            </div>
        </div>
        <div class="detail-stack">
            <section class="detail-band kernel-band">
                <span class="band-label">内核</span>
                <b class="band-strong">${kernelPort ? `端口 ${kernelPort}` : "未启动"}</b>
                <span class="band-dot ${gateClass}"></span>
                <span class="band-value">${esc(String(runtime?.kernelState || "—"))}</span>
                <span class="band-sep"></span>
                <span class="band-value">${esc(model)}</span>
                <span class="band-sep"></span>
                <span class="band-value">Key ${keyState}</span>
            </section>

            <div class="detail-pair">
                <section class="detail-band emo-band">
                    <div class="band-head">
                        <h3>情绪</h3>
                        <span class="band-note">${emoNow}</span>
                    </div>
                    <div class="emo-cols">
                        <div class="emo-col">
                            <h4>基础</h4>
                            ${basicKeys.map((key) => meter(key, names[key] || key)).join("")}
                        </div>
                        <div class="emo-col">
                            <h4>复合</h4>
                            ${compoundKeys.map((key) => meter(key, names[key] || key)).join("")}
                        </div>
                    </div>
                    <div class="meter-row calm">
                        <span class="meter-name">理智</span>
                        <span class="meter reason"><i style="width:${reasonWidth}%"></i></span>
                        <b class="meter-val">${reason}</b>
                    </div>
                </section>

                <section class="detail-band thought-band">
                    <div class="band-head"><h3>念头</h3></div>
                    ${driveRows || `<p class="detail-sub">还没开始——说第一句话之后，这几栏才开始动。</p>`}
                    <p class="detail-sub drive-thought">${currentText ? esc(currentText) : "现在没什么特别想干的。"}</p>
                </section>
            </div>

            <section class="detail-band self-band">
                <div class="band-head"><h3>自我档案</h3></div>
                <p class="self-text">${digest ? esc(digest.slice(0, 600)) : "还没有摘要。"}</p>
            </section>

            <section class="detail-band mem-band">
                <div class="band-head"><h3>记忆</h3></div>
                <p class="mem-line">
                    <b>${Number(stats.files || 0)} 层</b>
                    <span>${Number(stats.lines || 0)} 行</span>
                    <span>${fmtBytes(Number(stats.bytes || 0))}</span>
                    <span>${esc(String(stats.oldestDay || "—"))} → ${esc(String(stats.newestDay || "—"))}</span>
                </p>
                <p class="detail-sub">${digest ? "记忆按时间层压缩；越早越短，更早的只能通过回忆查。" : "记忆按时间层压缩；写入记忆的事件满额后才会进这里。"}</p>
            </section>

            ${debugSection()}
        </div>
    `;
    bindDebug();
};

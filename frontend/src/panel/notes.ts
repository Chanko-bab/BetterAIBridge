import {AppService} from "../../bindings/betteraibridge";
import {esc, pageErrorCard} from "./core";
import type {PanelCtx} from "./shell";
import type {DiaryEntryView} from "./types";

// 「记事本」页：按天的重要日记，只读。
// 红线：这是智能体本机记忆，模组没有入口；页面也不提供编辑。
export async function renderNotesPage(ctx: PanelCtx): Promise<void> {
    const body = ctx.body;
    body.innerHTML = `<div class="card"><div id="diary-body" class="mod-note">读取中…</div></div>`;
    const diaryBody = body.querySelector<HTMLElement>("#diary-body")!;

    try {
        const days = (await AppService.DiaryDays(7)) as unknown as string[];
        if (!days || days.length === 0) {
            diaryBody.textContent = "还没有日记。";
            return;
        }
        const blocks: string[] = [];
        for (const day of days) {
            const entries = (await AppService.DiaryEntries(day)) as unknown as DiaryEntryView[];
            if (!entries || entries.length === 0) continue;
            blocks.push(`<section class="diary-day"><h4>${esc(day)}</h4>${entries.map((e) => diaryRow(e)).join("")}</section>`);
        }
        diaryBody.innerHTML = blocks.length ? blocks.join("") : "还没有日记。";
    } catch (err) {
        diaryBody.innerHTML = pageErrorCard("记事本", err);
    }
}

function diaryRow(entry: DiaryEntryView): string {
    const stars = "★".repeat(Math.max(1, Math.min(5, entry.importance || 3)));
    return `<div class="diary-row"><span class="diary-at">${esc((entry.at || "").slice(11, 16))}</span><span class="diary-stars">${stars}</span><span class="diary-text">${esc(entry.text)}</span></div>`;
}

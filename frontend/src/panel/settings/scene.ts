// 设置 · 场景：它现在“在哪”、上一次修改、以及完整历史（悬停浮层带时长）。
// 场景是更迭性的：每改一次追加一段；同名改回也算新的一段。
import {AppService} from "../../../bindings/betteraibridge";
import type {SceneState} from "../../../bindings/betteraibridge/models";
import {esc, toast} from "../core";
import type {SettingsCtx} from "./context";

const BAB = "BAB";

const fmtDay = (iso: string): string => {
    if (!iso) return "—";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

// "3 天" / "2 小时" / "至今"：只给人看，不参与任何计算。
const span = (fromISO: string, toISO: string): string => {
    const from = new Date(fromISO).getTime();
    if (!from) return "";
    if (!toISO) return "至今";
    const ms = new Date(toISO).getTime() - from;
    if (ms <= 0) return "刚刚";
    const hours = Math.round(ms / 3_600_000);
    if (hours < 1) return "不到 1 小时";
    if (hours < 24) return `${hours} 小时`;
    const days = Math.round(hours / 24);
    if (days < 30) return `${days} 天`;
    const months = Math.round(days / 30);
    return months < 12 ? `${months} 个月` : `${Math.round(months / 12)} 年`;
};

const stateCache: {value: SceneState | null} = {value: null};

export const sceneSection = (_ctx: SettingsCtx): string => `
    <div class="card" id="scene-card">
        <h2 class="card-title">场景</h2>
        <p class="muted">它现在“在哪”。默认 BAB 表示您自己的设备；改成具体的场景名后，
            提示词里会多一行「你所在的场景叫「…」」，窗口标题也跟着换。</p>
        <dl class="profile-facts">
            <div><dt>当前</dt><dd><button class="mini-btn" id="scene-now" title="悬停看时长">BAB</button></dd></div>
            <div><dt>上次修改</dt><dd id="scene-changed">—</dd></div>
        </dl>
        <div id="scene-edit" style="display:none">
            <label class="field-label">新的场景名
                <input id="scene-input" class="field-input" maxlength="24" placeholder="家、住所、房间…"/>
            </label>
            <p class="muted">场景可以随时更换，但建议真正该改变时才换。改成 BAB 表示回到设备本身。</p>
            <div class="form-actions">
                <button class="btn ghost" id="scene-cancel">取消</button>
                <button class="btn primary" id="scene-save">保存</button>
            </div>
        </div>
        <div class="form-actions" id="scene-actions">
            <button class="btn ghost" id="scene-history">查看历史</button>
            <button class="btn" id="scene-change">更改场景</button>
        </div>
        <div id="scene-history-list" style="display:none"></div>
        <div id="scene-pop" class="scene-pop" style="display:none"></div>
    </div>`;

const paintFacts = (st: SceneState): void => {
    stateCache.value = st;
    const now = document.getElementById("scene-now");
    const changed = document.getElementById("scene-changed");
    if (now) now.textContent = st.current || BAB;
    const segments = st.segments || [];
    const last = segments.length ? segments[segments.length - 1] : null;
    if (changed) changed.textContent = last ? fmtDay(last.startedAt) : "从未修改";
};

const mergeSegments = (st: SceneState): {name: string; startedAt: string}[] => {
    const segments = st.segments || [];
    if (!segments.length) return [{name: st.current || BAB, startedAt: ""}];
    // 末段之后可能因为坏值缺一段：始终把 current 收进列表。
    const list = segments.slice();
    if (list[list.length - 1].name !== st.current) list.push({name: st.current, startedAt: ""});
    return list;
};

export const bindScene = (ctx: SettingsCtx): void => {
    const card = document.getElementById("scene-card");
    if (!card) return;

    const load = async (): Promise<void> => {
        try {
            paintFacts(await AppService.Scene());
        } catch (err) {
            toast(`读场景失败：${String(err)}`);
        }
    };
    void load();

    const pop = document.getElementById("scene-pop")!;
    const nowBtn = document.getElementById("scene-now")!;
    const showPop = () => {
        const st = stateCache.value;
        if (!st) return;
        const list = mergeSegments(st);
        pop.innerHTML = list.map((seg, i) => {
            const next = list[i + 1];
            const dur = span(seg.startedAt, next ? next.startedAt : "");
            return `<div class="scene-pop-row"><b>${esc(seg.name)}</b><span>${esc(dur)}</span></div>`;
        }).join("");
        const rect = nowBtn.getBoundingClientRect();
        pop.style.left = `${rect.left}px`;
        pop.style.top = `${rect.bottom + 6}px`;
        pop.style.display = "block";
    };
    const hidePop = () => { pop.style.display = "none"; };
    nowBtn.addEventListener("mouseenter", showPop);
    nowBtn.addEventListener("mouseleave", hidePop);

    document.getElementById("scene-change")!.addEventListener("click", () => {
        const edit = document.getElementById("scene-edit")!;
        const input = document.getElementById("scene-input") as HTMLInputElement;
        edit.style.display = "block";
        input.value = stateCache.value?.current && stateCache.value.current !== BAB ? stateCache.value.current : "";
        input.focus();
    });
    document.getElementById("scene-cancel")!.addEventListener("click", () => {
        document.getElementById("scene-edit")!.style.display = "none";
    });
    document.getElementById("scene-save")!.addEventListener("click", async () => {
        const input = document.getElementById("scene-input") as HTMLInputElement;
        const name = input.value.trim();
        if (!name) {
            toast("场景名不能为空；想回到设备本身请写 BAB");
            return;
        }
        try {
            const st = await AppService.SetScene(ctx.slug, name);
            paintFacts(st);
            document.getElementById("scene-edit")!.style.display = "none";
            const brand = document.querySelector<HTMLElement>(".winbar-brand");
            const title = st.current && st.current !== BAB ? st.current : "BetterAIBridge";
            if (brand) brand.textContent = title;
            document.title = title;
            toast(`场景已改为「${st.current}」`);
            ctx.reload();
        } catch (err) {
            toast(String(err));
        }
    });

    document.getElementById("scene-history")!.addEventListener("click", () => {
        const list = document.getElementById("scene-history-list")!;
        if (list.style.display === "block") {
            list.style.display = "none";
            return;
        }
        const st = stateCache.value;
        if (!st) return;
        const rows = mergeSegments(st);
        list.innerHTML = rows.map((seg, i) => {
            const next = rows[i + 1];
            const dur = span(seg.startedAt, next ? next.startedAt : "");
            return `<div class="scene-history-row"><span>${esc(fmtDay(seg.startedAt))}</span>
                <b>${esc(seg.name)}</b><span class="muted">${esc(dur)}</span></div>`;
        }).join("");
        list.style.display = "block";
    });
};

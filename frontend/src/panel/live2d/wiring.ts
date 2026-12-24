// #控制面板 · #立绘
// 接线模态：不跑像素深提取，只把人的判断（参数 / 负号）写进标定表并立即生效。
import {finalize, toCalib} from "../../emotion-visual/tether/probe/index";
import type {ProbeTable} from "../../emotion-visual/tether/probe/index";
import {runPreExtract} from "../../emotion-visual/tether/probe/runner";
import type {Live2DModelInfo} from "../../../bindings/betteraibridge/models";
import type {Live2DStageHandle} from "../../live2d-stage";
import {esc, toast} from "../shell/core";
import {MOTION_MS} from "../shell/motion";
import {calibKey, closeCalibModals, live2dModelName, loadSavedTable} from "./storage";

export type WiringModalDeps = {
    stage: () => Live2DStageHandle | null;
    /** 接线模态真正打开时通知页面（进入“接入中”遮罩）。 */
    onOpen?: () => void;
    /** 接线模态结束（成功 / 失败 / 取消）时通知页面（约 1 秒后撤遮罩）。 */
    onClose?: () => void;
};

export function openWiringModal(info: Live2DModelInfo, deps: WiringModalDeps): void {
    closeCalibModals();
    const stage = deps.stage();
    if (!stage || !stage.isReady) {
        toast("先等立绘加载完再接线");
        // 若旧接线模态刚被 closeCalibModals 静默收掉，这里补一次结束，避免遮罩停在“接线中”。
        deps.onClose?.();
        return;
    }
    // 进入手动接线就隐藏立绘并显示“接入中...”（打开即开始；下面的预提取失败也按结束处理）。
    deps.onOpen?.();
    const device = stage.probe;
    const meta = { slug: live2dModelName(info), modelHash: info.model3 };
    const savedTable = loadSavedTable(info);
    let seed: ProbeTable;
    if (savedTable) {
        seed = savedTable;
    } else {
        try {
            seed = runPreExtract(device, meta);
        } catch (err) {
            toast(`预提取失败：${String(err)}`);
            deps.onClose?.();
            return;
        }
    }
    const allIds = device.ids().slice().sort();
    const infoOf = (id: string) => {
        if (!id) return null;
        try {
            return device.info(id);
        } catch {
            return null;
        }
    };
    const options = (sel: string) => {
        const set = new Set<string>(allIds);
        if (sel) set.add(sel);
        return `<option value="">（不接线）</option>` +
            Array.from(set).sort().map((id) =>
                `<option value="${esc(id)}"${id === sel ? " selected" : ""}>${esc(id)}</option>`).join("");
    };
    const model = seed.rows.map((r) => ({
        ...r,
        pick: r.status === "stage" ? "" : r.actual || "",
        dirty: false,
    }));
    /** 上一次「生成探测包」落盘的目录（AI 回合要读它）+ 当时的 manifest。 */
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        backdrop.classList.add("is-leaving");
        deps.onClose?.();
        window.setTimeout(() => backdrop.remove(), MOTION_MS);
    };
    const when = savedTable?.generatedAt ? new Date(savedTable.generatedAt).toLocaleString() : "";
    const seedNote = savedTable ? `上次应用：${esc(when)}` : "尚无标定，下面是预提取建议（未实测）";

    const draw = () => {
        const editable = model.filter((r) => r.status !== "stage");
        const wired = editable.filter((r) => r.pick && infoOf(r.pick)).length;
        const body = model.map((r, i) => {
            if (r.status === "stage") {
                return `<tr><td>${esc(r.cn)}</td><td><i>舞台位移（不接参数）</i></td><td><i>—</i></td><td>—</td><td>—</td></tr>`;
            }
            const ok = !!r.pick && !!infoOf(r.pick);
            const state = !r.pick
                ? `<i class="is-warn">未接线</i>`
                : ok ? `<i>已接线</i>` : `<i class="is-warn">参数不存在</i>`;
            return `<tr class="${r.pick && !ok ? "is-miss" : ""}">
                <td>${esc(r.cn)}</td>
                <td><select class="calib-sel" data-pick="${i}">${options(r.pick)}</select></td>
                <td><select class="calib-sel" data-dir="${i}">
                    <option value="1"${r.pol > 0 ? " selected" : ""}>不加负号</option>
                    <option value="-1"${r.pol < 0 ? " selected" : ""}>加上负号</option>
                </select></td>
                <td>${state}</td>
                <td>${r.vis < 0 ? "—" : `${(r.vis * 100).toFixed(1)}%`}</td>
            </tr>`;
        }).join("");
        backdrop.innerHTML = `
            <div class="modal calib-modal is-result">
                <h3>接线</h3>
                <p>每行选「它实际驱动哪个参数」和「要不要加负号」。水平方向已按「屏幕 ↔ 智能体」换算，不必手动反。</p>
                <div class="calib-facts">
                    <span>${seedNote}</span>
                    <span>模型参数 ${allIds.length} 个 · 已接线 ${wired}/${editable.length}</span>
                </div>
                <div class="calib-table-wrap">
                    <table class="calib-table">
                        <thead><tr><th>线·DOF</th><th>实际参数</th><th>负号</th><th>状态</th><th>满幅可见</th></tr></thead>
                        <tbody>${body}</tbody>
                    </table>
                </div>
                <div class="modal-actions">
                    <button class="btn" data-wire-cancel>取消</button>
                    <button class="btn primary" data-wire-apply>写入并生效</button>
                </div>
            </div>`;
        backdrop.querySelectorAll<HTMLSelectElement>("select[data-pick]").forEach((sel) => {
            sel.addEventListener("change", () => {
                model[Number(sel.dataset.pick)].pick = sel.value;
                draw();
            });
        });
        backdrop.querySelectorAll<HTMLSelectElement>("select[data-dir]").forEach((sel) => {
            sel.addEventListener("change", () => {
                const row = model[Number(sel.dataset.dir)];
                row.pol = sel.value === "-1" ? -1 : 1;
                row.dirty = row.pol !== seed.rows[Number(sel.dataset.dir)].pol;
            });
        });
        backdrop.querySelector("[data-wire-cancel]")?.addEventListener("click", close);
        backdrop.querySelector("[data-wire-apply]")?.addEventListener("click", () => {
            let wiredCount = 0;
            let bad = 0;
            const rows = model.map((r) => {
                if (r.status === "stage") return { ...r };
                const inf = infoOf(r.pick);
                if (!r.pick) return { ...r, actual: "", status: "missing" as const };
                if (!inf) {
                    bad += 1;
                    return { ...r, actual: "", status: "missing" as const };
                }
                wiredCount += 1;
                return {
                    ...r,
                    actual: r.pick,
                    e: inf.min,
                    f: inf.def,
                    g: inf.max,
                    status: "ok" as const,
                    polSource: (r.dirty ? "manual" : r.polSource) as ProbeTable["rows"][number]["polSource"],
                };
            });
            const next = finalize({
                ...seed,
                mode: "manual",
                generatedAt: new Date().toISOString(),
                rows,
            });
            try {
                localStorage.setItem(calibKey(info), JSON.stringify(next));
            } catch {
                // 存不下不影响本次生效，只是下次要重接。
            }
            stage.setCalib(toCalib(next));
            (window as unknown as { __babCalib?: ProbeTable }).__babCalib = next;
            toast(bad ? `已保存：${wiredCount} 行生效，${bad} 行参数不存在已按缺失处理` : `已保存：${wiredCount} 行生效`);
            close();
        });
    };
    document.body.appendChild(backdrop);
    draw();
}

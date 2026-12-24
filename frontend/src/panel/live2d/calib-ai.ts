// #控制面板 · #立绘
// AI 补全（保姆）：生成探测包 → 让视觉模型逐行看图 → 合并回标定表。
// 只处理「结果页已渲染」之后的三个按钮，不负责页面结构。
import {Call} from "@wailsio/runtime";
import {checkCalib, finalize, toCalib} from "../../emotion-visual/tether/probe/index";
import type {ProbeTable} from "../../emotion-visual/tether/probe/index";
import {buildPrompt} from "../../emotion-visual/tether/wiring/prompt";
import {capturePairs} from "../../emotion-visual/tether/wiring/capture";
import {mergeWiringRows, parseWiringResult} from "../../emotion-visual/tether/wiring/merge";
import {toast} from "../shell/core";
import {calibKey} from "./storage";
import type {CalibCtx} from "./calib-context";

export function mountAiWiring(ctx: CalibCtx, deep: ProbeTable): void {
    const {backdrop, device, info, meta, stage} = ctx;
    const aiStatus = (text: string) => {
        const span = backdrop.querySelector("[data-ai-status]");
        if (span) span.textContent = text;
    };

    backdrop.querySelector("[data-ai-pack]")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        if (btn.disabled) return;
        btn.disabled = true;
        try {
            aiStatus("拍图…");
            const packed = await capturePairs(device, deep, {
                slug: meta.slug,
                modelFile: info.model3,
                visionModel: "",
            }, (done, total) => aiStatus(`拍图 ${done}/${total}`));
            const files = [
                {path: "base.jpg", dataURL: packed.baseDataURL},
                ...packed.pairs.map((p) => ({path: p.path, dataURL: p.dataURL})),
            ];
            aiStatus("写盘…");
            const savedPack = (await Call.ByName("main.AppService.SaveProbeBatch", {
                modelHash: packed.manifest.modelHash,
                modelFile: info.model3,
                slug: meta.slug,
                manifest: JSON.stringify(packed.manifest, null, 2),
                prompt: buildPrompt(),
                runAt: "",
                files,
            })) as { dir: string; files: number; bytes: number };
            const stat = (await Call.ByName("main.AppService.ProbeCacheStat")) as { bytes: number; runs: number };
            ctx.ai.dir = savedPack.dir;
            ctx.ai.manifest = packed.manifest;
            aiStatus(`已生成 ${savedPack.files} 张 · 缓存 ${stat.runs} 次 / ${(stat.bytes / 1048576).toFixed(1)} MB`);
            toast(`探测包已生成（${savedPack.files} 张）`);
        } catch (err) {
            aiStatus("生成失败");
            toast(`生成探测包失败：${String(err)}`);
        } finally {
            btn.disabled = false;
        }
    });

    backdrop.querySelector("[data-ai-run]")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        if (btn.disabled) return;
        if (!ctx.ai.dir || !ctx.ai.manifest) {
            toast("先生成一次探测包，再让保姆看图");
            return;
        }
        btn.disabled = true;
        try {
            aiStatus("保姆看图…");
            const reply = (await Call.ByName("main.AppService.RunNannyWiring", ctx.ai.dir)) as {
                text: string; model: string; durationMs: number;
            };
            const parsed = parseWiringResult(reply.text, ctx.ai.manifest);
            if (parsed.rows.length === 0) {
                aiStatus("保姆没给出可用的行（raw 见 result.json）");
                return;
            }
            const merged = mergeWiringRows(deep.rows, parsed.rows);
            const next = finalize({
                ...deep,
                mode: "ai",
                generatedAt: new Date().toISOString(),
                rows: merged,
            });
            stage.setCalib(toCalib(next));
            try {
                localStorage.setItem(calibKey(info), JSON.stringify(next));
            } catch {
                // 存不下只影响下次启动。
            }
            const adopted = merged.filter((r) => r.note.startsWith("AI") && !r.note.includes("未采纳") && !r.note.includes("保留实测")).length;
            const flagged = merged.filter((r) => r.note.includes("未采纳") || r.note.includes("保留实测")).length;
            toast(`AI 建议 ${parsed.rows.length} 行（采纳 ${adopted} 行，只留提示 ${flagged} 行）`);
            ctx.renderResult(next, checkCalib(next));
            const again = backdrop.querySelector("[data-ai-status]");
            if (again) again.textContent = `AI 建议 ${parsed.rows.length} 行 · 采纳 ${adopted} 行 · 只留提示 ${flagged} 行`;
        } catch (err) {
            aiStatus("AI 失败");
            toast(`AI 补全失败：${String(err)}`);
        } finally {
            btn.disabled = false;
        }
    });

    backdrop.querySelector("[data-ai-clear]")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        if (btn.disabled) return;
        btn.disabled = true;
        try {
            const before = (await Call.ByName("main.AppService.ProbeCacheStat")) as { bytes: number; runs: number };
            await Call.ByName("main.AppService.ClearProbeCache");
            const freed = Math.max(0, before.bytes) / 1048576;
            aiStatus(`已清理 ${before.runs} 次 · 释放 ${freed.toFixed(1)} MB`);
            toast(`已清理探测缓存：释放 ${freed.toFixed(1)} MB`);
        } catch (err) {
            toast(`清理失败：${String(err)}`);
        } finally {
            btn.disabled = false;
        }
    });
}

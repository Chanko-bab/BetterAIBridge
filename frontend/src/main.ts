// #启动 · #分发
import {AppService} from "../bindings/betteraibridge";

import type {AgentView, NannyFact, PackRow, RuntimeInfo} from "./panel/shell/types";
import {esc, errText, toast} from "./panel/shell/core";
import {bindWindowButtons, titlebarMarkup} from "./panel/shell/chrome";
import {mountAgentPanel} from "./panel/shell/router";
import {initialName, initialPage, initialSlug, mode} from "./selector/context";
import {renderSelector} from "./selector/home/cards";
import {renderCreate} from "./selector/create/create";
import {renderImportArchive} from "./selector/archive/import-archive";
import {renderDetail} from "./selector/home/detail";
import {archiveSize} from "./selector/archive/archive";
import {renderSystemSettings} from "./selector/home/system-settings";
import {renderLive2DMirrorWindow} from "./live2d/mirror/mirror-window";

const app = document.getElementById("app")!;

async function boot() {
    if (mode === "agent") {
        await renderAgent();
    } else if (mode === "create") {
        renderCreate();
    } else if (mode === "import") {
        await renderImportArchive();
    } else if (mode === "detail") {
        await renderDetail();
    } else if (mode === "downloads") {
        await renderDownloads();
    } else if (mode === "nanny") {
        await renderNanny();
    } else if (mode === "system-settings") {
        await renderSystemSettings();
    } else if (mode === "live2d-mirror") {
        await renderLive2DMirrorWindow();
    } else {
        renderSelector();
    }
}

// 保姆本体的小窗。这一步只做「开得出来 + 看得到 BAB事实」，
// 还没有模型回合；聊天里整行 /wake up bab_nanny 才会打开它。
async function renderNanny() {
    app.innerHTML = `
        <div class="dlg-shell nanny-shell">
            ${titlebarMarkup("保姆")}
            <div class="dlg-body">
                <p class="nanny-note">现在只能看BAB 的事实；接上模型后，这里才聊得起来。</p>
                <div class="nanny-facts" id="nanny-facts"><p class="muted">读取中…</p></div>
                <p class="muted dlg-foot">保姆不改任何东西：不改代码、不改文件、不改智能体的资料。</p>
            </div>
        </div>
    `;
    bindWindowButtons();
    const box = document.getElementById("nanny-facts")!;
    const paint = async () => {
        try {
            const facts = await AppService.NannyFacts() as unknown as NannyFact[];
            box.innerHTML = (facts || []).map((f) => `
                <div class="nanny-item level-${esc(f.level)}">
                    <span class="nanny-dot"></span>
                    <div class="nanny-text">
                        <strong>${esc(f.title)}</strong>
                        ${f.note ? `<span>${esc(f.note)}</span>` : ""}
                    </div>
                </div>`).join("");
        } catch (err) {
            box.innerHTML = `<p class="muted">${esc(errText(err))}</p>`;
        }
    };
    void paint();
    window.setInterval(() => void paint(), 5000);
}

// 下载器是一个独立小窗：只显示「要下的东西」和进度；下载本身由需要包的
// 功能触发（例如语音里选「离线包」），这里只负责看和取消。
let downloadsTimer: number | undefined;

async function renderDownloads() {
    app.innerHTML = `
        <div class="dlg-shell">
            ${titlebarMarkup("下载器", "", "")}
            <div class="dlg-body">
                <div class="dlg-list" id="dlg-list"><p class="muted">读取中…</p></div>
                <p class="muted dlg-foot">关掉窗口不会中断下载。</p>
            </div>
        </div>
    `;
    bindWindowButtons();
    const list = document.getElementById("dlg-list")!;

    const paint = async () => {
        window.clearTimeout(downloadsTimer);
        let rows: PackRow[] = [];
        try {
            rows = await AppService.Packs() as unknown as PackRow[];
        } catch (err) {
            list.innerHTML = `<p class="muted">${esc(errText(err))}</p>`;
            return;
        }
        // 下载器只是传输列表：已下好的、正在下的、失败待重试的。
        // 没开始下载的包属于「谁需要它」的那个功能，不在这里提前出现。
        const visible = rows.filter((p) => p.status === "installed" || p.status === "downloading" || p.status === "failed");
        if (!visible.length) {
            list.innerHTML = `<p class="muted">还没有下载任务。</p>`;
            return;
        }
        const busy = visible.some((p) => p.status === "downloading");
        list.innerHTML = visible.map((p) => {
            const size = archiveSize(p.bytes || 0);
            const pr = p.progress;
            const pct = pr && pr.total > 0 ? Math.min(100, Math.round((pr.done / pr.total) * 100)) : 0;
            if (p.status === "downloading" && pr) {
                const speed = pr.speed > 0 ? ` · ${archiveSize(pr.speed)}/s` : "";
                const phase = pr.phase === "verify" ? "校验中"
                    : pr.phase === "extract" ? "解包中"
                        : `${pct}%${speed}`;
                return `<div class="pack-row" data-pack="${esc(p.id)}">
                    <div class="pack-main">
                        <div class="pack-name">${esc(p.name)}<span class="pack-size">${size}</span></div>
                        <div class="pack-bar"><i style="width:${pct}%"></i></div>
                        <div class="pack-note">${esc(phase)}</div>
                    </div>
                    <button class="btn ghost" data-pack-cancel="${esc(p.id)}">取消</button>
                </div>`;
            }
            if (p.status === "installed") {
                const tag = p.unpinned ? `<span class="pack-tag">未校验</span>` : "";
                return `<div class="pack-row" data-pack="${esc(p.id)}">
                    <div class="pack-main">
                        <div class="pack-name">${esc(p.name)}<span class="pack-size">${size}</span>${tag}</div>
                        <div class="pack-note">已下载 · ${esc(p.version || "")}</div>
                    </div>
                    <button class="btn ghost danger-text" data-pack-remove="${esc(p.id)}">删除</button>
                </div>`;
            }
            const why = p.progress?.err ? `失败：${p.progress.err}` : "下载失败";
            return `<div class="pack-row" data-pack="${esc(p.id)}">
                <div class="pack-main">
                    <div class="pack-name">${esc(p.name)}<span class="pack-size">${size}</span></div>
                    <div class="pack-note">${esc(why)}</div>
                </div>
                <button class="btn ghost" data-pack-start="${esc(p.id)}">重试</button>
                <button class="btn ghost danger-text" data-pack-remove="${esc(p.id)}">删除</button>
            </div>`;
        }).join("");

        list.querySelectorAll<HTMLButtonElement>("[data-pack-start]").forEach((b) => {
            b.addEventListener("click", async () => {
                b.disabled = true;
                try {
                    await AppService.StartPack(b.dataset.packStart!);
                } catch (err) {
                    toast(errText(err));
                    b.disabled = false;
                }
                void paint();
            });
        });
        list.querySelectorAll<HTMLButtonElement>("[data-pack-cancel]").forEach((b) => {
            b.addEventListener("click", async () => {
                b.disabled = true;
                try { await AppService.CancelPack(b.dataset.packCancel!); } catch (err) { toast(errText(err)); }
                void paint();
            });
        });
        list.querySelectorAll<HTMLButtonElement>("[data-pack-remove]").forEach((b) => {
            b.addEventListener("click", async () => {
                if (!window.confirm("删掉这个离线包？下次要用得重新下载。")) return;
                b.disabled = true;
                try { await AppService.RemovePack(b.dataset.packRemove!); } catch (err) { toast(errText(err)); }
                void paint();
            });
        });
        if (busy) downloadsTimer = window.setTimeout(() => void paint(), 600);
    };

    await paint();
}


async function renderAgent() {
    let agent: AgentView | null = null;
    let runtime: RuntimeInfo | null = null;
    try {
        agent = await AppService.GetAgent() as unknown as AgentView;
    } catch {
        // Keep the window visible; a failed read is better shown in the page.
    }
    try {
        runtime = await AppService.RuntimeInfo() as unknown as RuntimeInfo;
    } catch {
        // L2 works without the runtime block.
    }
    mountAgentPanel({app, agent, runtime, initialName, initialSlug, initialPage});
}

void boot();

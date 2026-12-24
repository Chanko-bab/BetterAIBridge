// #控制面板 · #模组页
// 模组页的「日志」区：只显示模组自己的 stdout/stderr，不解析、不过滤、不改写。

import {AppService} from "../../../bindings/betteraibridge";
import {toast} from "../shell/core";

type LogView = {
    path: string;
    exists: boolean;
    size: number;
    truncated: boolean;
    lines: string[];
};

const sizeText = (size: number): string => {
    if (size > 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
    if (size > 1024) return `${Math.round(size / 1024)} KB`;
    return `${size} B`;
};

export const mountModuleLog = async (root: HTMLElement, id: string): Promise<void> => {
    root.innerHTML = `
        <div class="card mod-section">
            <h3 class="card-title">日志</h3>
            <p class="mod-note">模组自己的输出（stdout / stderr），最多保留 2 MB，超出自动轮转。</p>
            <div class="mlog-meta" id="mod-log-meta"></div>
            <pre class="mlog-pre" id="mod-log-pre"></pre>
            <div class="ms-foot">
                <span class="ms-note">清空只会清屏，不会停止模组。</span>
                <span class="mlog-actions">
                    <button class="btn ghost" id="mod-log-refresh">刷新</button>
                    <button class="btn ghost danger-text" id="mod-log-clear">清空</button>
                    <button class="btn ghost" id="mod-log-dir">打开目录</button>
                </span>
            </div>
        </div>`;
    const meta = root.querySelector<HTMLElement>("#mod-log-meta")!;
    const pre = root.querySelector<HTMLElement>("#mod-log-pre")!;
    const load = async (): Promise<void> => {
        let view: LogView = {path: "", exists: false, size: 0, truncated: false, lines: []};
        try {
            const data = await AppService.ModuleLog(id) as unknown as LogView;
            view = {
                path: String(data.path || ""),
                exists: Boolean(data.exists),
                size: Number(data.size || 0),
                truncated: Boolean(data.truncated),
                lines: (data.lines as string[]) || [],
            };
        } catch (err) {
            view.lines = [`读取失败：${String(err)}`];
        }
        meta.textContent = `${view.path} · ${sizeText(view.size)}${view.truncated ? " · 只显示最后一段" : ""}`;
        pre.textContent = view.lines.length ? view.lines.join("\n") : "还没有日志。启动一次这个 PBAB，输出就会出现在这里。";
        pre.scrollTop = pre.scrollHeight;
    };
    await load();
    root.querySelector("#mod-log-refresh")?.addEventListener("click", () => void load());
    root.querySelector("#mod-log-dir")?.addEventListener("click", async () => {
        try {
            await AppService.OpenModuleLogDir(id);
        } catch (err) {
            toast(String(err));
        }
    });
    root.querySelector("#mod-log-clear")?.addEventListener("click", async () => {
        if (!window.confirm("清空这个 PBAB 的日志？不会停止它。")) return;
        try {
            await AppService.ClearModuleLog(id);
            await load();
            toast("日志已清空");
        } catch (err) {
            toast(String(err));
        }
    });
};

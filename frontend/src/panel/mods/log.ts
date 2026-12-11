// 模组日志明细：只显示模组自己的 stdout/stderr，不解析、不过滤、不改写。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../core";
import {openSheet} from "./sheet";

type LogView = {
    path: string;
    exists: boolean;
    size: number;
    truncated: boolean;
    lines: string[];
};

export const showModuleLog = async (id: string, name: string): Promise<void> => {
    const view: LogView = {path: "", exists: false, size: 0, truncated: false, lines: []};
    const {close} = openSheet(`
        <div class="detail-sheet mlog-sheet">
            <div class="detail-sheet-head">
                <div>
                    <h2>日志 · ${esc(name)}</h2>
                    <p class="detail-sub">模组自己的输出（stdout / stderr），最多保留 2 MB，超出自动轮转。</p>
                </div>
                <button class="btn ghost" id="mlog-close">关闭</button>
            </div>
            <div class="mlog-meta" id="mlog-meta"></div>
            <pre class="mlog-pre" id="mlog-pre"></pre>
            <div class="ms-foot">
                <span class="ms-note">清空只会清屏，不会停止模组。</span>
                <span class="mlog-actions">
                    <button class="btn ghost" id="mlog-refresh">刷新</button>
                    <button class="btn ghost danger-text" id="mlog-clear">清空</button>
                    <button class="btn ghost" id="mlog-dir">打开目录</button>
                </span>
            </div>
        </div>`);

    const meta = document.getElementById("mlog-meta") as HTMLElement;
    const pre = document.getElementById("mlog-pre") as HTMLElement;
    const paint = () => {
        const size = view.size > 1024 * 1024
            ? `${(view.size / 1024 / 1024).toFixed(1)} MB`
            : view.size > 1024 ? `${Math.round(view.size / 1024)} KB` : `${view.size} B`;
        meta.textContent = `${view.path} · ${size}${view.truncated ? " · 只显示最后一段" : ""}`;
        pre.textContent = view.lines.length
            ? view.lines.join("\n")
            : "还没有日志。启动一次模组，输出就会出现在这里。";
        pre.scrollTop = pre.scrollHeight;
    };
    const load = async () => {
        try {
            const data = await AppService.ModuleLog(id) as unknown as LogView;
            view.path = String(data.path || "");
            view.exists = Boolean(data.exists);
            view.size = Number(data.size || 0);
            view.truncated = Boolean(data.truncated);
            view.lines = (data.lines as string[]) || [];
        } catch (err) {
            view.lines = [`读取失败：${String(err)}`];
        }
        paint();
    };
    await load();

    document.getElementById("mlog-close")!.addEventListener("click", close);
    document.getElementById("mlog-refresh")!.addEventListener("click", () => { void load(); });
    document.getElementById("mlog-dir")!.addEventListener("click", async () => {
        try {
            await AppService.OpenModuleLogDir(id);
        } catch (err) {
            toast(String(err));
        }
    });
    document.getElementById("mlog-clear")!.addEventListener("click", async () => {
        if (!window.confirm("清空这个模组的日志？不会停止模组。")) return;
        try {
            await AppService.ClearModuleLog(id);
            await load();
            toast("日志已清空");
        } catch (err) {
            toast(String(err));
        }
    });
};

# -*- coding: utf-8 -*-
from pathlib import Path

path = Path(r"E:\NEWBABprogram\BetterAIBridge\frontend\src\main.ts")
text = path.read_text(encoding="utf-8")

# Add the module view type after RuntimeInfo.
anchor = "type RuntimeInfo = {\n"
if "type ModuleView = {" not in text:
    idx = text.index(anchor)
    end = text.index("};", idx) + 2
    module_type = r'''

type ModuleView = {
    id: string;
    name: string;
    version: string;
    description?: string;
    kind?: string;
    entry?: string;
    port?: number;
    bindingMode?: string;
    mode: string;
    dir: string;
    boundTo?: string;
    running: boolean;
    pid?: number;
};'''
    text = text[:end] + module_type + text[end:]

start = text.index("    const renderMods = () => {")
end = text.index("    const renderSettings = () => {", start)
new_block = r'''    const renderMods = async () => {
        const modes = [
            ["exclusive", "独占", "同一时间只给一个智能体用，例如微信桥。"],
            ["shared", "共享", "多个智能体可以同时用，各自有独立数据。"],
            ["service", "服务", "不绑定智能体，只提供后台能力。"],
        ];
        let modules: ModuleView[] = [];
        let loadError = "";
        try {
            modules = await AppService.ListModules() as unknown as ModuleView[];
        } catch (err) {
            loadError = String(err);
        }
        body.innerHTML = `
            <div class="card">
                <div class="mod-head">
                    <div>
                        <h2 class="card-title">已安装模组</h2>
                        <p class="card-text">模组从 <code>.pbab</code> 包安装；绑定模式由模组自己的 manifest 决定。</p>
                    </div>
                    <div class="mod-actions">
                        <button class="btn" id="install-module">安装 .pbab</button>
                        <button class="btn ghost" id="refresh-modules">刷新</button>
                        <button class="btn ghost" id="open-agent-dir">打开目录</button>
                    </div>
                </div>
                ${loadError ? `<div class="empty-state">读取失败：${esc(loadError)}</div>` : ""}
                ${!loadError && modules.length === 0 ? `<div class="empty-state">还没有安装模组。点「安装 .pbab」导入一个包。</div>` : ""}
                <div class="module-list">
                    ${modules.map((m) => {
                        const locked = m.mode === "exclusive" && !!m.boundTo && m.boundTo !== slug;
                        return `
                            <div class="module-card${locked ? " locked" : ""}">
                                <div class="module-main">
                                    <div class="module-line">
                                        <b>${esc(m.name || m.id)}</b>
                                        <span class="badge">${esc(m.mode)}</span>
                                        ${m.running ? `<span class="badge green">运行中 · ${m.pid ?? ""}</span>` : `<span class="badge muted">未运行</span>`}
                                    </div>
                                    <div class="module-meta">v${esc(m.version || "?")} · ${esc(m.id)}${m.description ? ` · ${esc(m.description)}` : ""}</div>
                                    <div class="module-meta">${m.boundTo ? `绑定到 ${esc(m.boundTo)}` : "未绑定"}${m.port ? ` · 端口 ${m.port}` : ""}</div>
                                </div>
                                <div class="module-actions">
                                    ${m.running
                                        ? `<button class="btn ghost" data-stop="${esc(m.id)}">停止</button>`
                                        : `<button class="btn" data-start="${esc(m.id)}" ${locked ? "disabled" : ""}>${locked ? `已被 ${esc(m.boundTo || "")} 占用` : "启动"}</button>`}
                                </div>
                            </div>
                        `;
                    }).join("")}
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">绑定模式</h2>
                <p class="card-text">启动器只负责“看”和“分”；模组写 <code>binding.mode</code>，不写死在某个人格上。</p>
                <div class="mode-grid">
                    ${modes.map(([key, label, text]) => `
                        <div class="mode-card">
                            <div class="mode-key">${key}</div>
                            <b>${label}</b>
                            <p>${text}</p>
                        </div>
                    `).join("")}
                </div>
            </div>
        `;
        document.getElementById("open-agent-dir")!.addEventListener("click", async () => {
            try {
                await AppService.OpenDataDir(slug);
            } catch (err) {
                toast(String(err));
            }
        });
        document.getElementById("refresh-modules")!.addEventListener("click", () => void renderMods());
        document.getElementById("install-module")!.addEventListener("click", async () => {
            try {
                const m = await AppService.InstallModuleDialog() as unknown as ModuleView;
                toast(`已安装 ${m.name || m.id}`);
                await renderMods();
            } catch (err) {
                const message = String(err);
                if (!message.includes("没有选择文件")) toast(message);
            }
        });
        document.querySelectorAll<HTMLButtonElement>("[data-start]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                btn.disabled = true;
                try {
                    await AppService.StartModule(btn.dataset.start || "");
                    toast("模组已启动");
                    await renderMods();
                } catch (err) {
                    btn.disabled = false;
                    toast(String(err));
                }
            });
        });
        document.querySelectorAll<HTMLButtonElement>("[data-stop]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                btn.disabled = true;
                try {
                    await AppService.StopModule(btn.dataset.stop || "");
                    toast("模组已停止");
                    await renderMods();
                } catch (err) {
                    btn.disabled = false;
                    toast(String(err));
                }
            });
        });
    };

'''
text = text[:start] + new_block + text[end:]

# renderMods is async now.
text = text.replace('            renderMods();', '            void renderMods();')
path.write_text(text, encoding="utf-8")
print("patched", path)

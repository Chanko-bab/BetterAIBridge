// #控制面板 · #设置
// 设置 · 模型区：改的是这台机器上的 LLM 连接（Base URL / 模型 / Key），只影响请求，不改人格。
import {AppService} from "../../../bindings/betteraibridge";
import {toast} from "../shell/core";
import type {LLMConfig} from "../shell/types";

export type ModelStatus = "loaded" | "saved" | "reloaded";

export const modelSection = (): string => `
    <div class="card">
        <h2 class="card-title">模型</h2>
        <div class="form-grid">
            <label>Base URL<input id="llm-base" placeholder="https://api.openai.com/v1"/></label>
            <label>模型<input id="llm-model" placeholder="gpt-4o-mini"/></label>
            <label>视觉模型<input id="llm-vision" placeholder="留空：DeepSeek 默认 deepseek-flash"/></label>
            <label>API Key<input id="llm-key" type="password" placeholder="留空则不修改"/></label>
        </div>
        <div class="muted">聊天里的图片先由视觉模型读，再把描述交给主模型；DeepSeek 默认用 deepseek-flash（能识图），也可在这里换。</div>
        <div class="form-actions">
            <button class="btn" id="llm-save">保存模型设置</button>
            <button class="btn ghost" id="llm-reload">重载配置</button>
            <span class="muted" id="llm-status">读取中…</span>
        </div>
    </div>`;

const statusText = (cfg: LLMConfig, kind: ModelStatus): string => {
    if (kind === "reloaded") return cfg.hasKey ? `已重载 · ${cfg.model}` : "已重载 · 未配置 Key";
    return cfg.hasKey ? `已配置 · ${cfg.model}` : "未配置 Key，智能体不会回复";
};

const fill = (cfg: LLMConfig, kind: ModelStatus): void => {
    (document.getElementById("llm-base") as HTMLInputElement).value = cfg.baseUrl || "";
    (document.getElementById("llm-model") as HTMLInputElement).value = cfg.model || "";
    (document.getElementById("llm-vision") as HTMLInputElement).value = cfg.visionModel || "";
    const key = document.getElementById("llm-key") as HTMLInputElement;
    // 保存成功后清掉输入框里的明文 Key；重载只是换回来，不动用户正在输的内容。
    if (kind === "saved") key.value = "";
    key.placeholder = cfg.hasKey ? `已保存 ${cfg.keyHint}，留空不修改` : "未保存 Key";
    document.getElementById("llm-status")!.textContent = statusText(cfg, kind);
};

export const bindModel = (): void => {
    const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value.trim();
    void (async () => {
        try {
            fill(await AppService.GetLLMConfig() as unknown as LLMConfig, "loaded");
        } catch (err) {
            document.getElementById("llm-status")!.textContent = String(err);
        }
    })();
    document.getElementById("llm-save")!.addEventListener("click", async () => {
        try {
            const cfg = await AppService.SaveLLMConfig(value("llm-key"), value("llm-base"), value("llm-model"), value("llm-vision")) as unknown as LLMConfig;
            fill(cfg, "saved");
            toast("模型设置已保存");
        } catch (err) {
            toast(String(err));
        }
    });
    document.getElementById("llm-reload")!.addEventListener("click", async () => {
        const status = document.getElementById("llm-status")!;
        status.textContent = "重载中…";
        try {
            fill(await AppService.ReloadKernel() as unknown as LLMConfig, "reloaded");
            toast("配置已重载");
        } catch (err) {
            status.textContent = String(err);
            toast(String(err));
        }
    });
};

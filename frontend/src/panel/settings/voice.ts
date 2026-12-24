// #控制面板 · #设置
// 设置 · 语音区：字段布局 + 读取/保存。edge 字段见 voice-edge.ts，试听/离线包/PTT 见 voice-tools.ts。
import {AppService} from "../../../bindings/betteraibridge";
import {fmtBytes, toast} from "../shell/core";
import {bindPttCapture, bindVoicePack, bindVoiceTest} from "./voice-tools";
import {renderTTSFields} from "./voice-edge";

export type VoiceCfgView = {
    enabled: boolean; readAloud: boolean; pttKey?: string;
    tts: {engine: string; voice?: string; rate?: string; openai?: {base?: string; model?: string; voice?: string}};
    asr: {enabled: boolean; engine: string; language?: string; openai?: {base?: string; model?: string}};
    level: {enabled: boolean};
    ttsReady: boolean; ttsNote?: string; asrReady: boolean; asrNote?: string;
    ttsKeySet?: boolean; asrKeySet?: boolean; agentVoice?: string; note?: string;
};

export const voiceSection = (): string => `
    <div class="card">
        <h2 class="card-title">语音</h2>
        <div class="check-row">
            <label><input id="voice-enabled" type="checkbox"/> 启用语音</label>
            <label><input id="voice-read" type="checkbox"/> 朗读回复</label>
            <label><input id="voice-level" type="checkbox"/> 声音波动</label>
            <span class="muted" id="voice-status">读取中…</span>
        </div>
        <div class="voice-grid">
            <label>朗读引擎
                <select id="voice-tts-engine" class="field-input">
                    <option value="system">系统（Windows 自带）</option>
                    <option value="edge">edge（在线，免费）</option>
                    <option value="openai">OpenAI 兼容</option>
                    <option value="local">离线包（未下载）</option>
                </select>
            </label>
            <div id="voice-tts-voice-wrap"></div>
            <div id="voice-tts-rate-wrap"></div>
            <label>识别引擎
                <select id="voice-asr-engine" class="field-input">
                    <option value="system">系统（Windows 自带）</option>
                    <option value="openai">OpenAI 兼容</option>
                    <option value="local">离线包（未下载）</option>
                </select>
            </label>
            <label>识别语言
                <input id="voice-asr-lang" class="field-input" placeholder="zh"/>
            </label>
            <label>按住说话的键
                <input id="voice-ptt" class="field-input" readonly placeholder="点一下，再按组合键"/>
            </label>
        </div>
        <details class="voice-openai">
            <summary>OpenAI 兼容接口（朗读与识别可以分开填）</summary>
            <div class="voice-grid">
                <label>朗读地址<input id="voice-tts-base" class="field-input" placeholder="https://api.openai.com/v1"/></label>
                <label>朗读 Key<input id="voice-tts-key" class="field-input" type="password" placeholder="留空 = 不修改"/></label>
                <label>朗读模型<input id="voice-tts-model" class="field-input" placeholder="tts-1"/></label>
                <label>朗读音色<input id="voice-tts-o-voice" class="field-input" placeholder="alloy"/></label>
                <label>识别地址<input id="voice-asr-base" class="field-input" placeholder="https://api.openai.com/v1"/></label>
                <label>识别 Key<input id="voice-asr-key" class="field-input" type="password" placeholder="留空 = 不修改"/></label>
                <label>识别模型<input id="voice-asr-model" class="field-input" placeholder="whisper-1"/></label>
            </div>
        </details>
        <div class="form-actions">
            <button class="btn" id="voice-save">保存语音设置</button>
            <button class="btn ghost" id="voice-test">试听一句</button>
            <span class="muted" id="voice-cache"></span>
        </div>
        <p class="muted" id="voice-local-hint" style="display:none">
            离线语音还没下载（约 82 MB）。 <button class="text-btn" id="voice-go-pack">下载</button>
            <span class="hint-sep">·</span>
            <button class="text-btn" id="voice-import-pack">导入解压好的文件夹</button>
        </p>
    </div>`;

const voiceInput = (id: string) => document.getElementById(id) as HTMLInputElement | null;
const voiceSelect = (id: string) => document.getElementById(id) as HTMLSelectElement | null;

const statusBits = (v: VoiceCfgView): string => [
    v.ttsReady ? "朗读就绪" : `朗读：${v.ttsNote || "未就绪"}`,
    v.asrReady ? "识别就绪" : `识别：${v.asrNote || "未就绪"}`,
].join(" · ");

const toggleLocalHint = (v: VoiceCfgView): void => {
    const hint = document.getElementById("voice-local-hint");
    if (hint) hint.style.display = (v.tts?.engine === "local" && !v.ttsReady) ? "" : "none";
};

const loadVoice = async (): Promise<void> => {
    const status = document.getElementById("voice-status")!;
    try {
        const v = await AppService.VoiceConfig() as unknown as VoiceCfgView;
        (voiceInput("voice-enabled")!).checked = !!v.enabled;
        (voiceInput("voice-read")!).checked = !!v.readAloud;
        (voiceInput("voice-level")!).checked = !!(v.level && v.level.enabled);
        const ttsEngine = v.tts?.engine || "system";
        if (voiceSelect("voice-tts-engine")) voiceSelect("voice-tts-engine")!.value = ttsEngine;
        if (voiceSelect("voice-asr-engine")) voiceSelect("voice-asr-engine")!.value = v.asr?.engine || "system";
        renderTTSFields(ttsEngine, v.tts?.voice || "", v.tts?.rate || "+0%");
        (voiceInput("voice-asr-lang")!).value = v.asr?.language || "zh";
        (voiceInput("voice-ptt")!).value = v.pttKey || "Alt";
        (voiceInput("voice-tts-base")!).value = v.tts?.openai?.base || "";
        (voiceInput("voice-tts-model")!).value = v.tts?.openai?.model || "";
        (voiceInput("voice-tts-o-voice")!).value = v.tts?.openai?.voice || "";
        (voiceInput("voice-asr-base")!).value = v.asr?.openai?.base || "";
        (voiceInput("voice-asr-model")!).value = v.asr?.openai?.model || "";
        (voiceInput("voice-tts-key")!).placeholder = v.ttsKeySet ? "已保存，留空不修改" : "未保存 Key";
        (voiceInput("voice-asr-key")!).placeholder = v.asrKeySet ? "已保存，留空不修改" : "未保存 Key";
        status.textContent = statusBits(v);
        toggleLocalHint(v);
        try {
            const cache = await AppService.TTSCacheStats() as unknown as {files?: number; bytes?: number};
            document.getElementById("voice-cache")!.textContent =
                `语音缓存 ${cache.files || 0} 段 · ${fmtBytes(Number(cache.bytes || 0))}`;
        } catch { /* 缓存统计读不到不影响设置 */ }
    } catch (err) {
        status.textContent = String(err);
    }
};

export const bindVoice = (): void => {
    voiceSelect("voice-tts-engine")?.addEventListener("change", () => {
        const engine = voiceSelect("voice-tts-engine")!.value;
        let voice = voiceInput("voice-tts-voice")?.value || "";
        let rate = voiceInput("voice-tts-rate")?.value || "+0%";
        if (engine === "edge") {
            if (!voice.startsWith("zh-CN-")) voice = "";
            if (!/^[+-]?\d+%$/.test(rate)) rate = "+0%";
        }
        renderTTSFields(engine, voice, rate);
    });
    document.getElementById("voice-save")!.addEventListener("click", async () => {
        const value = (id: string) => (voiceInput(id)?.value || "").trim();
        const payload = {
            enabled: (voiceInput("voice-enabled")!).checked,
            readAloud: (voiceInput("voice-read")!).checked,
            pttKey: value("voice-ptt") || "Alt",
            level: {enabled: (voiceInput("voice-level")!).checked},
            tts: {
                engine: voiceSelect("voice-tts-engine")?.value || "system",
                voice: value("voice-tts-voice"),
                rate: value("voice-tts-rate") || "+0%",
                openai: {
                    base: value("voice-tts-base"),
                    key: value("voice-tts-key"),
                    model: value("voice-tts-model"),
                    voice: value("voice-tts-o-voice"),
                },
            },
            asr: {
                enabled: true,
                engine: voiceSelect("voice-asr-engine")?.value || "system",
                language: value("voice-asr-lang") || "zh",
                openai: {
                    base: value("voice-asr-base"),
                    key: value("voice-asr-key"),
                    model: value("voice-asr-model"),
                },
            },
        };
        try {
            const v = await AppService.SaveVoiceConfig(payload) as unknown as VoiceCfgView;
            (voiceInput("voice-tts-key")!).value = "";
            (voiceInput("voice-asr-key")!).value = "";
            document.getElementById("voice-status")!.textContent = `已保存 · ${statusBits(v)}`;
            toggleLocalHint(v);
            toast("语音设置已保存");
        } catch (err) {
            toast(String(err));
        }
    });
    bindPttCapture();
    bindVoiceTest();
    bindVoicePack(loadVoice);
    void loadVoice();
};

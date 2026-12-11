import {AppService} from "../../bindings/betteraibridge";
import {EMOTION_LABELS, errText, esc, toast} from "./core";
import {avatarMarkup} from "./chrome";
import {keyCombo} from "./keys";
import {playVoiceBase64} from "./voice";
import type {PanelCtx} from "./shell";
import type {AgentView, CustomStyleProfile, LLMConfig, PackRow} from "./types";

// 设置页：资料/模型/记忆/情绪/语音，加上「详细设置」弹窗与情绪曲线。
export const renderSettingsPage = (ctx: PanelCtx): void => {
    const {body, pageActions, runtime, name, slug} = ctx;
    let agent = ctx.agent;
        type PermFn = { id: string; displayName?: string; capabilities?: string[]; defaultIntent?: string; memory?: string };
        type PermMod = { moduleId: string; projectId: string; displayName?: string; functions?: PermFn[] };
        type PermCat = { builtin?: PermFn[]; modules?: PermMod[]; issues?: { module?: string; field?: string; message?: string }[]; note?: string };
        type VoiceCfgView = {
            enabled: boolean; readAloud: boolean; pttKey?: string;
            tts: {engine: string; voice?: string; rate?: string; openai?: {base?: string; model?: string; voice?: string}};
            asr: {enabled: boolean; engine: string; language?: string; openai?: {base?: string; model?: string}};
            level: {enabled: boolean};
            ttsReady: boolean; ttsNote?: string; asrReady: boolean; asrNote?: string;
            ttsKeySet?: boolean; asrKeySet?: boolean; agentVoice?: string; note?: string;
        };
        type MemoryStatsView = {
            started: boolean;
            stats: { files: number; bytes: number; lines: number; oldestDay: string; newestDay: string };
            digest: string;
            layers?: {
                windowLines: number; windowChars: number; dailyFiles: number; mineEntries: number;
                flushes: number; mineFolds: number; failures: number;
                recallAttempts?: number; recallHits?: number; recallRule?: number; recallModel?: number; recallClarify?: number;
                lastRotation?: string; lastAt?: string; enabled?: boolean; useModel?: boolean;
            };
        };
        pageActions.innerHTML = `
            <button class="btn ghost" id="downloads-open">下载</button>
            <button class="btn" id="settings-detail">查看详情</button>
        `;
        document.getElementById("downloads-open")!.addEventListener("click", async () => {
            try {
                await AppService.OpenDownloadsWindow();
            } catch (err) {
                toast(errText(err));
            }
        });
        void (async () => {
            // 有下载在跑时给按钮加一个点，省得用户不知道下载器里还有事。
            try {
                const rows = await AppService.Packs() as unknown as PackRow[];
                if (rows.some((p) => p.status === "downloading")) {
                    const btn = document.getElementById("downloads-open");
                    if (btn) btn.textContent = "下载 ●";
                }
            } catch {
                // 读不到就保持普通按钮。
            }
        })();
        document.getElementById("settings-detail")!.addEventListener("click", () => void showSettingsDetail(ctx));
        body.innerHTML = `
            <div class="card">
                <h2 class="card-title">头像</h2>
                <div class="settings-avatar-row">
                    ${avatarMarkup(agent || {name}, "settings-avatar")}
                    <label class="btn ghost avatar-pick">更换头像
                        <input id="settings-avatar-file" type="file" accept="image/*" hidden/>
                    </label>
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">资料</h2>
                <p class="muted">人格与身份在创建时固定下来，之后不能再改；不满意只能删掉重新创建。</p>
                <dl class="profile-facts">
                    <div><dt>名字</dt><dd>${esc(agent?.name || name)}</dd></div>
                    <div><dt>种族</dt><dd>${esc(agent?.race || "—")}</dd></div>
                    <div><dt>身份</dt><dd>${esc(agent?.identity || "—")}</dd></div>
                    <div><dt>性格</dt><dd>${esc(agent?.personality || "—")}</dd></div>
                    <div><dt>关系</dt><dd>${esc(agent?.relation || "—")}</dd></div>
                    <div><dt>年龄</dt><dd>${esc(agent?.age || "—")}</dd></div>
                    <div><dt>身高</dt><dd>${esc(agent?.height || "—")}</dd></div>
                    <div><dt>体重</dt><dd>${esc(agent?.weight || "—")}</dd></div>
                </dl>
                <div class="form-actions">
                    <button class="btn ghost" id="open-data-dir">打开数据目录</button>
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">模型</h2>
                <div class="form-grid">
                    <label>Base URL<input id="llm-base" placeholder="https://api.openai.com/v1"/></label>
                    <label>模型<input id="llm-model" placeholder="gpt-4o-mini"/></label>
                    <label>API Key<input id="llm-key" type="password" placeholder="留空则不修改"/></label>
                </div>
                <div class="form-actions">
                    <button class="btn" id="llm-save">保存模型设置</button>
                    <button class="btn ghost" id="llm-reload">重载配置</button>
                    <span class="muted" id="llm-status">读取中…</span>
                </div>
            </div>
            <div class="card" id="style-profile-card" style="display:none">
                <h2 class="card-title">情绪底色</h2>
                <div id="style-profile-body"><p class="muted">读取中…</p></div>
            </div>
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
            </div>
            <div class="card">
                <h2 class="card-title">记忆与归档</h2>
                <div class="mem-stats" id="mem-stats">
                    <div><span>天数</span><b>—</b></div>
                </div>
                <pre class="digest-preview" id="mem-digest">还没有摘要。</pre>
                <div class="form-actions">
                    <button class="btn" id="mem-digest-now">立即整理一次</button>
                    <button class="btn ghost" id="mem-export">导出我的记忆</button>
                    <button class="btn ghost" id="mem-open">打开记忆目录</button>
                    <button class="btn ghost" id="mem-refresh">刷新</button>
                    <span class="muted" id="mem-status"></span>
                </div>
            </div>
            <div class="card">
                <h2 class="card-title">桥权限（只读）</h2>
                <div id="bridge-perm"><p class="muted">读取中…</p></div>
            </div>
            <div class="card">
                <h2 class="card-title">运行时</h2>
                <div class="kv-grid">
                    <div><span>PID</span><b>${runtime ? runtime.pid : "读不到"}</b></div>
                    <div><span>数据根</span><b class="path-cell">${esc(runtime?.dataRoot || agent?.dataRoot || "")}</b></div>
                    <div><span>智能体目录</span><b class="path-cell">${esc(runtime?.agentRoot || "")}</b></div>
                    <div><span>模式</span><b>${runtime ? esc(runtime.mode) : "agent"}</b></div>
                </div>
            </div>
        `;
        document.getElementById("open-data-dir")!.addEventListener("click", async () => {
            try {
                await AppService.OpenDataDir(slug);
            } catch (err) {
                toast(String(err));
            }
        });
        const avatarFile = document.getElementById("settings-avatar-file") as HTMLInputElement;
        avatarFile.addEventListener("change", () => {
            const file = avatarFile.files?.[0];
            if (!file) return;
            if (file.size > 3 * 1024 * 1024) {
                toast("头像不能超过 3 MB");
                avatarFile.value = "";
                return;
            }
            const reader = new FileReader();
            reader.onload = async () => {
                try {
                    const updated = await AppService.SetAvatar(slug, String(reader.result || "")) as unknown as AgentView;
                    agent = updated;
        ctx.agent = updated;
                    const oldAvatar = document.querySelector(".panel-avatar");
                    if (oldAvatar) oldAvatar.outerHTML = avatarMarkup(updated, "panel-avatar");
                    renderSettingsPage(ctx);
                    toast("头像已更新");
                } catch (err) {
                    toast(String(err));
                }
            };
            reader.readAsDataURL(file);
        });
        const loadLLM = async () => {
            const base = document.getElementById("llm-base") as HTMLInputElement;
            const model = document.getElementById("llm-model") as HTMLInputElement;
            const status = document.getElementById("llm-status")!;
            try {
                const cfg = await AppService.GetLLMConfig() as unknown as LLMConfig;
                base.value = cfg.baseUrl || "";
                model.value = cfg.model || "";
                const key = document.getElementById("llm-key") as HTMLInputElement;
                key.placeholder = cfg.hasKey ? `已保存 ${cfg.keyHint}，留空不修改` : "未保存 Key";
                status.textContent = cfg.hasKey ? `已配置 · ${cfg.model}` : "未配置 Key，本地回显";
            } catch (err) {
                status.textContent = String(err);
            }
        };
        document.getElementById("llm-save")!.addEventListener("click", async () => {
            const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value.trim();
            try {
                const cfg = await AppService.SaveLLMConfig(value("llm-key"), value("llm-base"), value("llm-model")) as unknown as LLMConfig;
                (document.getElementById("llm-key") as HTMLInputElement).value = "";
                (document.getElementById("llm-key") as HTMLInputElement).placeholder = cfg.hasKey ? `已保存 ${cfg.keyHint}，留空不修改` : "未保存 Key";
                document.getElementById("llm-status")!.textContent = cfg.hasKey ? `已配置 · ${cfg.model}` : "未配置 Key，本地回显";
                toast("模型设置已保存");
            } catch (err) {
                toast(String(err));
            }
        });
        document.getElementById("llm-reload")!.addEventListener("click", async () => {
            const status = document.getElementById("llm-status")!;
            status.textContent = "重载中…";
            try {
                const cfg = await AppService.ReloadKernel() as unknown as LLMConfig;
                (document.getElementById("llm-base") as HTMLInputElement).value = cfg.baseUrl || "";
                (document.getElementById("llm-model") as HTMLInputElement).value = cfg.model || "";
                status.textContent = cfg.hasKey ? `已重载 · ${cfg.model}` : "已重载 · 未配置 Key";
                toast("配置已重载");
            } catch (err) {
                status.textContent = String(err);
                toast(String(err));
            }
        });
        const voiceInput = (id: string) => document.getElementById(id) as HTMLInputElement | null;
        const voiceSelect = (id: string) => document.getElementById(id) as HTMLSelectElement | null;
        // edge 的音色与语速用下拉；其余引擎仍是自由输入（SAPI/OpenAI 的音色名不固定）。
        const EDGE_VOICES: [string, string][] = [
            ["", "默认（晓晓）"],
            ["zh-CN-XiaoxiaoNeural", "晓晓 · 女 · 温和"],
            ["zh-CN-XiaoyiNeural", "晓伊 · 女 · 活泼"],
            ["zh-CN-YunxiNeural", "云希 · 男 · 少年"],
            ["zh-CN-YunjianNeural", "云健 · 男 · 沉稳"],
            ["zh-CN-XiaobeiNeural", "晓北 · 女 · 东北"],
            ["zh-CN-YunyangNeural", "云扬 · 男 · 播音"],
        ];
        const EDGE_RATES = ["-20%", "-10%", "+0%", "+10%", "+20%"];
        const renderTTSFields = (engine: string, voice: string, rate: string) => {
            const vWrap = document.getElementById("voice-tts-voice-wrap");
            const rWrap = document.getElementById("voice-tts-rate-wrap");
            if (!vWrap || !rWrap) return;
            if (engine === "edge") {
                const voices = [...EDGE_VOICES];
                if (voice && !voices.some(([v]) => v === voice)) voices.push([voice, voice]);
                const rates = [...EDGE_RATES];
                if (rate && !rates.includes(rate)) rates.push(rate);
                vWrap.innerHTML = `<label>音色<select id="voice-tts-voice" class="field-input">${voices.map(([v, label]) => `<option value="${v}" ${v === voice ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></label>`;
                rWrap.innerHTML = `<label>语速<select id="voice-tts-rate" class="field-input">${rates.map((r) => `<option ${r === rate ? "selected" : ""}>${r}</option>`).join("")}</select></label>`;
            } else {
                vWrap.innerHTML = `<label>音色<input id="voice-tts-voice" class="field-input" value="${esc(voice)}" placeholder="留空 = 智能体默认 / alloy"/></label>`;
                rWrap.innerHTML = `<label>语速<input id="voice-tts-rate" class="field-input" value="${esc(rate)}" placeholder="+0%"/></label>`;
            }
        };
        const loadVoice = async () => {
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
                const bits = [v.ttsReady ? "朗读就绪" : `朗读：${v.ttsNote || "未就绪"}`,
                              v.asrReady ? "识别就绪" : `识别：${v.asrNote || "未就绪"}`];
                status.textContent = bits.join(" · ");
                const hint = document.getElementById("voice-local-hint");
                if (hint) hint.style.display = (v.tts?.engine === "local" && !v.ttsReady) ? "" : "none";
                try {
                    const cache = await AppService.TTSCacheStats() as unknown as {files?: number; bytes?: number};
                    document.getElementById("voice-cache")!.textContent =
                        `语音缓存 ${cache.files || 0} 段 · ${fmtBytes(Number(cache.bytes || 0))}`;
                } catch { /* 缓存统计读不到不影响设置 */ }
            } catch (err) {
                status.textContent = String(err);
            }
        };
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
                const bits = [v.ttsReady ? "朗读就绪" : `朗读：${v.ttsNote || "未就绪"}`,
                              v.asrReady ? "识别就绪" : `识别：${v.asrNote || "未就绪"}`];
                document.getElementById("voice-status")!.textContent = `已保存 · ${bits.join(" · ")}`;
                const hint = document.getElementById("voice-local-hint");
                if (hint) hint.style.display = (v.tts?.engine === "local" && !v.ttsReady) ? "" : "none";
                toast("语音设置已保存");
            } catch (err) {
                toast(String(err));
            }
        });
        // 按住说话的键：点一下输入框，再按一次组合键就记下。
        const pttInput = voiceInput("voice-ptt");
        if (pttInput) {
            pttInput.addEventListener("focus", () => {
                pttInput.value = "";
                pttInput.placeholder = "请按组合键…";
                pttInput.classList.add("capturing");
            });
            pttInput.addEventListener("blur", () => {
                pttInput.classList.remove("capturing");
                if (!pttInput.value) pttInput.value = "Alt";
            });
            pttInput.addEventListener("keydown", (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                if (ev.key === "Escape") { pttInput.value = "Alt"; pttInput.blur(); return; }
                const combo = keyCombo(ev);
                if (combo) {
                    pttInput.value = combo;
                    pttInput.blur();
                }
            });
        }
        document.getElementById("voice-test")!.addEventListener("click", async () => {
            const btn = document.getElementById("voice-test") as HTMLButtonElement;
            btn.disabled = true;
            const old = btn.textContent;
            btn.textContent = "合成中…";
            try {
                const r = await AppService.Speak("你好，我是这儿的智能体。语音已经接上了。", (voiceInput("voice-tts-voice")?.value || "")) as {audio?: string; mime?: string; engine?: string};
                if (!r?.audio) throw new Error("没有拿到音频");
                await playVoiceBase64(r.audio, r.mime || "audio/mpeg");
            } catch (err) {
                toast(String(err));
            } finally {
                btn.disabled = false;
                btn.textContent = old;
            }
        });
        // 离线语音：点一下就开始下载，剩下的交给下载器窗口。
        document.getElementById("voice-go-pack")?.addEventListener("click", async () => {
            const btn = document.getElementById("voice-go-pack") as HTMLButtonElement;
            btn.disabled = true;
            try {
                const state = await AppService.EnsurePack("piper-zh");
                toast(state === "installed" ? "离线语音已经装好了"
                    : state === "busy" ? "正在下载别的包，等它完成"
                        : "下载已开始");
                if (state !== "installed") {
                    try { await AppService.OpenDownloadsWindow(); } catch { /* 窗口打不开就算了，任务已经在跑 */ }
                }
            } catch (err) {
                toast(errText(err));
            } finally {
                btn.disabled = false;
            }
        });
        // 已有解压好的离线包？不用重新下，直接认。
        document.getElementById("voice-import-pack")?.addEventListener("click", async () => {
            const btn = document.getElementById("voice-import-pack") as HTMLButtonElement;
            btn.disabled = true;
            try {
                const r = await AppService.ImportPackDialog("piper-zh");
                toast(r && (r as any).files ? "离线语音已装好" : "导入完成");
                await loadVoice();
            } catch (err) {
                const msg = errText(err);
                if (!/没有选择文件夹/.test(msg)) toast(msg);
            } finally {
                btn.disabled = false;
            }
        });
        const loadMemory = async () => {
            const stats = document.getElementById("mem-stats")!;
            const digest = document.getElementById("mem-digest")!;
            const status = document.getElementById("mem-status")!;
            try {
                const info = await AppService.MemoryStats() as unknown as MemoryStatsView;
                if (!info.started) {
                    stats.innerHTML = `<div><span>状态</span><b>内核还没启动</b></div>`;
                    digest.textContent = "还没有摘要。";
                    return;
                }
                const s = info.stats || ({} as MemoryStatsView["stats"]);
                const l = info.layers || ({} as NonNullable<MemoryStatsView["layers"]>);
                const rows: [string, string][] = [
                    ["天数", `${s.files ?? 0} 天`],
                    ["行数", `${s.lines ?? 0} 行`],
                    ["大小", fmtBytes(Number(s.bytes || 0))],
                    ["范围", s.oldestDay ? `${s.oldestDay} → ${s.newestDay}` : "还没有记忆"],
                ];
                const layerCards: [string, string, string][] = [
                    ["在读日志", `${l.windowLines ?? 0} 条`, `${l.windowChars ?? 0} 字`],
                    ["日志摘要", `${l.dailyFiles ?? 0} 天`, "前天 · 昨天 · 今天"],
                    ["我的记忆", `${l.mineEntries ?? 0} 条`, "只增不删"],
                    ["上次整理", l.lastRotation || "还没滚动过", l.enabled === false ? "压缩已关" : "每天 00:00"],
                ];
                stats.innerHTML =
                    `<div class="kv-grid">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>` +
                    `<div class="mem-cards">${layerCards.map(([k, v, sub]) => `<div class="mem-card"><span>${esc(k)}</span><b>${esc(v)}</b><i>${esc(sub)}</i></div>`).join("")}</div>` +
                    `<p class="mem-recall">回忆命中 ${esc(`${l.recallHits ?? 0}/${l.recallAttempts ?? 0}（规则 ${l.recallRule ?? 0} · 模型 ${l.recallModel ?? 0} · 澄清 ${l.recallClarify ?? 0}）`)}</p>`;
                digest.textContent = (info.digest || "").trim() || "还没有摘要。";
                status.textContent = "";
            } catch (err) {
                status.textContent = String(err);
            }
        };
        document.getElementById("mem-digest-now")!.addEventListener("click", async () => {
            const btn = document.getElementById("mem-digest-now") as HTMLButtonElement;
            const status = document.getElementById("mem-status")!;
            btn.disabled = true;
            status.textContent = "整理中…（要调用模型，可能要几十秒）";
            try {
                const r = await AppService.DigestMemoryNow() as unknown as { skipped: boolean; reason?: string; digest?: string };
                const msg = r.skipped ? `这次没整理：${r.reason || "还没有新的流水"}` : (r.digest || "已整理");
                await loadMemory();
                document.getElementById("mem-status")!.textContent = msg;
            } catch (err) {
                status.textContent = String(err);
            } finally {
                btn.disabled = false;
            }
        });
        document.getElementById("mem-export")!.addEventListener("click", async () => {
            const status = document.getElementById("mem-status")!;
            try {
                const path = await AppService.ExportMineMarkdown() as unknown as string;
                status.textContent = `已导出：${path}`;
                toast(`已导出到 ${path}`);
            } catch (err) {
                status.textContent = String(err);
            }
        });
        document.getElementById("mem-open")!.addEventListener("click", async () => {
            try { await AppService.OpenMemoryDir(); } catch (err) { toast(String(err)); }
        });
        document.getElementById("mem-refresh")!.addEventListener("click", () => void loadMemory());
        const loadBridgePerm = async () => {
            const box = document.getElementById("bridge-perm")!;
            try {
                const cat = await AppService.BridgeCatalog() as unknown as PermCat;
                const builtin = (cat.builtin || []).map((f) => `
                    <div class="perm-row">
                        <b>${esc(f.displayName || f.id)}</b>
                        <span class="perm-meta">${esc((f.capabilities || []).join(" / "))} · ${esc(f.defaultIntent || "")} · ${esc(f.memory || "")}</span>
                    </div>`).join("");
                const mods = (cat.modules || []).map((m) => `
                    <div class="perm-row">
                        <b>${esc(m.displayName || m.projectId)}</b>
                        <span class="perm-meta">${esc(m.moduleId)} · ${(m.functions || []).length} 个功能</span>
                    </div>`).join("");
                const issues = (cat.issues || []).map((i) => `<div class="perm-issue">${esc(i.module || "")} ${esc(i.field || "")}：${esc(i.message || "")}</div>`).join("");
                box.innerHTML = `
                    <h3 class="perm-sub">内置功能</h3>${builtin || '<p class="muted">没有</p>'}
                    <h3 class="perm-sub">已登记模组</h3>${mods || '<p class="muted">还没有模组声明 bridge 块</p>'}
                    ${issues ? `<h3 class="perm-sub">问题</h3>${issues}` : ""}
                    <p class="muted">${esc(cat.note || "")}</p>`;
            } catch (err) {
                box.innerHTML = `<p class="muted">${esc(String(err))}</p>`;
            }
        };
        const loadStyleProfile = async () => {
            const card = document.getElementById("style-profile-card");
            const box = document.getElementById("style-profile-body");
            if (!card || !box) return;
            const style = String((agent as unknown as {style?: string})?.style || "");
            if (style !== "自定义") { card.style.display = "none"; return; }
            card.style.display = "";
            const paintProfile = (p: CustomStyleProfile | null) => {
                if (!p) {
                    box.innerHTML = `<p class="muted">还没有情绪底色：让保姆生成一次（需要模型）。</p>
                        <div class="form-actions"><button class="btn" id="sp-gen">生成</button></div>`;
                } else {
                    box.innerHTML = `
                        <p class="sp-summary">${esc(p.summary || "")}</p>
                        ${p.logic ? `<p class="sp-line">${esc(p.logic)}</p>` : ""}
                        <div class="sp-grid">${Object.keys(EMOTION_LABELS).map((key) => {
                            const v = Number(p.seeds?.[key] ?? 0);
                            return `<div class="sp-cell"><span>${EMOTION_LABELS[key]}</span><b>${v > 0 ? "+" + v : v}</b></div>`;
                        }).join("")}</div>
                        <p class="sp-line">理智基线 <b>${p.reasonHome > 0 ? "+" + p.reasonHome : p.reasonHome}</b>
                            ${p.rationale ? `　${esc(p.rationale)}` : ""}</p>
                        <div class="form-actions"><button class="btn ghost" id="sp-gen">重新生成</button>
                            <span class="muted">生成的数值不能在界面里改；要改就自己开存档文件。</span></div>`;
                }
                document.getElementById("sp-gen")!.addEventListener("click", async () => {
                    const btn = document.getElementById("sp-gen") as HTMLButtonElement;
                    btn.disabled = true;
                    btn.textContent = "保姆在想…";
                    try {
                        const p2 = await AppService.RegenerateCustomStyle(agent!.slug) as unknown as CustomStyleProfile;
                        paintProfile(p2);
                        toast("情绪底色已重新生成");
                    } catch (err) {
                        btn.disabled = false;
                        btn.textContent = "重新生成";
                        toast(String(err));
                    }
                });
            };
            try {
                const p = await AppService.GetCustomStyle(agent!.slug) as unknown as CustomStyleProfile | null;
                paintProfile(p);
            } catch (err) {
                box.innerHTML = `<p class="muted">${esc(String(err))}</p>`;
            }
        };
        void loadLLM();
        void loadVoice();
        void loadMemory();
        void loadBridgePerm();
        void loadStyleProfile();
};

    const fmtBytes = (n: number) => {
        if (!n) return "0 B";
        if (n < 1024) return `${n} B`;
        if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
        return `${(n / 1024 / 1024).toFixed(1)} MB`;
    };
    const settle = async (p: Promise<unknown>): Promise<any> => {
        try {
            return await p;
        } catch {
            return null;
        }
    };

    // The details sheet is the "看现在" surface: it reads state and never
    // writes it. Nothing shown here is ever fed back into a prompt.
    type EmotionDebugView = {
        style?: string;
        updatedAt?: string;
        samples?: Array<{ at: number; values: Record<string, number>; reason: number }>;
        params?: {
            halfLife?: Record<string, number>;
            bands?: number[];
            promptEnter?: number;
            promptExit?: number;
            promptHold?: number;
            promptEveryMinutes?: number;
            reasonHigh?: number;
            reasonLow?: number;
            ruleCount?: number;
            stimuliCount?: number;
        };
    };

    const drawEmotionChart = (cv: HTMLCanvasElement, samples: Array<{ values: Record<string, number> }>): void => {
        const ctx = cv.getContext("2d");
        if (!ctx) return;
        const W = cv.width;
        const H = cv.height;
        const pad = 8;
        ctx.clearRect(0, 0, W, H);
        const lo = 4000;
        const hi = 10000;
        const y = (v: number): number => H - pad - ((v - lo) / (hi - lo)) * (H - pad * 2);
        ctx.font = "10px sans-serif";
        ctx.strokeStyle = "rgba(120,140,170,.45)";
        ctx.fillStyle = "rgba(90,110,140,.85)";
        ctx.setLineDash([3, 3]);
        ([
            [7000, "7000 我有点"],
            [7500, "7500 我非常"],
            [8500, "8500 我极度"],
        ] as Array<[number, string]>).forEach(([v, label]) => {
            const yy = y(v);
            ctx.beginPath();
            ctx.moveTo(0, yy);
            ctx.lineTo(W, yy);
            ctx.stroke();
            ctx.fillText(label, 4, yy - 2);
        });
        ctx.setLineDash([]);
        if (samples.length < 2) {
            ctx.fillStyle = "rgba(90,110,140,.9)";
            ctx.fillText("历史还不够（每 60 秒一个点）", 8, H / 2);
            return;
        }
        const colors: Record<string, string> = { anger: "#d9534f", joy: "#2e9e5b", sadness: "#4a7bd0", love: "#b0559e" };
        const x = (i: number): number => (i / (samples.length - 1)) * W;
        Object.entries(colors).forEach(([key, color]) => {
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            samples.forEach((s, i) => {
                const v = Number(s.values?.[key] ?? 5000);
                const px = x(i);
                const py = y(v);
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            });
            ctx.stroke();
        });
    };

    const loadEmotionDebug = async (): Promise<void> => {
        const host = document.getElementById("debug-body");
        if (!host) return;
        let d: EmotionDebugView | null = null;
        try {
            d = (await settle(AppService.EmotionDebug())) as unknown as EmotionDebugView | null;
        } catch {
            d = null;
        }
        if (!host.isConnected) return;
        if (!d || !d.params) {
            host.innerHTML = `<p class="detail-sub">读不到调试数据（内核可能没起）。</p>`;
            return;
        }
        const p = d.params;
        const samples = d.samples || [];
        const halfText = Object.entries(p.halfLife || {})
            .map(([k, v]) => `${EMOTION_LABELS[k] || k} ${v}m`)
            .join(" · ");
        host.innerHTML = `
            <p class="mem-line">
                <span>分段 7000 我有点 / 7500 我非常 / 8500 我极度</span>
                <span>理智 ${p.reasonHigh ?? "—"} / ${p.reasonLow ?? "—"}</span>
                <span>规则 ${p.ruleCount ?? 0} 条 · 刺激 ${p.stimuliCount ?? 0} 种</span>
                <span>${samples.length} 个点</span>
            </p>
            <p class="detail-sub">半衰期：${esc(halfText || "—")}</p>
            <canvas id="emo-chart" class="emo-chart" width="900" height="170"></canvas>
            <p class="detail-sub">红=愤怒 · 绿=开心 · 蓝=难过 · 紫=爱意；虚线是 7000 / 7500 / 8500，横轴每个点一分钟。</p>
        `;
        const cv = document.getElementById("emo-chart") as HTMLCanvasElement | null;
        if (cv) drawEmotionChart(cv, samples);
    };

    const showSettingsDetail = async (ctx: PanelCtx): Promise<void> => {
    const {body, pageActions, runtime, name} = ctx;
        // 旧版的做法：详情就在设置页原位展开，不再开第二个窗口或遮罩。
        pageActions.innerHTML = `<button class="btn ghost" id="detail-back">返回设置</button>`;
        document.getElementById("detail-back")!.addEventListener("click", () => {
            renderSettingsPage(ctx);
        });
        body.innerHTML = `<div class="detail-inline"><p class="detail-sub">读取中…</p></div>`;

        const [emo, mem, cfg, dr] = await Promise.all([
            settle(AppService.EmotionState()),
            settle(AppService.MemoryStats()),
            settle(AppService.GetLLMConfig()),
            settle(AppService.DrivesState()),
        ]);
        const driveValues = (dr?.values as Array<Record<string, any>>) || [];
        const currentID = String(dr?.currentId || "");
        const currentText = String(dr?.currentText || "").trim();
        const driveRows = driveValues
            .map((item) => {
                const value = Math.round(Math.max(0, Math.min(100, Number(item.value ?? 0))));
                const urgency = Number(item.urgency ?? 0);
                const cooled = Boolean(item.cooled);
                const hot = String(item.id) === currentID && urgency > 0 ? " hot" : cooled ? " cooled" : "";
                return `<div class="drive-row${hot}"><span class="drive-name">${esc(String(item.name || item.id))}</span><span class="drive-bar"><i style="width:${value}%"></i></span><b class="drive-val">${value}</b></div>`;
            })
            .join("");
        const names = (emo?.names as Record<string, string>) || {};
        const values = (emo?.values as Record<string, number>) || {};
        const levels = (emo?.levels as Record<string, number>) || {};
        // 对外只给旧版的刻度：5000 以下映射到 -10…0，以上映射到 0…100，取整。
        const showEmotion = (raw: number): number => {
            const out = raw >= 5000 ? (raw - 5000) / 50 : (raw - 5000) / 500;
            return Math.round(out);
        };
        const fmtVal = (v: number): string => String(Math.round(v));
        const pct = (v: number, min: number, max: number): number =>
            Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100));
        const basicKeys = ["joy", "sadness", "anger", "fear", "disgust", "surprise"];
        const compoundKeys = ["love", "pride", "anxiety", "shame", "envy", "confusion"];
        const meter = (key: string, label: string): string => {
            const v = showEmotion(Number(values[key] ?? 0));
            const band = Math.max(0, Math.min(4, Number(levels[key] ?? 0)));
            const dim = v < 0 ? " dim" : "";
            return `<div class="meter-row"><span class="meter-name">${esc(label)}</span><span class="meter b${band}${dim}"><i style="width:${pct(v, -10, 100).toFixed(1)}%"></i></span><b class="meter-val">${fmtVal(v)}</b></div>`;
        };

        const stats = (mem?.stats as Record<string, any>) || {};
        const digest = typeof mem?.digest === "string" ? (mem.digest as string).trim() : "";
        const reason = Math.round(Number(emo?.reason ?? 0));
        const style = String(emo?.style || "");
        const started = Boolean(emo?.started);
        const keyState = cfg?.hasKey ? (cfg?.keyHint ? `已保存（${esc(String(cfg.keyHint))}）` : "已保存") : "未填写";
        const kernelPort = runtime?.kernelPort ? Number(runtime.kernelPort) : 0;
        const online = Boolean(kernelPort) && String(runtime?.kernelState || "") !== "离线";
        const model = String(cfg?.model || runtime?.kernelModel || "未设置");

        const top = [...basicKeys, ...compoundKeys]
            .map((key) => ({ key, v: showEmotion(Number(values[key] ?? 0)) }))
            .filter((item) => item.v >= 20)
            .sort((a, b) => b.v - a.v);
        const head = style ? `性格「${esc(style)}」` : "";
        let emoNow = "";
        if (!started) {
            emoNow = "还没开始——人格配好、说第一句话之后，这几栏才开始动。";
        } else if (top.length) {
            const list = top.slice(0, 3).map((item) => `${esc(names[item.key] || item.key)}（${fmtVal(item.v)}）`).join("、");
            emoNow = (head ? head + "　·　" : "") + "现在最明显：" + list;
        } else {
            emoNow = (head ? head + "　·　" : "") + "现在没什么特别强的情绪。";
        }

        const gateClass = online ? "on" : "off";
        const reasonWidth = pct(reason, -100, 100).toFixed(1);

        const sheet = body.querySelector(".detail-inline") as HTMLElement;
        sheet.innerHTML = `
            <div class="detail-sheet-head">
                <div>
                    <h2>${esc(name)} · 现在</h2>
                </div>
            </div>
            <div class="detail-stack">
                <section class="detail-band kernel-band">
                    <span class="band-label">内核</span>
                    <b class="band-strong">${kernelPort ? `端口 ${kernelPort}` : "未启动"}</b>
                    <span class="band-dot ${gateClass}"></span>
                    <span class="band-value">${esc(String(runtime?.kernelState || "—"))}</span>
                    <span class="band-sep"></span>
                    <span class="band-value">${esc(model)}</span>
                    <span class="band-sep"></span>
                    <span class="band-value">Key ${keyState}</span>
                </section>

                <div class="detail-pair">
                    <section class="detail-band emo-band">
                        <div class="band-head">
                            <h3>情绪</h3>
                            <span class="band-note">${emoNow}</span>
                        </div>
                        <div class="emo-cols">
                            <div class="emo-col">
                                <h4>基础</h4>
                                ${basicKeys.map((key) => meter(key, names[key] || key)).join("")}
                            </div>
                            <div class="emo-col">
                                <h4>复合</h4>
                                ${compoundKeys.map((key) => meter(key, names[key] || key)).join("")}
                            </div>
                        </div>
                        <div class="meter-row calm">
                            <span class="meter-name">理智</span>
                            <span class="meter reason"><i style="width:${reasonWidth}%"></i></span>
                            <b class="meter-val">${reason}</b>
                        </div>
                    </section>

                    <section class="detail-band thought-band">
                        <div class="band-head"><h3>念头</h3></div>
                        ${driveRows || `<p class="detail-sub">还没开始——说第一句话之后，这几栏才开始动。</p>`}
                        <p class="detail-sub drive-thought">${currentText ? esc(currentText) : "现在没什么特别想干的。"}</p>
                    </section>
                </div>

                <section class="detail-band self-band">
                    <div class="band-head"><h3>自我档案</h3></div>
                    <p class="self-text">${digest ? esc(digest.slice(0, 600)) : "还没有摘要。"}</p>
                </section>

                <section class="detail-band mem-band">
                    <div class="band-head"><h3>记忆</h3></div>
                    <p class="mem-line">
                        <b>${Number(stats.files || 0)} 天</b>
                        <span>${Number(stats.lines || 0)} 行</span>
                        <span>${fmtBytes(Number(stats.bytes || 0))}</span>
                        <span>${esc(String(stats.oldestDay || "—"))} → ${esc(String(stats.newestDay || "—"))}</span>
                    </p>
                    <p class="detail-sub">${digest ? "摘要由小脑整理，原文只追加、不覆盖。" : "记忆满 450 KB 后小脑会整理一次。"}</p>
                </section>

                <section class="detail-band debug-band">
                    <div class="band-head">
                        <h3>情绪调试（开发）</h3>
                        <button class="mini-btn" id="debug-refresh">刷新</button>
                    </div>
                    <div id="debug-body"><p class="detail-sub">读取中…</p></div>
                </section>
            </div>
        `;
        document.getElementById("debug-refresh")?.addEventListener("click", () => {
            void loadEmotionDebug();
        });
        void loadEmotionDebug();
    };

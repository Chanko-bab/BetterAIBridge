// #控制面板 · #设置
// 设置 · 语音的「周边动作」：按住说话键的捕获、试听、离线语音包的下载与导入。
// 这些都不参与保存载荷，只是围绕语音设置的三个动作，拆出来让 voice.ts 只留字段与读写。
import {AppService} from "../../../bindings/betteraibridge";
import {errText, toast} from "../shell/core";
import {keyCombo} from "../shell/keys";
import {playVoiceBase64} from "../shared/voice";

const input = (id: string) => document.getElementById(id) as HTMLInputElement | null;

export const bindPttCapture = (): void => {
    // 按住说话的键：点一下输入框，再按一次组合键就记下。
    const pttInput = input("voice-ptt");
    if (!pttInput) return;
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
};

export const bindVoiceTest = (): void => {
    document.getElementById("voice-test")!.addEventListener("click", async () => {
        const btn = document.getElementById("voice-test") as HTMLButtonElement;
        btn.disabled = true;
        const old = btn.textContent;
        btn.textContent = "合成中…";
        try {
            const r = await AppService.Speak("你好，我是这儿的智能体。语音已经接上了。", (input("voice-tts-voice")?.value || "")) as {audio?: string; mime?: string; engine?: string};
            if (!r?.audio) throw new Error("没有拿到音频");
            await playVoiceBase64(r.audio, r.mime || "audio/mpeg");
        } catch (err) {
            toast(String(err));
        } finally {
            btn.disabled = false;
            btn.textContent = old;
        }
    });
};

export const bindVoicePack = (onImported: () => Promise<void> | void): void => {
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
            await onImported();
        } catch (err) {
            const msg = errText(err);
            if (!/没有选择文件夹/.test(msg)) toast(msg);
        } finally {
            btn.disabled = false;
        }
    });
};

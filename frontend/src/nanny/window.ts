/**
 * 职责：独立保姆窗（mode=nanny）的可互动模式——气泡对话、输入与忙碌态。
 * 边界：只调 AppService.NannyChatOpen / NannyChatSend；不碰智能体聊天、记忆与设置。
 */
import {AppService} from "../../bindings/betteraibridge";
import {bindWindowButtons, titlebarMarkup} from "../panel/shell/chrome";
import {errText} from "../panel/shell/core";
import {
    nannyErrorEntry,
    nannyInitialEntries,
    nannyReplyEntry,
    nannyShouldSubmit,
    nannyUserEntry,
    type NannyEntry,
    type NannyStateLike,
} from "./chat-state";

interface EntryHandle {
    row: HTMLElement;
    setAt: (at: string) => void;
    remove: () => void;
}

export async function renderNannyWindow(): Promise<void> {
    const app = document.getElementById("app")!;
    app.innerHTML = `
        <div class="dlg-shell nanny-shell nanny-chat-shell">
            ${titlebarMarkup("保姆")}
            <div class="dlg-body nanny-chat-body">
                <div class="nanny-chat-log" id="nanny-chat-log" role="log" aria-live="polite"></div>
                <form class="nanny-chat-composer" id="nanny-chat-form">
                    <textarea id="nanny-chat-input" rows="1" placeholder="问点什么…（Enter 发送，Shift+Enter 换行）"
                        autocomplete="off" spellcheck="false" aria-label="对保姆说的话"></textarea>
                    <button type="submit" class="btn primary nanny-chat-send" id="nanny-chat-send" disabled>发送</button>
                </form>
                <p class="nanny-chat-foot">保姆只读：不改任何东西。对话只留在保姆自己的会话里，不进智能体的记忆。</p>
            </div>
        </div>`;
    bindWindowButtons();

    const root = app.querySelector<HTMLElement>(".nanny-chat-shell")!;
    const log = document.getElementById("nanny-chat-log") as HTMLDivElement;
    const form = document.getElementById("nanny-chat-form") as HTMLFormElement;
    const input = document.getElementById("nanny-chat-input") as HTMLTextAreaElement;
    const sendBtn = document.getElementById("nanny-chat-send") as HTMLButtonElement;
    let busy = false;
    let opened = false;

    const scrollToBottom = () => {
        log.scrollTop = log.scrollHeight;
    };

    const appendEntry = (entry: NannyEntry): EntryHandle => {
        const row = document.createElement("div");
        row.className = `nanny-chat-row ${entry.role}`;
        const col = document.createElement("div");
        col.className = "nanny-chat-col";
        const bubble = document.createElement("div");
        bubble.className = "nanny-chat-bubble";
        bubble.textContent = entry.content;
        col.appendChild(bubble);
        const stamp = document.createElement("span");
        stamp.className = "nanny-chat-time";
        stamp.hidden = !entry.at;
        stamp.textContent = entry.at;
        col.appendChild(stamp);
        row.appendChild(col);
        log.appendChild(row);
        scrollToBottom();
        return {
            row,
            setAt: (at: string) => {
                if (!at) return;
                stamp.textContent = at;
                stamp.hidden = false;
            },
            remove: () => row.remove(),
        };
    };

    const syncBusy = () => {
        root.classList.toggle("is-busy", busy);
        input.disabled = busy || !opened;
        sendBtn.disabled = busy || !opened;
        sendBtn.textContent = busy ? "想着呢…" : "发送";
    };

    try {
        const state = await AppService.NannyChatOpen();
        for (const entry of nannyInitialEntries(state as unknown as NannyStateLike)) {
            appendEntry(entry);
        }
        opened = true;
        syncBusy();
        input.focus();
    } catch (err) {
        appendEntry(nannyErrorEntry("（会话没打开：" + errText(err) + "）"));
        // 打开失败也让用户能再问：发消息时 Go 端会重新读一次会话，不会卡死在禁用态。
        opened = true;
        syncBusy();
        input.focus();
    }

    const submit = async () => {
        if (!nannyShouldSubmit(input.value, busy) || !opened) return;
        const userEntry = nannyUserEntry(input.value);
        if (!userEntry) return;
        busy = true;
        input.value = "";
        const userHandle = appendEntry(userEntry);
        const pending = appendEntry({role: "assistant", content: "正在看资料…", at: ""});
        pending.row.classList.add("pending");
        syncBusy();
        try {
            const reply = await AppService.NannyChatSend(userEntry.content);
            pending.remove();
            userHandle.setAt(String(reply?.at ?? ""));
            appendEntry(nannyReplyEntry(String(reply?.reply ?? ""), String(reply?.at ?? "")));
        } catch (err) {
            pending.remove();
            appendEntry(nannyErrorEntry("（没回上：" + errText(err) + "）"));
        } finally {
            busy = false;
            syncBusy();
            input.focus();
        }
    };

    form.addEventListener("submit", (ev) => {
        ev.preventDefault();
        void submit();
    });
    input.addEventListener("keydown", (ev) => {
        if (ev.key !== "Enter" || ev.shiftKey || ev.isComposing) return;
        ev.preventDefault();
        void submit();
    });
}

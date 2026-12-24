// #控制面板 · #聊天
// 输入区：Enter 发送、打字中状态、窗口失焦。
// 「文件」入口在 page.ts 里由 createChatFiles 单独接线（本机多选 + 托盘）；
// 这里不再用 [data-l4] 的占位 toast。

import {AppService} from "../../../bindings/betteraibridge";

// signal 由页面卸载时 abort：window 级监听不会随 DOM 消失，必须显式解绑。
export const bindComposer = (input: HTMLTextAreaElement, sendBtn: HTMLButtonElement, onSend: () => void, signal?: AbortSignal): void => {
    let typingTimer: number | undefined;
    const markTyping = (on: boolean) => {
        window.clearTimeout(typingTimer);
        void AppService.SetChatActivity("typing", on);
        if (on) typingTimer = window.setTimeout(() => { void AppService.SetChatActivity("typing", false); }, 2000);
    };

    input.addEventListener("input", () => markTyping(true));
    input.addEventListener("blur", () => markTyping(false));
    input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            onSend();
        }
    });
    sendBtn.addEventListener("click", onSend);

    window.addEventListener("blur", () => { void AppService.SetChatActivity("unfocused", true); }, {signal});
    window.addEventListener("focus", () => { void AppService.SetChatActivity("unfocused", false); }, {signal});
};

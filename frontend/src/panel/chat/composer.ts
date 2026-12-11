// 输入区：工具键、Enter 发送、打字中状态、窗口失焦。

import {AppService} from "../../../bindings/betteraibridge";
import {toast} from "../core";

export const bindComposer = (input: HTMLTextAreaElement, sendBtn: HTMLButtonElement, onSend: () => void): void => {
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

    window.addEventListener("blur", () => { void AppService.SetChatActivity("unfocused", true); });
    window.addEventListener("focus", () => { void AppService.SetChatActivity("unfocused", false); });

    document.querySelectorAll<HTMLButtonElement>("[data-l4]").forEach((btn) => {
        btn.addEventListener("click", () => toast(`${btn.dataset.l4}会在后续接回`));
    });
};

// 在线 / 忙碌状态：只写 entity/state/presence.json，智能体只把它读进提示词。

import {AppService} from "../../../bindings/betteraibridge";
import {toast} from "../core";

export const bindPresence = (buttons: HTMLButtonElement[]): void => {
    const paint = (state: string) => {
        buttons.forEach((b) => b.classList.toggle("active", b.dataset.presence === state));
    };

    void (async () => {
        try {
            const p = await AppService.Presence() as unknown as { ok: boolean; state?: string };
            if (p && p.ok && p.state) paint(p.state);
        } catch { /* 内核还没起来时保持默认 */ }
    })();

    buttons.forEach((b) => b.addEventListener("click", async () => {
        const state = b.dataset.presence || "online";
        try {
            await AppService.SetPresence(state);
            paint(state);
            toast(state === "online" ? "已切换为在线" : "已切换为忙碌");
        } catch (err) { toast(String(err)); }
    }));
};

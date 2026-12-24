// #控制面板 · #聊天
// 她主动开口：模型不往渲染层推，页面定时来取；漏掉一次历史文件里还有。

import {AppService} from "../../../bindings/betteraibridge";
import type {HistoryTurn} from "../shell/types";

let timer: number | undefined;

export function stopProactiveLoop(): void {
    if (timer) {
        window.clearInterval(timer);
        timer = undefined;
    }
}

export const startProactivePoll = (onItems: (items: HistoryTurn[]) => void): void => {
    stopProactiveLoop();
    timer = window.setInterval(() => {
        void AppService.TakeProactive().then((items) => {
            const list = (items as unknown as HistoryTurn[]) || [];
            if (!list.length) return;
            onItems(list);
        }).catch(() => {});
    }, 15000);
};

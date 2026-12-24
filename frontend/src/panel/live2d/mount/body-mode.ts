// #控制面板 · #立绘
// 立绘页「机体」侧栏（放在「档位」下面、提线上面）：自动机 / 主动机两机切换。
// 读/写走 AppService.BodyMode / SetBodyMode；状态机与文案在 ../body-mode.ts。
import {AppService} from "../../../../bindings/betteraibridge";
import {toast} from "../../shell/core";
import {
    bodyModeLabel,
    bodyModeMarkup,
    createBodyModeController,
    type BodyMode,
    type BodyModeController,
    type BodyModeSnapshot,
} from "../body-mode";

export const mountBodyModeSwitch = (deps: {
    side: HTMLElement;
    /** 测试可注入；默认 AppService.BodyMode()。 */
    read?: () => Promise<unknown>;
    /** 测试可注入；默认 AppService.SetBodyMode(mode)。 */
    write?: (mode: BodyMode) => Promise<unknown>;
    /** 失败提示；默认 toast。 */
    notify?: (message: string) => void;
}): {controller: BodyModeController; dispose: () => void} => {
    const {side} = deps;
    const box = document.createElement("div");
    box.className = "l2d-motion-box l2d-body-mode-box";
    box.dataset.bodyModeBox = "1";
    box.innerHTML = bodyModeMarkup({mode: "auto", pending: false, error: ""});
    side.insertBefore(box, side.querySelector(".l2d-actions"));

    const row = box.querySelector<HTMLElement>(".l2d-body-mode-row")!;
    const buttons = Array.from(box.querySelectorAll<HTMLButtonElement>("[data-l2d-body-mode]"));
    const current = box.querySelector<HTMLElement>("[data-l2d-body-mode-current]")!;
    const errorEl = box.querySelector<HTMLElement>("[data-l2d-body-mode-error]")!;
    const notify = deps.notify ?? ((message: string) => toast(message));

    // 只更新 class/aria/文案，不替换按钮节点（保留焦点与事件）。
    const paint = (snapshot: BodyModeSnapshot) => {
        for (const btn of buttons) {
            const on = btn.dataset.l2dBodyMode === snapshot.mode;
            btn.classList.toggle("is-active", on);
            btn.setAttribute("aria-pressed", on ? "true" : "false");
            btn.disabled = snapshot.pending;
        }
        row.setAttribute("aria-busy", snapshot.pending ? "true" : "false");
        current.textContent = `当前：${bodyModeLabel(snapshot.mode)}`;
        errorEl.hidden = !snapshot.error;
        errorEl.textContent = snapshot.error;
    };

    const controller = createBodyModeController({
        read: deps.read ?? (() => AppService.BodyMode()),
        write: deps.write ?? ((mode) => AppService.SetBodyMode(mode)),
        onError: (message) => notify(message),
    });
    const unsubscribe = controller.subscribe(paint);
    paint(controller.snapshot());
    for (const btn of buttons) {
        btn.addEventListener("click", () => {
            if (btn.disabled) return;
            void controller.select(btn.dataset.l2dBodyMode);
        });
    }
    // 进入立绘页 / 重绘 / 重开：先读后端恢复高亮（读失败保留默认 auto 并显示错误）。
    void controller.load();

    return {
        controller,
        dispose() {
            unsubscribe();
            box.remove();
        },
    };
};

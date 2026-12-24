// #控制面板 · #立绘
// 立绘页「档位」侧栏：拟真 / 动漫 / 主播三档常驻可见，标出当前档，点击写持久化并同步运行时。
import type {Live2DStageHandle} from "../../../live2d-stage";
import {PROFILE_LABELS, currentBodyProfile, selectBodyProfile} from "../profile";

export const mountProfileSwitch = (deps: {
    side: HTMLElement;
    target: string;
    getStage: () => Live2DStageHandle | null;
}) => {
    const {side, target, getStage} = deps;
    if (side.querySelector("[data-profile-box]")) return;
    const box = document.createElement("div");
    box.className = "l2d-motion-box l2d-profile-box";
    box.dataset.profileBox = "1";
    box.innerHTML = `
        <div class="l2d-motion-head">档位</div>
        <div class="l2d-profile-row" role="group" aria-label="皮套档位">
            ${PROFILE_LABELS.map(([id, label]) =>
                `<button type="button" class="l2d-profile-btn" data-l2d-profile="${id}" aria-pressed="false">${label}</button>`).join("")}
        </div>`;
    const buttons = Array.from(box.querySelectorAll<HTMLButtonElement>("[data-l2d-profile]"));
    const paint = (active: string) => {
        for (const btn of buttons) {
            const on = btn.dataset.l2dProfile === active;
            btn.classList.toggle("is-active", on);
            btn.setAttribute("aria-pressed", on ? "true" : "false");
        }
    };
    paint(currentBodyProfile(getStage(), target));
    for (const btn of buttons) {
        btn.addEventListener("click", () => {
            const picked = selectBodyProfile(getStage(), target, btn.dataset.l2dProfile);
            if (picked) paint(picked);
        });
    }
    side.insertBefore(box, side.querySelector(".l2d-actions"));
};

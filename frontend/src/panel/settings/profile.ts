// #控制面板 · #设置
// 设置 · 身份区：头像是可改的唯一身份字段，其余资料创建后固定（只读展示）。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";
import {avatarMarkup} from "../shell/chrome";
import type {PanelCtx} from "../shell/shell";
import type {AgentView} from "../shell/types";

export const profileSection = (ctx: PanelCtx): string => {
    const {name} = ctx;
    const agent = ctx.agent;
    return `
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
        </div>`;
};

/**
 * 头像换图后整页重渲染（页眉头像也换），由 page.ts 传入 reload 避免反向依赖。
 */
export const bindProfile = (ctx: PanelCtx, reload: () => void): void => {
    const {slug} = ctx;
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
                ctx.agent = updated;
                const oldAvatar = document.querySelector(".panel-avatar");
                if (oldAvatar) oldAvatar.outerHTML = avatarMarkup(updated, "panel-avatar");
                reload();
                toast("头像已更新");
            } catch (err) {
                toast(String(err));
            }
        };
        reader.readAsDataURL(file);
    });
};

// #控制面板 · #设置
// 设置 · 桥权限：只读展示内核登记的内置功能与模组声明的 bridge 块。
// 这里不允许勾选或保存——授权在模组自己的 manifest 与内核里决定。
import {AppService} from "../../../bindings/betteraibridge";
import {esc} from "../shell/core";

type PermFn = { id: string; displayName?: string; capabilities?: string[]; defaultIntent?: string; memory?: string };
type PermMod = { moduleId: string; projectId: string; displayName?: string; functions?: PermFn[] };
type PermCat = { builtin?: PermFn[]; modules?: PermMod[]; issues?: { module?: string; field?: string; message?: string }[]; note?: string };

export const bridgeSection = (): string => `
    <div class="card">
        <h2 class="card-title">桥权限（只读）</h2>
        <div id="bridge-perm"><p class="muted">读取中…</p></div>
    </div>`;

export const bindBridge = (): void => {
    void (async () => {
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
    })();
};

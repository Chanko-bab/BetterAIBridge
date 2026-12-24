// #控制面板 · #模组页
// 功能栏：一个实例一行 + 三个权力开关 + 待审批的批准/拒绝 + 每行说明。
// 只负责“把 Go 给的实例摆出来并回写”；不判断协议，不猜数据。
import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";
import type {ModuleFunctionRow, ModuleFunctionsView, ModuleView} from "../shell/types";

const statusText = (s: string): string => {
    switch (s) {
        case "active": return "已生效";
        case "pending": return "待审批";
        case "rejected": return "已拒绝";
        case "removed": return "已注销";
        default: return s || "未知";
    }
};

const statusDot = (s: string): string => {
    const cls = s === "active" ? "is-active" : s === "pending" ? "is-pending" : s === "rejected" ? "is-bad" : "";
    return `<span class="fn-dot ${cls}" title="${esc(statusText(s))}"></span>`;
};

const perm = (row: ModuleFunctionRow, key: "context" | "memory" | "emotion" | "actions", label: string): string => {
    const on = row.permissions ? !!row.permissions[key] : false;
    const off = row.status === "removed";
    return `<label class="fn-perm" title="允许这个功能${label}">
        <input type="checkbox" data-instance="${esc(row.id)}" data-perm="${key}" ${on ? "checked" : ""} ${off ? "disabled" : ""}>
        <span>${label}</span></label>`;
};

const hhmm = (iso?: string): string => {
    if (!iso) return "";
    const t = new Date(iso);
    return Number.isNaN(t.getTime()) ? "" : `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
};

// 成员/在场：只读展示。成员在哪选、选谁，是 PBAB 页「选中」的事；共处的加入/离开属于作者设计，不在这里做。
const memberBlock = (m: ModuleView): string => {
    const cls = m.class || "";
    if (cls !== "shared-common" && cls !== "shared-coexist") return "";
    const chips = (list: string[], on = false): string =>
        list.length ? list.map((s) => `<span class="mem-chip${on ? " is-on" : ""}" data-slug="${esc(s)}">${esc(s)}</span>`).join("") : `<span class="mod-note">还没选中任何智能体</span>`;
    const coexist = cls === "shared-coexist";
    return `<div class="mem-box" data-mem-box>
        <div class="mem-row"><span class="mem-label">选中</span>${chips(m.members || [])}</div>
        ${coexist ? `<div class="mem-row"><span class="mem-label">在场</span>${chips(m.presence || [], true)}</div>` : ""}
        <p class="mod-note">成员在 PBAB 页「选中」里改；这里只读。</p>
    </div>`;
};

const rowHtml = (row: ModuleFunctionRow): string => {
    const declared = row.declared || ({key: row.kind, name: row.kind} as ModuleFunctionRow["declared"]);
    const caps = (declared.capabilities || []).join("、");
    const pending = row.status === "pending";
    // 左列固定 kind:local；local 自带冒号时不再重复前缀。
    const local = row.local || declared.key || row.kind || "local";
    const localText = local.includes(":") ? local : `${row.kind || declared.key || "local"}:${local}`;
    // P6 三振：拒绝行显示连续被拒次数与冷却截止，并给一个手动重置入口。
    const rejectedNote = row.status === "rejected"
        ? ` · 已连续被拒 ${row.rejectCount || 0} 次${row.retryAfter ? ` · 冷却到 ${hhmm(row.retryAfter)}` : ""}`
        : "";
    const objects = (row.objects || []).map((o) => {
        const bits = [o.display || o.id];
        if (o.role) bits.push(`角色 ${o.role}`);
        if (o.hostRef) bits.push(`宿主 ${o.hostRef}`);
        return `<span class="mem-chip" title="${esc(o.id)}">${esc(bits.join(" · "))}</span>`;
    }).join("");
    return `<div class="fn-row" data-row="${esc(row.id)}">
        <div class="fn-main">
            ${statusDot(row.status)}
            <div>
                <div class="fn-name">${esc(row.name || declared.name || local)}
                    <span class="fn-local">${esc(localText)}</span></div>
                <div class="fn-meta">${esc(statusText(row.status))}${caps ? ` · ${esc(caps)}` : ""}${esc(rejectedNote)}</div>
                ${objects ? `<div class="fn-objects" data-testid="fn-objects-${esc(row.id)}">对象：${objects}</div>` : ""}
            </div>
        </div>
        <div class="fn-perms">
            ${perm(row, "context", "进入上下文")}
            ${perm(row, "memory", "写入记忆")}
            ${perm(row, "emotion", "影响情绪")}
            ${perm(row, "actions", "主动动作")}
        </div>
        <div class="fn-tools">
            ${pending ? `<button class="btn" data-approve="1" data-instance="${esc(row.id)}">批准</button>
                         <button class="btn ghost" data-approve="0" data-instance="${esc(row.id)}">拒绝</button>` : ""}
            ${row.status === "rejected" ? `<button class="btn ghost" data-reset="${esc(row.id)}">重置</button>` : ""}
            ${row.status !== "removed" ? `<button class="btn ghost" data-unregister="${esc(row.id)}">注销这个实例</button>` : ""}
            <details class="fn-pop">
                <summary>说明</summary>
                <div class="fn-pop-body">
                    <p>${esc(declared.description || "作者没有写用户向说明。")}</p>
                    ${declared.agentPrompt ? `<p class="fn-prompt"><b>给智能体：</b>${esc(declared.agentPrompt)}</p>` : `<p class="fn-prompt">没有给智能体的提示词。</p>`}
                    ${row.reason ? `<p class="fn-reason">理由：${esc(row.reason)}</p>` : ""}
                </div>
            </details>
        </div>
    </div>`;
};

export async function mountFunctionArea(host: HTMLElement, moduleId: string, m: ModuleView, reload: () => Promise<void>): Promise<void> {
    let view: ModuleFunctionsView;
    try {
        view = (await AppService.ModuleFunctions(moduleId)) as unknown as ModuleFunctionsView;
    } catch (err) {
        toast(String(err));
        view = {enabled: false, instances: []};
    }
    const rows = view.instances || [];
    host.innerHTML = `<div class="card mod-section fn-card">
        <div class="fn-head">
            <h3 class="card-title">功能</h3>
            <span class="fn-hint">${esc(m.registration === "auto" ? "注册即生效" : "注册后等你批准")}</span>
        </div>
        ${memberBlock(m)}
        <div class="mem-box" id="chat-members-box">
            <div class="mem-row"><span class="mem-label">成员</span><span id="chat-members" class="mod-note">加载中…</span></div>
        </div>
        <div class="fn-list">${rows.length
            ? rows.map(rowHtml).join("")
            : `<p class="mod-note">还没有实例。PBAB 运行后，它注册的群、私聊或通知会出现在这里。</p>`}</div>
    </div>`;
    // 成员：谁在场、谁在回合里。只读；改成员在 PBAB 页。成员的具体含义（群聊、联机游戏……）由作者定义。
    void (async () => {
        const box = host.querySelector<HTMLElement>("#chat-members");
        if (!box) return;
        try {
            const pair = (await AppService.ModuleMembers(moduleId)) as unknown as [Array<{slug: string; name?: string; owner: boolean}>, string];
            const [members, inTurn] = pair;
            if (!members || !members.length) {
                box.textContent = "BAB 里还没有智能体";
                return;
            }
            box.innerHTML = members.map((x) => `<span class="mem-chip${x.owner ? " is-on" : ""}">${esc(x.name || x.slug)}${x.owner ? "（使用者）" : ""}</span>`).join("")
                + (inTurn ? `<span class="mem-chip is-on">回合中：${esc(inTurn)}</span>` : "");
        } catch (err) {
            box.textContent = String(err);
        }
    })();
    // 成员 chip 只读展示：内部只存 slug，显示时换成智能体名字。
    void (async () => {
        try {
            const agents = (await AppService.ListAgents()) as unknown as Array<{slug: string; name?: string}>;
            const by = new Map(agents.map((a) => [a.slug, a.name || a.slug]));
            host.querySelectorAll<HTMLElement>(".mem-chip[data-slug]").forEach((el) => {
                const slug = el.dataset.slug || "";
                el.textContent = by.get(slug) || slug;
            });
        } catch {
            // 取不到名字就保留 slug，不打断页面。
        }
    })();

    host.querySelectorAll<HTMLInputElement>("input[data-perm]").forEach((box) => {
        box.addEventListener("change", async () => {
            const instance = box.dataset.instance || "";
            const key = box.dataset.perm || "";
            try {
                await AppService.SetModuleFunctionPermission(moduleId, instance, key, box.checked);
            } catch (err) {
                box.checked = !box.checked;
                toast(String(err));
            }
        });
    });

    host.querySelectorAll<HTMLButtonElement>("button[data-approve]").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const instance = btn.dataset.instance || "";
            const approve = btn.dataset.approve === "1";
            btn.disabled = true;
            try {
                await AppService.ApproveModuleFunction(moduleId, instance, approve, "");
                toast(approve ? "已批准" : "已拒绝");
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
    });

    host.querySelectorAll<HTMLButtonElement>("button[data-reset]").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const instance = btn.dataset.reset || "";
            btn.disabled = true;
            try {
                await AppService.ResetModuleFunction(moduleId, instance);
                toast("拒绝记录已重置，实例回到待审批");
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
    });

    host.querySelectorAll<HTMLButtonElement>("button[data-unregister]").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const instance = btn.dataset.unregister || "";
            btn.disabled = true;
            try {
                await AppService.UnregisterModuleFunction(moduleId, instance, "用户注销");
                toast("实例已注销");
                await reload();
            } catch (err) {
                btn.disabled = false;
                toast(String(err));
            }
        });
    });

    // 成员/在场是只读展示：选中在 PBAB 页，加入/离开归作者设计，这里不发任何写请求。
}

// #控制面板 · #模组页
// P7 B3：会话卡。
// 「会话」不是内核里独立的对象，而是网关把 accepted 事件按 instance 聚起来的视图；
// 打开会往 logs/module_rpc.log 记一条 read 审计，回复交回内核（照常写 hub/权限/指标）。

import {AppService} from "../../../bindings/betteraibridge";
import {esc, toast} from "../shell/core";
import type {ModuleChatReply, ModuleConversation, ModuleConversationLine} from "../shell/types";

const actorText = (actor: string): string => {
    if (actor === "agent") return "智能体";
    if (actor === "guest") return "访客";
    return "用户";
};

const whenText = (at: string): string => {
    if (!at) return "";
    const t = at.slice(11, 19);
    return t || at;
};

const lineHtml = (line: ModuleConversationLine): string => `
    <div class="conv-line ${line.actor === "agent" ? "is-agent" : ""}">
        <span class="conv-who">${esc(actorText(line.actor))}</span>
        <span class="conv-time">${esc(whenText(line.at))}</span>
        <span class="conv-text">${esc(line.text)}</span>
    </div>`;

export const mountModuleConversations = async (root: HTMLElement, id: string): Promise<void> => {
    root.innerHTML = `
        <div class="card mod-section conv-card">
            <div class="fn-head">
                <h3 class="card-title">会话</h3>
                <span class="fn-hint" id="conv-hint">会话 = 实例的事件聚合；点开看最近记录并可直接回复（走内核，不绕过权限）</span>
            </div>
            <div class="conv-list" id="conv-list"><p class="mod-note">读取中…</p></div>
            <div class="conv-detail" id="conv-detail" hidden>
                <div class="conv-detail-head">
                    <b id="conv-title"></b>
                    <span class="audit-sub" id="conv-meta"></span>
                    <span class="mlog-actions">
                        <button class="btn ghost" id="conv-refresh">刷新</button>
                        <button class="btn ghost" id="conv-close">收起</button>
                    </span>
                </div>
                <div class="conv-lines" id="conv-lines"></div>
                <div class="conv-form">
                    <textarea id="conv-input" rows="2" placeholder="回复这个会话（回车发送，Shift+回车换行）"></textarea>
                    <button class="btn primary" id="conv-send">发送</button>
                </div>
                <p class="mod-note" id="conv-result"></p>
            </div>
        </div>`;
    const list = root.querySelector<HTMLElement>("#conv-list")!;
    const detail = root.querySelector<HTMLElement>("#conv-detail")!;
    const title = root.querySelector<HTMLElement>("#conv-title")!;
    const meta = root.querySelector<HTMLElement>("#conv-meta")!;
    const linesEl = root.querySelector<HTMLElement>("#conv-lines")!;
    const input = root.querySelector<HTMLTextAreaElement>("#conv-input")!;
    const result = root.querySelector<HTMLElement>("#conv-result")!;
    const send = root.querySelector<HTMLButtonElement>("#conv-send")!;

    let current = "";

    const loadList = async (): Promise<void> => {
        let all: ModuleConversation[] = [];
        try {
            all = (await AppService.ConversationList()) as unknown as ModuleConversation[];
        } catch (err) {
            list.innerHTML = `<p class="rpc-err">${esc(String(err))}</p>`;
            return;
        }
        const rows = all.filter((c) => c.module === id);
        if (!rows.length) {
            list.innerHTML = `<p class="mod-note">这个模组还没有会话。模组往网关推一条事件后，这里会出现「实例 + 最近一条」。</p>`;
            return;
        }
        list.innerHTML = rows.map((c) => `
            <button class="conv-row" data-instance="${esc(c.instance)}" type="button">
                <span class="conv-row-title">${esc(c.title || c.instance)}</span>
                <span class="conv-row-sub">${esc(c.instance)} · ${esc(c.lastAt ? c.lastAt.slice(11, 16) : "—")} · ${c.lines || 0} 条</span>
                <span class="conv-row-last">${esc((c.lastText || "").slice(0, 60))}</span>
            </button>`).join("");
    };

    const openDetail = async (instance: string): Promise<void> => {
        current = instance;
        detail.hidden = false;
        title.textContent = instance;
        meta.textContent = "";
        linesEl.innerHTML = `<p class="mod-note">读取中…</p>`;
        result.textContent = "";
        try {
            const lines = (await AppService.ConversationOpen(instance, 20)) as unknown as ModuleConversationLine[];
            meta.textContent = `最近 ${lines.length} 条（打开时已记一条 read 审计）`;
            linesEl.innerHTML = lines.length
                ? lines.map(lineHtml).join("")
                : `<p class="mod-note">这个实例还没有可显示的事件。</p>`;
            linesEl.scrollTop = linesEl.scrollHeight;
        } catch (err) {
            linesEl.innerHTML = `<p class="rpc-err">${esc(String(err))}</p>`;
        }
    };

    const doReply = async (): Promise<void> => {
        const text = input.value.trim();
        if (!text) {
            toast("先说点什么");
            return;
        }
        if (!current) return;
        send.disabled = true;
        result.textContent = "等内核回复…";
        try {
            const reply = (await AppService.ConversationReply(current, text)) as unknown as ModuleChatReply;
            input.value = "";
            await openDetail(current);
            await loadList();
            result.textContent = reply && reply.text ? `已回复：${reply.text}` : "已交给内核";
        } catch (err) {
            result.textContent = String(err);
        } finally {
            send.disabled = false;
        }
    };

    root.querySelector("#conv-close")?.addEventListener("click", () => {
        detail.hidden = true;
        current = "";
    });
    root.querySelector("#conv-refresh")?.addEventListener("click", () => {
        if (current) void openDetail(current);
    });
    send.addEventListener("click", () => void doReply());
    input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.shiftKey) {
            ev.preventDefault();
            void doReply();
        }
    });
    list.addEventListener("click", (ev) => {
        const row = (ev.target as HTMLElement).closest<HTMLElement>(".conv-row");
        if (row?.dataset.instance) void openDetail(row.dataset.instance);
    });

    await loadList();
};

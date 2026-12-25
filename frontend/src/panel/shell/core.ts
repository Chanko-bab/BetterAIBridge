// #控制面板 · #外壳
// 面板通用小工具：转义、提示条、错误文案归一。

export function esc(value: string): string {
    return value.replace(/[&<>"']/g, (ch) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[ch] as string));
}

// Wails 把后端错误包成 RuntimeError: …；界面上只留人话。
export function errText(value: unknown): string {
    return String(value)
        .replace(/^RuntimeError:\s*/i, "")
        .replace(/^Error:\s*/i, "");
}

export function toast(message: string) {
    let el = document.querySelector<HTMLDivElement>(".toast");
    if (!el) {
        el = document.createElement("div");
        el.className = "toast";
        document.body.appendChild(el);
    }
    el.textContent = errText(message);
    el.classList.add("show");
    window.setTimeout(() => el?.classList.remove("show"), 2600);
}

// 情绪的中文标签：设置页与保姆整理结果共用。
export const EMOTION_LABELS: Record<string, string> = {
    joy: "开心", love: "喜欢", pride: "自豪", anger: "生气",
    anxiety: "焦虑", fear: "害怕", sadness: "难过", shame: "羞耻",
    disgust: "厌恶", envy: "嫉妒", surprise: "惊讶", confusion: "困惑",
};

// 体积的可读化：设置页、存档弹窗共用。
export function fmtBytes(n: number): string {
    if (!n) return "0 B";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// 页面渲染失败时的兜底卡片：别让一个页签的异常把整个面板变成白屏。
// 正文只放人话 + 一个「重试」按钮（data-page-retry 由路由接管）。
export function pageErrorCard(label: string, err: unknown): string {
    return `<section class="card empty-state page-error" role="alert">
        <h2 class="card-title">「${esc(label)}」没能打开</h2>
        <p class="page-error-text">${esc(errText(err) || "未知错误")}</p>
        <p class="page-error-hint">这一页的异常不会影响其他页签；数据都在磁盘上，重试即可。</p>
        <button class="btn" data-page-retry>重试</button>
    </section>`;
}

// 可选调用：读不到就返回 null，不抛给界面。
export async function settle(p: Promise<unknown>): Promise<any> {
    try {
        return await p;
    } catch {
        return null;
    }
}

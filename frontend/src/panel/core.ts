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

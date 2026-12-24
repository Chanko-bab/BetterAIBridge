// #控制面板 · #外壳
// 快捷键组合的解析与匹配，从 main.ts 原样搬出。
    export function keyCombo(e: KeyboardEvent): string {
    const parts: string[] = [];
    if (e.ctrlKey) parts.push("Ctrl");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");
    if (e.metaKey) parts.push("Meta");
    const k = e.key;
    if (k && !["Control", "Alt", "Shift", "Meta"].includes(k)) {
        parts.push(k.length === 1 ? k.toUpperCase() : k);
    }
    return parts.join("+") || k;
}

export function comboMatches(e: KeyboardEvent, combo: string): boolean {
    if (!combo) return false;
    const parts = combo.split("+").filter(Boolean);
    const key = parts[parts.length - 1] || "";
    const needCtrl = parts.includes("Ctrl");
    const needAlt = parts.includes("Alt");
    const needShift = parts.includes("Shift");
    const needMeta = parts.includes("Meta");
    if (needCtrl !== e.ctrlKey || needAlt !== e.altKey || needShift !== e.shiftKey || needMeta !== e.metaKey) return false;
    const pressed = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    return pressed === key.toUpperCase();
}

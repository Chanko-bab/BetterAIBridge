// #控制面板 · #外壳
/**
 * 窗口化/最大化按钮与“上一次非全屏大小”记忆。
 * 默认标准；最大化后恢复上次窗口化大小，没有则回标准。
 */
import {Screens, Window as WailsWindow} from "@wailsio/runtime";
import {
    LAST_WINDOWED_KEY,
    fitWindowToScreen,
    normalizeWindowedRect,
    windowedTargetSize,
    type WindowRect,
    type WindowedMemory,
} from "./window-size";

const readLast = (): WindowedMemory | null => {
    try {
        return normalizeWindowedRect(JSON.parse(localStorage.getItem(LAST_WINDOWED_KEY) || "null"));
    } catch {
        return null;
    }
};

const writeLast = (memory: WindowedMemory): void => {
    const normalized = normalizeWindowedRect(memory);
    if (!normalized) return;
    try {
        localStorage.setItem(LAST_WINDOWED_KEY, JSON.stringify(normalized));
    } catch {
        // 隐私模式/存储满：只影响下次窗口化恢复，不挡当前操作。
    }
};

async function readWorkAreas(): Promise<WindowRect[]> {
    try {
        const screens = await Screens.GetAll();
        return (screens || []).flatMap((screen) => {
            const area = screen?.WorkArea;
            if (!area || area.Width <= 0 || area.Height <= 0) return [];
            return [{x: area.X, y: area.Y, width: area.Width, height: area.Height}];
        });
    } catch {
        return [];
    }
}

async function rememberCurrentWindowedSize(): Promise<void> {
    try {
        if (await WailsWindow.IsMaximised()) return;
        const [size, pos] = await Promise.all([WailsWindow.Size(), WailsWindow.Position()]);
        writeLast({
            x: Number(pos.x), y: Number(pos.y),
            width: Number(size.width), height: Number(size.height),
        });
    } catch {
        // 浏览器预览/旧运行时没有 Wails 桥：忽略。
    }
}

export async function maximizeWindow(): Promise<void> {
    if (await WailsWindow.IsMaximised()) return;
    await rememberCurrentWindowedSize();
    await WailsWindow.Maximise();
}

export async function restoreWindowedWindow(): Promise<void> {
    const [size, pos, maximised, areas] = await Promise.all([
        WailsWindow.Size(),
        WailsWindow.Position(),
        WailsWindow.IsMaximised().catch(() => false),
        readWorkAreas(),
    ]);
    const current = {x: Number(pos.x), y: Number(pos.y), width: Number(size.width), height: Number(size.height)};
    const last = readLast();
    const start = {
        x: Number.isFinite(last?.x) ? Number(last!.x) : current.x,
        y: Number.isFinite(last?.y) ? Number(last!.y) : current.y,
        width: current.width,
        height: current.height,
    };
    const target = fitWindowToScreen(start, windowedTargetSize(last), areas);
    if (maximised) await WailsWindow.UnMaximise();
    await WailsWindow.SetSize(target.width, target.height);
    await WailsWindow.SetPosition(target.x, target.y);
}

/** 通用窗口标题栏：一个按钮在“最大化 / 窗口化”之间切换。 */
export async function toggleMaximizedWindow(): Promise<void> {
    const wasMaximised = await WailsWindow.IsMaximised();
    if (wasMaximised) {
        await restoreWindowedWindow();
    } else {
        await maximizeWindow();
    }
    // Wails 的 Maximise/UnMaximise 返回时系统状态可能晚一拍；等状态真的翻转后再换按钮文案。
    for (let i = 0; i < 12; i++) {
        try {
            if ((await WailsWindow.IsMaximised()) !== wasMaximised) break;
        } catch {
            break;
        }
        await new Promise<void>((resolve) => window.setTimeout(resolve, 40));
    }
    await syncWindowToggleButtons();
}

/** 按当前窗口状态刷新单个切换按钮的文案（最大化 ↔ 窗口化）。 */
export async function syncWindowToggleButtons(): Promise<void> {
    let maximised = false;
    try {
        maximised = await WailsWindow.IsMaximised();
    } catch {
        return;
    }
    const label = maximised ? "窗口化" : "最大化";
    const title = maximised ? "窗口化（标准 / 上次非全屏大小）" : "最大化（全屏）";
    document.querySelectorAll<HTMLElement>('[data-win="toggle"]').forEach((btn) => {
        if (btn.textContent !== label) btn.textContent = label;
        if (btn.title !== title) btn.title = title;
        if (btn.getAttribute("aria-label") !== label) btn.setAttribute("aria-label", label);
    });
}

let memoryInstalled = false;

/** 记住用户上一次非全屏大小；窗口最大化期间绝不覆盖它。 */
export function installWindowedSizeMemory(): void {
    if (memoryInstalled || typeof window === "undefined") return;
    memoryInstalled = true;
    void rememberCurrentWindowedSize();
    let timer = 0;
    window.addEventListener("resize", () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => void rememberCurrentWindowedSize(), 320);
    });
}

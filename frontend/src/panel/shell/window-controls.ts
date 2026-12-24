// #控制面板 · #外壳
/**
 * 窗口化/最大化按钮与“上一次非全屏大小”记忆。
 * 默认标准；最大化后恢复上次窗口化大小，没有则回标准。
 */
import {Screens, Window as WailsWindow} from "@wailsio/runtime";
import {
    LAST_WINDOWED_KEY,
    fitWindowToScreen,
    normalizeWindowedSize,
    windowedTargetSize,
    type WindowRect,
    type WindowSize,
} from "./window-size";

const readLast = (): WindowSize | null => {
    try {
        return normalizeWindowedSize(JSON.parse(localStorage.getItem(LAST_WINDOWED_KEY) || "null"));
    } catch {
        return null;
    }
};

const writeLast = (size: WindowSize): void => {
    const normalized = normalizeWindowedSize(size);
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
        const size = await WailsWindow.Size();
        writeLast({width: Number(size.width), height: Number(size.height)});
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
    const target = fitWindowToScreen(current, windowedTargetSize(readLast()), areas);
    if (maximised) await WailsWindow.UnMaximise();
    await WailsWindow.SetSize(target.width, target.height);
    await WailsWindow.SetPosition(target.x, target.y);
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

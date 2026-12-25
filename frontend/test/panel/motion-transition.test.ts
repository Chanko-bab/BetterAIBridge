import {afterEach, describe, expect, it, vi} from "vitest";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {MOTION_MS, waitMotion} from "../../src/panel/shell/motion";

const srcRoot = fileURLToPath(new URL("../../src/", import.meta.url));
const readSrc = (rel: string): string => readFileSync(srcRoot + rel, "utf8");
const readPublic = (name: string): string => readFileSync(fileURLToPath(new URL(`../../public/${name}`, import.meta.url)), "utf8");

describe("统一页面/窗口淡入淡出：100ms 纯透明度", () => {
    afterEach(() => vi.useRealTimers());

    it("唯一时长 100ms；等待器按 100ms 结束", async () => {
        vi.useFakeTimers();
        expect(MOTION_MS).toBe(100);
        let done = false;
        const p = waitMotion().then(() => { done = true; });
        await vi.advanceTimersByTimeAsync(99);
        expect(done).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await p;
        expect(done).toBe(true);
    });

    it("CSS：页面/窗口/模态统一用 --t-motion；说明帷幕的专属下落动画单独声明", () => {
        const css = readPublic("style.css");
        const folderCss = readPublic("folder-v2.css");
        expect(css).toContain("--t-motion: 100ms;");
        expect(css).toContain("@keyframes motionFadeIn");
        expect(css).toContain("@keyframes motionFadeOut");
        expect(css).toContain("animation: motionFadeIn var(--t-motion) var(--ease) both;");
        expect(css).toContain(".page-leaving { animation: motionFadeOut var(--t-motion) var(--ease) both;");
        expect(css).toContain(".detail-overlay { opacity: 0; transition: opacity var(--t-motion) var(--ease); }");
        expect(css).toContain(".modal-backdrop.is-leaving");
        expect(css).toContain("transition: opacity var(--t-motion) var(--ease), visibility 0s linear var(--t-motion)");
        expect(css).not.toContain("shellIn");
        expect(css).not.toContain("pageIn");
        expect(css).not.toContain("translateY(8px) scale(.99)");
        // 说明帷幕按用户要求从红线处下拉/收回，是唯一保留的专属位移动画。
        expect((css.match(/translateY\(-103%\)/g) ?? [])).toHaveLength(1);
        expect(folderCss).toContain("animation: motionFadeIn var(--t-motion, 100ms) var(--ease, ease) both;");
        expect(folderCss).toContain(".fv2-overlay.is-leaving");
        expect(folderCss).toContain(".fv2-main.is-nav-leaving");
    });

    it("面板换页：先 page-leaving 100ms，再换 DOM 淡入；只保留最新目标", () => {
        const router = readSrc("panel/shell/router.ts");
        expect(router).toContain('panelMain.classList.add("page-leaving")');
        expect(router).toContain("await waitMotion(MOTION_MS)");
        expect(router).toContain("desiredTarget");
        expect(router).toContain('panelMain.classList.add("page-in")');
        expect(router).toContain("if (transitioning) return;");
    });

    it("向导步骤/文件夹导航：旧内容淡出后重建/加载，再淡入", () => {
        for (const rel of ["selector/create/create.ts", "selector/archive/import-archive.ts"]) {
            const src = readSrc(rel);
            expect(src).toContain('root.classList.add("is-window-leaving")');
            expect(src).toContain("}, MOTION_MS);");
            expect(src).toContain("no-window-anim");
        }
        const folder = readSrc("panel/folder/page.ts");
        expect(folder).toContain('mainArea.classList.add("is-nav-leaving")');
        expect(folder).toContain("await waitMotion(MOTION_MS)");
    });

    it("模态：统一 100ms 关闭后移除，不再出现 180ms 硬编码", () => {
        const files = [
            "panel/mods/sheet.ts",
            "selector/archive/archive.ts",
            "selector/archive/import-archive.ts",
            "panel/live2d/calib.ts",
            "panel/live2d/wiring.ts",
        ];
        for (const rel of files) {
            const src = readSrc(rel);
            expect(src).toContain("MOTION_MS");
            expect(src).not.toMatch(/remove\(\), 180\)/);
        }
        expect(readSrc("panel/folder/page.ts")).toContain('overlay.classList.add("is-leaving")');
        expect(readSrc("panel/folder/page.ts")).toContain("}, MOTION_MS);");
    });

    it("窗口：程序关闭前先淡出；标题栏 × 与各子窗关闭统一走同一等待", () => {
        expect(readSrc("panel/shell/chrome.ts")).toContain("closeWindowWithFade(() => WailsWindow.Close())");
        expect(readSrc("panel/shell/router.ts")).toContain("closeWindowWithFade(() => AppService.QuitControl())");
        for (const rel of ["selector/create/create.ts", "selector/archive/import-archive.ts", "selector/home/detail.ts", "live2d/mirror/mirror-window.ts"]) {
            expect(readSrc(rel)).toContain("fadeOutWindow");
        }
    });
});

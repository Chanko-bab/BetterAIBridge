import {describe, expect, it} from "vitest";
import {existsSync, readdirSync, readFileSync, statSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {
    DEFAULT_VIEW_SETTINGS,
    readViewSettings,
    viewSavePayload,
} from "../src/live2d/view-settings";

const srcRoot = fileURLToPath(new URL("../src", import.meta.url));
const publicRoot = fileURLToPath(new URL("../public", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const readSrc = (rel: string) => readFileSync(join(srcRoot, rel), "utf8");
const readRoot = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");
const srcExists = (rel: string) => existsSync(join(srcRoot, rel));
const css = readFileSync(join(publicRoot, "style.css"), "utf8");

function walk(dir: string, exts: string[]): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) out.push(...walk(full, exts));
        else if (exts.some((ext) => name.endsWith(ext))) out.push(full);
    }
    return out;
}

function ruleBlock(text: string, selector: string): string {
    const at = text.indexOf(`${selector} {`);
    expect(at, `missing CSS rule ${selector}`).toBeGreaterThanOrEqual(0);
    const open = text.indexOf("{", at);
    const close = text.indexOf("}", open);
    return text.slice(open + 1, close);
}

describe("O-06 死字段清理：只保留 大小 / 左右 / 上下 / 微动", () => {
    it("readViewSettings 只收当前字段；旧数据集里的 表情强度/动作幅度/背景 字段被忽略", () => {
        const old = {
            scale: 1.25, offsetX: 10, offsetY: -6, idleMotion: false,
            exprWeight: 0.3, ampScale: 2,
            bg: "old.png", bgType: "video", bgFit: "contain", bgOpacity: 0.2, bgEnabled: true,
        };
        const got = readViewSettings(old);
        expect(got).toEqual({scale: 1.25, offsetX: 10, offsetY: -6, idleMotion: false});
        expect(Object.keys(got)).toEqual(["scale", "offsetX", "offsetY", "idleMotion"]);
        // 旧字段不会以任何形式混进运行时设置。
        expect(got).not.toHaveProperty("exprWeight");
        expect(got).not.toHaveProperty("ampScale");
        expect(got).not.toHaveProperty("bg");
    });

    it("缺省/坏值/越界有兜底；微动只有显式 false 才关闭", () => {
        expect(readViewSettings(null)).toEqual(DEFAULT_VIEW_SETTINGS);
        expect(readViewSettings(undefined)).toEqual(DEFAULT_VIEW_SETTINGS);
        expect(readViewSettings({})).toEqual(DEFAULT_VIEW_SETTINGS);
        expect(readViewSettings({scale: 9, offsetX: -400, offsetY: 400, idleMotion: true}))
            .toEqual({scale: 1.6, offsetX: -100, offsetY: 100, idleMotion: true});
        expect(readViewSettings({scale: 0.01, offsetX: "bad", offsetY: Number.NaN, idleMotion: false}))
            .toEqual({scale: 0.2, offsetX: 0, offsetY: 0, idleMotion: false});
    });

    it("save 载荷只含当前字段，不会把已删字段回写 view.json", () => {
        const payload = viewSavePayload({
            scale: 1.2, offsetX: 5, offsetY: -5, idleMotion: true,
            exprWeight: 0.3, ampScale: 2, bg: "x.png", bgOpacity: 0.5,
        } as never);
        expect(payload).toEqual({scale: 1.2, offsetX: 5, offsetY: -5, idleMotion: true});
        expect(Object.keys(payload).sort()).toEqual(["idleMotion", "offsetX", "offsetY", "scale"]);
        expect(JSON.stringify(payload)).not.toMatch(/exprWeight|ampScale|bg/);
    });

    it("显示面板只剩 大小/左右/上下 三行；没有 表情强度/动作幅度 控件", () => {
        const view = readSrc("panel/live2d-page/mount/view.ts");
        const rowKeys = [...view.matchAll(/\["[^"]+",\s*"(scale|offsetX|offsetY)"/g)].map((m) => m[1]);
        expect(rowKeys).toEqual(["scale", "offsetX", "offsetY"]);
        expect(rowKeys).toHaveLength(3);
        expect(view).not.toContain("exprWeight");
        expect(view).not.toContain("ampScale");
        expect(view).not.toContain('data-view="exprWeight"');
        expect(view).not.toContain('data-view="ampScale"');
        expect(view).not.toContain('["表情强度"');
        expect(view).not.toContain('["动作幅度"');
        expect(view).toContain("viewSavePayload");
    });

    it("全前端源码/绑定不再含 exprWeight、ampScale 等已删字段；表达式全局权重固定 1", () => {
        const hits: string[] = [];
        for (const file of [
            ...walk(srcRoot, [".ts", ".css"]),
            ...walk(fileURLToPath(new URL("../bindings", import.meta.url)), [".ts"]),
        ]) {
            const text = readFileSync(file, "utf8");
            if (/exprWeight|ampScale|ExprWeight|AmpScale/.test(text)) hits.push(file);
        }
        expect(hits).toEqual([]);
        // 表达式层不再有全局 weight() 依赖；目标权重只乘表情自身 weight（旧全局权重固定 1）。
        const expr = readSrc("live2d/expression.ts");
        expect(expr).not.toContain("weight(): number");
        expect(expr).not.toContain("deps.weight");
        expect(expr).toContain("weight * (spec.weight ?? 1)");
        // ViewSettings 只剩 4 个字段。
        const types = readSrc("live2d/types.ts");
        const block = types.slice(types.indexOf("export interface ViewSettings"), types.indexOf("}", types.indexOf("export interface ViewSettings")) + 1);
        expect(block).toContain("scale: number");
        expect(block).toContain("offsetX: number");
        expect(block).toContain("offsetY: number");
        expect(block).toContain("idleMotion: boolean");
        expect(block).not.toContain("exprWeight");
        expect(block).not.toContain("ampScale");
    });

    it("Go view.json 存储已删字段：live2d_view.go 与生成绑定都不再声明它们", () => {
        const go = readRoot("live2d_view.go");
        for (const key of ["ExprWeight", "AmpScale", "BgType", "BgFit", "BgOpacity", "BgEnabled", `json:"bg"`]) {
            expect(go, key).not.toContain(key);
        }
        expect(go).toContain("IdleMotion");
        expect(go).toContain("live2DViewVersion = 2");
        const models = readRoot("frontend/bindings/betteraibridge/models.ts");
        const cls = models.slice(models.indexOf("export class Live2DView"), models.indexOf("export class MemberInfo"));
        expect(cls).toContain('"scale": number');
        expect(cls).toContain('"idleMotion"');
        expect(cls).not.toMatch(/exprWeight|ampScale|"bg|bgType|bgFit|bgOpacity|bgEnabled/);
    });
});

describe("O-05 背景同源：外观图册是唯一来源，立绘页不再自管背景", () => {
    it("舞台背景 .l2d-bg 与窗口背景 body::after 消费同一组根变量（切外观背景即时反映）", () => {
        const stageBg = ruleBlock(css, ".l2d-bg");
        expect(stageBg).toContain("background-image: var(--bg-image)");
        expect(stageBg).toContain("opacity: var(--bg-opacity)");
        expect(stageBg).toContain("background-size: cover");
        // 定位层：背景在皮套之下，预览/画布/角标在上面。
        expect(stageBg).toMatch(/z-index:\s*0/);
        const bodyAfter = css.slice(css.indexOf("body::after {"), css.indexOf("}", css.indexOf("body::after {")));
        expect(bodyAfter).toContain("background-image: var(--bg-image)");
        expect(bodyAfter).toContain("opacity: var(--bg-opacity)");
        // 根变量由外壳的 applyBackdrop 按外观 AppService.Appearance() 写入；外观页切换后立即重刷。
        const shell = readSrc("panel/shell.ts");
        expect(shell).toContain("AppService.Appearance()");
        expect(shell).toContain('root.style.setProperty("--bg-image", next)');
        expect(shell).toContain('root.style.setProperty("--bg-opacity"');
        const appearance = readSrc("panel/appearance.ts");
        expect(appearance).toContain("await applyBackdrop()");
        expect(appearance).toContain("AppService.UseBackground");
        expect(appearance).toContain("AppService.ResetBackground");
    });

    it("立绘页用静态 .l2d-bg 读根变量；删掉 mountBackgroundBox 旧图册/视频/写盘 UI", () => {
        const live2d = readSrc("panel/live2d.ts");
        expect(live2d).toContain('<div class="l2d-bg" aria-hidden="true"></div>');
        for (const banned of [
            "mountBackgroundBox", "PickLive2DBackground", "SaveLive2DView", "data-bg", "l2d-bg-box",
            "l2d-bg-video", "替换背景", "不透明度", "bgType", "bgFit", "bgOpacity", "bgEnabled",
        ]) {
            expect(live2d, banned).not.toContain(banned);
        }
        expect(srcExists("panel/live2d-page/mount/background.ts")).toBe(false);
        for (const banned of ["l2d-bg-video", "l2d-bg-row", "l2d-bg-toggle", "l2d-bg-label", "l2d-bg-box"]) {
            expect(css, banned).not.toContain(banned);
        }
        // 立绘页只提示去外观界面改，不再有第二套背景选择/浓淡/贴合控件。
        expect(live2d).toContain("背景与「外观界面」同源");
        for (const file of walk(join(srcRoot, "panel", "live2d-page"), [".ts"])) {
            const text = readFileSync(file, "utf8");
            expect(text).not.toMatch(/PickLive2DBackground|bgType|bgFit|bgOpacity|bgEnabled|live2d\/.*\/bg/);
        }
    });

    it("Go 侧旧背景写盘/读路径已删；外观图册接口仍保留，旧 bg 目录不再暴露", () => {
        const live2dGo = readRoot("live2d.go");
        expect(live2dGo).not.toContain("PickLive2DBackground");
        expect(live2dGo).not.toContain("maxBgVideoBytes");
        expect(live2dGo).not.toContain('strings.HasPrefix(parts[1], "bg/")');
        expect(live2dGo).toContain('strings.HasPrefix(parts[1], "model/")');
        expect(live2dGo).not.toContain('filepath.Join(s.store.Root, "live2d", target, "bg")');
        const appGo = readRoot("appearance.go");
        expect(appGo).toContain("AppearanceGallery()");
        expect(appGo).toContain("UseBackground(");
        expect(appGo).toContain("ResetBackground(");
        expect(appGo).toContain("handleBackground");
        const appSvc = readRoot("frontend/bindings/betteraibridge/appservice.ts");
        expect(appSvc).not.toContain("PickLive2DBackground");
        // 外观背景仍由内核 /background 提供（唯一来源）。
        expect(readRoot("kernel.go")).toContain('mux.HandleFunc("/background", k.handleBackground)');
    });
});

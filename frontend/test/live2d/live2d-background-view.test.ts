import {describe, expect, it} from "vitest";
import {existsSync, readdirSync, readFileSync, statSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {
    DEFAULT_VIEW_SETTINGS,
    readViewSettings,
    viewSavePayload,
} from "../../src/live2d/view/view-settings";

const srcRoot = fileURLToPath(new URL("../../src", import.meta.url));
const publicRoot = fileURLToPath(new URL("../../public", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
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
        const view = readSrc("panel/live2d/mount/view.ts");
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
            ...walk(fileURLToPath(new URL("../../bindings", import.meta.url)), [".ts"]),
        ]) {
            const text = readFileSync(file, "utf8");
            if (/exprWeight|ampScale|ExprWeight|AmpScale/.test(text)) hits.push(file);
        }
        expect(hits).toEqual([]);
        // 表达式层不再有全局 weight() 依赖；目标权重只乘表情自身 weight（旧全局权重固定 1）。
        const expr = readSrc("live2d/stage/expression.ts");
        expect(expr).not.toContain("weight(): number");
        expect(expr).not.toContain("deps.weight");
        expect(expr).toContain("weight * (spec.weight ?? 1)");
        // ViewSettings 只剩 4 个字段。
        const types = readSrc("live2d/stage/types.ts");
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

describe("舞台背景独立于外观页（用户纠正 B）：立绘页自己一套图册/无背景/浓淡", () => {
    it("舞台 .l2d-bg 只读自己的 --stage-bg-*；body::after / 外观页仍走外观 --bg-*（互不覆盖）", () => {
        const stageBg = ruleBlock(css, ".l2d-bg");
        expect(stageBg).toContain("background-image: var(--stage-bg-image, none)");
        expect(stageBg).toContain("opacity: var(--stage-bg-opacity, 0)");
        expect(stageBg).toContain("background-size: cover");
        expect(stageBg).not.toContain("--bg-image");
        expect(stageBg).not.toContain("--bg-opacity");
        // 定位层：背景在皮套之下，预览/画布/角标在上面。
        expect(stageBg).toMatch(/z-index:\s*0/);
        // 外观页的窗口背景继续消费外观根变量（原逻辑不动）。
        const bodyAfter = css.slice(css.indexOf("body::after {"), css.indexOf("}", css.indexOf("body::after {")));
        expect(bodyAfter).toContain("background-image: var(--bg-image)");
        expect(bodyAfter).toContain("opacity: var(--bg-opacity)");
        const shell = readSrc("panel/shell/shell.ts");
        expect(shell).toContain("AppService.Appearance()");
        expect(shell).toContain('root.style.setProperty("--bg-image", next)');
        expect(shell).toContain('root.style.setProperty("--bg-opacity"');
        const appearance = readSrc("panel/appearance/page.ts");
        expect(appearance).toContain("await applyBackdrop()");
        expect(appearance).toContain("AppService.UseBackground");
        expect(appearance).toContain("AppService.ResetBackground");
        // 舞台没有默认卡片底/默认 bab-bg：.l2d-stage 透明；无舞台背景时由 --stage-bg-opacity=0 兜底。
        const stage = ruleBlock(css, ".l2d-stage");
        expect(stage).toContain("background: transparent");
        expect(stage).not.toContain("--bg-image");
        expect(css).not.toContain("body[data-theme=\"dark\"] .l2d-bg");
    });

    it("立绘页有自己的一套舞台背景 UI（图册/导入/删除/无背景/浓淡），不再提示去外观页", () => {
        const live2d = readSrc("panel/live2d/page.ts");
        expect(live2d).toContain('<div class="l2d-bg" aria-hidden="true"></div>');
        expect(live2d).toContain("mountStageBackground({side, target})");
        expect(live2d).not.toContain("背景与「外观界面」同源");
        expect(live2d).not.toContain("l2d-bg-tip");
        // 旧调试/旧写盘字段仍不能回来（保留 O-05/O-06 死字段清理）。
        for (const banned of [
            "mountBackgroundBox", "PickLive2DBackground", "SaveLive2DView", "data-bg", "l2d-bg-box",
            "l2d-bg-video", "bgType", "bgFit", "bgOpacity", "bgEnabled",
        ]) {
            expect(live2d, banned).not.toContain(banned);
        }
        expect(srcExists("panel/live2d/mount/background.ts")).toBe(false);
        expect(srcExists("panel/live2d/mount/stage-background.ts")).toBe(true);
        const ui = readSrc("panel/live2d/mount/stage-background.ts");
        expect(ui).toContain("舞台背景");
        expect(ui).toContain("StageBackground()");
        expect(ui).toContain("StageBackgroundGallery()");
        expect(ui).toContain("SaveStageBackground");
        expect(ui).toContain("UseStageBackground");
        expect(ui).toContain("DeleteStageBackground");
        expect(ui).toContain("SetStageBackgroundOpacity");
        expect(ui).toContain("无背景");
        expect(ui).toContain("不改「外观界面」背景");
        expect(ui).toContain("stage-bg-gallery");
        // 不调用外观的写接口 / applyBackdrop。
        for (const banned of ["Appearance(", "UseBackground", "ResetBackground", "SaveBackground", "applyBackdrop", "AppearanceGallery"]) {
            expect(ui, banned).not.toContain(banned);
        }
        for (const banned of ["l2d-bg-video", "l2d-bg-row", "l2d-bg-toggle", "l2d-bg-label", "l2d-bg-box"]) {
            expect(css, banned).not.toContain(banned);
        }
    });

    it("纯函数：无背景→none/0；有图→/stage-bg/<slug>/<name> 同源 URL，浓淡按设置（不套外观深色倍率）", async () => {
        const {normalizeStageBackground, stageBackdropStyle, stageBackgroundCssVars, stageBackgroundUrl} =
            await import("../../src/live2d/view/stage-background");
        expect(normalizeStageBackground(null)).toMatchObject({hasImage: false, image: "", opacity: 1, version: ""});
        expect(normalizeStageBackground({hasImage: true, image: "", opacity: 0.2})).toMatchObject({hasImage: false, image: "", opacity: 0.3});
        const state = normalizeStageBackground({started: true, hasImage: true, image: "stage-bg-1.png", opacity: 0.65, version: "v 1", images: 2});
        expect(state).toMatchObject({hasImage: true, image: "stage-bg-1.png", opacity: 0.65, version: "v 1", images: 2});
        expect(stageBackgroundUrl("xiaofeng", state)).toBe("/stage-bg/xiaofeng/stage-bg-1.png?v=v%201");
        expect(stageBackgroundUrl("xiaofeng", {})).toBe("");
        expect(stageBackdropStyle("xiaofeng", {})).toEqual({image: "none", opacity: 0});
        expect(stageBackdropStyle("xiaofeng", state)).toEqual({image: 'url("/stage-bg/xiaofeng/stage-bg-1.png?v=v%201")', opacity: 0.65});
        expect(stageBackgroundCssVars("xiaofeng", {})).toEqual({"--stage-bg-image": "none", "--stage-bg-opacity": "0"});
        expect(stageBackgroundCssVars("xiaofeng", state)["--stage-bg-opacity"]).toBe("0.65");
        // 旧外观背景 helper 不再存在；独立窗不再读 Appearance/RuntimeInfo。
        const proto = readSrc("live2d/mirror/mirror-protocol.ts");
        expect(proto).not.toContain("mirrorBackdrop");
        expect(proto).not.toContain("Appearance");
        const mirrorWin = readSrc("live2d/mirror/mirror-window.ts");
        expect(mirrorWin).toContain("StageBackground()");
        expect(mirrorWin).toContain("stageBackdropStyle");
        expect(mirrorWin).not.toContain("AppService.Appearance");
        expect(mirrorWin).not.toContain("RuntimeInfo");
    });

    it("Go 侧：舞台背景独立图库/配置/路由；旧 bg 路径与 PickLive2DBackground 仍不复存在；外观接口保留", () => {
        const stageGo = readRoot("live2d_stage_bg.go");
        // 独立目录与配置（不是 appearance 的 entity/appearance / appearance.json）。
        expect(stageGo).toContain('stageBgDirName    = "live2d-bg"');
        expect(stageGo).toContain('stageBgConfigName = "live2d_bg.json"');
        expect(stageGo).toContain('stageBgRoute      = "/stage-bg/"');
        expect(stageGo).toContain("decodeBackgroundDataURL");
        expect(stageGo).toContain("clampOpacity");
        expect(stageGo).toContain("maxGalleryImages");
        // 复用校验但绝不写 appearance 的目录/配置。
        expect(stageGo).not.toContain("appearanceDir(");
        expect(stageGo).not.toContain("appearanceConfigPath(");
        expect(stageGo).not.toContain("saveAppearance(");
        expect(stageGo).not.toContain("loadAppearance(");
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
        // 新接口在绑定里；旧外观背景仍由内核 /background 提供（两条路互不替代）。
        for (const fn of ["StageBackground", "StageBackgroundGallery", "SaveStageBackground", "UseStageBackground", "DeleteStageBackground", "SetStageBackgroundOpacity"]) {
            expect(appSvc).toContain(`export function ${fn}(`);
        }
        expect(readRoot("kernel.go")).toContain('mux.HandleFunc("/background", k.handleBackground)');
        const mainGo = readRoot("main.go");
        expect(mainGo).toContain("serveStageBackgroundFiles(svc.store.Root)");
        expect(mainGo).toContain("if strings.HasPrefix(r.URL.Path, stageBgRoute)");
    });
});

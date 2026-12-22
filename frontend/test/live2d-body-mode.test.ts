import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {
    BODY_MODES,
    BODY_MODE_HINT,
    BODY_MODE_OPTIONS,
    bodyModeLabel,
    bodyModeMarkup,
    createBodyModeController,
    isBodyMode,
    normalizeBodyMode,
    type BodyMode,
    type BodyModeSnapshot,
} from "../src/panel/live2d-page/body-mode";

const srcRoot = fileURLToPath(new URL("../src", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const readSrc = (rel: string) => readFileSync(join(srcRoot, rel), "utf8");
const readRoot = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");
const css = readFileSync(fileURLToPath(new URL("../public/style.css", import.meta.url)), "utf8");

const fnv1a = (text: string): number => {
    let hash = 0x811c9dc5;
    for (const byte of Buffer.from(text, "utf8")) {
        hash ^= byte;
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
};

const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (err: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return {promise, resolve, reject};
};

describe("机体（自动机 / 主动机）文案与按钮标记", () => {
    it("两机常量：auto=自动机、active=主动机；规范值与坏值兜底", () => {
        expect([...BODY_MODES]).toEqual(["auto", "active"]);
        expect(BODY_MODE_OPTIONS.map((o) => [o.id, o.label])).toEqual([["auto", "自动机"], ["active", "主动机"]]);
        expect(normalizeBodyMode("auto")).toBe("auto");
        expect(normalizeBodyMode(" ACTIVE ")).toBe("active");
        expect(normalizeBodyMode("weird")).toBe("auto");
        expect(normalizeBodyMode(undefined)).toBe("auto");
        expect(normalizeBodyMode(null, "active")).toBe("active");
        expect(normalizeBodyMode(1)).toBe("auto");
        expect(isBodyMode("auto")).toBe(true);
        expect(isBodyMode("active")).toBe(true);
        expect(isBodyMode("AUTO")).toBe(false);
        expect(bodyModeLabel("active")).toBe("主动机");
        expect(bodyModeLabel("bad")).toBe("自动机");
    });

    it("初始 auto：两按钮、自动机高亮/aria-pressed=true、当前状态明确；active 时反过来", () => {
        const auto = bodyModeMarkup({mode: "auto"});
        expect([...auto.matchAll(/data-l2d-body-mode="(auto|active)"/g)].map((m) => m[1])).toEqual(["auto", "active"]);
        expect(auto.match(/<button /g)).toHaveLength(2);
        expect(auto).toContain('role="group" aria-label="机体：自动机 / 主动机"');
        expect(auto).toContain('class="l2d-profile-btn l2d-body-mode-btn is-active" data-l2d-body-mode="auto" aria-pressed="true"');
        expect(auto).toContain('class="l2d-profile-btn l2d-body-mode-btn" data-l2d-body-mode="active" aria-pressed="false"');
        expect(auto).toContain(">自动机</button>");
        expect(auto).toContain(">主动机</button>");
        expect(auto).toContain('data-l2d-body-mode-current aria-live="polite">当前：自动机<');
        expect(auto).toContain('data-l2d-body-mode-error role="alert" hidden');
        expect(auto).toContain(BODY_MODE_HINT);

        const active = bodyModeMarkup({mode: "active"});
        expect(active).toContain('class="l2d-profile-btn l2d-body-mode-btn is-active" data-l2d-body-mode="active" aria-pressed="true"');
        expect(active).toContain('class="l2d-profile-btn l2d-body-mode-btn" data-l2d-body-mode="auto" aria-pressed="false"');
        expect(active).toContain("当前：主动机");
        // 高亮类与 aria-pressed 同步：只允许一个选中。
        expect(active.match(/is-active/g)).toHaveLength(1);
        expect(active.match(/aria-pressed="true"/g)).toHaveLength(1);
    });

    it("pending：两按钮禁用 + aria-busy；错误：显示在 role=alert 且转义", () => {
        const pending = bodyModeMarkup({mode: "active", pending: true});
        expect(pending).toContain('aria-busy="true"');
        expect(pending.match(/ disabled>/g)).toHaveLength(2);
        expect(pending).toContain("当前：主动机");

        const failed = bodyModeMarkup({mode: "auto", error: '切换机体失败：<script>"坏"</script>'});
        expect(failed).toContain('data-l2d-body-mode-error role="alert">');
        expect(failed).not.toContain('data-l2d-body-mode-error role="alert" hidden');
        expect(failed).toContain("切换机体失败：&lt;script&gt;&quot;坏&quot;&lt;/script&gt;");
        expect(failed).not.toContain("<script>");
    });
});

describe("机体控制器：读回恢复 / 点击切换 / 失败回退", () => {
    const errors: string[] = [];
    const onError = (message: string) => errors.push(message);

    it("进入/重绘/重开先 load 读 BodyMode：active 恢复高亮；再次 load 跟随后端最新值", async () => {
        let backend: BodyMode = "active";
        let reads = 0;
        const c = createBodyModeController({read: async () => (reads++, backend), write: async () => undefined, onError});
        expect(c.snapshot()).toEqual({mode: "auto", pending: false, error: ""});
        await c.load();
        expect(reads).toBe(1);
        expect(c.snapshot()).toEqual({mode: "active", pending: false, error: ""});
        // 重新进入页面/重开 → 新建控制器再读；重绘 → 同一控制器再 load。
        backend = "auto";
        await c.load();
        expect(reads).toBe(2);
        expect(c.snapshot().mode).toBe("auto");
        backend = "active";
        const reopened = createBodyModeController({read: async () => backend, write: async () => undefined, onError});
        await reopened.load();
        expect(reopened.snapshot().mode).toBe("active");
    });

    it("读取失败：保留当前显示（首次为 auto 默认），显示错误；恢复后可读到 active 并清错误", async () => {
        let fail = true;
        const c = createBodyModeController({
            read: async () => {
                if (fail) throw new Error("后端没起");
                return "active";
            },
            write: async () => undefined,
            onError,
        });
        await c.load();
        expect(c.snapshot().mode).toBe("auto");
        expect(c.snapshot().error).toContain("读取机体失败");
        expect(c.snapshot().error).toContain("后端没起");
        expect(errors.at(-1)).toContain("读取机体失败");
        fail = false;
        await c.load();
        expect(c.snapshot()).toEqual({mode: "active", pending: false, error: ""});
    });

    it("点击主动机：先 pending（仍显示旧模式），SetBodyMode 成功后读回并高亮 active", async () => {
        let backend: BodyMode = "auto";
        const writes: string[] = [];
        let reads = 0;
        const c = createBodyModeController({
            read: async () => (reads++, backend),
            write: async (mode) => {
                writes.push(mode);
                backend = mode;
            },
            onError,
        });
        await c.load();
        const events: BodyModeSnapshot[] = [];
        c.subscribe((s) => events.push(s));
        const ok = await c.select("active");
        expect(ok).toBe(true);
        expect(writes).toEqual(["active"]);
        expect(reads).toBe(2); // 初始 load + 切换后刷新
        expect(c.snapshot()).toEqual({mode: "active", pending: false, error: ""});
        // pending 期间不能先假装切成功：先出现 pending=true 且 mode 仍 auto。
        expect(events.some((s) => s.pending && s.mode === "auto")).toBe(true);
        expect(events.at(-1)).toEqual({mode: "active", pending: false, error: ""});
        // 点已选中的模式：不重复写后端。
        expect(await c.select("active")).toBe(true);
        expect(writes).toEqual(["active"]);
    });

    it("SetBodyMode 失败：显示错误、旧模式高亮不变、无 pending 残留；可重试成功", async () => {
        let backend: BodyMode = "auto";
        let failWrite = true;
        const writes: string[] = [];
        const c = createBodyModeController({
            read: async () => backend,
            write: async (mode) => {
                writes.push(mode);
                if (failWrite) throw new Error("RuntimeError: 后端拒绝");
                backend = mode;
            },
            onError,
        });
        await c.load();
        const events: BodyModeSnapshot[] = [];
        c.subscribe((s) => events.push(s));
        const ok = await c.select("active");
        expect(ok).toBe(false);
        expect(writes).toEqual(["active"]);
        expect(c.snapshot().mode).toBe("auto");
        expect(c.snapshot().pending).toBe(false);
        expect(c.snapshot().error).toContain("切换机体失败");
        expect(c.snapshot().error).toContain("后端拒绝");
        expect(errors.at(-1)).toBe(c.snapshot().error);
        // 任何一次通知都不能出现“旧状态没变却把 active 高亮”的假成功。
        expect(events.every((s) => s.mode === "auto")).toBe(true);
        expect(events.at(-1)).toEqual(c.snapshot());
        // 重试成功 → 高亮 active、错误清除。
        failWrite = false;
        expect(await c.select("active")).toBe(true);
        expect(c.snapshot()).toEqual({mode: "active", pending: false, error: ""});
    });

    it("写成功但读回仍是旧值：以后端读回为准（不假装切成功）；读回失败：按已确认的写入值显示", async () => {
        // 后端“假成功”：SetBodyMode 返回 OK，但 BodyMode 仍返回 auto。
        const c = createBodyModeController({read: async () => "auto", write: async () => undefined, onError});
        await c.load();
        expect(await c.select("active")).toBe(true);
        expect(c.snapshot()).toEqual({mode: "auto", pending: false, error: ""});

        // 写成功、随后读回抛错：写入已被确认，按 active 显示（不回退到旧 auto 造成假失败）。
        let firstRead = true;
        const c2 = createBodyModeController({
            read: async () => {
                if (firstRead) {
                    firstRead = false;
                    return "auto";
                }
                throw new Error("读回失败");
            },
            write: async () => undefined,
            onError,
        });
        await c2.load();
        expect(await c2.select("active")).toBe(true);
        expect(c2.snapshot()).toEqual({mode: "active", pending: false, error: ""});
    });

    it("pending 期间重复点击被忽略（只发一次 SetBodyMode）；非法值不写后端", async () => {
        const d = deferred<void>();
        const writes: string[] = [];
        let backend: BodyMode = "auto";
        const c = createBodyModeController({
            read: async () => backend,
            write: async (mode) => {
                writes.push(mode);
                await d.promise;
                backend = mode;
            },
            onError,
        });
        await c.load();
        const first = c.select("active");
        await Promise.resolve();
        await Promise.resolve();
        expect(c.snapshot().pending).toBe(true);
        expect(await c.select("auto")).toBe(false);
        expect(await c.select("weird")).toBe(false);
        expect(writes).toEqual(["active"]);
        d.resolve();
        expect(await first).toBe(true);
        expect(c.snapshot()).toEqual({mode: "active", pending: false, error: ""});
    });

    it("旧 load 的迟到结果不会覆盖更新的切换结果", async () => {
        const first = deferred<unknown>();
        let readNo = 0;
        const c = createBodyModeController({
            read: async () => {
                readNo += 1;
                return readNo === 1 ? first.promise : "active";
            },
            write: async () => undefined,
            onError,
        });
        const loading = c.load();
        expect(await c.select("active")).toBe(true);
        expect(c.snapshot().mode).toBe("active");
        first.resolve("auto"); // 旧 load 迟到
        await loading;
        expect(c.snapshot()).toEqual({mode: "active", pending: false, error: ""});
    });

    it("切换失败后再点当前（旧）模式：清掉错误提示，不重复写后端", async () => {
        const writes: string[] = [];
        const c = createBodyModeController({
            read: async () => "auto",
            write: async (mode) => {
                writes.push(mode);
                throw new Error("boom");
            },
            onError,
        });
        await c.load();
        await c.select("active");
        expect(c.snapshot().error).not.toBe("");
        expect(await c.select("auto")).toBe(true);
        expect(c.snapshot()).toEqual({mode: "auto", pending: false, error: ""});
        expect(writes).toEqual(["active"]);
    });
});

describe("机体 UI 接线与绑定契约（不依赖真实 Wails）", () => {
    it("bindings 手写 BodyMode/SetBodyMode：string/void、ID 与 main.AppService.* FNV 一致", () => {
        const bindings = readRoot("frontend/bindings/betteraibridge/appservice.ts");
        expect(bindings).toMatch(/export function BodyMode\(\): \$CancellablePromise<string> \{\s*return \$Call\.ByID\(869876277\);\s*\}/);
        expect(fnv1a("main.AppService.BodyMode")).toBe(869876277);
        expect(bindings).toContain(`$Call.ByID(${fnv1a("main.AppService.BodyMode")})`);
        expect(bindings).toMatch(/export function SetBodyMode\(mode: string\): \$CancellablePromise<void> \{\s*return \$Call\.ByID\(2838945237, mode\);\s*\}/);
        expect(fnv1a("main.AppService.SetBodyMode")).toBe(2838945237);
        expect(bindings).toContain(`$Call.ByID(${fnv1a("main.AppService.SetBodyMode")}, mode)`);
    });

    it("mount：默认调 AppService.BodyMode / SetBodyMode，先 load 恢复；aria-pressed/高亮/禁用/错误/提示接线齐全", () => {
        const mount = readSrc("panel/live2d-page/mount/body-mode.ts");
        expect(mount).toContain("side.insertBefore(box, side.querySelector(\".l2d-actions\"))");
        expect(mount).toContain("box.dataset.bodyModeBox");
        expect(mount).toContain("bodyModeMarkup(");
        expect(mount).toContain("controller.subscribe(paint)");
        expect(mount).toContain("void controller.load();");
        expect(mount).toContain("void controller.select(btn.dataset.l2dBodyMode)");
        expect(mount).toContain("AppService.BodyMode()");
        expect(mount).toContain("AppService.SetBodyMode(mode)");
        expect(mount).toContain("onError: (message) => notify(message)");
        expect(mount).toContain("toast");
        expect(mount).toContain("btn.setAttribute(\"aria-pressed\", on ? \"true\" : \"false\")");
        expect(mount).toContain("btn.classList.toggle(\"is-active\", on)");
        expect(mount).toContain("btn.disabled = snapshot.pending");
        expect(mount).toContain("row.setAttribute(\"aria-busy\", snapshot.pending ? \"true\" : \"false\")");
        expect(mount).toContain("errorEl.hidden = !snapshot.error");
        expect(mount).toContain("errorEl.textContent = snapshot.error");
        // 纯逻辑不反向依赖 Wails / bindings。
        const helper = readSrc("panel/live2d-page/body-mode.ts");
        expect(helper).not.toContain("bindings/betteraibridge");
        expect(helper).not.toContain("@wailsio/runtime");
        expect(helper).not.toContain("document.");
        // 错误/状态都有无障碍语义；说明不带条件提示（由后端负责）。
        expect(mount).toContain("bodyModeMarkup");
        expect(helper).toContain('role="group" aria-label="机体：自动机 / 主动机"');
        expect(helper).toContain("aria-live=\"polite\"");
        expect(helper).toContain('role="alert"');
    });

    it("live2d.ts：机体挂在三档下面、提线上面；原有三档/提线/显示/独立窗接线仍在", () => {
        const live2d = readSrc("panel/live2d.ts");
        expect(live2d).toContain('import {mountBodyModeSwitch} from "./live2d-page/mount/body-mode"');
        const profileAt = live2d.indexOf("mountProfileSwitch({side, target, getStage: () => live2dStage})");
        const modeAt = live2d.indexOf("mountBodyModeSwitch({side})");
        const tetherAt = live2d.indexOf("mountTetherControls({");
        expect(profileAt).toBeGreaterThan(0);
        expect(modeAt).toBeGreaterThan(profileAt);
        expect(tetherAt).toBeGreaterThan(modeAt);
        expect(live2d).toContain("mountLive2DWindowControls");
        expect(live2d).toContain("mountViewControls");
        expect(live2d).toContain("onManualWiring: () => openWiring(info)");
        expect(live2d).toContain("onAutoWiring: () => openCalib(info, {fresh: true, withAI: true})");
        expect(live2d).toContain("onViewCalib: () => openCalib(info)");
        // 独立窗/镜像核心不卷入两机切换。
        for (const rel of ["live2d/mirror-window.ts", "live2d/mirror-render.ts", "panel/live2d-page/mirror-publisher.ts"]) {
            expect(readSrc(rel)).not.toMatch(/BodyMode|SetBodyMode|body-mode/);
        }
    });

    it("样式复用档位胶囊与高亮：两列布局、禁用/错误/说明样式", () => {
        expect(css).toContain(".l2d-profile-btn.is-active");
        expect(css).toMatch(/\.l2d-body-mode-row\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
        expect(css).toContain(".l2d-body-mode-current");
        expect(css).toContain(".l2d-body-mode-btn[disabled]");
        expect(css).toContain(".l2d-body-mode-error");
        expect(readSrc("panel/live2d-page/body-mode.ts")).toContain("l2d-profile-btn l2d-body-mode-btn");
    });
});

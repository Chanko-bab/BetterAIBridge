import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {
    clampWindowPosition,
    dragWindowPosition,
    isAltDragStart,
    type WorkAreaRect,
} from "../src/live2d/window-drag";
import {
    isMirrorFrame,
    parseMirrorFrame,
    type MirrorFrame,
} from "../src/live2d/mirror-protocol";
import {mirrorPlacement, MIRROR_FIT_RATIO} from "../src/live2d/mirror-render";
import {readCoreParams, writeCoreParams} from "../src/live2d/params-snapshot";
import {createMirrorPublisher} from "../src/panel/live2d-page/mirror-publisher";

const srcRoot = fileURLToPath(new URL("../src", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const readSrc = (rel: string) => readFileSync(join(srcRoot, rel), "utf8");
const readRoot = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");
const css = readFileSync(fileURLToPath(new URL("../public/style.css", import.meta.url)), "utf8");
/** 源码契约只看代码：去掉整行/块注释，避免说明里提到旧名字被误伤。 */
const stripComments = (text: string): string =>
    text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const primary: WorkAreaRect = {x: 0, y: 0, width: 1920, height: 1040};

describe("O-09 独立窗拖动：只认 Alt + 左键，落点不越界", () => {
    it("只有 Alt + 鼠标左键才是拖窗；普通左键/中键/右键/无 Alt 都不是", () => {
        expect(isAltDragStart({button: 0, altKey: true})).toBe(true);
        expect(isAltDragStart({button: 0, altKey: false})).toBe(false);
        expect(isAltDragStart({button: 0})).toBe(false);
        expect(isAltDragStart({button: 1, altKey: true})).toBe(false);
        expect(isAltDragStart({button: 2, altKey: true})).toBe(false);
    });

    it("普通左键（无 Alt）不动窗口；Alt+左键按屏幕坐标位移，窗口内 client 坐标不参与", () => {
        const start = {winX: 400, winY: 300, pointerX: 900, pointerY: 500};
        expect(dragWindowPosition(start, {x: 940, y: 530}, 360, 520, [primary])).toEqual({x: 440, y: 330});
        // 反向拖也按屏幕位移；窗口移动时指针 screenX 仍连续（clientX 会因窗口跟着走而失真）。
        expect(dragWindowPosition(start, {x: 850, y: 480}, 360, 520, [primary])).toEqual({x: 350, y: 280});
    });

    it("拖到边缘/屏幕外会被夹回工作区；窗口比屏幕大也贴左上角，保证可抓回", () => {
        expect(clampWindowPosition(-500, -300, 360, 520, [primary])).toEqual({x: 0, y: 0});
        expect(clampWindowPosition(5000, 5000, 360, 520, [primary])).toEqual({x: 1560, y: 520});
        expect(clampWindowPosition(500, 500, 3000, 3000, [primary])).toEqual({x: 0, y: 0});
        expect(clampWindowPosition(12, 34, 360, 520, [])).toEqual({x: 12, y: 34});
        const drag = dragWindowPosition({winX: 100, winY: 100, pointerX: 0, pointerY: 0}, {x: -9999, y: -9999}, 360, 520, [primary]);
        expect(drag).toEqual({x: 0, y: 0});
    });

    it("多屏（左屏负坐标）：拖到哪块屏就夹进哪块工作区，不会丢到不可恢复处", () => {
        const areas: WorkAreaRect[] = [primary, {x: -1920, y: 0, width: 1920, height: 1040}];
        expect(clampWindowPosition(-900, 100, 360, 520, areas)).toEqual({x: -900, y: 100});
        expect(clampWindowPosition(-2100, 100, 360, 520, areas)).toEqual({x: -1920, y: 100});
        expect(clampWindowPosition(-100, 100, 360, 520, areas)).toEqual({x: 0, y: 100});
        expect(clampWindowPosition(5000, 5000, 360, 520, areas)).toEqual({x: 1560, y: 520});
    });
});

describe("O-09 镜像协议与布局", () => {
    it("帧校验：slug/参数数组 finite/view 三数齐全才收", () => {
        const ok: MirrorFrame = {
            type: "frame", slug: "xiaofeng", seq: 1, params: [0.1, -0.2, 1],
            view: {scale: 1, offsetX: 0, offsetY: 0},
        };
        expect(isMirrorFrame(ok, "xiaofeng")).toBe(true);
        expect(isMirrorFrame(ok)).toBe(true);
        expect(isMirrorFrame(ok, "other")).toBe(false);
        expect(isMirrorFrame({...ok, params: [0.1, Number.NaN]})).toBe(false);
        expect(isMirrorFrame({...ok, view: {scale: 1, offsetX: 0}})).toBe(false);
        expect(isMirrorFrame({type: "mirror-hello", slug: "xiaofeng"})).toBe(false);
        expect(isMirrorFrame(null)).toBe(false);
    });

    it("宿主中转载荷：对象/JSON 字符串都可解析，坏 JSON、错误 slug、缺字段一律拒收", () => {
        const ok: MirrorFrame = {
            type: "frame", slug: "xiaofeng", seq: 7, params: [0.1, -0.2, 1],
            view: {scale: 1.2, offsetX: 3, offsetY: -4},
        };
        expect(parseMirrorFrame(JSON.stringify(ok), "xiaofeng")).toEqual(ok);
        expect(parseMirrorFrame(ok, "xiaofeng")).toEqual(ok);
        expect(parseMirrorFrame(JSON.stringify(ok), "other")).toBeNull();
        expect(parseMirrorFrame("{not json", "xiaofeng")).toBeNull();
        expect(parseMirrorFrame("", "xiaofeng")).toBeNull();
        expect(parseMirrorFrame(null, "xiaofeng")).toBeNull();
        expect(parseMirrorFrame({...ok, view: {scale: 1, offsetX: 0}}, "xiaofeng")).toBeNull();
    });

    it("镜像布局：contain*0.94 适配窗口，底边对齐并叠「大小/左右/上下」；不越界到非法值", () => {
        const p = mirrorPlacement({windowWidth: 360, windowHeight: 520, baseWidth: 720, baseHeight: 1040, view: {scale: 1, offsetX: 0, offsetY: 0}});
        expect(p.scale).toBeCloseTo(0.5 * MIRROR_FIT_RATIO, 6);
        expect(p.x).toBe(180);
        expect(p.y).toBe(520);
        const zoom = mirrorPlacement({windowWidth: 360, windowHeight: 520, baseWidth: 720, baseHeight: 1040, view: {scale: 1.5, offsetX: 20, offsetY: -10}});
        expect(zoom.scale).toBeCloseTo(0.5 * MIRROR_FIT_RATIO * 1.5, 6);
        expect(zoom.x).toBe(200);
        expect(zoom.y).toBe(510);
        const bad = mirrorPlacement({windowWidth: 0, windowHeight: 0, baseWidth: 0, baseHeight: 0, view: {scale: Number.NaN, offsetX: Number.NaN, offsetY: 9999}});
        expect(Number.isFinite(bad.scale)).toBe(true);
        expect(bad.x).toBe(0.5);
        expect(bad.y).toBe(101);
    });

    it("参数快照读写：全参数按下标对应；数量不符整帧忽略；缺 byIndex 时回退 byId", () => {
        const values = [0.1, 0.2, -0.3];
        const core = {
            getParameterCount: () => values.length,
            getParameterValueByIndex: (i: number) => values[i],
            setParameterValueByIndex: (i: number, v: number) => {
                values[i] = v;
            },
        };
        expect(readCoreParams(core)).toEqual([0.1, 0.2, -0.3]);
        expect(writeCoreParams(core, [1, 2, 3])).toBe(true);
        expect(values).toEqual([1, 2, 3]);
        expect(writeCoreParams(core, [1, 2])).toBe(false);
        expect(values).toEqual([1, 2, 3]);

        const byId: Record<string, number> = {A: 1, B: 2};
        const ids = ["A", "B"];
        const fallbackCore = {
            getParameterCount: () => ids.length,
            getParameterId: (i: number) => ids[i],
            getParameterValueById: (id: unknown) => byId[String(id)],
            setParameterValueById: (id: unknown, v: number) => {
                byId[String(id)] = v;
            },
        };
        expect(readCoreParams(fallbackCore)).toEqual([1, 2]);
        expect(writeCoreParams(fallbackCore, [7, 8])).toBe(true);
        expect(byId).toEqual({A: 7, B: 8});
        expect(readCoreParams(null)).toEqual([]);
        expect(writeCoreParams(core, null)).toBe(false);
    });

    it("发布端把最终参数帧交给宿主中转；一次只一帧在途，忙时丢中间帧，detach摘sink，失败可上报", async () => {
        const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
        const sent: Array<{slug: string; payload: string}> = [];
        const resolvers: Array<() => void> = [];
        const errors: string[] = [];
        let sink: ((params: number[]) => void) | null = null;
        let cleared = 0;
        const fakeStage = {
            setDisplayFrameSink(cb: ((params: number[]) => void) | null) {
                sink = cb;
                if (!cb) cleared += 1;
            },
            currentView() {
                return {scale: 1.25, offsetX: 3, offsetY: -4, idleMotion: true};
            },
        };
        const publisher = createMirrorPublisher({
            slug: "xiaofeng",
            publishFrame: (payload) => {
                sent.push({slug: "xiaofeng", payload});
                return new Promise<void>((resolve) => resolvers.push(resolve));
            },
            onError: (message) => errors.push(message),
        });
        publisher.attach(fakeStage);
        expect(publisher.active).toBe(true);
        expect(sink).toBeTypeOf("function");
        sink!([1, 2, 3]);
        expect(sent).toHaveLength(1);
        expect(JSON.parse(sent[0].payload)).toMatchObject({
            type: "frame", slug: "xiaofeng", seq: 1, params: [1, 2, 3],
            view: {scale: 1.25, offsetX: 3, offsetY: -4},
        });
        // 上一帧在途：不堆积/不并发；跳过的帧计数便于诊断。
        sink!([9, 9]);
        expect(sent).toHaveLength(1);
        expect(publisher.dropped).toBe(1);
        resolvers.shift()!();
        await flush();
        sink!([4, 5, 6]);
        expect(sent).toHaveLength(2);
        expect(JSON.parse(sent[1].payload)).toMatchObject({seq: 2, params: [4, 5, 6]});
        resolvers.shift()!();
        await flush();
        expect(publisher.lastSeq).toBe(2);
        expect(errors).toEqual([]);

        publisher.detach();
        expect(sink).toBeNull();
        expect(cleared).toBe(1);
        expect(publisher.active).toBe(false);
        sink?.([7]);
        expect(sent).toHaveLength(2);
        publisher.dispose();

        let failingSink: ((params: number[]) => void) | null = null;
        const failing = createMirrorPublisher({
            slug: "xiaofeng",
            publishFrame: () => {
                throw new Error("host relay down");
            },
            onError: (message) => errors.push(message),
        });
        failing.attach({
            setDisplayFrameSink(cb: ((params: number[]) => void) | null) { failingSink = cb; },
            currentView: () => ({scale: 1, offsetX: 0, offsetY: 0, idleMotion: true}),
        });
        failingSink!([1]);
        await flush();
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain("host relay down");
        failing.dispose();
    });
});

describe("O-09 唯一运行时与安全生命周期（源码契约）", () => {
    const mirrorWindow = readSrc("live2d/mirror-window.ts");
    const mirrorRender = readSrc("live2d/mirror-render.ts");
    const mirrorFiles = [
        mirrorWindow,
        mirrorRender,
        readSrc("live2d/mirror-protocol.ts"),
        readSrc("live2d/params-snapshot.ts"),
    ];

    it("独立窗端不新建第二个 BodyRuntime/自动机/随机源/情绪轮询", () => {
        for (const text of mirrorFiles) {
            expect(stripComments(text)).not.toMatch(/BodyRuntime|CoordRuntime|DynamicsLayer|ActionScheduler|BodyBridge|createTether|mountLive2DStage|EmotionState|TakePendingActions|setAutoSpirit|setEmotions|setBrainEval|setInterval\([^)]*Emotion/);
        }
        // 独立窗只从宿主中转拿最终帧，原样写参数；模型 canvas 必须真正挂进 host（真机根因）。
        expect(mirrorRender).toContain("beforeModelUpdate");
        expect(mirrorRender).toContain("writeCoreParams");
        expect(mirrorRender).toContain("opts.host.appendChild(canvas)");
        expect(mirrorWindow).toContain("parseMirrorFrame");
        expect(mirrorWindow).toContain('Events.On("live2d:frame"');
        expect(mirrorWindow).toContain("LatestLive2DFrame");
        expect(mirrorWindow).not.toContain("MIRROR_CHANNEL");
        expect(mirrorWindow).toContain("mountMirrorModel");
        // 主窗口侧：发布端只挂 stage 的最终帧 sink（参数帧），不创建任何新运行时。
        const publisher = readSrc("panel/live2d-page/mirror-publisher.ts");
        expect(publisher).toContain("setDisplayFrameSink");
        expect(publisher).toContain("currentView");
        for (const text of [mirrorWindow, mirrorRender, readSrc("live2d/mirror-protocol.ts"), publisher]) {
            expect(stripComments(text)).not.toContain("BroadcastChannel");
        }
        expect(publisher).not.toMatch(/new BodyRuntime|new CoordRuntime|new DynamicsLayer|mountLive2DStage/);
    });

    it("主页面接入：sink 仅独立窗开着时挂；离开页面但独立窗仍开时保持唯一运行时", () => {
        const live2d = readSrc("panel/live2d.ts");
        expect(live2d).toContain("createMirrorPublisher");
        expect(live2d).toContain("mountLive2DWindowControls");
        expect(live2d).toContain("syncMirrorPublishing");
        expect(live2d).toContain("if (mirrorOpen && live2dStage && live2dStage.isReady)");
        expect(live2d).toContain("if (mirrorOpen && live2dStage)");
        expect(live2d).toContain('Events.On("live2d:window"');
        // 独立窗关闭（且已离开页面）才真正停轮询/卸舞台。
        expect(live2d).toContain("const releaseParkedRuntime");
        expect(live2d).toContain("if (!live2dParked || mirrorOpen) return;");
        expect(live2d).toContain("pumpMirrorWhileStalled");
        expect(live2d).toContain("mirrorPump");
        expect(live2d).toContain("document.visibilityState !== \"hidden\" || mirrorOpen");
        const stage = readSrc("live2d-stage.ts");
        expect(stage).toContain("setDisplayFrameSink");
        expect(stage).toContain("readCoreParams");
        expect(stage).toContain("if (writing && displaySink)");
        // 主窗口隐藏/最小化 rAF 停摆：仅当真实帧 >80ms 没来才用同一 internal.update 兜底推进。
        expect(stage).toContain("pumpMirrorWhileStalled");
        expect(stage).toContain("if (now - lastRealFrameAt < 80) return;");
        expect(stage).toContain("manualPump");
        expect(readRoot("main.go")).toContain("--disable-background-timer-throttling");
        expect(readRoot("main.go")).toContain("--disable-backgrounding-occluded-windows");
        expect(readRoot("main.go")).toContain("--disable-renderer-backgrounding");
    });

    it("独立窗窗口：无边框/透明/禁止拖边缩放；Alt+左键拖动 + Wails SetPosition + 保存位置；×/Esc 只关小窗", () => {
        const mainGo = readRoot("main.go");
        // 独立窗创建选项（在 runAgent 里的第二个 WebviewWindowOptions；用 live2d 窗口 URL 定位附近的块）。
        const at = mainGo.indexOf('"/?mode=live2d-mirror&slug="');
        expect(at).toBeGreaterThan(0);
        const block = mainGo.slice(Math.max(0, at - 900), at);
        expect(block).toContain("Frameless:        true");
        expect(block).toContain("DisableResize:    true");
        expect(block).toContain("BackgroundTypeTransparent");
        const hookAt = mainGo.indexOf('debugLog(st, "live2d window: closing hook")');
        expect(hookAt).toBeGreaterThan(0);
        const hookBlock = stripComments(mainGo.slice(hookAt - 900, hookAt + 200));
        expect(hookBlock).not.toContain("app.Quit");
        expect(hookBlock).not.toContain("quitting.Store(true)");
        expect(hookBlock).toContain("live2dWin = nil");
        expect(mainGo).toContain('app.Event.Emit("live2d:window"');
        expect(mirrorWindow).toContain("isAltDragStart(ev)");
        expect(mirrorWindow).toContain("WailsWindow.SetPosition");
        expect(mirrorWindow).toContain("dragWindowPosition");
        expect(mirrorWindow).toContain("GetAll()");
        expect(mirrorWindow).toContain("SaveLive2DWindowRect");
        expect(mirrorWindow).toContain("WailsWindow.Close()");
        expect(mirrorWindow).toContain('ev.key === "Escape"');
        // 不用原生可拖拽区域（否则普通左键也会拖窗）。
        for (const text of [mirrorWindow, mirrorRender]) expect(text).not.toContain("--wails-draggable");
        // 独立窗背景没有默认 bab-bg；无图时 CSS 直接透明（body::before/after 关掉）。
        expect(stripComments(mirrorWindow)).not.toContain("bab-bg");
        expect(stripComments(mirrorRender)).not.toContain("bab-bg");
        expect(css).toMatch(/body\.live2d-mirror-body::before,\s*body\.live2d-mirror-body::after\s*\{\s*display:\s*none/);
        // 开窗瞬间（JS 启动前）也不能闪默认 bab-bg：index.html 按 mode 提前给 <html> 加类，CSS 同步关掉。
        expect(readRoot("frontend/index.html")).toContain('get("mode") === "live2d-mirror"');
        expect(readRoot("frontend/index.html")).toContain("live2d-mirror-doc");
        expect(css).toMatch(/html\.live2d-mirror-doc body::before,\s*html\.live2d-mirror-doc body::after\s*\{\s*display:\s*none/);
        expect(css).toContain(".l2d-mirror-bg");
        expect(css).toContain(".l2d-mirror-close");
    });

    it("窗口入口在右栏底部按钮下方：窗口设置/打开关闭/尺寸/重置位置/提示；三档与提线控制仍在主页面", () => {
        const ui = readSrc("panel/live2d-page/mount/mirror-window.ts");
        expect(ui).toContain("窗口设置");
        expect(ui).toContain("打开独立窗口");
        expect(ui).toContain("关闭独立窗口");
        expect(ui).toContain("data-l2d-window-apply");
        expect(ui).toContain("data-l2d-window-preset");
        expect(ui).toContain("重置位置");
        expect(ui).toContain("Alt + 左键拖动");
        expect(ui).toContain("side.appendChild(box)");
        expect(ui).toContain("OpenLive2DWindow");
        expect(ui).toContain("CloseLive2DWindow");
        expect(ui).toContain("SetLive2DWindowSize");
        expect(ui).toContain("ResetLive2DWindowPosition");
        expect(ui).toContain('Events.On("live2d:window"');
        // 主页面仍是唯一控制入口：三档/提线控件仍在原处，独立窗页面不重做这些。
        const live2d = readSrc("panel/live2d.ts");
        expect(live2d).toContain("mountProfileSwitch");
        expect(live2d).toContain("mountTetherControls");
        for (const text of [mirrorWindow, mirrorRender]) {
            expect(text).not.toContain("mountProfileSwitch");
            expect(text).not.toContain("mountTetherControls");
            expect(text).not.toContain("openWiringModal");
        }
    });

    it("宿主中转闭环：主窗交帧、Go校验缓存广播、独立窗事件订阅+最新帧拉取；不依赖BroadcastChannel", () => {
        const live2d = readSrc("panel/live2d.ts");
        const relay = readRoot("live2d_mirror.go");
        const mainGo = readRoot("main.go");
        expect(live2d).toContain("AppService.PublishLive2DFrame");
        expect(live2d).toContain("AppService.ReportLive2DMirror");
        expect(live2d).toContain("publishFrame:");
        expect(relay).toMatch(/live2DFrameEvent\s*=\s*"live2d:frame"/);
        expect(relay).toContain("func (s *AppService) PublishLive2DFrame(slug, payload string) error");
        expect(relay).toContain("func (s *AppService) LatestLive2DFrame(slug string) string");
        expect(relay).toContain("func (s *AppService) ReportLive2DMirror(slug, status string)");
        expect(relay).toContain("json.Unmarshal");
        expect(relay).toContain("r.emit(payload)");
        // 只在 runAgent 注入中转；开窗清旧帧，关窗钩子再清，避免重开闪上次姿态。
        expect(mainGo).toContain("svc.live2DMirror = newLive2DMirrorRelay(");
        expect(mainGo).toContain("app.Event.Emit(live2DFrameEvent, payload)");
        expect(mainGo).toContain("svc.live2DMirror.clear()");
        // 真实窗位置/透明交给原生窗口选项；独立窗不再铺 appearance 背景或默认 bab-bg。
        const at = mainGo.indexOf('"/?mode=live2d-mirror&slug="');
        const block = mainGo.slice(Math.max(0, at - 1000), at);
        expect(block).toContain("InitialPosition:  application.WindowXY");
        expect(block).toContain("BackgroundColour: application.NewRGBA(0, 0, 0, 0)");
        expect(mirrorWindow).not.toContain("AppService.Appearance");
        expect(mirrorWindow).not.toContain("RuntimeInfo");
        expect(mirrorWindow).toContain("stageBackdropStyle");
        expect(mirrorWindow).toContain("FIRST_FRAME_TIMEOUT_MS");
        expect(mirrorWindow).toContain("ReportLive2DMirror");
    });

    it("窗口状态按智能体持久化；关闭独立窗不退出主程序；旧/坏窗口数据可恢复", () => {
        const winGo = readRoot("live2d_window.go");
        expect(winGo).toContain('live2DWindowConfigName    = "live2d_window.json"');
        expect(winGo).toContain('entity", "config"');
        expect(winGo).toContain("clampLive2DWindowSize");
        expect(winGo).toContain("clampLive2DWindowRect");
        expect(winGo).toContain("defaultLive2DWindowRect");
        expect(winGo).toContain("effectiveLive2DWindowRect");
        expect(readRoot("live2d_window_test.go")).toContain("TestLive2DWindowClampMultiScreen");
        // 关闭窗口 / 主程序退出：窗口关闭钩子只保存+清引用+广播，不调用 Quit；主程序 Quit 时才统一收窗。
        const appGo = readRoot("appservice.go");
        expect(appGo).toContain("func (s *AppService) OpenLive2DWindow() error");
        expect(appGo).toContain("func (s *AppService) CloseLive2DWindow() error");
        expect(appGo).toContain("func (s *AppService) SetLive2DWindowSize(width, height int) error");
        expect(appGo).toContain("func (s *AppService) ResetLive2DWindowPosition() error");
        expect(readSrc("selector/context.ts")).toContain('"live2d-mirror"');
        expect(readSrc("main.ts")).toContain("renderLive2DMirrorWindow");
    });
});

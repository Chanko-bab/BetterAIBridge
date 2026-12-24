import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {existsSync, readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {
    WIRING_HOLD_MS,
    WIRING_TEXT,
    createWiringOverlay,
    type WiringOverlayPhase,
} from "../src/panel/live2d-page/wiring-overlay";
import {
    PROFILE_LABELS,
    currentBodyProfile,
    defaultBodyProfile,
    isBodyProfile,
    loadStoredProfile,
    profileStorageKey,
    saveStoredProfile,
    selectBodyProfile,
    syncStoredProfile,
} from "../src/panel/live2d-page/profile";
import type {ProfileName} from "../src/emotion-visual/tether/dynamics/types";

const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), "utf8");
const pub = (rel: string) => readFileSync(fileURLToPath(new URL(`../public/${rel}`, import.meta.url)), "utf8");
const srcExists = (rel: string) => existsSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)));

describe("接线中遮罩状态机（手动接线 / 自动接线 → 接入中...）", () => {
    function harness() {
        let now = 0;
        let seq = 0;
        const timers = new Map<number, {at: number; fn: () => void}>();
        const events: boolean[] = [];
        const overlay = createWiringOverlay({
            holdMs: WIRING_HOLD_MS,
            onChange: (active) => events.push(active),
            schedule: (fn, ms) => {
                const id = ++seq;
                timers.set(id, {at: now + ms, fn});
                return id;
            },
            cancel: (token) => {
                timers.delete(token as number);
            },
        });
        return {
            overlay,
            events,
            timers,
            now: () => now,
            advance(ms: number) {
                now += ms;
                for (const [id, t] of [...timers]) {
                    if (t.at <= now) {
                        timers.delete(id);
                        t.fn();
                    }
                }
            },
        };
    }

    it("口径常量：字幕“接入中...”、保留约 1000ms", () => {
        expect(WIRING_TEXT).toBe("接入中...");
        expect(WIRING_HOLD_MS).toBe(1000);
    });

    it("进入接线 → 立即隐藏；结束（成功/失败/取消）后 1 秒内仍隐藏，满 1 秒才恢复", () => {
        const h = harness();
        expect(h.overlay.phase).toBe("idle");
        expect(h.overlay.active).toBe(false);
        h.overlay.begin();
        expect(h.overlay.phase).toBe("wiring");
        expect(h.overlay.active).toBe(true);
        expect(h.events).toEqual([true]);

        h.overlay.end();
        expect(h.overlay.phase).toBe("lingering");
        expect(h.overlay.active).toBe(true);
        expect(h.timers.size).toBe(1);
        h.advance(999);
        expect(h.overlay.active).toBe(true);
        expect(h.events).toEqual([true]);
        h.advance(1);
        expect(h.overlay.phase).toBe("idle");
        expect(h.overlay.active).toBe(false);
        expect(h.events).toEqual([true, false]);
        expect(h.timers.size).toBe(0);
    });

    it("结束后的 1 秒保留期内再次接线：取消恢复，继续遮挡到下一次结束", () => {
        const h = harness();
        h.overlay.begin();
        h.overlay.end();
        h.advance(400);
        h.overlay.begin();
        expect(h.overlay.phase).toBe("wiring");
        expect(h.events).toEqual([true]);
        expect(h.timers.size).toBe(0);
        h.advance(2000);
        expect(h.overlay.active).toBe(true);
        h.overlay.end();
        h.advance(999);
        expect(h.overlay.active).toBe(true);
        h.advance(1);
        expect(h.overlay.active).toBe(false);
        expect(h.events).toEqual([true, false]);
    });

    it("重复 begin / 未进入时 end / 重复 end 都幂等，不会叠加定时或误恢复", () => {
        const h = harness();
        h.overlay.end();
        expect(h.overlay.phase).toBe("idle");
        expect(h.events).toEqual([]);
        expect(h.timers.size).toBe(0);

        h.overlay.begin();
        h.overlay.begin();
        expect(h.events).toEqual([true]);
        h.overlay.end();
        h.overlay.end();
        expect(h.timers.size).toBe(1);
        h.advance(1000);
        expect(h.overlay.active).toBe(false);
        expect(h.events).toEqual([true, false]);
    });

    it("离开页面/重绘 dispose：立即撤遮罩并清掉未到期定时，不会再回调恢复", () => {
        const h = harness();
        h.overlay.begin();
        h.overlay.end();
        h.advance(300);
        h.overlay.dispose();
        expect(h.overlay.phase).toBe("idle");
        expect(h.overlay.active).toBe(false);
        expect(h.timers.size).toBe(0);
        expect(h.events).toEqual([true, false]);
        h.overlay.dispose();
        h.advance(5000);
        expect(h.events).toEqual([true, false]);

        // 接线中直接离开：同样立刻恢复，定时器不存在。
        h.overlay.begin();
        expect(h.overlay.active).toBe(true);
        h.overlay.dispose();
        expect(h.overlay.active).toBe(false);
        expect(h.timers.size).toBe(0);
        expect(h.events).toEqual([true, false, true, false]);
    });
});

describe("正式三档开关：拟真 / 动漫 / 主播 的持久化与运行时同步", () => {
    let store: Map<string, string>;
    beforeEach(() => {
        store = new Map<string, string>();
        vi.stubGlobal("localStorage", {
            getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
            setItem: (key: string, value: string) => void store.set(key, String(value)),
            removeItem: (key: string) => void store.delete(key),
            clear: () => store.clear(),
            key: (index: number) => [...store.keys()][index] ?? null,
            get length() {
                return store.size;
            },
        });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    function fakeStage(profile: ProfileName = "anime") {
        const calls: ProfileName[] = [];
        let live = profile;
        return {
            calls,
            stage: {
                setDynamicsProfile(next: ProfileName) {
                    calls.push(next);
                    live = next;
                },
                body: () => ({snapshot: () => ({profile: live})}),
            },
        };
    }

    it("三档顺序与中文名：拟真 / 动漫 / 主播；默认档跟随 dynamics.json（anime）", () => {
        expect(PROFILE_LABELS).toEqual([
            ["realistic", "拟真"],
            ["anime", "动漫"],
            ["streamer", "主播"],
        ]);
        expect(defaultBodyProfile()).toBe("anime");
        expect(isBodyProfile("realistic")).toBe(true);
        expect(isBodyProfile("anime")).toBe(true);
        expect(isBodyProfile("streamer")).toBe(true);
        expect(isBodyProfile("other")).toBe(false);
        expect(isBodyProfile(null)).toBe(false);
    });

    it("点击档位：校验 → 持久化 → 调 stage.setDynamicsProfile（body.setProfile + 动态拟真同步）", () => {
        const {calls, stage} = fakeStage();
        expect(selectBodyProfile(stage, "xiaofeng", "streamer")).toBe("streamer");
        expect(calls).toEqual(["streamer"]);
        expect(store.get(profileStorageKey("xiaofeng"))).toBe("streamer");
        expect(loadStoredProfile("xiaofeng")).toBe("streamer");

        // 按智能体目标分开，不串档；没存过的用默认档。
        expect(profileStorageKey("xiaofeng")).not.toBe(profileStorageKey("xiaolan"));
        expect(loadStoredProfile("xiaolan")).toBe("anime");

        expect(selectBodyProfile(stage, "xiaofeng", "realistic")).toBe("realistic");
        expect(calls).toEqual(["streamer", "realistic"]);
        expect(loadStoredProfile("xiaofeng")).toBe("realistic");

        // 未知档位不写盘、不动运行时。
        expect(selectBodyProfile(stage, "xiaofeng", "unknown")).toBeNull();
        expect(selectBodyProfile(stage, "xiaofeng", null)).toBeNull();
        expect(calls).toEqual(["streamer", "realistic"]);
        expect(loadStoredProfile("xiaofeng")).toBe("realistic");
    });

    it("舞台尚未就绪时先存盘；就绪后 syncStoredProfile 把存档补同步到运行时", () => {
        expect(selectBodyProfile(null, "xiaofeng", "streamer")).toBe("streamer");
        expect(loadStoredProfile("xiaofeng")).toBe("streamer");
        const {calls, stage} = fakeStage();
        expect(syncStoredProfile(stage, "xiaofeng")).toBe("streamer");
        expect(calls).toEqual(["streamer"]);
        // 没存过档的目标落到默认档。
        const fresh = fakeStage();
        expect(syncStoredProfile(fresh.stage, "brand-new")).toBe("anime");
        expect(fresh.calls).toEqual(["anime"]);
    });

    it("当前档优先读运行中的身体快照；没有舞台时读存档/默认", () => {
        const {stage} = fakeStage("streamer");
        expect(currentBodyProfile(stage as unknown as Parameters<typeof currentBodyProfile>[0], "xiaofeng")).toBe("streamer");
        expect(currentBodyProfile(null, "xiaofeng")).toBe("anime");
        saveStoredProfile("xiaofeng", "realistic");
        expect(currentBodyProfile(null, "xiaofeng")).toBe("realistic");
        expect(currentBodyProfile({body: () => ({snapshot: () => ({profile: "bogus"})})}, "xiaofeng")).toBe("realistic");
    });
});

describe("立绘页旧调试 UI 清理 / 入口重命名 / 接线遮罩接线（源码契约）", () => {
    const live2d = src("panel/live2d.ts");
    const mountTether = src("panel/live2d-page/mount/tether.ts");
    const mountProfile = src("panel/live2d-page/mount/profile.ts");
    const router = src("panel/router.ts");
    const style = pub("style.css");

    it("O-03：旧调试入口/抽屉/body-debug 模块与样式已删，底层兼容 API 保留", () => {
        expect(srcExists("emotion-visual/debug/body-debug.ts")).toBe(false);
        for (const [name, text] of [
            ["live2d.ts", live2d],
            ["mount/tether.ts", mountTether],
            ["style.css", style],
        ] as const) {
            expect(text, name).not.toContain("参数调试");
            expect(text, name).not.toContain("调试抽屉");
            expect(text, name).not.toContain("皮套动作");
            expect(text, name).not.toContain("参数直调");
            expect(text, name).not.toContain("createBodyDebug");
            expect(text, name).not.toContain("tether-drawer");
            expect(text, name).not.toContain("tether-popover");
            expect(text, name).not.toContain("tether-debug-btn");
            expect(text, name).not.toMatch(/\.bd-/);
        }
        // 保留底层数据与兼容入口（不要为了删 UI 顺手重构）。
        const runtime = src("emotion-visual/body/runtime/runtime.ts");
        const bridge = src("emotion-visual/body/runtime/bridge.ts");
        const stage = src("live2d-stage.ts");
        const catalog = JSON.parse(readFileSync(fileURLToPath(new URL("../../tether/body-catalog.json", import.meta.url)), "utf8")) as {
            spirits: Array<{id: string}>;
            emotionSpirits: Array<{id: string; baseStyle?: string}>;
        };
        expect(runtime).toContain("setSoloLayer(");
        expect(runtime).toContain("resetToRest(");
        expect(bridge).toContain("export function applyBodyCommand");
        expect(bridge).toContain('case "profile"');
        expect(catalog.spirits.some((s) => s.id === "neutral")).toBe(true);
        expect(catalog.emotionSpirits.length).toBeGreaterThan(0);
        expect(catalog.emotionSpirits.every((e) => typeof e.baseStyle === "string" && e.baseStyle.length > 0)).toBe(true);
        expect(stage).toContain("setTetherDof(");
        expect(stage).toContain("onTetherDof(");
        expect(stage).toContain("setDebugVisible(");
        expect(stage).toContain("setBodyPreview(");
    });

    it("O-04：右栏标题改“立绘信息”，左侧导航/页题仍“立绘”；提线栏四动作，底部只留替换/移除/打开文件夹", () => {
        // 右栏三处（加载中 / 空态 / 已安装）都叫“立绘信息”；不再有旧“立绘”右栏标题。
        expect(live2d).not.toMatch(/l2d-side-head">立绘</);
        expect(live2d.match(/l2d-side-head">立绘信息</g)?.length).toBe(3);
        // 左侧导航/页题仍“立绘”。
        expect(router).toContain('["live2d", "立绘"]');
        expect(live2d).not.toContain('["live2d"');

        // 提线栏四动作（手动接线 / 自动接线（原自动探测）/ 查看标定 / 全部归正）。
        expect(mountTether).toContain("手动接线");
        expect(mountTether).toContain("自动接线");
        expect(mountTether).toContain("查看标定");
        expect(mountTether).toContain("全部归正");
        expect(mountTether).not.toContain("自动探测");
        expect(mountTether).toContain("data-l2d-wiring");
        expect(mountTether).toContain("data-l2d-calib");
        expect(mountTether).toContain("data-l2d-calib-view");
        expect(mountTether).toContain("data-tether-reset");
        expect(mountTether).toContain("resetTetherToRest");
        expect(mountTether).toContain("onManualWiring");
        expect(mountTether).toContain("onAutoWiring");
        expect(mountTether).toContain("onViewCalib");
        // 旧接线入口不再留在右侧底部按钮区。
        expect(live2d).not.toContain("data-l2d-wiring");
        expect(live2d).not.toContain("data-l2d-calib");
        expect(live2d).not.toContain("自动探测");

        // 底部只剩 替换 / 移除 / 打开文件夹。
        expect(live2d).toContain("data-l2d-import>替换</button>");
        expect(live2d).toContain("data-l2d-remove>移除</button>");
        expect(live2d).toContain("data-l2d-open>打开文件夹</button>");
        const actions = live2d.slice(
            live2d.indexOf('<button class="btn" data-l2d-import>替换'),
            live2d.indexOf('side.querySelector("[data-l2d-open]")'),
        );
        expect(actions.match(/<button/g)?.length).toBe(3);
    });

    it("O-07：正式立绘页常驻三档控件，标当前档，点击走 selectBodyProfile（setProfile + 持久化）", () => {
        for (const label of ["拟真", "动漫", "主播"]) expect(mountProfile).toContain(label);
        expect(mountProfile).toContain("data-l2d-profile");
        expect(mountProfile).toContain("aria-pressed");
        expect(mountProfile).toContain("is-active");
        expect(mountProfile).toContain("currentBodyProfile");
        expect(mountProfile).toContain("selectBodyProfile");
        expect(mountProfile).toContain("getStage()");
        expect(live2d).toContain("mountProfileSwitch({side, target, getStage: () => live2dStage})");
        expect(live2d).toContain("syncStoredProfile(handle, target)");
        // 其他调试能力不因此新增 UI：正式页里没有旧调试的其它入口。
        expect(live2d).not.toContain("data-bd-");
        expect(style).toContain(".l2d-profile-row");
        expect(style).toContain(".l2d-profile-btn.is-active");
        expect(style).toContain(".l2d-tether-actions");
    });

    it("接线遮罩接线：自动接线/导入自动接线进入 → 结束 recover；手动接线与查看标定不进入；离开/重绘 dispose", () => {
        // 接线遮罩 DOM/样式落在正式页。
        expect(live2d).toContain("createWiringOverlay");
        expect(live2d).toContain("l2d-wiring-overlay");
        expect(live2d).toContain("is-wiring");
        expect(live2d).toContain("WIRING_TEXT");
        expect(style).toContain(".l2d-stage.is-wiring");
        expect(style).toContain(".l2d-wiring-overlay");
        expect(style).toContain(".l2d-wiring-text");

        // 自动接线带生命周期回调；查看标定（无 fresh）与手动接线都不带遮罩。
        expect(live2d).toContain("onManualWiring: () => openWiring(info)");
        expect(live2d).toContain("onAutoWiring: () => openCalib(info, {fresh: true, withAI: true})");
        expect(live2d).toContain("onViewCalib: () => openCalib(info)");
        expect(live2d).toContain("onOpen: () => wiringOverlay.begin()");
        expect(live2d).toContain("onClose: () => wiringOverlay.end()");
        expect(live2d).toContain("...(opts.fresh ? wiringLifecycle : {})");
        expect(live2d).toContain("openWiringModal(info, {stage: () => live2dStage})");
        // 导入后的自动接线（无存档标定）也要显示“接入中…”，并在 finally 收尾。
        expect(live2d).toMatch(/autoWiring\.add\(key\);\s*(?:\/\/[^\n]*\n\s*)*wiringOverlay\.begin\(\)/);
        expect(live2d).toMatch(/autoWire[\s\S]*?finally \{\s*wiringOverlay\.end\(\);/);

        // 两个模态在真正打开/关闭时通知页面。
        const wiring = src("panel/live2d-page/wiring.ts");
        const calib = src("panel/live2d-page/calib.ts");
        const saved = src("panel/live2d-page/calib-saved.ts");
        for (const text of [wiring, calib]) {
            expect(text).toContain("deps.onOpen?.()");
            expect(text).toContain("deps.onClose?.()");
        }
        // 查看标定内部再审“改一行 / 重新标定”：先正常关闭旧模态，再进入接线（重新 begin 会取消 1 秒恢复）。
        expect(saved).toMatch(/close\(\);\s*deps\.openWiring\(info\)/);
        expect(saved).toMatch(/close\(\);\s*deps\.openCalib\(info, \{ fresh: true, withAI: true \}\)/);

        // 离开页面 / 重绘 / 丢弃舞台都要 dispose；离开页面还要收掉可能残留的接线/标定模态。
        expect(live2d.match(/wiringOverlay\.dispose\(\)/g)?.length).toBeGreaterThanOrEqual(3);
        expect(live2d).toContain("closeCalibModals()");
        expect(live2d).toContain("wiringOverlay.dispose();\n        closeCalibModals();");
        // O-09：独立窗仍开时 park 只撤页面级 UI，保留唯一运行时；真正收摊在 releaseParkedRuntime/关闭分支。
        expect(live2d).toContain("if (mirrorOpen && live2dStage)");
        expect(live2d).toMatch(/stopActionPoll\(\);\s*stopEmotionFeed\(\);\s*live2dScheduler\?\.reset\(\);\s*live2dStage\?\.detach\(\);/);
    });

    it("初次进入/退出智能体后再回来：模型加载期间也覆盖“接入中...”，不只是接线时", () => {
        // 还没读到立绘状态的初始占位也用“接入中...”，不是“正在读立绘…”。
        expect(live2d).toContain('<div class="l2d-stage"><p class="l2d-empty">${WIRING_TEXT}</p></div>');
        // attachLive2D 开始加载（is-loading）时进入遮罩；成功/失败都要 end。
        expect(live2d).toMatch(/wiringOverlay\.begin\(\);\s*\n\s*stage\.classList\.add\("is-loading"\);/);
        expect(live2d).toMatch(/stage\.classList\.add\("is-live"\);\s*\n\s*if \(caption\) caption\.textContent = "站立 · 待机";\s*\n\s*wiringOverlay\.end\(\);/);
        expect(live2d).toMatch(/status === "error"[\s\S]{0,260}wiringOverlay\.end\(\);/);
        expect(live2d).toMatch(/catch \(err\) \{[\s\S]{0,280}wiringOverlay\.end\(\);/);
    });
});

import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

const bus = vi.hoisted(() => ({
    handlers: new Map<string, (ev: {data?: unknown}) => void>(),
    on: [] as string[],
    off: [] as string[],
}));
const api = vi.hoisted(() => ({facts: [] as unknown[], kept: [] as unknown[], loadCalls: 0, dismissCalls: 0}));

vi.mock("@wailsio/runtime", () => ({
    Events: {
        On: (name: string, cb: (ev: {data?: unknown}) => void) => {
            bus.on.push(name);
            bus.handlers.set(name, cb);
            return () => {
                bus.off.push(name);
                if (bus.handlers.get(name) === cb) bus.handlers.delete(name);
            };
        },
    },
}));
vi.mock("../../bindings/betteraibridge", () => ({
    AppService: {
        NannyFacts: async () => {
            api.loadCalls += 1;
            return api.facts;
        },
        DismissNannyFacts: async () => {
            api.dismissCalls += 1;
            return api.kept;
        },
    },
}));

import {
    mountNanny,
    nannyCollapsedKey,
    readNannyCollapsed,
    saveNannyCollapsed,
} from "../../src/panel/chat/nanny";

type FakeEl = {
    innerHTML: string;
    textContent: string;
    title: string;
    className: string;
    classes: Set<string>;
    classList: {
        add: (name: string) => void;
        remove: (name: string) => void;
        contains: (name: string) => boolean;
        toggle: (name: string, force?: boolean) => boolean;
    };
    addEventListener: (type: string, fn: (ev?: unknown) => void) => void;
    removeEventListener: (type: string, fn: (ev?: unknown) => void) => void;
    click: () => void;
    listenerCount: (type: string) => number;
};

function fakeEl(): FakeEl {
    const classes = new Set<string>();
    const listeners = new Map<string, Set<(ev?: unknown) => void>>();
    const el: FakeEl = {
        innerHTML: "",
        textContent: "",
        title: "",
        className: "",
        classes,
        classList: {
            add: (name) => void classes.add(name),
            remove: (name) => void classes.delete(name),
            contains: (name) => classes.has(name),
            toggle: (name, force) => {
                const next = force === undefined ? !classes.has(name) : force;
                if (next) classes.add(name);
                else classes.delete(name);
                return next;
            },
        },
        addEventListener: (type, fn) => {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type)!.add(fn);
        },
        removeEventListener: (type, fn) => {
            listeners.get(type)?.delete(fn);
        },
        click: () => {
            for (const fn of [...(listeners.get("click") ?? [])]) fn();
        },
        listenerCount: (type) => listeners.get(type)?.size ?? 0,
    };
    return el;
}

function fakeStorage() {
    const data = new Map<string, string>();
    const api: Storage = {
        get length() {
            return data.size;
        },
        clear: () => data.clear(),
        getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
        key: (index: number) => [...data.keys()][index] ?? null,
        removeItem: (key: string) => {
            data.delete(key);
        },
        setItem: (key: string, value: string) => {
            data.set(key, String(value));
        },
    };
    return {api, data};
}

function mountFor(slug: string, page = "chat") {
    const stage = fakeEl();
    const log = fakeEl();
    const open = fakeEl();
    const abort = new AbortController();
    const dispose = mountNanny(
        stage as unknown as HTMLElement,
        log as unknown as HTMLElement,
        open as unknown as HTMLButtonElement,
        {slug, page, signal: abort.signal},
    );
    return {stage, log, open, abort, dispose};
}

function fireFacts(data: unknown) {
    const handler = bus.handlers.get("nanny:facts");
    expect(handler).toBeTypeOf("function");
    handler!({data});
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("保姆栏折叠状态与监听生命周期（O-02）", () => {
    let storage: ReturnType<typeof fakeStorage>;
    let clearBtn: FakeEl;

    beforeEach(() => {
        bus.handlers.clear();
        bus.on.length = 0;
        bus.off.length = 0;
        api.facts = [];
        api.kept = [];
        api.loadCalls = 0;
        api.dismissCalls = 0;
        storage = fakeStorage();
        clearBtn = fakeEl();
        vi.stubGlobal("localStorage", storage.api);
        vi.stubGlobal("window", {setTimeout: () => 0});
        vi.stubGlobal("document", {
            getElementById: (id: string) => (id === "nanny-clear" ? clearBtn : null),
            querySelector: () => null,
            createElement: () => fakeEl(),
            body: {appendChild: () => undefined},
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("默认展开；收起后按“智能体+页面”保存，同智能体再进恢复，换智能体/页面不串", () => {
        expect(readNannyCollapsed("xiaofeng")).toBe(false);
        expect(nannyCollapsedKey("xiaofeng")).toBe("bab.ui.nannyCollapsed.xiaofeng.chat");
        expect(nannyCollapsedKey("小枫", "chat")).toContain(encodeURIComponent("小枫"));
        expect(nannyCollapsedKey("xiaofeng", "settings")).not.toBe(nannyCollapsedKey("xiaofeng", "chat"));

        const first = mountFor("xiaofeng");
        // 没存过 → 默认展开。
        expect(first.stage.classList.contains("nanny-collapsed")).toBe(false);
        expect(first.open.textContent).toBe("收起");
        expect(first.open.classList.contains("active")).toBe(true);
        expect(storage.data.size).toBe(0);

        first.open.click();
        expect(first.stage.classList.contains("nanny-collapsed")).toBe(true);
        expect(first.open.textContent).toBe("保");
        expect(first.open.title).toBe("展开保姆栏");
        expect(first.open.classList.contains("active")).toBe(false);
        expect(storage.data.get("bab.ui.nannyCollapsed.xiaofeng.chat")).toBe("1");
        expect(readNannyCollapsed("xiaofeng", "chat")).toBe(true);
        // 展开回去会清掉键，恢复默认展开。
        first.open.click();
        expect(first.stage.classList.contains("nanny-collapsed")).toBe(false);
        expect(storage.data.has("bab.ui.nannyCollapsed.xiaofeng.chat")).toBe(false);
        first.open.click(); // 再收起，留给后续恢复验证
        first.abort.abort();

        // 同一智能体同一页重新挂载：先恢复折叠态，再异步加载事实。
        api.facts = [{level: "warn", title: "待处理", note: "看一眼"}];
        const second = mountFor("xiaofeng");
        expect(second.stage.classList.contains("nanny-collapsed")).toBe(true);
        expect(second.open.textContent).toBe("保");
        expect(storage.data.get("bab.ui.nannyCollapsed.xiaofeng.chat")).toBe("1");
        second.abort.abort();

        // 其他智能体、同智能体其他页面都默认展开，不受 xiaofeng/chat 影响。
        const other = mountFor("xiaolan");
        expect(other.stage.classList.contains("nanny-collapsed")).toBe(false);
        expect(storage.data.get("bab.ui.nannyCollapsed.xiaofeng.chat")).toBe("1");
        other.abort.abort();
        const otherPage = mountFor("xiaofeng", "settings");
        expect(otherPage.stage.classList.contains("nanny-collapsed")).toBe(false);
        otherPage.abort.abort();
    });

    it("nanny:facts 监听在离开/销毁时注销；迟到推送与重复 dispose 不再改 DOM", async () => {
        const view = mountFor("xiaofeng");
        await flush();
        expect(bus.on).toEqual(["nanny:facts"]);
        expect(bus.handlers.size).toBe(1);
        expect(view.log.listenerCount("click")).toBe(0);
        expect(view.open.listenerCount("click")).toBe(1);
        expect(clearBtn.listenerCount("click")).toBe(1);

        const staleHandler = bus.handlers.get("nanny:facts")!;
        fireFacts([{level: "warn", title: "推送一"}]);
        expect(view.log.innerHTML).toContain("推送一");

        view.abort.abort();
        expect(bus.off).toEqual(["nanny:facts"]);
        expect(bus.handlers.size).toBe(0);
        expect(view.open.listenerCount("click")).toBe(0);
        expect(clearBtn.listenerCount("click")).toBe(0);

        // 已经注销后，即便旧回调被误调用也不应再画到已离开的页面上。
        const before = view.log.innerHTML;
        staleHandler({data: [{level: "bad", title: "迟到推送"}]});
        expect(view.log.innerHTML).toBe(before);
        // 已注销的按钮监听也不再生效。
        view.open.click();
        expect(view.stage.classList.contains("nanny-collapsed")).toBe(false);

        // 重复 dispose 幂等，不会重复注销。
        view.dispose();
        expect(bus.off).toEqual(["nanny:facts"]);
    });

    it("打断提示（interrupt:*）会临时展开收起的保姆栏，清掉折叠偏好，让文字看得见", async () => {
        storage.api.setItem(nannyCollapsedKey("xiaofeng"), "1");
        const view = mountFor("xiaofeng");
        await flush();
        expect(view.stage.classList.contains("nanny-collapsed")).toBe(true);
        expect(view.open.textContent).toBe("保");

        fireFacts([{
            id: "interrupt:1",
            level: "warn",
            title: "你打断了对方的话。",
            note: "对方正说到「第一句」时。",
        }]);
        expect(view.stage.classList.contains("nanny-collapsed")).toBe(false);
        expect(view.open.textContent).toBe("收起");
        expect(view.log.innerHTML).toContain("你打断了对方的话。");
        expect(storage.data.has(nannyCollapsedKey("xiaofeng"))).toBe(false);
        view.abort.abort();
    });

    it("重新挂载只保留最新监听；旧页面的注销不影响新页面", async () => {
        const oldView = mountFor("xiaofeng");
        await flush();
        oldView.abort.abort();
        const newView = mountFor("xiaofeng");
        await flush();
        expect(bus.handlers.size).toBe(1);
        expect(bus.off).toEqual(["nanny:facts"]);

        fireFacts([{level: "warn", title: "给新页面的"}]);
        expect(newView.log.innerHTML).toContain("给新页面");
        expect(oldView.log.innerHTML).toBe("");

        newView.abort.abort();
        expect(bus.handlers.size).toBe(0);
        expect(bus.off).toEqual(["nanny:facts", "nanny:facts"]);
    });

    it("清空事实只是数据操作：列表清空，折叠状态与存储键不受影响，也不保存事实", async () => {
        api.facts = [{level: "bad", title: "出问题", note: "详情"}];
        const view = mountFor("xiaofeng");
        await flush();
        expect(view.log.innerHTML).toContain("出问题");

        view.open.click();
        expect(view.stage.classList.contains("nanny-collapsed")).toBe(true);
        const key = nannyCollapsedKey("xiaofeng");
        expect(storage.data.get(key)).toBe("1");

        clearBtn.click();
        await flush();
        expect(api.dismissCalls).toBe(1);
        expect(view.log.innerHTML).toBe("");
        // 清空数据不清 UI 折叠态。
        expect(view.stage.classList.contains("nanny-collapsed")).toBe(true);
        expect(view.open.textContent).toBe("保");
        expect(storage.data.get(key)).toBe("1");
        expect(readNannyCollapsed("xiaofeng")).toBe(true);

        // 后端事实为空/再推送都不改折叠状态，事实列表也不进 localStorage。
        fireFacts([]);
        expect(view.stage.classList.contains("nanny-collapsed")).toBe(true);
        fireFacts([{level: "warn", title: "新事实"}]);
        expect(view.log.innerHTML).toContain("新事实");
        expect(view.stage.classList.contains("nanny-collapsed")).toBe(true);
        expect([...storage.data.keys()]).toEqual([key]);
        expect(storage.data.get(key)).toBe("1");
        expect([...storage.data.values()].join("|")).not.toContain("新事实");
        expect([...storage.data.values()].join("|")).not.toContain("出问题");
        view.abort.abort();
    });

    it("清空时保留后端回传的常驻 Key 提示，只清掉可清空的提醒", async () => {
        const keyFact = {level: "bad", title: "API Key 失效，智能体不会回复", note: "HTTP 401"};
        api.facts = [keyFact, {level: "warn", title: "别的提醒", note: "可以先清掉"}];
        api.kept = [keyFact];
        const view = mountFor("xiaofeng");
        await flush();
        expect(view.log.innerHTML).toContain("API Key 失效");
        expect(view.log.innerHTML).toContain("别的提醒");

        clearBtn.click();
        await flush();
        expect(api.dismissCalls).toBe(1);
        // 前端不能把后端的常驻提示一起清空：返回什么就画什么。
        expect(view.log.innerHTML).toContain("API Key 失效");
        expect(view.log.innerHTML).not.toContain("别的提醒");
        view.abort.abort();
    });

    it("localStorage 不可用时按默认展开且点击仍能切换（不抛错）", () => {
        vi.stubGlobal("localStorage", {
            getItem: () => {
                throw new Error("denied");
            },
            setItem: () => {
                throw new Error("denied");
            },
            removeItem: () => {
                throw new Error("denied");
            },
        });
        expect(readNannyCollapsed("xiaofeng")).toBe(false);
        expect(() => saveNannyCollapsed("xiaofeng", true)).not.toThrow();
        const view = mountFor("xiaofeng");
        expect(view.stage.classList.contains("nanny-collapsed")).toBe(false);
        expect(() => view.open.click()).not.toThrow();
        expect(view.stage.classList.contains("nanny-collapsed")).toBe(true);
        view.abort.abort();
    });
});

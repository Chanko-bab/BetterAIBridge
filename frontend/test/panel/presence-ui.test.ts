import {describe, expect, it} from "vitest";
import {
    presenceForm,
    presenceModeText,
    presenceSection,
    presenceSettingsForm,
    presenceStateLabel,
} from "../../src/panel/settings/presence";
import {presenceButtonPolicy} from "../../src/panel/chat/presence";

const settingsCtx = (): any => ({
    body: null,
    pageActions: null,
    runtime: null,
    name: "小兰",
    slug: "xiaolan",
    agent: {slug: "xiaolan", name: "小兰", running: true},
    reload() {},
});

const QUIET_IDS = ["presence-quiet-enter", "presence-quiet-leave", "presence-quiet-switch"];

describe("智能体设置 · 状态栏", () => {
    it("提供三个模式与三个不提示开关，默认跟随自动、全部不勾选", () => {
        const html = presenceSection(settingsCtx());
        expect(html).toContain('id="presence-settings-card"');
        expect(html).toContain("状态");
        ["follow", "force_online", "force_offline"].forEach((v) => expect(html).toContain(`value="${v}"`));
        expect(html).toContain("跟随自动");
        expect(html).toContain("强制在线");
        expect(html).toContain("强制离线");
        expect(html).toMatch(/value="follow"[^>]*checked/);
        expect(html).not.toMatch(/value="force_online"[^>]*checked/);
        expect(html).not.toMatch(/value="force_offline"[^>]*checked/);
        for (const id of QUIET_IDS) {
            expect(html).toContain(`id="${id}"`);
            expect(html).not.toMatch(new RegExp(`id="${id}"[^>]*checked`));
        }
        expect(html).toContain('id="presence-settings-save"');
    });

    it("强制离线 + 三个开关按视图勾选，当前状态显示离线", () => {
        const form = presenceForm({mode: "force_offline", state: "away", quiet_enter: true, quiet_leave: true, quiet_switch: true});
        const html = presenceSettingsForm(form);
        expect(html).toContain("离线");
        expect(html).toContain("强制离线");
        expect(html).toMatch(/value="force_offline"[^>]*checked/);
        expect(html).not.toMatch(/value="follow"[^>]*checked/);
        expect(html).not.toMatch(/value="force_online"[^>]*checked/);
        for (const id of QUIET_IDS) {
            expect(html).toMatch(new RegExp(`id="${id}"[^>]*checked`));
        }
    });

    it("跟随自动且不抑制时，只有 follow 选中、三个开关都不勾", () => {
        const form = presenceForm({mode: "follow", state: "online", quiet_enter: false, quiet_leave: false, quiet_switch: false});
        const html = presenceSettingsForm(form);
        expect(html).toMatch(/value="follow"[^>]*checked/);
        expect(html).not.toMatch(/value="force_online"[^>]*checked/);
        expect(html).not.toMatch(/value="force_offline"[^>]*checked/);
        for (const id of QUIET_IDS) {
            expect(html).not.toMatch(new RegExp(`id="${id}"[^>]*checked`));
        }
        expect(html).toContain("在线");
    });

    it("视图容错：未知模式回退为跟随自动，缺省状态为在线", () => {
        const f = presenceForm({mode: "something-else"});
        expect(f.mode).toBe("follow");
        expect(f.state).toBe("online");
        expect(f.label).toBe("在线");
        expect(f.quietEnter).toBe(false);
        expect(f.quietLeave).toBe(false);
        expect(f.quietSwitch).toBe(false);
    });

    it("中文状态与模式标签统一为 在线/忙碌/离线", () => {
        expect(presenceStateLabel("online")).toBe("在线");
        expect(presenceStateLabel("busy")).toBe("忙碌");
        expect(presenceStateLabel("away")).toBe("离线");
        expect(presenceStateLabel(undefined)).toBe("在线");
        expect(presenceModeText("follow")).toBe("跟随自动");
        expect(presenceModeText("force_online")).toBe("强制在线");
        expect(presenceModeText("force_offline")).toBe("强制离线");
    });
});

describe("聊天页状态按钮在强制模式下锁定", () => {
    it("跟随自动/缺省时可用", () => {
        expect(presenceButtonPolicy({mode: "follow"}).disabled).toBe(false);
        expect(presenceButtonPolicy(undefined).disabled).toBe(false);
    });

    it("强制在线/强制离线时禁用，并提示到 设置→状态 修改", () => {
        const online = presenceButtonPolicy({mode: "force_online"});
        expect(online.disabled).toBe(true);
        expect(online.title).toContain("强制在线");
        expect(online.title).toContain("设置 → 状态");
        const offline = presenceButtonPolicy({mode: "force_offline"});
        expect(offline.disabled).toBe(true);
        expect(offline.title).toContain("强制离线");
        expect(offline.title).toContain("设置 → 状态");
    });
});

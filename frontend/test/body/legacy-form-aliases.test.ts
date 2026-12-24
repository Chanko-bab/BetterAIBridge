import { describe, expect, it, vi } from "vitest";
import rawLibrary from "../../../tether/form-library.json";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";
import { BodyBridge, applyBodyCommand, buildBodySnapshot, buildBodyVocabulary } from "../../src/emotion-visual/body/runtime/bridge";
import { resolveLegacyFormAlias, resolveLibraryForm } from "../../src/emotion-visual/body/forms/form-library";
import type { Live2DStageHandle } from "../../src/live2d/stage/types";

function fakeRuntime(): CoordRuntime {
    const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
    return new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
}

function makeBody(profile: "realistic" | "anime" | "streamer" = "anime"): BodyRuntime {
    const body = new BodyRuntime(fakeRuntime(), { profile, formlessMs: 50, dynamicForms: true });
    const values = createDebugEmotionValues();
    values.joy = 8000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
    return body;
}

function makeStage(body: BodyRuntime): Live2DStageHandle {
    return {
        body: () => body,
        capabilities: () => ({ params: {}, expressions: [], motions: [] }),
        expressions: () => [],
        setDynamicsProfile: vi.fn((profile: "realistic" | "anime" | "streamer") => body.setProfile(profile)),
    } as unknown as Live2DStageHandle;
}

describe("旧形兼容", () => {
    it("旧 20 动作与旧 12 动态形都有唯一兼容目标", () => {
        const lib = rawLibrary as any;
        const actions = Object.assign({}, lib.legacyFormAliases.actions);
        const dynamics = Object.assign({}, lib.legacyFormAliases.dynamic);
        expect(Object.keys(actions)).toHaveLength(20);
        expect(Object.keys(dynamics)).toHaveLength(12);
        for (const [oldId, target] of Object.entries(actions)) {
            expect(lib.templates.actions[target]).toBeTruthy();
            expect(resolveLibraryForm(oldId, "action")).toBe(target);
        }
        for (const [oldId, target] of Object.entries(dynamics)) {
            expect(lib.spiritRequirements[target]).toBeTruthy();
            expect(resolveLegacyFormAlias(oldId)).toEqual({ kind: "emotion", targetId: target });
        }
        expect(resolveLibraryForm("look_away", "action")).toBe("glance_left");
        expect(resolveLegacyFormAlias("natural_flow")).toEqual({ kind: "emotion", targetId: "calm" });
    });

    it("enterForm 把旧动作 ID 送入形库动作", () => {
        const body = makeBody();
        expect(body.enterForm("look_away", { priority: 0 })).toBe(true);
        expect(body.snapshot().libraryForm?.templateId).toBe("glance_left");
        expect(body.snapshot().form).toBe("lib_action_glance_left");
    });

    it("enterForm 把旧动态形 ID 送入对应情绪神", () => {
        const body = new BodyRuntime(fakeRuntime(), { profile: "realistic", formlessMs: 50, dynamicForms: true });
        expect(body.enterForm("bouncy_sway", { priority: 0 })).toBe(true);
        body.tick(2000);
        expect(body.snapshot().emotionSpirit).toBe("joy");
        expect(body.snapshot().libraryForm).toBeNull();
    });

    it("旧 form 命令经 BodyBridge 进入新动作并仍接受旧词表校验", async () => {
        const body = makeBody();
        const stage = makeStage(body);
        const vocab = buildBodyVocabulary(stage);
        expect(vocab.forms.find((f) => f.id === "look_away")?.legacy).toBe(true);
        const handler = applyBodyCommand(stage, { kind: "form", id: "look_away", priority: 0 });
        expect(handler.ok).toBe(true);
        expect(handler.event?.id).toBe("action:glance_left");
        expect(body.snapshot().libraryForm?.templateId).toBe("glance_left");

        const calls: Array<{ snapshot: any; vocabulary: any }> = [];
        const bridge = new BodyBridge({
            stage,
            baseURL: () => "http://127.0.0.1:1234/",
            fetchImpl: vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
                if (init?.body) calls.push(JSON.parse(String(init.body)));
                return { ok: true, status: 200 } as Response;
            }) as unknown as typeof fetch,
            pollMs: 100000,
        });
        try {
            // 新语义：手动 foreground 形不再被同级后续形瞬时硬切（glance_left 会继续播放，stand_tall 入队）；
            // 先等前一个动作自然结束，再验证旧 form 命令经 bridge 启动 stand_tall。
            for (let i = 0; i < 1000 && body.snapshot().libraryForm !== null; i++) body.tick(16);
            expect(body.snapshot().libraryForm).toBeNull();
            expect(await bridge.handleCommand({ kind: "form", id: "stand_tall", priority: 0 })).toBe(true);
            expect(body.snapshot().libraryForm?.templateId).toBe("stand_tall");
            expect(buildBodySnapshot(stage).form).toBe("lib_action_stand_tall");
        } finally {
            bridge.stop();
        }
    });
});

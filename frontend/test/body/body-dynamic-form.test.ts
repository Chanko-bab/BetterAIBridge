import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime, bodyCatalog, validateBodyCatalog } from "../../src/emotion-visual/body";
import type { BodyCatalog } from "../../src/emotion-visual/body";

function fakeRuntime(): CoordRuntime {
    const host: RuntimeHost = {
        hasParam: () => true,
        writeParam: () => undefined,
    };
    return new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
}

const dynamicAllowed = new Set([
    "BodyLine.x",
    "BodyLine.y",
    "HeadLine.x",
    "HeadLine.y",
    "CaptureLine.x",
    "CaptureLine.y",
    "CaptureLine.depth",
    "CaptureLine.tilt",
]);

describe("神动态形目录", () => {
    it("每个神恰有一个默认动态形，全部为常驻三段形", () => {
        expect(validateBodyCatalog(bodyCatalog)).toEqual([]);
        expect(bodyCatalog.forms).toHaveLength(32);
        const forms = new Map(bodyCatalog.forms.map((form) => [form.id, form]));
        for (const spirit of bodyCatalog.spirits) {
            const dynamic = (spirit.forms ?? [])
                .map((id) => forms.get(id))
                .filter((form) => form?.kind === "dynamic");
            expect(dynamic, spirit.id).toHaveLength(1);
            const form = dynamic[0]!;
            expect(form.default, spirit.id).toBe(true);
            expect(form.layer, spirit.id).toBe("base");
            expect(form.mode, spirit.id).toBe("offset");
            expect(form.basis, spirit.id).toBe("transition");
            expect(form.stay?.loop, spirit.id).toBe(true);
            expect(form.enter.from, spirit.id).toEqual({ kind: "spirit", id: spirit.id });
            expect(form.exit.to, spirit.id).toEqual({ kind: "spirit", id: spirit.id });
            for (const path of [form.enter.path, form.stay?.path, form.exit.path]) {
                for (const [key, curve] of Object.entries(path ?? {})) {
                    expect(dynamicAllowed.has(key), `${spirit.id}:${key}`).toBe(true);
                    expect(Math.max(...curve.map((item) => Math.abs(item.value))), `${spirit.id}:${key}`).toBeLessThanOrEqual(0.35);
                }
            }
        }
    });

    it("拒绝静态、缺 stay、越幅和超范围 DOF 的动态形", () => {
        const base = structuredClone(bodyCatalog);
        const target = (): Record<string, unknown> =>
            base.forms.find((form) => form.kind === "dynamic" && form.default) as unknown as Record<string, unknown>;

        const notLoop = structuredClone(base) as BodyCatalog & { forms: Array<Record<string, unknown>> };
        const loopForm = notLoop.forms.find((form) => form.kind === "dynamic" && form.default);
        ((loopForm!.stay as Record<string, unknown>).loop) = false;
        expect(validateBodyCatalog(notLoop).some((e) => e.includes("stay.loop"))).toBe(true);

        const tooWide = structuredClone(base) as BodyCatalog & { forms: Array<Record<string, unknown>> };
        const wideForm = tooWide.forms.find((form) => form.kind === "dynamic" && form.default);
        const stayPath = (wideForm!.stay as { path: Record<string, Array<Record<string, unknown>>> }).path;
        stayPath["BodyLine.x"][0]!.value = 0.5;
        expect(validateBodyCatalog(tooWide).some((e) => e.includes("动态形") && e.includes("幅"))).toBe(true);

        const badKey = structuredClone(base) as BodyCatalog & { forms: Array<Record<string, unknown>> };
        const keyForm = badKey.forms.find((form) => form.kind === "dynamic" && form.default);
        (keyForm!.stay as { path: Record<string, unknown> }).path["EyeLine.x"] = [
            { atMs: 0, value: 0.1 },
            { atMs: 100, value: 0.1 },
        ];
        expect(validateBodyCatalog(badKey).some((e) => e.includes("EyeLine.x"))).toBe(true);
        expect(target()).toBeDefined();
    });
});

describe("BodyRuntime 动态形", () => {
    it("初始神进入 calm 动态逻辑，按状态逻辑切换模式而不是 stay 无限循环", () => {
        const body = new BodyRuntime(fakeRuntime());
        const start = body.snapshot();
        expect(start.spirit).toBe("neutral");
        expect(start.form).toBe("natural_flow");
        expect(start.formKind).toBe("dynamic");
        expect(start.formPhase).toBe("enter");
        expect(start.dynamicMode).toMatchObject({ spiritId: "calm", modeId: "ground", layerPhase: "enter" });
        const seen = new Set<string>([start.dynamicMode!.modeId]);
        for (let i = 0; i < 120; i += 1) {
            body.tick(1000);
            const snap = body.snapshot();
            if (snap.dynamicMode) seen.add(snap.dynamicMode.modeId);
        }
        // 有限模式按 calm 状态逻辑连续串接：会切换多个模式，不是一条 stay 无限循环。
        expect(seen.size).toBeGreaterThan(1);
        expect(body.snapshot().formKind).toBe("dynamic");
        expect(body.snapshot().form).toBe("natural_flow");
    });

    it("旧动作别名进入形库前景，结束后回到当前神的默认动态形", () => {
        const body = new BodyRuntime(fakeRuntime());
        expect(body.enterForm("look_away")).toBe(true);
        expect(body.snapshot().form).toBe("lib_action_glance_left");
        body.tick(10_000);
        const after = body.snapshot();
        expect(after.spirit).toBe("neutral");
        expect(after.form).toBe("natural_flow");
        expect(after.formKind).toBe("dynamic");
    });

    it("requestSpirit 走无形过渡并在目标神挂上默认动态形", () => {
        const body = new BodyRuntime(fakeRuntime());
        expect(body.requestSpirit("playful", { priority: 0 })).toBe(true);
        body.tick(300);
        expect(body.snapshot().form).toBe("natural_flow");
        expect(body.snapshot().formPhase).toBe("exit");
        body.tick(500);
        expect(body.snapshot().formless).toBe(true);
        body.tick(300);
        const snap = body.snapshot();
        expect(snap.spirit).toBe("playful");
        expect(snap.formless).toBe(false);
        expect(snap.form).toBe("bouncy_sway");
        expect(snap.formKind).toBe("dynamic");
    });

    it("只切表情维度时保留当前动态形与进度", () => {
        const body = new BodyRuntime(fakeRuntime());
        body.tick(900);
        const before = body.snapshot();
        const posture = before.activeSpirits?.find((item) => item.dimension === "posture");
        const confident = bodyCatalog.spirits.find((spirit) => spirit.id === "confident")!;
        const expr = confident.cases!.find((item) => item.dimension === "expression")!;
        expect(posture).toBeDefined();
        const form = before.form!;
        const elapsed = before.formElapsedMs!;
        expect(body.setSpirits([
            { spiritId: posture!.spiritId, caseId: posture!.caseId },
            { spiritId: confident.id, caseId: expr.id },
        ], { priority: 0 })).toBe(true);
        const after = body.snapshot();
        expect(after.form).toBe(form);
        expect(after.formKind).toBe("dynamic");
        expect(after.formElapsedMs).toBeCloseTo(elapsed, 3);
        expect(after.activeSpirits?.some((item) => item.dimension === "expression")).toBe(true);
    });
});

import { describe, expect, it } from "vitest";
import rawLibrary from "../../../tether/form-library.json";
import {
    compileLibraryForm,
    listLibraryActions,
    resolveLibraryForm,
} from "../../src/emotion-visual/body/forms/form-library";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";

const lib = rawLibrary as any;
const PROFILES = ["realistic", "anime", "streamer"] as const;

const SHARED = ["double_take", "restrain_response", "suppress_laugh", "listen_digest", "bitter_smile"];
const REALISTIC_ONLY = ["yawn_suppress", "sneeze_stifle", "seat_offload"];
const ANIME_ONLY = ["praise_delayed_glee", "tears_turn_to_smile", "victory_freeze"];
const STREAMER_ONLY = ["read_chat", "on_air_brighten", "callout_brow_ping"];

function pathPeak(compiled: ReturnType<typeof compileLibraryForm>): number {
    if (!compiled) return 0;
    const form = compiled.form;
    return Math.max(
        0,
        ...(["enter", "stay", "exit"] as const).flatMap((phase) =>
            Object.values(form[phase]?.path ?? {}).flatMap((curve) => curve.map((k) => Math.abs(k.value))),
        ),
    );
}

describe("新增三档动作形第一批（14 个）", () => {
    it("数据册：14 个 = 通用 5 + 拟真 3 + 动漫 3 + 主播 3，profiles 与策略一致", () => {
        const forms = lib.templates.actionForms;
        expect(Object.keys(forms)).toHaveLength(14);
        for (const id of SHARED) expect(forms[id].profiles).toEqual(["realistic", "anime", "streamer"]);
        for (const id of REALISTIC_ONLY) expect(forms[id].profiles).toEqual(["realistic"]);
        for (const id of ANIME_ONLY) expect(forms[id].profiles).toEqual(["anime"]);
        for (const id of STREAMER_ONLY) expect(forms[id].profiles).toEqual(["streamer"]);
        const oldIds = new Set(Object.keys(lib.templates.actions));
        for (const id of [...SHARED, ...REALISTIC_ONLY, ...ANIME_ONLY, ...STREAMER_ONLY]) {
            expect(oldIds.has(id), id).toBe(false);
        }
        // 通用动作三档的 allowed 神集合必须相同，且必须是全部 13 神（通用=三档全神）；专属不越档。
        for (const id of SHARED) {
            const sets = PROFILES.map((p) =>
                lib.spirits.filter((s: string) => lib.actionPolicies[p]?.[s]?.[id]?.allowed === true).sort().join(","),
            );
            expect(new Set(sets).size, `${id}: ${sets.join(" | ")}`).toBe(1);
            expect(sets[0].split(","), `${id}: 通用=三档全神`).toHaveLength(lib.spirits.length);
            expect(sets[0]).toBe([...lib.spirits].sort().join(","));
        }
        for (const [id, profiles] of [
            ...REALISTIC_ONLY.map((id) => [id, ["realistic"]] as const),
            ...ANIME_ONLY.map((id) => [id, ["anime"]] as const),
            ...STREAMER_ONLY.map((id) => [id, ["streamer"]] as const),
        ] as const) {
            for (const p of PROFILES) {
                const hasPolicy = lib.spirits.some((s: string) => lib.actionPolicies[p]?.[s]?.[id] != null);
                expect(hasPolicy, `${id} @ ${p}`).toBe(profiles.includes(p as never));
            }
        }
    });

    it("列表：每档新增可见 8 个；专属只在所属档出现，通用三档都在", () => {
        for (const profile of PROFILES) {
            const all = listLibraryActions(profile, "joy", { ignorePolicy: true });
            expect(all).toHaveLength(86);
            const added = all.filter((a) => a.source === "new");
            expect(added).toHaveLength(8);
            const ids = new Set(added.map((a) => a.id));
            for (const id of SHARED) expect(ids.has(id), `${profile}/${id}`).toBe(true);
            const exclusive = profile === "realistic" ? REALISTIC_ONLY : profile === "anime" ? ANIME_ONLY : STREAMER_ONLY;
            for (const id of exclusive) expect(ids.has(id), `${profile}/${id}`).toBe(true);
            for (const id of [...REALISTIC_ONLY, ...ANIME_ONLY, ...STREAMER_ONLY]) {
                if (!exclusive.includes(id)) expect(ids.has(id), `${profile} leaks ${id}`).toBe(false);
            }
            // 新动作 auto 默认关闭、可执行；旧动作 auto 仍为 true。
            for (const a of added) {
                expect(a.auto, `${profile}/${a.id}`).toBe(false);
                expect(a.executable).toBe(true);
            }
            expect(all.find((a) => a.id === "small_nod")?.auto).toBe(true);
            expect(all.find((a) => a.id === "small_nod")?.source).toBe("legacy");
        }
        // 不让新动作以“无神”状态漏出。
        expect(compileLibraryForm("action", "double_take", "anime", null)).toBeNull();
        const noSpirit = listLibraryActions("anime", null).find((a) => a.id === "double_take");
        expect(noSpirit?.allowed).toBe(false);
        expect(listLibraryActions("anime", null, { ignorePolicy: true }).find((a) => a.id === "double_take")?.allowed).toBe(true);
    });

    it("默认允许：显式策略；未列神、未列档、低态均拒绝；ignorePolicy 只在所属档内放开", () => {
        // 通用 5 个：三档 × 13 神全部可编译（ALL_SPIRITS），不再是只对 3–8 个神开放。
        for (const profile of PROFILES) {
            for (const spirit of lib.spirits as string[]) {
                for (const id of SHARED) {
                    expect(compileLibraryForm("action", id, profile, spirit), `${profile}/${spirit}/${id}`).not.toBeNull();
                }
            }
        }
        expect(compileLibraryForm("action", "double_take", "realistic", null)).toBeNull();
        // 非通用的拟真专属仍按逐神 allowed 拒绝未列神。
        expect(compileLibraryForm("action", "yawn_suppress", "realistic", "joy")).toBeNull();
        expect(compileLibraryForm("action", "yawn_suppress", "realistic", "calm")).not.toBeNull();
        expect(compileLibraryForm("action", "read_chat", "streamer", "joy")).not.toBeNull();
        expect(compileLibraryForm("action", "read_chat", "anime", "joy")).toBeNull();
        expect(compileLibraryForm("action", "read_chat", "realistic", "joy")).toBeNull();
        expect(compileLibraryForm("action", "read_chat", "anime", "joy", { ignorePolicy: true })).toBeNull();
        // 通用形已全神放开；未列神拒绝仍在专属动作上成立（动漫专属 victory_freeze 不列 love）。
        expect(listLibraryActions("anime", "joy").find((a) => a.id === "double_take")?.allowed).toBe(true);
        const badSpirit = listLibraryActions("anime", "love").find((a) => a.id === "victory_freeze");
        expect(badSpirit?.allowed).toBe(false);
    });

    it("通用 5 个全神放开后，每 (档, 神) 的 allowed 总数仍 ≤ 120（Go 128 硬上限留 8 余量）", () => {
        for (const profile of PROFILES) {
            for (const spirit of lib.spirits as string[]) {
                const allowed = listLibraryActions(profile, spirit).filter((a) => a.allowed);
                expect(allowed.length, `${profile}/${spirit}`).toBeLessThanOrEqual(120);
            }
        }
    });

    it("共享动作的档位参数是真差异：拟真缩小、动漫基准、主播放大并延长 stay；不叠旧 requirement 增益", () => {
        const r = compileLibraryForm("action", "double_take", "realistic", "surprise")!;
        const a = compileLibraryForm("action", "double_take", "anime", "surprise")!;
        const s = compileLibraryForm("action", "double_take", "streamer", "surprise")!;
        expect([r.form.enter.how.durationMs, r.form.stay!.durationMs, r.form.exit.how.durationMs]).toEqual([414, 779, 322]);
        expect([a.form.enter.how.durationMs, a.form.stay!.durationMs, a.form.exit.how.durationMs]).toEqual([360, 820, 280]);
        expect([s.form.enter.how.durationMs, s.form.stay!.durationMs, s.form.exit.how.durationMs]).toEqual([360, 1230, 322]);
        // 模板 Hx 峰 0.52；gains 0.55 / 1 / 1.2。
        expect(pathPeak(r)).toBeCloseTo(0.286, 5);
        expect(pathPeak(a)).toBeCloseTo(0.52, 5);
        expect(pathPeak(s)).toBeCloseTo(0.624, 5);
        // 旧机制: timeScales<1 只对旧 78 是“不缩短”，新册必须真的缩短。
        expect(r.form.stay!.durationMs).toBeLessThan(820);
        // 新动作的 policy 来自 actionPolicies，不是被旧 78 的 baseline 再乘一遍。
        expect(pathPeak(a)).toBeGreaterThan(pathPeak(r));
        expect(pathPeak(s)).toBeGreaterThan(pathPeak(a));
    });

    it("r 新动作时间与路径闭合；每个动作都带嘴型绝对值的只有 yawn/sneeze，且首尾 -1", () => {
        for (const [id, profile] of [["yawn_suppress", "realistic"], ["sneeze_stifle", "realistic"], ["double_take", "anime"]] as const) {
            const c = compileLibraryForm("action", id, profile, id === "double_take" ? "surprise" : "joy", { ignorePolicy: true })!;
            expect(c, id).not.toBeNull();
            expect(c.form.enter.path?.["HeadLine.y"]?.[0]?.value).toBe(0);
            const exit = c.form.exit.path?.[id === "double_take" ? "HeadLine.x" : "HeadLine.y"] ?? [];
            expect(exit.at(-1)?.value).toBeCloseTo(0, 6);
            if (id !== "double_take") {
                expect(c.valueModes?.["MouthLine.open"]).toBe("absolute");
                expect(c.form.enter.path?.["MouthLine.open"]?.[0]?.value).toBe(-1);
                expect(c.form.exit.path?.["MouthLine.open"]?.at(-1)?.value).toBe(-1);
            }
        }
    });

    it("旧 78 的 allowed 合并语义和有效数保持不变；unavailable 不再可执行", () => {
        const oldAllowed: Record<string, number> = { realistic: 0, anime: 0, streamer: 0 };
        for (const profile of PROFILES) {
            for (const spirit of lib.spirits as string[]) {
                const actions = listLibraryActions(profile, spirit);
                oldAllowed[profile] += actions.filter((a) => a.source === "legacy" && a.allowed).length;
            }
        }
        expect(oldAllowed).toEqual({ realistic: 413, anime: 823, streamer: 760 });
        const joy = listLibraryActions("anime", "joy");
        const shrug = joy.find((a) => a.id === "shrug")!;
        expect(shrug.allowed).toBe(true); // 旧策略仍允许
        expect(shrug.executable).toBe(false); // 但当前模型可执行门禁拦住
        // 新旧可用池不再把 unavailable 当作可执行项。
        expect(listLibraryActions("anime", "joy").filter((a) => a.executable && a.allowed).some((a) => a.id === "shrug")).toBe(false);
    });

    it("新 ID 可被直接解析，旧别名不回指新动作", () => {
        expect(resolveLibraryForm("double_take", "action")).toBe("double_take");
        expect(resolveLibraryForm("read_chat", "action")).toBe("read_chat");
        expect(resolveLibraryForm("not_a_form", "action")).toBeNull();
        expect(lib.legacyFormAliases.actions.double_take).toBeUndefined();
    });

    it("BodyRuntime 能进入并完成新共享动作；auto:false 不把它放进空闲自动池", () => {
        const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, {
            initialSpirit: "surprise",
            profile: "realistic",
            dynamicForms: false,
            autoActionIntervalMs: [100, 100],
            autoActionIds: ["double_take"],
            rng: () => 0.5,
        });
        body.tick(500);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.enterLibraryAction("double_take", { priority: 0 })).toBe(true);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "double_take", kind: "action" });
        body.tick(1700);
        expect(body.snapshot().libraryForm).toBeNull();
    });

    it("BodyRuntime 只在所属档接受专属动作", () => {
        const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        const streamer = new BodyRuntime(rt, { initialSpirit: "joy", profile: "streamer", dynamicForms: false });
        expect(streamer.enterLibraryAction("read_chat", { priority: 0 })).toBe(true);
        expect(streamer.snapshot().libraryForm).toMatchObject({ templateId: "read_chat" });

        const realisticRt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        const realistic = new BodyRuntime(realisticRt, { initialSpirit: "joy", profile: "realistic", dynamicForms: false });
        expect(realistic.enterLibraryAction("read_chat", { priority: 0 })).toBe(false);
        expect(realistic.debugState().lastReject).toMatchObject({ code: "library_unavailable" });
    });
});

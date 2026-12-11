// 立绘页「动作 / 表情 / 概率性 / 空闲自动动作」旧实现的备份（2026-12-10 操作台重排时下线）。
//
// 状态：未启用、未引用，仅作后续任务参考。当前 live2d.ts 已删除这些代码，
// 因为它们只剩 void 引用、且概率性箱是 live2dActionCfg 的唯一写入方，链路不可达。
// 本文件不在 src/ 下，不参与 tsc / vite 构建；需要复活时整段搬回即可。
//
// 复活时需要一并恢复的状态（当前已删除）：
//   let live2dActionCfg: {gapMin; gapMax; normalProb; autoPlay; items[]} | null = null;
//   let live2dIdleTimer: number | null = null;
//   let live2dIdleSpecs: ActionSpec[] = [];
//   parkLive2D 里调用 stopIdleRunner(); paintLive2D 里调用 restartIdleRunner(target, token);
//   并在 paintLive2D 中挂载 mountActionChips / mountExpressionChips / mountProbabilityBox。
//
// 依赖（仍存在）：AppService、esc、toast、live2dStage、live2dScheduler、live2dPageToken、toSchedulerAction、runAction。
// ===== 动作条 =====
    const mountActionChips = async (target: string, side: HTMLElement, token: number) => {
        const box = document.createElement("div");
        box.className = "l2d-motion-box";
        box.innerHTML = `<div class="l2d-motion-head">动作</div><div class="l2d-chips"></div>`;
        side.insertBefore(box, side.querySelector(".l2d-actions"));
        const chips = box.querySelector<HTMLElement>(".l2d-chips")!;
        box.dataset.chips = "1";
        (box as unknown as { setChipsBusy?: (busy: boolean) => void }).setChipsBusy = (busy: boolean) => {
            // 忙时只做视觉提示，不禁用按钮：禁用会把单击吞掉，看起来像「要点两次」。
            chips.classList.toggle("is-busy", busy);
        };
        let actions: ActionSpec[] = [];
        try {
            actions = await AppService.Live2DActions(target) as unknown as ActionSpec[];
        } catch {
            actions = [];
        }
        // 姿态（kind=pose）不进动作条：动作条只放一次性动作；
        // 16 个姿态由下方「姿态」网格手动点选（保持型状态，模型也可用 <<act:pose_xx_xx>> 驱动）。
        actions = actions.filter((a) => a.kind !== "pose");
        if (token !== live2dPageToken || !side.contains(box)) return;
        const badge = (a: ActionSpec) => (a.kind === "motion" ? "motion" : a.kind === "expression" ? "expr" : "proc");
        chips.innerHTML = actions.map((a, i) => `
            <button class="l2d-chip${i === 0 ? " is-current" : ""}" data-act="${esc(a.id)}" title="${esc(a.label)}">
                <span class="l2d-chip-label">${esc(a.label)}</span>
                <i class="l2d-chip-badge">${badge(a)}</i>
            </button>`).join("");
        // 事件委托：chips 容器只绑一次，内部按钮重建也不会丢监听（之前每次刷新
        // 都重建按钮，第一次点击常打在旧 DOM 上，于是「要点两次」）。
        chips.addEventListener("click", (ev) => {
            const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-act]");
            if (!btn || !chips.contains(btn)) return;
            const hit = actions.find((a) => a.id === btn.dataset.act);
            if (hit) void runAction(hit);
        });
    };

// ===== 表情条 =====
    const mountExpressionChips = async (target: string, side: HTMLElement, token: number) => {
        // 先占位再取数据：三个块靠插入顺序排版，异步会让「表情」掉到「显示」后面。
        const box = document.createElement("div");
        box.className = "l2d-motion-box l2d-expr-box";
        box.innerHTML = `<div class="l2d-motion-head">表情</div><div class="l2d-chips"></div>`;
        side.insertBefore(box, side.querySelector(".l2d-actions"));
        let list: ExpressionSpec[] = [];
        try {
            list = await AppService.Live2DExpressions(target) as unknown as ExpressionSpec[];
        } catch {
            list = [];
        }
        if (token !== live2dPageToken || !side.isConnected || !box.isConnected) return;
        const usable = list.filter((e) => !e.utility);
        if (!usable.length) {
            box.remove();
            return;
        }
        const chips = box.querySelector<HTMLElement>(".l2d-chips")!;
        const levelBadge = (e: ExpressionSpec) => {
            switch ((e.level || "").toLowerCase()) {
                case "vts": return "vts";
                case "cdi": return "cdi";
                case "model3": return "m3";
                case "standard": return "std";
                case "builtin": return "base";
                default: return "exp";
            }
        };
        chips.innerHTML = usable.map((e) => `
            <button class="l2d-chip is-expr" data-expr="${esc(e.id)}" title="${esc(e.evidence || e.label)}">
                <span class="l2d-chip-label">${esc(e.label)}</span>
                <i class="l2d-chip-badge">${levelBadge(e)}</i>
            </button>`).join("");
        const refresh = () => {
            const active = live2dStage?.activeExpression || "";
            chips.querySelectorAll<HTMLButtonElement>("[data-expr]").forEach((btn) => {
                btn.classList.toggle("is-active", btn.dataset.expr === active);
            });
        };
        chips.querySelectorAll<HTMLButtonElement>("[data-expr]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const id = btn.dataset.expr || "";
                const stage = live2dStage;
                if (!stage) return;
                if (stage.activeExpression === id) {
                    stage.setExpression(id, 0, 220);
                } else {
                    stage.setExpression(id, 1, 260);
                }
                window.setTimeout(refresh, 120);
            });
        });
        window.setTimeout(refresh, 400);
    };

// ===== 概率性 =====
    const mountProbabilityBox = (side: HTMLElement, target: string, token: number) => {
        const box = document.createElement("div");
        box.className = "l2d-motion-box l2d-prob-box";
        box.innerHTML = `<div class="l2d-motion-head">概率性</div><div class="l2d-prob-body">正在读 actions.txt…</div>`;
        side.insertBefore(box, side.querySelector(".l2d-actions"));
        const body = box.querySelector<HTMLElement>(".l2d-prob-body")!;
        let cfg: NonNullable<typeof live2dActionCfg> | null = null;
        const save = () => {
            if (!cfg) return;
            void AppService.SaveLive2DActionConfig(target, cfg as never).catch(() => undefined);
        };
        const row = (label: string, min: number, max: number, value: number, unit: string, on: (v: number) => void) => {
            const wrap = document.createElement("div");
            wrap.className = "l2d-view-row";
            wrap.innerHTML = `<span class="l2d-view-name">${esc(label)}</span><span class="l2d-view-edge">${min}${unit}</span><input class="l2d-view-range" type="range" min="${min}" max="${max}" step="1" value="${value}"><span class="l2d-view-edge">${max}${unit}</span><input class="l2d-view-num" type="number" min="${min}" max="${max}" value="${value}"><button class="l2d-view-ok" type="button">确定</button>`;
            const range = wrap.querySelector<HTMLInputElement>("input[type=range]")!;
            const num = wrap.querySelector<HTMLInputElement>(".l2d-view-num")!;
            const commit = (raw: number, fromInput: boolean) => {
                const n = Math.max(min, Math.min(max, Math.round(fromInput ? raw : Number(range.value))));
                range.value = String(n);
                num.value = String(n);
                on(n);
                save();
            };
            range.addEventListener("input", () => commit(Number(range.value), false));
            wrap.querySelector(".l2d-view-ok")!.addEventListener("click", () => commit(Number(num.value), true));
            num.addEventListener("keydown", (ev) => {
                if (ev.key === "Enter") commit(Number(num.value), true);
            });
            return wrap;
        };
        void Promise.all([
            AppService.Live2DActionConfig(target) as unknown as Promise<NonNullable<typeof live2dActionCfg>>,
            AppService.Live2DActions(target) as unknown as Promise<ActionSpec[]>,
        ])
            .then(([raw, specs]) => {
                if (token !== live2dPageToken) return;
                cfg = raw;
                live2dActionCfg = cfg;
                live2dIdleSpecs = specs || [];
                body.innerHTML = "";
                body.append(
                    row("间隔最小", 1, 60, Math.round(cfg.gapMin), "s", (v) => {
                        if (cfg) cfg.gapMin = v;
                        restartIdleRunner(target, token);
                    }),
                    row("间隔最大", 1, 60, Math.round(cfg.gapMax), "s", (v) => {
                        if (cfg) cfg.gapMax = v;
                        restartIdleRunner(target, token);
                    }),
                    row("普通动作", 0, 100, cfg.normalProb, "%", (v) => {
                        if (cfg) cfg.normalProb = v;
                    }),
                );
                const autoToggle = document.createElement("label");
                autoToggle.className = "l2d-view-toggle";
                autoToggle.innerHTML = `<input type="checkbox" data-auto-play ${cfg.autoPlay ? "checked" : ""}><span>自动动作（模型选动作 + 空闲随机动作）</span>`;
                autoToggle.querySelector<HTMLInputElement>("input")!.addEventListener("change", (ev) => {
                    if (!cfg) return;
                    cfg.autoPlay = (ev.target as HTMLInputElement).checked;
                    save();
                    restartIdleRunner(target, token);
                });
                body.append(autoToggle);

                const list = document.createElement("div");
                list.className = "l2d-prob-list";
                for (const item of cfg.items) {
                    if (item.id.startsWith("pose_") || !item.name) continue;
                    const line = document.createElement("div");
                    line.className = "l2d-prob-line";
                    line.title = item.desc || item.id;
                    line.innerHTML = `<span class="l2d-prob-name">${esc(item.name)}</span><input class="l2d-view-range" type="range" min="0" max="100" step="1" value="${item.prob}"><span class="l2d-view-num-text">${item.prob}%</span>`;
                    const r = line.querySelector<HTMLInputElement>("input")!;
                    const text = line.querySelector<HTMLElement>(".l2d-view-num-text")!;
                    r.addEventListener("input", () => {
                        item.prob = Number(r.value);
                        text.textContent = `${item.prob}%`;
                        save();
                    });
                    list.append(line);
                }
                const hint = document.createElement("div");
                hint.className = "l2d-prob-hint";
                hint.textContent = "语义与概率可直接改 actions.txt（数据根/live2d/<slug>/actions.txt）";
                body.append(list, hint);
                restartIdleRunner(target, token);
            })
            .catch(() => {
                if (token !== live2dPageToken) return;
                body.textContent = "读不到 actions.txt。";
            });
    };

// ===== 空闲自动动作 =====
    const stopIdleRunner = () => {
        if (live2dIdleTimer !== null) window.clearTimeout(live2dIdleTimer);
        live2dIdleTimer = null;
    };

    const restartIdleRunner = (target: string, token: number) => {
        stopIdleRunner();
        const tick = () => {
            if (token !== live2dPageToken) return;
            if (live2dActionCfg?.autoPlay === false) return;
            const cfg = live2dActionCfg;
            const gap = cfg
                ? Math.max(2, cfg.gapMin + Math.random() * Math.max(0, cfg.gapMax - cfg.gapMin))
                : 12;
            live2dIdleTimer = window.setTimeout(() => {
                runIdleAction(target, token);
                tick();
            }, gap * 1000);
        };
        tick();
    };

    const runIdleAction = (target: string, token: number) => {
        if (token !== live2dPageToken || !live2dStage || !live2dScheduler) return;
        if (document.visibilityState !== "visible") return;
        const cfg = live2dActionCfg;
        if (!cfg || cfg.autoPlay === false) return;
        const items = live2dIdleSpecs
            .filter((a) => a.class === "exec" && a.kind !== "pose")
            .map((a) => ({ action: a, prob: cfg.items.find((i) => i.id === a.id)?.prob ?? 0 }))
            .filter((x) => x.prob > 0);
        if (!items.length) return;
        const total = items.reduce((sum, x) => sum + x.prob, 0);
        let roll = Math.random() * total;
        for (const item of items) {
            roll -= item.prob;
            if (roll > 0) continue;
            void live2dScheduler.run(toSchedulerAction(item.action, "model")).catch(() => undefined);
            return;
        }
    };

// #控制面板 · #共享
/**
 * 动作调度：同一时刻只让一个「可执行」动作占用身体。
 *
 * 忙的时候直接丢弃新请求，而不是排队——排队会在快速点击时把旧动作一个个补播完，
 * 看起来像卡住。真正要排队的是 P2 的模型自主动作，那时再由提示词层决定顺序。
 */

export interface SchedulerAction {
    id: string;
    label: string;
    class: "exec" | "state";
    kind: "motion" | "expression" | "procedural" | "pose";
    group?: string;
    index?: number;
    name?: string;
    preset?: string;
    ms?: number;
    /** 「谁让我做的」：用户点按钮是 user，模型自己写的是 model。只有 model 会进动作记忆。 */
    source?: "user" | "model";
}

export interface ActionSchedulerDeps {
    play(action: SchedulerAction, ms?: number): Promise<boolean>;
    setBusy(busy: boolean): Promise<unknown>;
    record(action: SchedulerAction, ms: number, completed: boolean): Promise<unknown>;
    onChange?: (state: { busy: boolean; lastId: string }) => void;
}

export type SchedulerResult = "played" | "dropped";

export class ActionScheduler {
    private busy = false;
    private readonly deps: ActionSchedulerDeps;

    constructor(deps: ActionSchedulerDeps) {
        this.deps = deps;
    }

    get isBusy(): boolean {
        return this.busy;
    }

    async run(action: SchedulerAction): Promise<SchedulerResult> {
        // 表情是状态，不占身体，也不该被忙闸门丢掉。
        const occupies = action.class === "exec";
        if (occupies && this.busy) return "dropped";
        if (occupies) {
            this.busy = true;
            this.deps.onChange?.({ busy: true, lastId: action.id });
            void this.deps.setBusy(true);
        }

        const started = Date.now();
        let completed = false;
        try {
            completed = await this.deps.play(action, action.ms);
        } catch {
            completed = false;
        }
        const ms = Date.now() - started;

        if (occupies) {
            this.busy = false;
            void this.deps.setBusy(false);
            this.deps.onChange?.({ busy: false, lastId: action.id });
        }
        void this.deps.record(action, ms, completed);
        return "played";
    }

    /** 切页、换模型、卸载时调用：清掉忙标记，避免 Go 侧留一个 8 秒的僵尸。 */
    reset(): void {
        if (!this.busy) return;
        this.busy = false;
        void this.deps.setBusy(false);
        this.deps.onChange?.({ busy: false, lastId: "" });
    }
}

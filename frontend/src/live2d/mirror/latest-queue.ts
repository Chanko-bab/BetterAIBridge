// #舞台 · #镜像窗
/**
 * 单飞合并队列：上一任务未回来时只保留最新值，不排队、不并发。
 * 用于独立窗拖动与滚轮缩放，避免高频窗口调用积压。
 */
export class LatestTaskQueue<T> {
    private running = false;
    private hasPending = false;
    private pending!: T;
    private waiters: Array<() => void> = [];

    constructor(
        private readonly run: (value: T) => Promise<unknown> | unknown,
        private readonly onError?: (err: unknown) => void,
    ) {}

    push(value: T): void {
        this.pending = value;
        this.hasPending = true;
        if (!this.running) void this.drain();
    }

    private async drain(): Promise<void> {
        this.running = true;
        while (this.hasPending) {
            const value = this.pending;
            this.hasPending = false;
            try {
                await this.run(value);
            } catch (err) {
                this.onError?.(err);
            }
        }
        this.running = false;
        const waiters = this.waiters;
        this.waiters = [];
        for (const resolve of waiters) resolve();
    }

    /** 队列空闲后 resolve；给“先落最后位置再存盘”用。 */
    flush(): Promise<void> {
        if (!this.running && !this.hasPending) return Promise.resolve();
        return new Promise((resolve) => this.waiters.push(resolve));
    }

    get busy(): boolean {
        return this.running || this.hasPending;
    }
}

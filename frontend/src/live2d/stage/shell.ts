// #舞台 · #舞台
/**
 * 宿主壳：舞台的生命周期（挂上 / 摘下 / 暂停 / 销毁）与尺寸变化。
 *
 * 这是「壳」概念——尺寸怎么算是 space 的事，画布渲染是 stage 的事；
 * 壳只回答两个问题：现在挂在哪个宿主上、尺寸变了该通知谁。
 * 把 paused / disposed / host 和 ResizeObserver 关在这里，stage 不再自己记状态。
 */

export interface ShellDeps {
    canvas: HTMLCanvasElement;
    /** 宿主宽度变了（或首次挂上）时调用，单位 px */
    onResize(width: number): void;
    /** 暂停状态翻转：暂停要停 ticker，恢复要重启 */
    onPause(paused: boolean): void;
    /** 摘下来时的清理（例如隐藏调试叠层） */
    onDetach?(): void;
}

export interface Shell {
    /** 挂到宿主上：搬画布、观察尺寸、解除暂停 */
    attach(host: HTMLElement): void;
    /** 从宿主上摘下：暂停、停止观察、移除画布 */
    detach(): void;
    /** 宿主宽度变化时由外部（applyView 等）主动调 */
    resize(): void;
    setPaused(paused: boolean): void;
    paused(): boolean;
    isDisposed(): boolean;
    host(): HTMLElement | null;
    dispose(): void;
}

export const createShell = (deps: ShellDeps): Shell => {
    // 初始按暂停算：attach() 里的 setPaused(false) 负责真正启动 ticker
    let paused = true;
    let disposed = false;
    let host: HTMLElement | null = null;

    // 壳只负责「拿宿主宽度 + 守卫」，尺寸计算全在 space
    function resizeNow(): void {
        if (disposed || !host) return;
        deps.onResize(host.clientWidth);
    }

    const observer = new ResizeObserver(() => resizeNow());
    window.addEventListener("resize", () => resizeNow());

    return {
        attach(target: HTMLElement) {
            if (disposed) return;
            host = target;
            if (deps.canvas.parentElement !== target) target.appendChild(deps.canvas);
            observer.disconnect();
            observer.observe(target);
            this.setPaused(false);
            resizeNow();
        },
        detach() {
            if (disposed) return;
            this.setPaused(true);
            observer.disconnect();
            host = null;
            deps.canvas.remove();
            deps.onDetach?.();
        },
        resize() {
            resizeNow();
        },
        setPaused(value: boolean) {
            if (disposed || paused === value) return;
            paused = value;
            deps.onPause(value);
        },
        paused: () => paused,
        isDisposed: () => disposed,
        host: () => host,
        dispose() {
            if (disposed) return;
            disposed = true;
            observer.disconnect();
            host = null;
        },
    };
};

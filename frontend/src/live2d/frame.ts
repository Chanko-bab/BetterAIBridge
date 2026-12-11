/**
 * 帧管线：每帧调用谁、按什么顺序。
 *
 * 这是「帧」概念的全部——它不持有数据，只把同一份调用顺序写在一处，
 * 让「谁先谁后」成为可以读的代码，而不是散在装配函数里的三处 internal.on。
 *
 * 注册顺序即调用顺序：
 *   1. 表情：把当前表情的权重往目标逼近（表达式层自己的每帧事）
 *   2. 嘴型：把语音电平写进嘴型参数（没有嘴型参数时不注册）
 *   3. 整帧：微动 → 清掩码 → 提线 → 摆位 → 清掩码
 *
 * 探测期整帧让给 probeShot（`probing()` 为真）：微动用 performance.now 加随机数、
 * 运行时接线与摆位都会让同一组参数两次渲染不同（实测 5%，足以把方向量成噪声）。
 */

export interface FrameTasks {
    /** 每帧钩子的注册入口（Stage 里是 internal.on("beforeModelUpdate", cb)） */
    onUpdate(callback: () => void): void;
    /** 探测进行中：整帧必须只由探测写值决定 */
    probing(): boolean;
    /** 表情层缓动 */
    tickExpression(): void;
    /** 嘴型电平（null = 没有可用嘴型参数） */
    tickVoice: (() => void) | null;
    /** 微动：眨眼、视线漂移 */
    tickMicro(): void;
    /** 清参数掩码：下一帧由各层重新声明自己占用了哪些参数 */
    clearMask(): void;
    /** 提线运行时：头捕 / 眼线写入 */
    tickTether(): void;
    /** 摆位：基座 + 头捕位移 */
    placeModel(): void;
}

export interface Frame {
    /** 卸载：帧回调只做短路，不再参与渲染 */
    stop(): void;
}

export const createFrame = (tasks: FrameTasks): Frame => {
    let stopped = false;

    tasks.onUpdate(() => {
        if (!stopped) tasks.tickExpression();
    });

    if (tasks.tickVoice) {
        const tickVoice = tasks.tickVoice;
        tasks.onUpdate(() => {
            if (!stopped) tickVoice();
        });
    }

    tasks.onUpdate(() => {
        if (stopped || tasks.probing()) return;
        tasks.tickMicro();
        // 静止锁：先清掩码，运行时把全部参数重写一遍，覆盖微动分支的写入
        tasks.clearMask();
        tasks.tickTether();
        tasks.placeModel();
        // 掩码每帧清空：下一帧由各层重新声明自己占用的参数
        tasks.clearMask();
    });

    return {
        stop() {
            stopped = true;
        },
    };
};

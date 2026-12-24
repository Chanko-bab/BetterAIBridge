// #舞台 · #舞台
/**
 * 帧管线：每帧调用谁、按什么顺序。
 *
 * 这是「帧」概念的全部——它不持有数据，只把同一份调用顺序写在一处，
 * 让「谁先谁后」成为可以读的代码。
 *
 * 顺序（探测期整帧让给 probeShot）：
 *   引擎 update 之前：提线/表情/嘴型推进一次并写参（部分模型的 physics 把这些参数
 *   当作输入，必须在 physics.evaluate 之前写入，输出参数才能跟上）。
 *   引擎 beforeModelUpdate（physics 之后、coreModel.update 之前）：把本帧各层的
 *   最终写值原样再落一次，压过“把标准参数直接当 physics 输出”的模型（如大肥鱼）。
 *
 * 探测期（`probing()` 为真）整帧跳过：驱动随机数、动态层接线与摆位都会让同一组参数
 * 两次渲染不同（实测 5%，足以把方向量成噪声）。
 */

export interface FrameTasks {
    /** 引擎 update 之前的注册入口：推进各层一次并记录本帧写值 */
    onBeforeUpdate(callback: () => void): void;
    /** 物理之后、coreModel.update 之前再次落值（不推进各层） */
    onUpdate(callback: () => void): void;
    /** 探测进行中：整帧必须只由探测写值决定 */
    probing(): boolean;
    /** 推进提线/表情/嘴型/摆位并快照本帧写过的参数 */
    advance(): void;
    /** 把本帧写值再次绝对写入，不改变层状态 */
    reapply(): void;
}

export interface Frame {
    /** 卸载：帧回调只做短路，不再参与渲染 */
    stop(): void;
}

export const createFrame = (tasks: FrameTasks): Frame => {
    let stopped = false;

    tasks.onBeforeUpdate(() => {
        if (stopped || tasks.probing()) return;
        tasks.advance();
    });

    tasks.onUpdate(() => {
        if (stopped || tasks.probing()) return;
        tasks.reapply();
    });

    return {
        stop() {
            stopped = true;
        },
    };
};

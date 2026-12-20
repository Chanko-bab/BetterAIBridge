/**
 * 帧管线：每帧调用谁、按什么顺序。
 *
 * 这是「帧」概念的全部——它不持有数据，只把同一份调用顺序写在一处，
 * 让「谁先谁后」成为可以读的代码。
 *
 * 顺序（单一整帧回调，探测期整帧让给 probeShot）：
 *   clearMask → tickTether（动态拟真：驱动采样→耦合→弹簧→resolve 写底层）
 *   → tickExpression（表情在动态输出上叠加并占掩码）
 *   → tickVoice（语音独占嘴型开合）
 *   → placeModel（摆位）→ clearMask
 *
 * 探测期（`probing()` 为真）整帧跳过：驱动随机数、动态层接线与摆位都会让同一组参数
 * 两次渲染不同（实测 5%，足以把方向量成噪声）。
 */

export interface FrameTasks {
    /** 每帧钩子的注册入口（Stage 挂在引擎 beforeModelUpdate：物理/表达式之后、coreModel.update 之前） */
    onUpdate(callback: () => void): void;
    /** 探测进行中：整帧必须只由探测写值决定 */
    probing(): boolean;
    /** 表情层缓动（叠加在动态层输出上） */
    tickExpression(): void;
    /** 嘴型电平（null = 没有可用嘴型参数） */
    tickVoice: (() => void) | null;
    /** 清参数掩码：下一帧由各层重新声明自己占用了哪些参数 */
    clearMask(): void;
    /** 提线运行时 / 动态拟真：本帧各 DOF 的最终值写到底层 */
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
        if (stopped || tasks.probing()) return;
        tasks.clearMask();
        tasks.tickTether();
        tasks.tickExpression();
        tasks.tickVoice?.();
        tasks.placeModel();
        // 掩码每帧清空：下一帧由各层重新声明自己占用了哪些参数
        tasks.clearMask();
    });

    return {
        stop() {
            stopped = true;
        },
    };
};

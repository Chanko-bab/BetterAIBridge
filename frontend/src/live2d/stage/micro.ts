// #舞台 · #舞台
/**
 * Live2D 微动：眨眼 + 位置漂移状态。
 *
 * 只改 `micro` 这一组状态与它独占的两个眼参数；不碰位移（漂移量由 space 读取）、
 * 动作、表情。场景宽高从外面拿，保持这个文件可测（不依赖 window）。
 */

export interface MicroDeps {
    now(): number;
    screen(): {width: number; height: number};
    /** 写一个参数；负数索引或值被掩码占用时由这里直接跳过 */
    write(idx: number, value: number): void;
    eyeL: number;
    eyeR: number;
    /** 有动作在播时不眨眼（避免和动作抢眼睛） */
    busy(): boolean;
}

export interface MicroDebug {
    blinks: number;
    gazeX: number;
    gazeY: number;
    driftX: number;
    driftY: number;
}

export interface Micro {
    /** 每帧调用：`idleMotion` 为 false 时只收回眨眼，不产生新漂移 */
    tick(idleMotion: boolean): void;
    /** 切页/调试前归零：眼睛复位为睁开 */
    reset(): void;
    debug(): MicroDebug;
}

/** 自动眨眼：暂时关掉（原作者开关），保留常量方便恢复。 */
const AUTO_BLINK = false;
const rand = (a: number, b: number): number => a + Math.random() * (b - a);

export function createMicro(deps: MicroDeps): Micro {
    const micro = {
        blinks: 0,
        blinkAt: 0,
        blinkStart: -1,
        blinkDur: 140,
        blinkNext: 0,
        gazeAt: 0,
        gazeStart: 0,
        gazeFromX: 0,
        gazeFromY: 0,
        gazeToX: 0,
        gazeToY: 0,
        driftAt: 0,
        driftStart: 0,
        driftDur: 4000,
        driftX: 0,
        driftY: 0,
    };

    return {
        tick(idleMotion: boolean) {
            const now = deps.now();
            if (idleMotion) {
                const busy = deps.busy();
                // 眨眼：2.5-6.5 秒一次，15% 概率连眨；140 ms 一个完整闭合
                if (AUTO_BLINK && !busy && now >= micro.blinkAt) {
                    micro.blinks += 1;
                    micro.blinkStart = now;
                    micro.blinkDur = 140;
                    micro.blinkNext = now + rand(2500, 6500);
                    if (Math.random() < 0.15) micro.blinkNext = now + micro.blinkDur + rand(180, 260);
                    micro.blinkAt = micro.blinkNext;
                }
                if (micro.blinkStart >= 0) {
                    const t = (now - micro.blinkStart) / micro.blinkDur;
                    if (t >= 1) {
                        micro.blinkStart = -1;
                        deps.write(deps.eyeL, 1);
                        deps.write(deps.eyeR, 1);
                    } else {
                        // 43% 时间闭合，其余张开；眼参数 1 = 睁开
                        const close = t < 0.43 ? t / 0.43 : 1 - (t - 0.43) / 0.57;
                        const v = Math.max(0, 1 - close);
                        deps.write(deps.eyeL, v);
                        deps.write(deps.eyeR, v);
                    }
                }
                // 位置漂移：10-20 秒一次，4 秒一程，幅度 ±2% / ±1.2%
                if (now >= micro.driftAt) {
                    micro.driftAt = now + rand(10000, 20000);
                    micro.driftStart = now;
                    micro.driftDur = 4000;
                    const screen = deps.screen();
                    micro.driftX = rand(-0.02, 0.02) * screen.width;
                    micro.driftY = rand(-0.012, 0.012) * screen.height;
                }
            } else if (micro.blinkStart >= 0) {
                micro.blinkStart = -1;
            }
        },
        reset() {
            micro.blinkStart = -1;
            micro.gazeStart = 0;
            micro.gazeFromX = micro.gazeFromY = micro.gazeToX = micro.gazeToY = 0;
            micro.gazeAt = 0;
            micro.driftStart = 0;
            micro.driftX = micro.driftY = 0;
            deps.write(deps.eyeL, 1);
            deps.write(deps.eyeR, 1);
        },
        debug() {
            return {
                blinks: micro.blinks,
                gazeX: micro.gazeToX,
                gazeY: micro.gazeToY,
                driftX: micro.driftX,
                driftY: micro.driftY,
            };
        },
    };
}

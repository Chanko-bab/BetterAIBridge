/**
 * 提线（tether）：24 行几何运行时 + 调试叠层的装配与生命周期。
 *
 * 24 行几何表、坐标换算、叠层绘制仍在 `frontend/src/tether/*`；这里只负责
 * 把运行时与叠层接起来，并把「提线 → 空间」的位移回灌交给注入的 setOffset。
 */

import { CoordRuntime } from "../tether/runtime";
import { makeStageAdapter } from "../tether/stageAdapter";
import { mountDebugOverlay, type DebugOverlayHandle } from "../tether/debugOverlay";
import type { RegionSpec } from "../tether/inputMap";
import type { DofCalib } from "../tether/coordinateSystem";
import type { InternalModel } from "./session";

export interface TetherDeps {
    internal: InternalModel;
    /** 参数 id → 核心层下标（<0 表示模型没有这个参数） */
    paramIndex(id: string): number;
    /** 按下标写参数（带掩码语义，由外壳提供） */
    writeParam(id: string, value: number): void;
    canvas: HTMLCanvasElement;
    /** setVisible(true) 时叠层挂载的目标（外壳的原始宿主） */
    debugHost: HTMLElement;
    regionSpec(): RegionSpec;
    /** 提线兜底位移，写回空间（归一化 0..1） */
    setOffset(x: number, y: number): void;
}

export interface Tether {
    runtime: CoordRuntime;
    tick(): void;
    setDof(lineId: string, dofKey: string, value: number): void;
    debugState(): Record<string, number>;
    onDof(cb: ((lineId: string, dofKey: string, value: number) => void) | null): void;
    mountOverlay(popHost: HTMLElement): void;
    setVisible(visible: boolean): void;
    refresh(): void;
    setCalib(calib: Record<string, DofCalib>): void;
    readonly calibrated: boolean;
    dispose(): void;
}

export function createTether(deps: TetherDeps): Tether {
    let dofListener: ((lineId: string, dofKey: string, value: number) => void) | null = null;

    const runtime = new CoordRuntime(makeStageAdapter({
        hasParam: (id) => deps.paramIndex(id) >= 0,
        writeParam: (id, v) => deps.writeParam(id, v),
        // 模型没有接骨架的位置参数时，用整体位移兜底（与调试台同一套）
        setOffset: (x, y) => deps.setOffset(x, y),
    }));

    // 调试叠层：拖动每条线直接驱动 runtime；onDof 回调让右侧「参数调试」滑条跟着走
    const overlay: DebugOverlayHandle = mountDebugOverlay({
        runtime,
        activeRegion: deps.regionSpec,
        canvas: deps.canvas,
        onDof: (lineId, dofKey, value) => dofListener?.(lineId, dofKey, value),
    });

    return {
        runtime,
        tick() {
            runtime.tick();
        },
        setDof(lineId: string, dofKey: string, value: number) {
            runtime.setDof(lineId as never, dofKey, value);
            runtime.tick();
        },
        debugState() {
            const out: Record<string, number> = {};
            const st = runtime.state();
            for (const lineId of Object.keys(st)) {
                const row = st[lineId as keyof typeof st] as Record<string, number> | undefined;
                if (!row) continue;
                for (const k of Object.keys(row)) out[`${lineId}.${k}`] = row[k];
            }
            return out;
        },
        onDof(cb) {
            dofListener = cb;
        },
        mountOverlay(popHost: HTMLElement) {
            overlay.attach(popHost);
            // 默认隐藏：几何框架只在「参数调试」弹出时显示，隐藏时 display:none 不可选中/拖动
            overlay.setVisible(false);
        },
        setVisible(visible: boolean) {
            if (visible) overlay.attach(deps.debugHost);
            overlay.setVisible(visible);
            if (visible) overlay.refresh();
        },
        refresh() {
            overlay.refresh();
        },
        setCalib(calib: Record<string, DofCalib>) {
            runtime.setCalib(calib);
        },
        get calibrated() {
            return runtime.calibrated;
        },
        dispose() {
            overlay.dispose();
        },
    };
}

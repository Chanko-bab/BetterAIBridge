// #舞台 · #舞台
/**
 * 提线（tether）：24 行几何运行时 + 调试叠层的装配与生命周期。
 *
 * 24 行几何表、坐标换算、叠层绘制仍在 `frontend/src/tether/*`；这里只负责
 * 把运行时与叠层接起来，并把「提线 → 空间」的位移回灌交给注入的 setOffset。
 */

import { CoordRuntime } from "../../emotion-visual/tether/runtime/runtime";
import { DynamicsLayer, type DynamicsDebug, type ProfileName } from "../../emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../emotion-visual/body";
import type { BodyAssetPort } from "../../emotion-visual/body";
import { makeStageAdapter } from "../../emotion-visual/tether/core/stageAdapter";
import { mountDebugOverlay, type DebugOverlayHandle } from "../../emotion-visual/debug/overlay";
import type { RegionSpec } from "../../emotion-visual/tether/core/inputMap";
import type { DofCalib } from "../../emotion-visual/tether/core/coordinateSystem";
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
    /** 皮套自带表情/动作的通道；缺省即模型没有资产 */
    assets?: BodyAssetPort;
}

export interface Tether {
    runtime: CoordRuntime;
    /** 神/形/表情目标层：只写目标 S，不直接写参 */
    readonly body: BodyRuntime;
    tick(): void;
    setDof(lineId: string, dofKey: string, value: number): void;
    debugState(): Record<string, number>;
    onDof(cb: ((lineId: string, dofKey: string, value: number) => void) | null): void;
    mountOverlay(popHost: HTMLElement): void;
    setVisible(visible: boolean): void;
    /** 调试抽屉的「皮套动作」页：恢复动态拟真并让身体运行时接管预览。 */
    setBodyPreview(enabled: boolean): void;
    refresh(): void;
    setCalib(calib: Record<string, DofCalib>): void;
    readonly calibrated: boolean;
    /** 调试叠层/探针接管时关闭动态拟真；恢复时从当前姿态继续。 */
    setDynamicsEnabled(enabled: boolean): void;
    setDynamicsProfile(profile: ProfileName): void;
    setDynamicsAuthority(authority: Record<string, number>): void;
    setDriversEnabled(enabled: boolean): void;
    debugDynamics(): DynamicsDebug | null;
    dispose(): void;
}

export function createTether(deps: TetherDeps): Tether {
    let dofListener: ((lineId: string, dofKey: string, value: number) => void) | null = null;

    const runtime = new CoordRuntime(
        makeStageAdapter({
            hasParam: (id) => deps.paramIndex(id) >= 0,
            writeParam: (id, v) => deps.writeParam(id, v),
            // 模型没有接骨架的位置参数时，用整体位移兜底（与调试台同一套）
            setOffset: (x, y) => deps.setOffset(x, y),
        }),
        undefined,
        undefined,
        {},
        new DynamicsLayer(),
    );
    // 动态形进入时的自然随机：独立源，不与下位抽签/DynamicsLayer 共流（测试可注入确定性种子）。
    const body = new BodyRuntime(runtime, { assets: deps.assets, dynamicRng: Math.random });

    // 调试叠层：拖动每条线直接驱动 runtime；onDof 回调让右侧「参数调试」滑条跟着走
    const overlay: DebugOverlayHandle = mountDebugOverlay({
        runtime,
        activeRegion: deps.regionSpec,
        canvas: deps.canvas,
        onDof: (lineId, dofKey, value) => dofListener?.(lineId, dofKey, value),
    });

    return {
        runtime,
        body,
        tick() {
            body.tick();
            runtime.tick();
        },
        setDof(lineId: string, dofKey: string, value: number) {
            runtime.setDof(lineId as never, dofKey, value);
            runtime.tick();
            overlay.refresh();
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
            // 参数调试期间人工接管：停掉动态拟真，避免拖动与呼吸/眨眼打架
            runtime.setDynamicsEnabled(!visible);
            body.setPaused(visible);
            body.setTakeover(visible ? "manual" : "none");
            // 页面重建后 debugHost 可能是已经脱离 DOM 的旧节点；始终挂到当前画布的宿主
            if (visible) overlay.attach(deps.canvas.parentElement ?? deps.debugHost);
            overlay.setVisible(visible);
            if (visible) overlay.refresh();
        },
        setBodyPreview(enabled: boolean) {
            if (!enabled) return;
            runtime.setDynamicsEnabled(true);
            body.setPaused(false);
            body.setTakeover("none");
            overlay.setVisible(false);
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
        setDynamicsEnabled(enabled: boolean) {
            runtime.setDynamicsEnabled(enabled);
            body.setPaused(!enabled);
            body.setTakeover(enabled ? "none" : "manual");
        },
        setDynamicsProfile(profile: ProfileName) {
            body.setProfile(profile);
            runtime.setDynamicsProfile(profile);
        },
        setDynamicsAuthority(authority: Record<string, number>) {
            runtime.setDynamicsAuthority(authority);
        },
        setDriversEnabled(enabled: boolean) {
            runtime.setDriversEnabled(enabled);
        },
        debugDynamics() {
            return runtime.debugDynamics();
        },
        dispose() {
            overlay.dispose();
        },
    };
}

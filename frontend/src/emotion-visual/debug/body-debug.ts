/**
 * 调试抽屉的「皮套动作」页：按「情绪神 → 下位神（姿态/表情）→ 神的形」层级实时预览。
 * 主显 12 情绪神 + 平静；旧 12 风格库保留兼容入口。边界：只调用 BodyRuntime 公开接口并展示目录。
 */

import type { Live2DStageHandle } from "../../live2d-stage";
import type { BodyRuntime } from "../body/runtime";
import type {
    ActiveSpirit,
    BodyDebugRestore,
    BodyDimension,
    BodySnapshot,
    EmotionSpiritSpec,
    FormPhase,
    LowerSpiritSpec,
} from "../body/types";
import type { ProfileName } from "../tether/dynamics";
import { formFromSpiritId, isDynamicForm } from "../body/form-plan";
import type { HeadBudget } from "../body/head-budget";
import { DEBUG_ACTION_OPTIONS, DEBUG_BASE_OPTIONS } from "../body/types";
import {
    DEBUG_EMOTION_BASELINE,
    DEBUG_EMOTION_KEYS,
    DEBUG_EMOTION_MAX,
    createDebugEmotionValues,
    type DebugEmotionKey,
    type DebugEmotionValues,
} from "../body/debug-emotion";
import {
    EYE_LABELS,
    HEAD_LABELS,
    buildPostureVisualGroups,
    expressionLineLabels,
    parsePoseCase,
    postureVisualCount,
    type PoseDirection,
} from "../body/visual-layer";
import { EMOTION_LABELS, esc } from "../../panel/core";

export interface SpeechPreviewButtonState {
    /** 预览槽自身是否开启（与 TTS 槽、speechSource 无关）。 */
    previewing: boolean;
    /** 点击按钮后应写入 setSpeechActive 的目标状态：只切换预览槽。 */
    nextActive: boolean;
    label: string;
    note: string;
}

/**
 * F6：说话预览按钮只依据独立预览槽状态；TTS 占用嘴型/叠加时（speechSource === "tts"）
 * 不得把按钮误显示成“关闭”，点击也只开关预览槽、不触碰 TTS 槽。
 */
export function speechPreviewButtonState(
    snap: Pick<BodySnapshot, "speechSlots" | "speechSource">,
): SpeechPreviewButtonState {
    const previewing = snap.speechSlots?.preview === true;
    const ttsActive = snap.speechSlots?.tts === true || snap.speechSource === "tts";
    return {
        previewing,
        nextActive: !previewing,
        label: previewing ? "停止预览说话（无声）" : "预览说话（无声，模拟嘴型与叠加）",
        note: previewing
            ? (ttsActive ? "仅预览槽；真实 TTS 仍由 setSpeechAudio 控制（TTS 活跃中，嘴型/叠加优先走 TTS）" : "仅预览槽；真实 TTS 仍由 setSpeechAudio 控制")
            : (ttsActive ? "TTS 活跃中；可单独开启/停止预览槽（无声）" : ""),
    };
}

/**
 * F8：旧风格库按钮是调试强入口，与 bridge 的风格神分支一致——始终直接强切（setFace(null) + setSpirit），
 * 不因“直接强切”复选框未勾选而退化为可入队/可被抢占的 requestSpirit。
 */
export function applyDebugLegacySpirit(body: BodyRuntime, spiritId: string): boolean {
    body.setFace(null);
    return body.setSpirit(spiritId, { priority: 0 });
}

export interface BodyDebugDeps {
    getStage: () => Live2DStageHandle | null;
}

export interface BodyDebugHandle {
    readonly el: HTMLElement;
    open(): void;
    close(): void;
    stop(): void;
}

const PROFILE_LABELS: Array<[ProfileName, string]> = [
    ["realistic", "拟真"],
    ["anime", "动漫"],
    ["streamer", "主播"],
];

const FORM_PHASE_LABELS: Record<FormPhase, string> = {
    enter: "进入",
    stay: "停留",
    exit: "离开",
};

const DIMENSION_LABELS: Record<BodyDimension, string> = {
    posture: "姿态",
    expression: "表情",
};
const LIBRARY_CATEGORY_ORDER = ["head", "eyes", "body", "arms", "capture", "composite"];
const LIBRARY_CATEGORY_LABELS: Record<string, string> = {
    head: "头部",
    eyes: "眼 / 表情",
    body: "身体",
    arms: "手臂",
    capture: "捕线",
    composite: "组合",
};

function captureState(body: BodyRuntime): BodyDebugRestore {
    const snap = body.snapshot();
    const dbg = body.debugState();
    const spiritPriority = typeof dbg.spiritPriority === "number" ? dbg.spiritPriority : 2;
    const formPriority = typeof dbg.formPriority === "number" ? dbg.formPriority : null;
    const emotionSpirits = body.catalog.emotionSpirits ?? [];
    const knownEmotion = (id: string | undefined): id is string => !!id && emotionSpirits.some((e) => e.id === id);
    const knownStyle = (id: string | undefined): id is string => !!id && body.catalog.spirits.some((g) => g.id === id);
    const knownSpirit = (id: string | undefined): id is string => knownEmotion(id) || knownStyle(id);
    const spirit = knownSpirit(snap.spirit)
        ? snap.spirit
        : knownSpirit(snap.switchTo)
            ? snap.switchTo
            : (emotionSpirits[0]?.id ?? body.catalog.spirits[0]?.id ?? "neutral");
    const style = knownStyle(snap.style) ? snap.style : undefined;
    const emotionSpirit = knownEmotion(snap.emotionSpirit) ? snap.emotionSpirit : undefined;
    const emotions = dbg.emotions && typeof dbg.emotions === "object"
        ? (dbg.emotions as DebugEmotionValues)
        : null;
    return {
        spirit,
        ...(style ? { style } : {}),
        ...(emotionSpirit ? { emotionSpirit } : {}),
        ...(snap.lowerSpirits?.length ? { lowerSpirits: [...snap.lowerSpirits] } : {}),
        spiritPriority,
        ...(snap.activeSpirits?.length ? { activeSpirits: snap.activeSpirits } : {}),
        form: snap.form,
        formPriority,
        face: snap.face,
        emotions,
        autoSpirit: dbg.autoSpirit === true,
    };
}

function emoLabel(key: string): string {
    return EMOTION_LABELS[key] ?? key;
}

function dimLabel(dimension: BodyDimension): string {
    return DIMENSION_LABELS[dimension] ?? dimension;
}

export function createBodyDebug(deps: BodyDebugDeps): BodyDebugHandle {
    const el = document.createElement("div");
    el.className = "bd-panel";
    el.innerHTML = `<div class="bd-hint" data-bd-hint>情绪神 = 基座 + 默认姿态 + 默认表情 + 默认动态形；姿态是 H（头线位置）× G（视线世界位置）的组合。调试姿态为静态核对：暂停动态形与自动选神，直接按所选 H/G 满幅显示，不经过情绪 p；静态核对只在请求真正立即执行时释放（被拒/入队/同神 no-op 不释放）。自动运行时头线才按情绪 p（≤5000 为 0，7000/7500/8500/10000 = 30%/40%/60%/80%）缩放，眼/捕/身不乘 p；显式动作形不受 p 限制；说话为独立叠加层，不占前景。请求式换神/形在忙时入队，仅 debug 来源可抢占当前前景（不清空已排队意图）；直接 set* 为强入口，会立即取消当前形并清空队列；旧风格库按钮始终按直接强切落座（不受“直切”复选框影响）</div>
        <div class="bd-block">
            <div class="bd-title">档位（皮套自动） <span class="bd-sub" data-bd-profile-now></span></div>
            <div class="bd-faces" data-bd-profiles></div>
        </div>
        <div class="bd-block">
            <div class="bd-title">视觉层姿态 <span class="bd-sub" data-bd-pose-count></span></div>
            <div class="bd-sub">上方选择视线世界位置 G，下方 3×3 选择头线位置 H；点选下位姿态进入静态核对（不走 p / 动态形），空格表示暂无对应下位神</div>
            <div class="bd-eyes" data-bd-eyes></div>
            <div class="bd-pose-grid" data-bd-pose-grid></div>
            <div class="bd-pose-foot">
                <span class="bd-sub">3×3 头线位置 H（上排 左上/上/右上，中排 左/中/右，下排 左下/下/右下）；眼睛方向为 G</span>
                <button type="button" class="bd-btn" data-bd-release-inspect style="display:none">退出静态核对</button>
                <button type="button" class="bd-btn" data-bd-clear-posture>清除姿态</button>
            </div>
        </div>
        <div class="bd-block">
            <div class="bd-title">头线最大幅度 <span class="bd-sub" data-bd-budget-now></span></div>
            <div class="bd-sub">自动运行时：p×物理量程（x±30° / y±20°），p：≤5000 为 0，7000/7500/8500/10000 = 30/40/60/80%；头线乘 p 时世界视线 G 不变，眼/捕/身本身不乘 p。静态核对与显式动作形不受 p 限制；说话叠加层不占前景，其增量单独写入；参数直调 100%</div>
        </div>
        <div class="bd-block">
            <div class="bd-title">形库前景（动作）与说话叠加 <span class="bd-sub" data-bd-library-now></span></div>
            <div class="bd-sub">按部位分组，调试入口全部可点（不受当前神的动作倾向限制）；说话为独立叠加层，可由真实语音（TTS，受 setSpeechAudio 控制）或下方按钮触发（仅预览槽），两槽独立：TTS 活跃时仍可单独开关预览槽（嘴型/叠加优先走 TTS），不占前景、不打断动作；动作可用性按逻辑神判定，说话编译按视觉覆盖神</div>
            <details class="bd-stack-details">
                <summary>形库动作 <span class="bd-sub" data-bd-library-count></span></summary>
                <div class="bd-lower-list bd-stack-list" data-bd-library-actions></div>
            </details>
            <div class="bd-lower-row">
                <div class="bd-lower-title">说话叠加与前景控制</div>
                <div class="bd-lower-list">
                    <button type="button" class="bd-btn" data-bd-speech>预览说话（无声，模拟嘴型与叠加）</button>
                    <button type="button" class="bd-btn bd-cancel" data-bd-library-cancel>取消前景形</button>
                </div>
            </div>
            <div class="bd-sub" data-bd-speech-note></div>
        </div>
        <div class="bd-block">
            <div class="bd-title">神（情绪 / 风格） <span class="bd-sub" data-bd-spirit-now></span></div>
            <div class="bd-sub" data-bd-switch-now></div>
            <div class="bd-sub" data-bd-transition-now></div>
            <div class="bd-sub" data-bd-queue-now></div>
            <div class="bd-sub" data-bd-reject-now></div>
            <label class="bd-check"><input type="checkbox" data-bd-direct> 直切（调试对照，不经过无形；仅作用于情绪神，旧风格库按钮始终直接强切）</label>
            <div class="bd-spirit-list" data-bd-spirits></div>
        </div>
        <div class="bd-block">
            <div class="bd-title">全局脸（自带表情，仅在无表情下位神时生效）</div>
            <div class="bd-faces" data-bd-faces></div>
        </div>
        <div class="bd-block">
            <div class="bd-title">情绪 <span class="bd-sub">临时值 ${DEBUG_EMOTION_BASELINE} 中点 · ${DEBUG_EMOTION_MAX} 上限</span></div>
            <div class="bd-emo-bar">
                <label class="bd-check"><input type="checkbox" data-bd-auto> 情绪自动选神（行为驱动）</label>
                <button class="btn" type="button" data-bd-emo-reset>归中</button>
            </div>
            <div class="bd-emo-now" data-bd-emo-spirit></div>
            <div class="bd-emo-list" data-bd-emo-list></div>
        </div>`;

    const spiritsWrap = el.querySelector<HTMLElement>("[data-bd-spirits]")!;
    const facesWrap = el.querySelector<HTMLElement>("[data-bd-faces]")!;
    const profilesWrap = el.querySelector<HTMLElement>("[data-bd-profiles]")!;
    const eyesWrap = el.querySelector<HTMLElement>("[data-bd-eyes]")!;
    const poseGridWrap = el.querySelector<HTMLElement>("[data-bd-pose-grid]")!;
    const poseCountNow = el.querySelector<HTMLElement>("[data-bd-pose-count]")!;
    const budgetNow = el.querySelector<HTMLElement>("[data-bd-budget-now]")!;
    const emoList = el.querySelector<HTMLElement>("[data-bd-emo-list]")!;
    const spiritNow = el.querySelector<HTMLElement>("[data-bd-spirit-now]")!;
    const switchNow = el.querySelector<HTMLElement>("[data-bd-switch-now]")!;
    const transitionNow = el.querySelector<HTMLElement>("[data-bd-transition-now]")!;
    const queueNow = el.querySelector<HTMLElement>("[data-bd-queue-now]")!;
    const rejectNow = el.querySelector<HTMLElement>("[data-bd-reject-now]")!;
    const directBox = el.querySelector<HTMLInputElement>("[data-bd-direct]")!;
    const profileNow = el.querySelector<HTMLElement>("[data-bd-profile-now]")!;
    const emoNow = el.querySelector<HTMLElement>("[data-bd-emo-spirit]")!;
    const autoBox = el.querySelector<HTMLInputElement>("[data-bd-auto]")!;
    const libraryNow = el.querySelector<HTMLElement>("[data-bd-library-now]")!;
    const libraryCount = el.querySelector<HTMLElement>("[data-bd-library-count]")!;
    const libraryActionsWrap = el.querySelector<HTMLElement>("[data-bd-library-actions]")!;
    const speechButton = el.querySelector<HTMLButtonElement>("[data-bd-speech]")!;
    const speechNote = el.querySelector<HTMLElement>("[data-bd-speech-note]")!;
    const libraryCancelButton = el.querySelector<HTMLButtonElement>("[data-bd-library-cancel]")!;

    const values: DebugEmotionValues = createDebugEmotionValues();
    const inputs = new Map<DebugEmotionKey, HTMLInputElement>();
    const valueLabels = new Map<DebugEmotionKey, HTMLElement>();
    for (const key of DEBUG_EMOTION_KEYS) {
        const row = document.createElement("label");
        row.className = "bd-emo-row";
        row.dataset.bdEmoRow = key;
        row.innerHTML = `<span class="bd-emo-name">${esc(emoLabel(key))}</span>
            <input type="range" min="0" max="${DEBUG_EMOTION_MAX}" step="100" value="${DEBUG_EMOTION_BASELINE}" data-bd-emo="${key}">
            <span class="bd-emo-val" data-bd-emo-val="${key}">${DEBUG_EMOTION_BASELINE}</span>`;
        emoList.appendChild(row);
        const input = row.querySelector<HTMLInputElement>("input")!;
        const label = row.querySelector<HTMLElement>(".bd-emo-val")!;
        inputs.set(key, input);
        valueLabels.set(key, label);
        input.addEventListener("input", () => {
            values[key] = Number(input.value);
            label.textContent = String(values[key]);
            const body = deps.getStage()?.body();
            if (!body) return;
            body.setEmotions({ ...values });
            body.setAutoSpirit(autoBox.checked);
            refresh();
        });
    }

    autoBox.addEventListener("change", () => {
        const body = deps.getStage()?.body();
        if (!body) return;
        body.setAutoSpirit(autoBox.checked);
        refresh();
    });

    let saved: BodyDebugRestore | null = null;
    let savedIntensity: { emotion: number; trait: number } | null = null;
    let savedProfile: ProfileName | null = null;
    let timer: number | null = null;
    let lastSpirits = "";
    let lastFaces = "";
    let lastProfiles = "";
    let lastEmoSig = "";
    let poseEye: PoseDirection | null = null;
    let lastActivePostureId: string | null = null;
    let lastPoseSignature = "";
    let lastBudgetText = "";
    let lastLibrarySig = "";

    const refresh = () => {
        const stage = deps.getStage();
        if (!stage) return;
        const body = stage.body();
        const snap = body.snapshot();
        const catalog = body.catalog;
        const emotionSpirits = catalog.emotionSpirits ?? [];
        const lowerMap = new Map<string, LowerSpiritSpec>((catalog.lowerSpirits ?? []).map((l) => [l.id, l]));
        const currentEmotion = snap.emotionSpirit ? emotionSpirits.find((e) => e.id === snap.emotionSpirit) : undefined;
        const styleId = snap.style ?? (snap.emotionSpirit ? currentEmotion?.baseStyle : (catalog.spirits.some((g) => g.id === snap.spirit) ? snap.spirit : undefined));
        const activeStyle = styleId ? catalog.spirits.find((g) => g.id === styleId) : undefined;
        const activeStyleLabel = activeStyle?.label ?? styleId ?? "无";
        const formSpec = snap.form ? catalog.forms.find((f) => f.id === snap.form) : undefined;
        const libraryForm = snap.libraryForm ?? null;
        const targetLabel = snap.switchTo
            ? (emotionSpirits.find((e) => e.id === snap.switchTo)?.label
                ?? catalog.spirits.find((g) => g.id === snap.switchTo)?.label
                ?? snap.switchTo)
            : "";
        const lowerNames = (snap.lowerSpirits ?? []).map((id) => lowerMap.get(id)?.label ?? id);
        if (currentEmotion) {
            spiritNow.textContent = `情绪：${currentEmotion.label} · 风格：${activeStyleLabel}${lowerNames.length ? ` · 下位神：${lowerNames.join(" / ")}` : ""}`;
        } else if (snap.stackSpirit) {
            const stack = (catalog.stackSpirits ?? []).find((s) => s.id === snap.stackSpirit);
            spiritNow.textContent = `叠加神：${stack?.label ?? snap.stackSpirit}${snap.soloLayer ? ` · 独显：${dimLabel(snap.soloLayer)}` : ""}`;
        } else {
            spiritNow.textContent = `${snap.spirit === "formless" ? "无形" : `风格：${activeStyleLabel}`}${lowerNames.length ? ` · 下位神：${lowerNames.join(" / ")}` : ""}`;
        }
        switchNow.textContent = snap.formless
            ? `无形（无神目标）${targetLabel ? ` · 切向 ${targetLabel}` : ""}`
            : snap.formPhase
                ? `形：${libraryForm?.label ?? formSpec?.label ?? snap.form} · ${FORM_PHASE_LABELS[snap.formPhase]}${targetLabel ? ` → 目标 ${targetLabel}` : ""}`
                : snap.switchTo
                    ? `切向 ${targetLabel}`
                    : snap.drift
                        ? `同神漂移：${snap.drift.from} → ${snap.drift.to}`
                        : "";
        const dbg = body.debugState() as {
            transition?: {
                targetEmotionId: string;
                elapsedMs: number;
                totalMs: number;
                headNear: boolean;
                eyeNear: boolean;
                pTrigger: number;
            } | null;
            lastReject?: { code: string; reason: string } | null;
            headBudget?: HeadBudget | null;
            pendingQueue?: Array<{ kind: string; id?: string; priority: number; source: string }>;
        };
        const tr = dbg.transition;
        transitionNow.textContent = tr
            ? `换神中 → ${emotionSpirits.find((e) => e.id === tr.targetEmotionId)?.label ?? tr.targetEmotionId} · ${Math.round(tr.elapsedMs)}/${tr.totalMs}ms · 头${tr.headNear ? "近" : "远"} · 眼${tr.eyeNear ? "近" : "远"} · p=${Math.round(tr.pTrigger * 100)}%`
            : "";
        rejectNow.textContent = dbg.lastReject
            ? `上次拒绝：${dbg.lastReject.code} · ${dbg.lastReject.reason}`
            : "";
        const queue = dbg.pendingQueue ?? [];
        queueNow.textContent = queue.length > 0
            ? `待执行队列：${queue.length} 条（${queue.map((q) => `${q.kind}${q.id ? `:${q.id}` : ""}#${q.priority}`).join(" / ")}）`
            : "待执行队列：0 条";
        const speechUi = speechPreviewButtonState(snap);
        speechButton.classList.toggle("is-active", speechUi.previewing);
        speechButton.textContent = speechUi.label;
        speechNote.textContent = speechUi.note;
        const profileLabel = PROFILE_LABELS.find(([id]) => id === snap.profile)?.[1] ?? snap.profile;
        profileNow.textContent = `当前：${profileLabel}`;
        if (lastProfiles !== snap.profile) {
            lastProfiles = snap.profile;
            profilesWrap.innerHTML = PROFILE_LABELS.map(([id, label]) =>
                `<button type="button" class="bd-btn ${snap.profile === id ? "is-active" : ""}" data-bd-profile="${id}">${label}</button>`,
            ).join("");
        }

        const selectedLower = new Set(snap.lowerSpirits ?? []);
        const inspectHold = snap.inspectHold === true;
        const lowerList = catalog.lowerSpirits ?? [];
        const activePosture = lowerList.find((l) => selectedLower.has(l.id) && l.technicalDimension === "posture");
        const activePose = activePosture ? parsePoseCase(activePosture.caseId) : null;
        if (activePosture && activePosture.id !== lastActivePostureId) {
            poseEye = activePose?.eye ?? poseEye;
            lastActivePostureId = activePosture.id;
        }
        if (!poseEye) poseEye = activePose?.eye ?? "C";
        const eyeGroups = buildPostureVisualGroups(lowerList);
        const selectedEyeGroup = eyeGroups.find((g) => g.eye === poseEye) ?? eyeGroups[0];
        poseCountNow.textContent = `${postureVisualCount(lowerList)} 个下位姿态 · 当前眼线：${selectedEyeGroup?.label ?? "中"}${inspectHold ? " · 静态核对中" : ""}`;
        const poseSignature = [
            poseEye,
            selectedEyeGroup?.label ?? "",
            selectedEyeGroup?.cells.map((cell) => `${cell.head}:${cell.lower?.id ?? ""}:${selectedLower.has(cell.lower?.id ?? "") ? "1" : "0"}`).join(","),
            activePosture?.id ?? "",
            inspectHold ? "inspect" : "",
        ].join("#");
        if (poseSignature !== lastPoseSignature) {
            lastPoseSignature = poseSignature;
            eyesWrap.innerHTML = eyeGroups.map((group) =>
                `<button type="button" class="bd-pose-tab ${group.eye === poseEye ? "is-active" : ""}" data-bd-eye="${group.eye}" title="眼线${group.label}（${group.count} 个下位姿态）">${esc(EYE_LABELS[group.eye])} <small>${group.count}</small></button>`,
            ).join("");
            poseGridWrap.innerHTML = (selectedEyeGroup?.cells ?? []).map((cell) => {
                const dir = `<span class="bd-pose-dir">${esc(HEAD_LABELS[cell.head])}</span>`;
                const lower = cell.lower;
                if (!lower) return `<div class="bd-pose-cell is-empty">${dir}<span class="bd-pose-name">—</span></div>`;
                const active = selectedLower.has(lower.id);
                const emotionLabel = catalog.emotionSpirits?.find((e) => e.id === lower.emotionId)?.label ?? lower.emotionId;
                return `<button type="button" class="bd-pose-cell bd-btn ${active ? "is-active" : ""}" data-bd-lower-spirit="${esc(lower.id)}" title="${esc(lower.id)} · ${esc(emotionLabel)} · ${esc(lower.label)}">${dir}<span class="bd-pose-name">${esc(lower.label)}</span><small>${esc(emotionLabel)}</small></button>`;
            }).join("");
            el.querySelector<HTMLElement>("[data-bd-clear-posture]")!.style.display = activePosture ? "" : "none";
            el.querySelector<HTMLElement>("[data-bd-release-inspect]")!.style.display = inspectHold ? "" : "none";
        }
        const budget = (dbg.headBudget as HeadBudget | null) ?? null;
        const budgetText = inspectHold
            ? "静态核对中：头线 H 与视线 G 满幅直接显示，不走 p 预算，动态形已暂停"
            : budget
            ? `当前 p=${Math.round(budget.factor * 100)}% · 允许 ±${budget.degrees.x.toFixed(1)}° / ±${budget.degrees.y.toFixed(1)}°（归一化 ±${budget.factor.toFixed(2)}）`
            : snap.formKind === "action"
                ? "当前是显式动作形，不使用 p 预算，按物理量程；说话叠加层另计"
                : snap.speechOverlay
                    ? "当前有说话叠加层（不占前景），基底预算照常；叠加增量单独写入"
                    : "当前无行为数据（自动头线按满幅兜底）";
        if (budgetText !== lastBudgetText) {
            lastBudgetText = budgetText;
            budgetNow.textContent = budgetText;
        }
        libraryNow.textContent = libraryForm
            ? `${libraryForm.kind === "speech" ? "旧说话前景" : "动作"}：${libraryForm.label}${snap.formPhase ? ` · ${FORM_PHASE_LABELS[snap.formPhase]}` : ""}`
            : snap.speechOverlay
                ? `说话叠加：${snap.speechOverlay.templateId} · 能量 ${snap.speechOverlay.energy.toFixed(2)}`
                : snap.speechActive
                    ? "说话叠加准备中"
                    : "无";
        const libraryActions = body.libraryActionList({ ignorePolicy: true });
        const librarySig = [
            snap.profile,
            ...libraryActions.map((a) => `${a.id}:${a.allowed ? 1 : 0}:${a.reason}`),
            libraryForm?.kind ?? "",
            libraryForm?.templateId ?? "",
            snap.speechActive ? "1" : "",
            snap.speechOverlay?.templateId ?? "",
        ].join("|");
        if (librarySig !== lastLibrarySig) {
            lastLibrarySig = librarySig;
            libraryCount.textContent = `${libraryActions.length} 个动作 · 全部可点`;
            const categories = new Map<string, typeof libraryActions>();
            for (const action of libraryActions) {
                const list = categories.get(action.category) ?? [];
                list.push(action);
                categories.set(action.category, list);
            }
            const categoryIds = [
                ...LIBRARY_CATEGORY_ORDER.filter((id) => categories.has(id)),
                ...[...categories.keys()].filter((id) => !LIBRARY_CATEGORY_ORDER.includes(id)),
            ];
            libraryActionsWrap.innerHTML = categoryIds.map((category) => {
                const list = categories.get(category) ?? [];
                const label = LIBRARY_CATEGORY_LABELS[category] ?? category;
                const buttons = list.map((a) => {
                    const active = libraryForm?.kind === "action" && libraryForm.templateId === a.id;
                    const title = [
                        a.id,
                        a.category,
                        a.summary,
                        a.reason ? `原策略：${a.reason}（调试已放开）` : "",
                    ].filter(Boolean).join(" · ");
                    return `<button type="button" class="bd-btn ${active ? "is-active" : ""}" data-bd-library-action="${esc(a.id)}" title="${esc(title)}">${esc(a.label)}</button>`;
                }).join("");
                return `<div class="bd-library-group"><div class="bd-lower-title">${esc(label)} <span class="bd-sub">${list.length}</span></div><div class="bd-lower-list bd-library-actions">${buttons}</div></div>`;
            }).join("");
            libraryCancelButton.disabled = !libraryForm;
        }
        const renderEmotion = (e: EmotionSpiritSpec): string => {
            const current = snap.emotionSpirit === e.id;
            const target = snap.switchTo === e.id;
            const baseStyle = catalog.spirits.find((g) => g.id === e.baseStyle);
            const defaultDynamic = catalog.forms.find((f) => f.id === e.defaultDynamic);
            const defaultExpression = lowerMap.get(e.defaultExpression);
            const specs = e.lowerSpirits
                .map((id) => lowerMap.get(id))
                .filter((l): l is LowerSpiritSpec => !!l);
            const chip = (l: LowerSpiritSpec): string => {
                const active = selectedLower.has(l.id);
                const technical = dimLabel(l.technicalDimension);
                const lines = expressionLineLabels(l, catalog);
                const tags = [
                    ...(lines.length ? [`提线:${lines.join(" / ")}`] : []),
                ];
                return `<button type="button" class="bd-btn ${active ? "is-active" : ""}" data-bd-lower-spirit="${esc(l.id)}" title="${esc(l.id)} · 风格 ${esc(l.styleId)}/${esc(l.caseId)} · 维度 ${technical}${lines.length ? ` · 提线 ${lines.join(" / ")}` : ""}">${esc(l.label)}${tags.length ? ` <small>${esc(tags.join(" · "))}</small>` : ""}</button>`;
            };
            const postureList = specs.filter((l) => l.technicalDimension === "posture");
            const expressionList = specs.filter((l) => l.technicalDimension === "expression");
            const groups = `<div class="bd-lower-col">
                    <div class="bd-lower-title">姿态 <span class="bd-sub">${postureList.length}</span></div>
                    <div class="bd-lower-list"><span class="bd-empty">见上方视觉层（眼线方向 → 头线位置）</span></div>
                </div>
                <div class="bd-lower-col">
                    <div class="bd-lower-title">表情 <span class="bd-sub">${expressionList.length}</span></div>
                    <div class="bd-lower-list">${expressionList.length ? expressionList.map(chip).join("") : `<span class="bd-empty">无</span>`}</div>
                </div>`;
            let formBlock = "";
            if (current) {
                const fromStyle = styleId ?? e.baseStyle;
                const styleForms = catalog.forms.filter((f) => formFromSpiritId(f) === fromStyle);
                const dynamicForms = styleForms.filter((f) => isDynamicForm(f));
                const actionForms = styleForms.filter((f) => !isDynamicForm(f));
                const phase = snap.formPhase ? ` · ${FORM_PHASE_LABELS[snap.formPhase]}` : "";
                const dynamicActive = !!(formSpec && isDynamicForm(formSpec));
                const dynamicLabel = dynamicActive
                    ? `${formSpec?.label ?? snap.form}${phase}`
                    : (dynamicForms.find((f) => f.id === e.defaultDynamic)?.label ?? dynamicForms[0]?.label ?? "无");
                const dynamicButtons = dynamicForms.map((f) =>
                    `<button type="button" class="bd-btn ${snap.form === f.id ? "is-active" : ""}" data-bd-form="${esc(f.id)}">${esc(f.label)} <small>${esc(f.id)}</small></button>`,
                );
                const actionButtons = actionForms.map((f) =>
                    `<button type="button" class="bd-btn ${snap.form === f.id ? "is-active" : ""}" data-bd-form="${esc(f.id)}">${esc(f.label)} <small>${esc(f.id)}</small></button>`,
                );
                if (snap.form && formSpec && !isDynamicForm(formSpec)) {
                    actionButtons.push(`<button type="button" class="bd-btn bd-cancel" data-bd-form-cancel>取消当前形</button>`);
                }
                formBlock = `<div class="bd-lower-row"><div class="bd-lower-title">默认动态形 <span class="bd-sub">${esc(dynamicLabel)}${dynamicActive ? phase : ""}</span></div><div class="bd-lower-list">${dynamicButtons.length ? dynamicButtons.join("") : `<span class="bd-empty">这个神暂时没有动态形</span>`}</div></div>
                    <div class="bd-lower-row"><div class="bd-lower-title">形 <span class="bd-sub">当前：${esc(formSpec?.label ?? "无")}${phase}</span></div><div class="bd-lower-list">${actionButtons.length ? actionButtons.join("") : `<span class="bd-empty">这个神暂时没有形</span>`}</div></div>`;
            }
            const badges = [
                ...(current ? ["当前"] : []),
                ...(target ? ["目标"] : []),
            ].join(" · ");
            return `<section class="bd-spirit-card ${current ? "is-current" : ""}" data-bd-emotion-card="${esc(e.id)}">
                <div class="bd-spirit-head">
                    <button type="button" class="bd-spirit-name ${current ? "is-active" : ""}" data-bd-emotion-spirit="${esc(e.id)}" title="${esc(e.id)}">${esc(e.label)}</button>
                    ${badges ? `<span class="bd-sub">${esc(badges)}</span>` : ""}
                </div>
                <div class="bd-emotion-meta">基座 ${esc(baseStyle?.label ?? e.baseStyle)} · 默认动态形 ${esc(defaultDynamic?.label ?? e.defaultDynamic)} · 默认表情 ${esc(defaultExpression?.label ?? e.defaultExpression)}</div>
                <div class="bd-lower-grid">${groups}</div>
                ${formBlock}
            </section>`;
        };

        const legacyButtons = catalog.spirits.map((g) => {
            const active = !snap.emotionSpirit && (snap.style === g.id || snap.spirit === g.id);
            return `<button type="button" class="bd-btn ${active ? "is-active" : ""}" data-bd-spirit="${esc(g.id)}" title="${esc(g.id)}">${esc(g.label)}</button>`;
        }).join("");
        const legacyBlock = `<div class="bd-lower-row">
            <div class="bd-lower-title">旧风格库 <span class="bd-sub">调试风格神=直接强切（清前景/清队列并落座目标风格） · 有效风格：${esc(activeStyleLabel)}</span></div>
            <div class="bd-lower-list">${legacyButtons}</div>
        </div>`;
        const stackSpirits = catalog.stackSpirits ?? [];
        const soloLayer = snap.soloLayer ?? "";
        const soloBlock = `<div class="bd-lower-row" data-bd-solo-row>
            <div class="bd-lower-title">分层独显 <span class="bd-sub">只看当前一层，其余停用</span></div>
            <div class="bd-lower-list">
                <button type="button" class="bd-btn ${soloLayer === "" ? "is-active" : ""}" data-bd-solo="">完整</button>
                <button type="button" class="bd-btn ${soloLayer === "posture" ? "is-active" : ""}" data-bd-solo="posture">只看姿态</button>
                <button type="button" class="bd-btn ${soloLayer === "expression" ? "is-active" : ""}" data-bd-solo="expression">只看表情</button>
            </div>
        </div>`;
        const stackButtons = stackSpirits.map((s) => {
            const active = snap.stackSpirit === s.id;
            return `<button type="button" class="bd-btn ${active ? "is-active" : ""}" data-bd-stack-spirit="${esc(s.id)}" title="${esc(s.id)}">${esc(s.label)}</button>`;
        }).join("");
        const stackBlock = stackSpirits.length
            ? `<details class="bd-stack-details" data-bd-stack-details>
                <summary>叠加神（姿态 × 表情） <span class="bd-sub">${stackSpirits.length} 个 · 显式组合，不套默认姿态</span></summary>
                <div class="bd-lower-list bd-stack-list" data-bd-stack-list>${stackButtons}</div>
            </details>`
            : "";

        const spiritSig = [
            snap.spirit,
            snap.style ?? "",
            snap.emotionSpirit ?? "",
            snap.stackSpirit ?? "",
            snap.soloLayer ?? "",
            (snap.lowerSpirits ?? []).join(","),
            (snap.activeSpirits ?? []).map((c) => `${c.dimension}:${c.spiritId}:${c.caseId}`).join(","),
            snap.form ?? "",
            snap.formPhase ?? "",
            snap.formless ? "formless" : "",
            snap.switchTo ?? "",
            snap.face ?? "",
            catalog.spirits.map((g) => [
                g.id,
                g.label,
                g.expressionLabel ?? "",
                Object.keys(g.face ?? {}).length,
                (g.cases ?? []).map((c) => `${c.id}:${c.dimension}:${c.label}`).join(","),
            ].join("~")).join("|"),
            catalog.forms.map((f) => `${f.id}:${f.label}:${formFromSpiritId(f)}`).join(","),
            emotionSpirits.map((e) => `${e.id}:${e.label}:${e.baseStyle}:${e.defaultDynamic}:${e.defaultExpression}:${e.lowerSpirits.join(",")}`).join("|"),
            (catalog.lowerSpirits ?? []).map((l) => `${l.id}:${l.label}:${l.visualDimension}:${l.technicalDimension}:${l.styleId}:${l.caseId}`).join("|"),
            (catalog.stackSpirits ?? []).map((s) => `${s.id}:${s.label}:${s.postureId}:${s.expressionId}`).join("|"),
        ].join("#");
        if (spiritSig !== lastSpirits) {
            lastSpirits = spiritSig;
            const emotionOnly = emotionSpirits.filter((e) => e.kind === "emotion");
            const calmOnly = emotionSpirits.filter((e) => e.kind === "calm");
            const calmSection = calmOnly.length
                ? `<div class="bd-emotion-section" data-bd-emotion-section="calm"><span class="bd-lower-title">平静状态</span><span class="bd-sub">无明确情绪时的基线，不是第 13 个情绪神</span></div>`
                : "";
            spiritsWrap.innerHTML = soloBlock + emotionOnly.map(renderEmotion).join("") + calmSection + calmOnly.map(renderEmotion).join("") + stackBlock + legacyBlock;
        }
        const faceSig = `${snap.face}|${catalog.faces.map((f) => `${f.id}:${f.label}`).join(",")}`;
        if (faceSig !== lastFaces) {
            lastFaces = faceSig;
            facesWrap.innerHTML = [
                `<button type="button" class="bd-btn ${snap.face ? "" : "is-active"}" data-bd-face="">无</button>`,
                ...catalog.faces.map((f) =>
                    `<button type="button" class="bd-btn ${snap.face === f.id ? "is-active" : ""}" data-bd-face="${esc(f.id)}">${esc(f.label)}</button>`,
                ),
            ].join("");
        }
        const emoSig = `${snap.spirit}|${snap.style ?? ""}|${snap.emotionSpirit ?? ""}|${(snap.lowerSpirits ?? []).join(",")}|${snap.face ?? ""}`;
        if (emoSig !== lastEmoSig) {
            lastEmoSig = emoSig;
            const baseSpirit = catalog.spirits.find((g) => g.id === styleId) ?? catalog.spirits.find((g) => g.id === snap.spirit);
            const linked = new Set(baseSpirit?.emotion ?? []);
            el.querySelectorAll<HTMLElement>("[data-bd-emo-row]").forEach((row) => {
                row.classList.toggle("is-linked", linked.has(row.dataset.bdEmoRow ?? ""));
            });
            const tags = (baseSpirit?.emotion ?? []).map((key) => esc(emoLabel(key))).join(" / ");
            const name = currentEmotion?.label ?? baseSpirit?.label ?? snap.spirit;
            emoNow.innerHTML = `当前神：<strong>${esc(name)}</strong>${tags ? ` · 关联情绪 ${tags}` : " · 无关联情绪"}`;
        }
    };

    const stop = () => {
        if (timer !== null) {
            window.clearInterval(timer);
            timer = null;
        }
    };

    const open = () => {
        if (saved) return;
        const stage = deps.getStage();
        if (!stage) return;
        const body = stage.body();
        const dbg = body.debugState();
        saved = captureState(body);
        savedIntensity = {
            emotion: typeof dbg.emotionIntensity === "number" ? dbg.emotionIntensity : 0,
            trait: typeof dbg.traitBias === "number" ? dbg.traitBias : 0,
        };
        savedProfile = body.snapshot().profile as ProfileName;
        if (saved.emotions) {
            for (const key of DEBUG_EMOTION_KEYS) {
                values[key] = saved.emotions[key];
                const input = inputs.get(key);
                if (input) input.value = String(values[key]);
                const label = valueLabels.get(key);
                if (label) label.textContent = String(values[key]);
            }
        }
        autoBox.checked = false;
        body.setAutoSpirit(false);
        body.setEmotions({ ...values });
        refresh();
        stop();
        timer = window.setInterval(refresh, 150);
    };

    const close = () => {
        stop();
        const stage = deps.getStage();
        if (saved && stage) {
            const body = stage.body();
            body.debugRestore(saved);
            if (!saved.emotions && savedIntensity) body.setIntensity(savedIntensity.emotion, savedIntensity.trait);
            if (savedProfile) body.setProfile(savedProfile);
        }
        saved = null;
        savedIntensity = null;
        savedProfile = null;
        lastSpirits = lastFaces = lastProfiles = lastEmoSig = "";
        lastPoseSignature = lastBudgetText = "";
        lastLibrarySig = "";
        lastActivePostureId = null;
        poseEye = null;
    };

    el.addEventListener("click", (ev) => {
        const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
            "[data-bd-eye],[data-bd-clear-posture],[data-bd-release-inspect],[data-bd-emotion-spirit],[data-bd-lower-spirit],[data-bd-solo],[data-bd-stack-spirit],[data-bd-spirit],[data-bd-form],[data-bd-form-cancel],[data-bd-face],[data-bd-profile],[data-bd-emo-reset],[data-bd-library-action],[data-bd-speech],[data-bd-library-cancel]",
        );
        if (!target) return;
        const body = deps.getStage()?.body();
        if (!body) return;
        if (target.dataset.bdEye) {
            poseEye = target.dataset.bdEye as PoseDirection;
            refresh();
            return;
        }
        if (target.hasAttribute("data-bd-clear-posture")) {
            body.clearLowerSpirit("posture");
            refresh();
            return;
        }
        if (target.hasAttribute("data-bd-release-inspect")) {
            body.releaseInspectHold();
            refresh();
            return;
        }
        if (target.dataset.bdEmotionSpirit) {
            const emotionId = target.dataset.bdEmotionSpirit;
            if (!directBox.checked) {
                body.requestEmotionSpirit(emotionId, DEBUG_BASE_OPTIONS);
            } else {
                body.setEmotionSpirit(emotionId, { priority: 0 });
            }
        } else if (target.dataset.bdLowerSpirit) {
            const lower = body.catalog.lowerSpirits?.find((l) => l.id === target.dataset.bdLowerSpirit);
            if (!lower) return;
            if (lower.technicalDimension === "expression") body.setFace(null);
            body.setLowerSpirit(lower.id, { priority: 0, staticPose: true });
        } else if (target.hasAttribute("data-bd-solo")) {
            const layer = (target.dataset.bdSolo || null) as BodyDimension | null;
            if (!body.setSoloLayer(layer)) body.recordReject("solo_layer_rejected", "当前无法切换分层独显");
        } else if (target.dataset.bdStackSpirit) {
            if (!body.setStackSpirit(target.dataset.bdStackSpirit, { priority: 0, staticPose: true })) {
                body.recordReject("stack_spirit_rejected", "叠加神切换失败");
            }
        } else if (target.dataset.bdSpirit) {
            const spiritId = target.dataset.bdSpirit;
            applyDebugLegacySpirit(body, spiritId);
        } else if (target.dataset.bdForm) {
            const formId = target.dataset.bdForm;
            const snap = body.snapshot();
            const currentForm = body.catalog.forms.find((f) => f.id === formId);
            if (snap.form === formId && currentForm && isDynamicForm(currentForm)) return;
            if (snap.form === formId) body.cancelForm();
            else {
                const form = body.catalog.forms.find((f) => f.id === formId);
                if (!form) return;
                const fromSpirit = formFromSpiritId(form);
                const effectiveStyle = snap.style ?? snap.spirit;
                if (fromSpirit && effectiveStyle !== fromSpirit) {
                    if (snap.emotionSpirit || snap.formless) return;
                    const expr = snap.activeSpirits?.find((c) => c.dimension === "expression");
                    const entries: ActiveSpirit[] = [{ spiritId: fromSpirit }];
                    if (expr) entries.push({ spiritId: expr.spiritId, caseId: expr.caseId });
                    if (!body.setSpirits(entries, { priority: 0 })) body.setSpirit(fromSpirit, { priority: 0 });
                }
                body.enterForm(formId, DEBUG_ACTION_OPTIONS);
            }
        } else if (target.hasAttribute("data-bd-form-cancel")) {
            body.cancelForm();
        } else if (target.dataset.bdLibraryAction) {
            const actionId = target.dataset.bdLibraryAction;
            const snap = body.snapshot();
            if (snap.libraryForm?.kind === "action" && snap.libraryForm.templateId === actionId) {
                body.cancelLibraryForeground();
            } else if (!body.enterLibraryAction(actionId, DEBUG_ACTION_OPTIONS)) {
                body.recordReject("library_action_rejected", "当前无法播放动作（可能被更高优先级或无形占用）");
            }
        } else if (target.hasAttribute("data-bd-speech")) {
            body.setSpeechActive(speechPreviewButtonState(body.snapshot()).nextActive);
        } else if (target.hasAttribute("data-bd-library-cancel")) {
            body.cancelLibraryForeground();
        } else if (target.hasAttribute("data-bd-face")) {
            const faceId = target.dataset.bdFace || null;
            if (faceId) {
                const snap = body.snapshot();
                const expressionLower = (body.catalog.lowerSpirits ?? []).find((l) =>
                    snap.lowerSpirits?.includes(l.id) && l.technicalDimension === "expression");
                if (snap.emotionSpirit && expressionLower) body.clearLowerSpirit("expression");
            }
            body.setFace(faceId);
        } else if (target.dataset.bdProfile) {
            body.setProfile(target.dataset.bdProfile as ProfileName);
        } else if (target.hasAttribute("data-bd-emo-reset")) {
            for (const key of DEBUG_EMOTION_KEYS) {
                values[key] = DEBUG_EMOTION_BASELINE;
                const input = inputs.get(key);
                if (input) input.value = String(DEBUG_EMOTION_BASELINE);
                const label = valueLabels.get(key);
                if (label) label.textContent = String(DEBUG_EMOTION_BASELINE);
            }
            body.setEmotions({ ...values });
            body.setAutoSpirit(autoBox.checked);
        }
        refresh();
    });

    return { el, open, close, stop };
}

// #身体
export { BodyRuntime } from "./runtime/runtime";
export { DEBUG_ACTION_OPTIONS, DEBUG_BASE_OPTIONS } from "./shared/types";
export { createBodyAssetPort } from "./runtime/assets";
export { bodyCatalog, loadBodyCatalog, validateBodyCatalog } from "./catalog/catalog";
export { profileGain, solveIntensity } from "./forms/intensity";
export {
    computeBehaviorProfile,
    resolveEmotionSpirit,
    resolveVisualEmotionSpirit,
    EmotionSelector,
} from "./forms/behavior";
export {
    defaultLowerIds,
    makeLowerSlots,
    resolveEmotionSelection,
} from "./forms/emotion-plan";
export { IdleLayer } from "./forms/idle-layer";
export { findDefaultDynamicForm, formKind, formLayer, isDynamicForm } from "./forms/form-plan";
export {
    HEAD_FACTOR_CEILING,
    HEAD_FACTOR_CEILINGS,
    HEAD_FACTOR_FLOOR,
    HEAD_PHYSICAL_LIMIT,
    computeHeadBudget,
    headAmplitudeFactor,
    isHeadLineKey,
} from "./forms/head-budget";
export type { HeadBudget } from "./forms/head-budget";
export type {
    BodyAssetPort,
    BodyAssetSpec,
    BodyCatalog,
    BodyCase,
    BodyDimension,
    ActiveSpirit,
    ActiveSpiritInfo,
    BodyRequestOptions,
    BodyRuntimeOptions,
    BodySnapshot,
    EmotionSpiritSpec,
    CurveKeyframe,
    FaceSpec,
    FormBasis,
    FormEndpoint,
    FormKind,
    FormLayer,
    FormMotionPathScale,
    FormMotionStyle,
    FormPath,
    FormPhase,
    FormSpec,
    SpiritSpec,
    LowerSpiritSpec,
    TransitionSpec,
    TransitionType,
} from "./shared/types";

// #控制面板 · #立绘
/**
 * 皮套三档（拟真 / 动漫 / 主播）：正式立绘页的档位状态。
 *
 * 原先只有调试抽屉能切档；删调试后由正式页常驻控件调用这里：
 * - 点击：写持久化（按智能体目标存 localStorage，跟标定表一样只属于本机 WebView 数据）；
 * - 同步运行时：stage.setDynamicsProfile → BodyRuntime.setProfile + CoordRuntime.setDynamicsProfile；
 * - 舞台就绪时：把上次档位补同步到身体/动态拟真运行时，避免重开页面回到默认档。
 */
import {dynamicsConfig} from "../../emotion-visual/tether/dynamics/config";
import type {ProfileName} from "../../emotion-visual/tether/dynamics/types";

/** 三档的展示顺序与中文名（正式页按钮 / 旧调试面板共用同一口径）。 */
export const PROFILE_LABELS: ReadonlyArray<readonly [ProfileName, string]> = [
    ["realistic", "拟真"],
    ["anime", "动漫"],
    ["streamer", "主播"],
];

export const isBodyProfile = (raw: unknown): raw is ProfileName =>
    raw === "realistic" || raw === "anime" || raw === "streamer";

/** 没存过档位时落到动态拟真 JSON 的默认档（当前 anime），不写死第二份默认值。 */
export const defaultBodyProfile = (): ProfileName => {
    const fallback = dynamicsConfig.defaultProfile as unknown;
    return isBodyProfile(fallback) ? fallback : "anime";
};

/** 档位持久化键：按立绘目标（智能体）分开，空目标用 default 兜底。 */
export const profileStorageKey = (target: string): string =>
    `bab.l2dProfile.${encodeURIComponent((target || "").trim() || "default")}`;

export const loadStoredProfile = (target: string): ProfileName => {
    try {
        const got = localStorage.getItem(profileStorageKey(target));
        return isBodyProfile(got) ? got : defaultBodyProfile();
    } catch {
        return defaultBodyProfile();
    }
};

export const saveStoredProfile = (target: string, profile: ProfileName): void => {
    try {
        localStorage.setItem(profileStorageKey(target), profile);
    } catch {
        // 存不下只影响下次进入，不挡当前切换。
    }
};

type ProfileStage = {setDynamicsProfile(profile: ProfileName): void};

/**
 * 点击某档：校验 → 持久化 → 同步运行时（stage.setDynamicsProfile 会同时更新 body 与动态拟真层）。
 * 舞台尚未就绪时只存盘，等 attachLive2D 里 syncStoredProfile 再补上。
 */
export const selectBodyProfile = (stage: ProfileStage | null, target: string, raw: unknown): ProfileName | null => {
    if (!isBodyProfile(raw)) return null;
    saveStoredProfile(target, raw);
    stage?.setDynamicsProfile(raw);
    return raw;
};

/** 舞台就绪时：把存档档位（没有就是默认档）同步到身体/动态拟真运行时。 */
export const syncStoredProfile = (stage: ProfileStage, target: string): ProfileName => {
    const profile = loadStoredProfile(target);
    stage.setDynamicsProfile(profile);
    return profile;
};

/** 当前档位：优先读运行中的身体快照（外部命令可能改过），否则读存档/默认。 */
export const currentBodyProfile = (
    stage: {body(): {snapshot(): {profile?: string}}} | null,
    target: string,
): ProfileName => {
    const live = stage?.body().snapshot().profile;
    if (isBodyProfile(live)) return live;
    return loadStoredProfile(target);
};

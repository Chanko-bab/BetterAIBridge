// #BAB主页 · #共享
import type {PageKey} from "../panel/shell/types";

/** BAB主页/面板共用的一次性启动参数（URL query 解析）。 */
export const RACES = ["正常人类", "亚兽人", "兽人", "精灵", "妖族", "机器人", "魔族", "其他"];

export const params = new URLSearchParams(location.search);
export const rawMode = params.get("mode");
export const mode: "selector" | "agent" | "create" | "import" | "detail" | "downloads" | "nanny" | "system-settings" | "live2d-mirror" =
    rawMode === "agent" ? "agent"
        : rawMode === "create" ? "create"
            : rawMode === "import" ? "import"
            : rawMode === "detail" ? "detail"
                : rawMode === "downloads" ? "downloads"
                    : rawMode === "nanny" ? "nanny"
                        : rawMode === "system-settings" ? "system-settings"
                            : rawMode === "live2d-mirror" ? "live2d-mirror"
                                : "selector";
export const initialSlug = params.get("slug") || "";
export const initialImportPath = params.get("path") || "";
export const initialName = params.get("name") || "";
export const initialPage: PageKey = ["chat", "relations", "notes", "folder", "live2d", "mods", "settings", "appearance", "logs"].includes(params.get("page") || "")
    ? (params.get("page") as PageKey)
    : "chat";

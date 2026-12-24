// #提线 · #坐标系
/**
 * 兼容入口：二维坐标系拆成两半，这里只做再导出。
 *   事实半边 → ./schema.ts（加载 JSON、校验、按 id 查表）
 *   换算半边 → ./resolve.ts（CoordState → Live2D 参数）
 * 现有 import 路径保持不变，避免一次无谓的全仓改名。
 */
export * from "./schema";
export * from "./resolve";

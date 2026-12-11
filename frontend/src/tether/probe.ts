/**
 * 提线探测（预提取 / 深提取）——纯计算层，不碰渲染、不碰 DOM。
 * 见 `探测提取-完整方案.md`、`提线探测-标定表-模板.md`、`提线底层二维坐标系-方向语义与标定-设计.md` §7。
 *
 * 流程（每一步都可以单独跑、单独验）：
 *   预提取 preExtract：参数枚举 → 按 21 个 DOF 的 std 绑定（含别名）→ 读 [min,max] 与定义点 default → 填 e/f/g。
 *   深提取 measureOf：逐 DOF 写极值渲染两帧 → 方向信号 → 判 pol；顺带量「到底动不动」（vis）。
 *   对接   toCalib  ：把表压成 resolve 需要的 {e,f,g,pol}；运行时走分段仿射。
 *   验证   checkCalib：几何极值 → 参数极值，逐行断言（同时验 pol 与分段仿射）。
 *
 * 事实优先级：核心层读数（min/max/default）> 像素实测（vis / 方向）> JSON 设计值。
 * 屏幕方向不可判的 DOF（旋转型、形变型）不猜：pol 记 semantic（Cubism 标准方向约定），并在 note 里说明。
 *
 * 实现按概念分在 ./probe/ 下，这里保持既有导入路径不变：
 *   model.ts  数据形态与 summary 不变式
 *   facts.ts  冻结的别名/屏幕期望/不可判清单/测量顺序
 *   pre.ts    预提取与作业清单
 *   signal.ts 像素信号（轮廓 / 局部跟踪 / 倾斜）
 *   apply.ts  写回表 + 压成标定字典 + 逐行验证
 *   report.ts 解析缓存、人话摘要、Markdown
 */
export * from "./probe/model";
export * from "./probe/facts";
export * from "./probe/pre";
export * from "./probe/signal";
export * from "./probe/apply";
export * from "./probe/report";

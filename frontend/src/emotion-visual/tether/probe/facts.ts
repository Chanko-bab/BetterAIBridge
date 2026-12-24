// #提线 · #探测
// 冻结的期望值：别名表、屏幕方向期望、不可判清单、测量顺序与可见门槛。
// 这些是"人根据坐标系与 Cubism 约定写死"的事实，不随模型变化，也不参与计算。


/**
 * 标准名 → 候选别名（按序取第一个存在的）。
 * 只放「不同模型对同一语义用了不同标准名」的情形；不做模糊匹配，避免把错的参数绑上。
 */
export const STD_ALIASES: Record<string, string[]> = {
  // 肩：Cubism 标准是 ParamShoulder，冻结表写的是 ParamShoulderY（Hiyori 只有前者）。
  ParamShoulderY: ["ParamShoulder"],
  // 口：部分模型只挂 ParamMouthOpenY 的变体。
  ParamMouthOpenY: ["ParamMouthOpen"],
};

/** 屏幕方向期望：几何 + 时，屏幕上应该看到什么。x 轴一律「跟手」（拖右=画面右）；「智能体视角相反」是语义层的事，不写进期望。 */
export interface Expect {
  axis: "dx" | "dy" | "roll" | "morph";
  sign: 1 | -1;
  why: string;
}

/**
 * 21 个 DOF 的期望屏幕方向。null = 该 DOF 的可见量不是简单平移（旋转/形变），
 * 屏幕方向不可靠可判 → pol 走 semantic，并在 note 里写明。
 */
export const SCREEN_EXPECT: Record<string, Expect | null> = {
  // 捕线：x/y 是舞台位移（帧换算，pol 由设计定），depth/tilt 是模型旋转。
  "CaptureLine.x": { axis: "dx", sign: 1, why: "跟手：拖右 → 模型整体右移（智能体视角为左，语义层表达）" },
  "CaptureLine.y": { axis: "dy", sign: -1, why: "智能体上 = 屏幕上：模型整体上移" },
  "CaptureLine.depth": null, // ParamBodyAngleY：绕竖轴转，屏幕只看到侧移，不可判前后
  "CaptureLine.tilt": { axis: "roll", sign: 1, why: "歪头：拖右 → 头顶向屏幕右倒（与头线同一套屏幕约定）" },
  // 头线
  "HeadLine.x": { axis: "dx", sign: 1, why: "跟手：拖右 → 脸朝屏幕右（智能体视角为左）" },
  "HeadLine.y": { axis: "dy", sign: -1, why: "仰头 = 脸上移" },
  // 眼线
  "EyeLine.x": { axis: "dx", sign: 1, why: "跟手：拖右 → 瞳孔朝屏幕右（智能体看向其左）" },
  "EyeLine.y": { axis: "dy", sign: -1, why: "看上 = 瞳孔上移" },
  // 身线
  "BodyLine.x": { axis: "dx", sign: 1, why: "跟手：拖右 → 上体朝屏幕右（智能体视角为左）" },
  "BodyLine.y": { axis: "roll", sign: 1, why: "身线·y：拖右 → 上体向屏幕右倾/扭（近似，以肩线为参照）" },
  // 肩线
  "ShoulderLine.y": { axis: "dy", sign: -1, why: "耸肩 = 肩上移" },
  // 臂线：抬臂 = 向上；前臂/手同理（粗测，标 measured）
  "ArmLine.elbowL": { axis: "dy", sign: -1, why: "抬臂 = 手臂上移" },
  "ArmLine.wristL": { axis: "dy", sign: -1, why: "抬前臂 = 上移" },
  "ArmLine.handL": { axis: "dy", sign: -1, why: "抬手 = 上移" },
  "ArmLine.elbowR": { axis: "dy", sign: -1, why: "抬臂 = 手臂上移" },
  "ArmLine.wristR": { axis: "dy", sign: -1, why: "抬前臂 = 上移" },
  "ArmLine.handR": { axis: "dy", sign: -1, why: "抬手 = 上移" },
  // 呼吸 / 眨眼 / 嘴：形变或开合，屏幕方向不可判
  "BreathLine.y": null, // 胸腔起伏，幅度小
  "LeftEyeLine.y": null, // 开合，非位移
  "RightEyeLine.y": null,
  "MouthLine.open": null, // 开口，非位移
};

/**
 * 实测不可判的行：画面里确实有信号，但「这个信号代表什么方向」无法从像素上定论，
 * 硬写 measured 会把噪声当成实测。note 里写清实测事实，pol 保留设计/约定值。
 */
export const UNMEASURABLE: Record<string, string> = {
  // 仰俯是形变而不是平移：±30° 时轮廓质心上移 1.2px、眼条带质心下移 1.8px，互相矛盾。
  "HeadLine.y": "±30° 仰俯为形变（轮廓质心上移 1.2px、眼条带下移 1.8px，互相矛盾），屏幕方向不可判",
  // 头线 x：轮廓/发量质心与「脸的朝向」方向相反 —— Hiyori 实测 ParamAngleX=+30 时发量质心 −10px、虹膜质心 +3.1px、
  // 露出左耳，即脸朝屏幕右。像素质心判向会被发型骗（twintail 反向摆动），故按 Cubism 约定，pol 固定 +1。
  "HeadLine.x": "轮廓质心与脸部朝向相反（发量主导），不可判向；按 Cubism 约定 ParamAngleX+ = 脸朝屏幕右",
};

/** 深提取顺序：先头/眼（位移最干净），再身/肩/臂，最后形变类。 */
export const MEASURE_ORDER: string[] = [
  "HeadLine.x", "HeadLine.y", "CaptureLine.tilt",
  "EyeLine.x", "EyeLine.y",
  "BodyLine.x", "BodyLine.y",
  "ShoulderLine.y",
  "ArmLine.elbowL", "ArmLine.wristL", "ArmLine.handL",
  "ArmLine.elbowR", "ArmLine.wristR", "ArmLine.handR",
  "CaptureLine.depth", "BreathLine.y", "LeftEyeLine.y", "RightEyeLine.y", "MouthLine.open",
];

/**
 * 可见变化低于这条线：画面上几乎一个像素都没动（模型没给这个 DOF 做变形）。
 * 注意 vis 是「占整帧的比例」，嘴只有 7×9 像素、开合也只到 0.0006 —— 所以门槛必须极低，
 * 否则会把「小部件真的在动」误判成「没做变形」。
 */
export const MIN_VIS = 0.0001;

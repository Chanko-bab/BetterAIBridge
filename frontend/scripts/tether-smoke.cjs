const path = require("path");
const { Tether, TETHER_PARAMS } = require(path.join(__dirname, "..", ".tmp-tether", "tether.js"));
const { headLineFor, pickWeighted, headToPose, eyeToPose, STATE_COORD, DIRS, dirOf, COMBOS, POSE_SPECS, poseByPreset, headState, HEAD_PATHS, HEAD_PATH_PAIRS, EYE_PATH_PAIRS, eyePathReachable, POSE_COLUMNS } = require(path.join(__dirname, "..", ".tmp-tether", "tether-presets.js"));
const { emotionToDirection, poseFromEmotion, EMOTION_VA } = require(path.join(__dirname, "..", ".tmp-tether", "emotion-pose.js"));

const params = {};
const written = {};
const host = {
    width: () => 620,
    height: () => 900,
    hasParam: (id) => params[id] === true,
    writeParam: (id, v) => {
        written[id] = v;
    },
};

function setCaps(on) {
    for (const k of Object.values(TETHER_PARAMS)) params[k] = on.includes(k);
}

let fails = 0;
const check = (name, ok, extra = "") => {
    console.log((ok ? "PASS " : "FAIL ") + name + (extra ? "  " + extra : ""));
    if (!ok) fails += 1;
};

let clock = 1000;
const step = (t, dt) => {
    clock += dt * 1000;
    t.update(dt, clock);
};

setCaps([]);
check("probe offsetOnly", new Tether(host).capabilities().level === "offsetOnly");
setCaps([TETHER_PARAMS.eyeBallX]);
check("probe eyesOnly", new Tether(host).capabilities().level === "eyesOnly");
setCaps([TETHER_PARAMS.angleX, TETHER_PARAMS.angleY]);
check("probe noRoll", new Tether(host).capabilities().level === "noRoll");
setCaps(Object.values(TETHER_PARAMS));
check("probe full", new Tether(host).capabilities().level === "full");

const t = new Tether(host);
t.setLookTarget(620, 450);
for (let i = 0; i < 40; i += 1) step(t, 0.05);
check("capture yaw right", t.debug().base.yaw > 18 && t.debug().base.yaw <= 22, t.debug().base.yaw.toFixed(2));

t.setLookTarget(310, 450);
for (let i = 0; i < 40; i += 1) step(t, 0.05);
const beforePitch = t.debug().out.pitch;
t.enqueue({
    id: "nod",
    axis: "pitch",
    mode: "offset",
    keys: [
        { t: 0, v: 0 },
        { t: 120, v: -8 },
        { t: 300, v: 0 },
    ],
});
for (let i = 0; i < 3; i += 1) step(t, 0.05);
const midPitch = t.debug().out.pitch;
check("line nod mid", midPitch < beforePitch - 3, (midPitch - beforePitch).toFixed(2));
for (let i = 0; i < 8; i += 1) step(t, 0.05);
check("line nod returns", Math.abs(t.debug().out.pitch - beforePitch) < 0.5, (t.debug().out.pitch - beforePitch).toFixed(2));

const t2 = new Tether(host);
step(t2, 0.05);
t2.enqueue({
    id: "look",
    axis: "yaw",
    mode: "absolute",
    keys: [
        { t: 0, v: -18 },
        { t: 200, v: -18 },
    ],
});
step(t2, 0.016);
const first = t2.debug().out.yaw;
// 绝对模式有 90ms 混合，第一帧（16ms）只应走约 18%，不能瞬间跳到 -18。
check("absolute no jump", Math.abs(first) < 4.5, first.toFixed(2));
for (let i = 0; i < 8; i += 1) step(t2, 0.02);
check("absolute holds -18", Math.abs(t2.debug().out.yaw + 18) < 0.6, t2.debug().out.yaw.toFixed(2));
// 绝对头线结束后有 300ms 淡回，要跨过它才算释放完成。
const releaseMid = (() => { for (let i = 0; i < 3; i += 1) step(t2, 0.03); return t2.debug().out.yaw; })();
check("absolute fades not snaps", Math.abs(releaseMid) > 2, releaseMid.toFixed(2));
for (let i = 0; i < 14; i += 1) step(t2, 0.03);
check("absolute releases", Math.abs(t2.debug().out.yaw) < 0.5, t2.debug().out.yaw.toFixed(2));

const t3 = new Tether(host);
t3.setGaze(0.8, -0.3, 80);
for (let i = 0; i < 8; i += 1) step(t3, 0.02);
check("gaze saccade", Math.abs(t3.debug().out.eyeX - 0.76) < 0.12, t3.debug().out.eyeX.toFixed(2));

const t4 = new Tether(host);
t4.setEnabled(false);
written[TETHER_PARAMS.angleX] = 123;
step(t4, 0.05);
check("disabled no write", written[TETHER_PARAMS.angleX] === 123);

// 通道独立性：头捕只动头、眼线只动眼。
const t5 = new Tether(host);
t5.setHeadCapture(host.width(), host.height() * 0.2, 1);
for (let i = 0; i < 12; i += 1) step(t5, 0.05);
const cap = t5.debug();
check("head capture turns head", cap.base.yaw > 12, cap.base.yaw.toFixed(2));
check("head capture keeps gaze", Math.abs(cap.gaze.x) < 0.02 && Math.abs(cap.gaze.y) < 0.02, `${cap.gaze.x.toFixed(2)},${cap.gaze.y.toFixed(2)}`);

const t6 = new Tether(host);
t6.setGaze(-0.6, 0.3, 80);
for (let i = 0; i < 12; i += 1) step(t6, 0.03);
const eye = t6.debug();
check("gaze moves eyes only", Math.abs(eye.gaze.x + 0.6) < 0.12 && Math.abs(eye.gaze.y - 0.3) < 0.12, `${eye.gaze.x.toFixed(2)},${eye.gaze.y.toFixed(2)}`);
// compose v2：眼线不带动头（原 eyeLead 已删）。
check("gaze does not move head", Math.abs(eye.out.yaw) < 0.02 && Math.abs(eye.out.pitch) < 0.02, `${eye.out.yaw.toFixed(2)},${eye.out.pitch.toFixed(2)}`);

// 眼线入侵公式：头右满幅时视线不可越过中线向左；眼睛反向补偿 → 眼参数到 -0.95。
const g1 = new Tether(host);
g1.update(0.016, 0);
g1.setHeadLine(22, 0, 0);          // 头右满幅
g1.setGaze(-1, 0, 0);              // 想看向最左 → 被钳到中线
g1.update(0.016, 16);
check("invasion clamps gaze at center-line", Math.abs(g1.debug().gaze.x) < 0.05, g1.debug().gaze.x.toFixed(2));
check("eyes compensate head turn (e-h)", Math.abs(g1.debug().out.eyeX + 0.95) < 0.05, g1.debug().out.eyeX.toFixed(2));

const g2 = new Tether(host);
g2.update(0.016, 0);
g2.setGaze(-1, 0, 0);              // 头正
g2.update(0.016, 16);
check("center allows full eye-left", Math.abs(g2.debug().out.eyeX + 0.95) < 0.05, g2.debug().out.eyeX.toFixed(2));

// 队列与冷却：第二条要等第一条结束并隔 lineGapMs 才起，不能叠加。
const t7 = new Tether(host);
step(t7, 0.016); // 先走一帧，让 lastTick 与虚拟时钟对齐
t7.enqueue({ axis: "yaw", keys: [{ t: 0, v: 0 }, { t: 120, v: 12 }, { t: 240, v: 0 }] });
t7.enqueue({ axis: "pitch", keys: [{ t: 0, v: 0 }, { t: 120, v: 9 }, { t: 240, v: 0 }] });
for (let i = 0; i < 6; i += 1) step(t7, 0.02);
const q1 = t7.debug();
check("queue first only", Math.abs(q1.out.yaw) > 5 && Math.abs(q1.out.pitch) < 0.5, `${q1.out.yaw.toFixed(1)},${q1.out.pitch.toFixed(1)}`);
check("queue holds second", q1.queued === 1, String(q1.queued));
for (let i = 0; i < 20; i += 1) step(t7, 0.02);
const q2 = t7.debug();
check("queue second runs later", Math.abs(q2.out.pitch) > 2 || q2.queued === 0, `${q2.out.pitch.toFixed(1)},q=${q2.queued}`);

// 16 姿态：setPose 缓动到位；动作与手动叠加在姿态上；clearPose 归零。
const t8 = new Tether(host);
t8.setPose({ id: "pose_lu_lu", label: "t", yaw: 17.6, pitch: -6.6, eyeX: 0.98, eyeY: 0.98, ms: 100 });
for (let i = 0; i < 20; i += 1) step(t8, 0.05);
const p1 = t8.debug();
check("pose yaw pitch", Math.abs(p1.out.yaw - 17.6) < 0.5 && Math.abs(p1.out.pitch + 6.6) < 0.5, `${p1.out.yaw.toFixed(2)},${p1.out.pitch.toFixed(2)}`);
// 眼线 = 视线 e（姿态给的世界视线）：spec.eyeX 0.98 → 归一化 1.03→钳 1；头 yaw17.6(headNx0.8)、pitch-6.6(headNy-0.55)。
// 入侵公式 reach.x=[max(-1,0.8-1),min(1,0.8+1)]=[-0.2,1]；reach.y=[-1,min(1,-0.55+1)=0.45]。
// e=(1,0.45)；眼参数 = e−h：x (1-0.8)*0.95=0.19；y (0.45+0.55)*0.75=0.75。
check("pose eye = gaze-head invasion", Math.abs(p1.out.eyeX - 0.19) < 0.05 && Math.abs(p1.out.eyeY - 0.75) < 0.05, `${p1.out.eyeX.toFixed(2)},${p1.out.eyeY.toFixed(2)}`);
const posePitch = p1.out.pitch;
t8.enqueue({ id: "nod", axis: "pitch", mode: "offset", keys: [{ t: 0, v: 0 }, { t: 150, v: -10 }, { t: 400, v: 0 }] });
for (let i = 0; i < 4; i += 1) step(t8, 0.05);
const p2 = t8.debug();
check("action stacks on pose", p2.out.pitch < posePitch - 3, (p2.out.pitch - posePitch).toFixed(2));
check("pose survives action", p2.out.yaw > 17, p2.out.yaw.toFixed(2));
t8.setHeadLine(5, 0, 0);
step(t8, 0.05);
check("manual stacks on pose", Math.abs(t8.debug().out.yaw - 22.0) < 0.6, t8.debug().out.yaw.toFixed(2));
t8.clearPose();
t8.clearHeadLine();
for (let i = 0; i < 20; i += 1) step(t8, 0.05);
check("clear pose returns", Math.abs(t8.debug().out.yaw) < 0.5 && Math.abs(t8.debug().out.pitch) < 0.5, `${t8.debug().out.yaw.toFixed(2)},${t8.debug().out.pitch.toFixed(2)}`);
check("current pose cleared", t8.currentPose() === null);

// 姿态：线性过渡（不传送）——200ms 走到一半时应约 50%。
const t8b = new Tether(host);
step(t8b, 0.016);
t8b.setPose({ id: "pose_E_C", label: "t", yaw: 22, pitch: 0, roll: 0, eyeX: 0, eyeY: 0, ms: 200 });
step(t8b, 0.1);
const midYaw = t8b.debug().pose.yaw;
check("pose linear mid ≈ 50%", midYaw > 8 && midYaw < 14, midYaw.toFixed(2));
for (let i = 0; i < 10; i += 1) step(t8b, 0.05);
check("pose linear done", Math.abs(t8b.debug().pose.yaw - 22) < 0.5, t8b.debug().pose.yaw.toFixed(2));

// 头捕与头线平级：姿态不得重置 θ/d 提线。
const t8c = new Tether(host);
t8c.setThetaTier(1.5);
t8c.setDepthTier(-2);
t8c.setPose({ id: "pose_E_C", label: "t", yaw: 22, pitch: 0, roll: 0, eyeX: 0, eyeY: 0, ms: 100 });
for (let i = 0; i < 6; i += 1) step(t8c, 0.05);
check("pose keeps theta tier", t8c.thetaTierValue() === 1.5, String(t8c.thetaTierValue()));
check("pose keeps depth tier", t8c.depthTierValue() === -2, String(t8c.depthTierValue()));

// 头捕立即生效与跟随度。
const t9 = new Tether(host);
t9.setCaptureImmediate(true);
t9.setHeadCapture(host.width(), 450, 1);
step(t9, 0.05);
check("capture immediate jumps", t9.debug().pos.x > 0.6, t9.debug().pos.x.toFixed(2));
const t10 = new Tether(host);
t10.setCaptureGain(0.2);
t10.setHeadCapture(host.width(), 450, 1);
for (let i = 0; i < 40; i += 1) step(t10, 0.05);
check("capture gain damps", t10.debug().base.yaw > 4 && t10.debug().base.yaw < 8, t10.debug().base.yaw.toFixed(2));

const t11 = new Tether(host);
t11.setHeadLine(30, 0, 0);
step(t11, 0.05);
check("headline saturates at natural yaw", Math.abs(t11.debug().out.yaw - 22) < 0.01, t11.debug().out.yaw.toFixed(2));

const t12 = new Tether(host);
t12.setCaptureImmediate(true);
t12.setHeadCapture(host.width(), 450, 1);   // 头捕推到最右
step(t12, 0.05);
t12.setHeadLine(22, 0, 0);
step(t12, 0.05);
// 天花板固定在自然极限：头捕推边也不影响头线能转的角度。
check("fixed ceiling ignores capture", Math.abs(t12.debug().out.yaw - 22) < 0.01, t12.debug().out.yaw.toFixed(2));

// 固定天花板：头捕偏移不再收窄可执行上限；manual 钳到固定极限；recenterHeadline 缓回 0。
const t13 = new Tether(host);
t13.setCaptureImmediate(true);
t13.setHeadCapture(host.width(), 450, 1);
step(t13, 0.05);
const ceil13 = t13.angleCeilings();
check("ceilings fixed", Math.abs(ceil13.yaw - 22) < 0.01 && Math.abs(ceil13.pitch - 12) < 0.01 && Math.abs(ceil13.roll - 16) < 0.01, `${ceil13.yaw},${ceil13.pitch},${ceil13.roll}`);
t13.setHeadLine(30, 30, 0);
const m13 = t13.debug().manual;
check("manual clamped to ceiling", Math.abs(m13.yaw - 22) < 0.05 && Math.abs(m13.pitch - 12) < 0.05, `${m13.yaw.toFixed(2)},${m13.pitch.toFixed(2)}`);
t13.recenterHeadline(200);
for (let i = 0; i < 15; i += 1) step(t13, 0.03);
check("recenter returns manual", Math.abs(t13.debug().manual.yaw) < 0.2, t13.debug().manual.yaw.toFixed(2));

// 多拍关键帧与加权采样（纯函数，规则见执行计划 Task 4）。
const nod2 = headLineFor("nod", { amp: -10, dur: 735, attack: 0.4, beats: 2 });
check("nod 2 beats 7 keys", nod2 && nod2.keys.length === 7, String(nod2 && nod2.keys.length));
check(
    "nod 2 beats peak",
    nod2 && Math.abs(nod2.keys[1].v + 10) < 0.01 && Math.abs(nod2.keys[2].v + 10) < 0.01 &&
        Math.abs(nod2.keys[4].v + 10) < 0.01 && Math.abs(nod2.keys[5].v + 10) < 0.01,
    "",
);
check("nod 2 beats ends 0", nod2 && Math.abs(nod2.keys[6].v) < 0.01, "");
const sh2 = headLineFor("shake", { amp: 13, dur: 1200, attack: 0.25, beats: 2 });
check("shake 2 beats 6 keys", sh2 && sh2.keys.length === 6, String(sh2 && sh2.keys.length));
check("shake alternates", sh2 && sh2.keys[1].v > 12 && sh2.keys[2].v < -12 && sh2.keys[5].v === 0, "");
check("pickWeighted deterministic", pickWeighted([{ value: "a", weight: 0.5 }, { value: "b", weight: 0.5 }], 0.4) === "a", "");

// 执行前「退回」：只退到给动作留出空间的那条边界（贴黄线），不回正中心。
const t14 = new Tether(host);
t14.setHeadLine(22, 0, 0);
step(t14, 0.05);
t14.retractHeadline({ yaw: 13 }, 200);   // 摇头峰值 13，天花板 22 → 只允许 manual ≤ 9
for (let i = 0; i < 15; i += 1) step(t14, 0.03);
check("retract leaves room for action", Math.abs(t14.debug().manual.yaw - 9) < 0.4, t14.debug().manual.yaw.toFixed(2));

// 9 态满幅：头角满幅 yaw ±22 / pitch ±12；眼满幅 ±0.95 / ±0.75；C=中心(0,0)。
const headC = headToPose("C");
check("head C center", Math.abs(headC.yaw) < 0.05 && Math.abs(headC.pitch) < 0.05, `${headC.yaw},${headC.pitch}`);
const headN = headToPose("N");
check("head N up", headN.yaw === 0 && Math.abs(headN.pitch - 12) < 0.05, `${headN.yaw},${headN.pitch}`);
const headNE = headToPose("NE");
check("head NE corner full", Math.abs(headNE.yaw - 22) < 0.05 && Math.abs(headNE.pitch - 12) < 0.05, `${headNE.yaw},${headNE.pitch}`);
const headE = headToPose("E");
check("head E full", Math.abs(headE.yaw - 22) < 0.05 && Math.abs(headE.pitch) < 0.05, `${headE.yaw},${headE.pitch}`);
const headSE = headToPose("SE");
check("head SE corner full", Math.abs(headSE.yaw - 22) < 0.05 && Math.abs(headSE.pitch + 12) < 0.05, `${headSE.yaw},${headSE.pitch}`);
const headW = headToPose("W");
check("head W left", Math.abs(headW.yaw + 22) < 0.05 && headW.pitch === 0, `${headW.yaw},${headW.pitch}`);

const eyeN = eyeToPose("N");
check("eye N up", eyeN.eyeX === 0 && Math.abs(eyeN.eyeY - 0.75) < 0.01, `${eyeN.eyeX},${eyeN.eyeY}`);
const eyeNE = eyeToPose("NE");
check("eye NE corner", Math.abs(eyeNE.eyeX - 0.95) < 0.01 && Math.abs(eyeNE.eyeY - 0.75) < 0.01, `${eyeNE.eyeX},${eyeNE.eyeY}`);
const eyeC = eyeToPose("C");
check("eye C center", eyeC.eyeX === 0 && eyeC.eyeY === 0, `${eyeC.eyeX},${eyeC.eyeY}`);
const eyeS = eyeToPose("S");
check("eye S down", eyeS.eyeX === 0 && Math.abs(eyeS.eyeY + 0.75) < 0.01, `${eyeS.eyeX},${eyeS.eyeY}`);
check("state coord 9", Object.keys(STATE_COORD).length === 9, String(Object.keys(STATE_COORD).length));
check("dirs 8", DIRS.length === 8, String(DIRS.length));
check("dirOf roundtrip", dirOf("NW").ux === -0.707 && dirOf("NW").uy === 0.707, "");

// 49 姿态 = 9 头态 × 入侵过滤后的眼向（|e-h|≤1 每轴）。
const comboCount = COMBOS.length;
check("combos 49", comboCount === 49, String(comboCount));
check("pose specs 49", POSE_SPECS.length === 49, String(POSE_SPECS.length));
const hasPose = (id) => POSE_SPECS.some((p) => p.id === id);
check("invasion E:W banned", !hasPose("pose_E_W"));
check("invasion E:C kept", hasPose("pose_E_C"));
check("invasion NE:SW banned", !hasPose("pose_NE_SW"));
check("invasion C:N kept", hasPose("pose_C_N"));
const pC_C = poseByPreset("C:C");
check("pose C:C name", !!pC_C && pC_C.label === "正视前方", pC_C ? pC_C.label : "");
const pE_C = poseByPreset("E:C");
check("pose E:C name", !!pE_C && pE_C.label === "头右·眼正", pE_C ? pE_C.label : "");
check("pose E:C full yaw", !!pE_C && Math.abs(pE_C.yaw - 22) < 0.05 && Math.abs(pE_C.eyeX) < 0.01, pE_C ? `${pE_C.yaw},${pE_C.eyeX}` : "");

// 栏目不变量：每个 key 都在 POSE_SPECS 里；8 栏并集覆盖 49/49；条数与设计一致。
const poseKeySet = new Set(COMBOS.map((c) => c.key));
check("columns 8", POSE_COLUMNS.length === 8, String(POSE_COLUMNS.length));
const colKeySet = new Set();
let colBad = "";
for (const col of POSE_COLUMNS) {
    for (const k of col.keys) {
        colKeySet.add(k);
        if (!poseKeySet.has(k)) colBad = `${col.id}:${k}`;
    }
}
check("column keys all exist", colBad === "", colBad);
check("columns cover 49", colKeySet.size === 49, String(colKeySet.size));
check("column counts", POSE_COLUMNS.map((c) => c.keys.length).join(",") === "3,11,20,12,7,15,14,10", POSE_COLUMNS.map((c) => c.keys.length).join(","));

// 对角点头：yaw 与 pitch 同步往返，两个轴都要有值。
const nd = headLineFor("nod-diag", { amp: 12, dur: 900, attack: 0.4, beats: 1 });
check("nod-diag dual axis", !!nd && nd.axis === "yaw" && nd.axis2 === "pitch" && !!nd.keys2 && nd.keys2.length === nd.keys.length, nd ? `${nd.axis},${nd.axis2},${nd.keys2 ? nd.keys2.length : 0}` : "");
check("nod-diag yaw peak", !!nd && Math.abs(nd.keys[1].v - 12) < 0.01, "");
check("nod-diag pitch peak", !!nd && nd.keys2 && Math.abs(nd.keys2[1].v - 4.5) < 0.01, nd && nd.keys2 ? nd.keys2[1].v.toFixed(2) : "");
// 惊讶抬头：跳到 N（pitch 正峰值，正=上看）快进慢停，yaw 恒 0。
const gu = headLineFor("glance-up", { amp: 7, dur: 500, attack: 0.3, beats: 1 });
check("glance-up pitch only", !!gu && gu.axis === "pitch" && !gu.axis2 && Math.abs(gu.keys[1].v - 7) < 0.01, "");
// 环视弧线：E→SE→S→SW→W，yaw 从 +17.6 走到 -17.6，pitch 从 0 到 -6.6 再回 0（正=上看，低头为负）。
const sc = headLineFor("scan-arc", { amp: 17.6, dur: 1800, attack: 0.5, beats: 1 });
check("scan-arc dual axis", !!sc && sc.axis === "yaw" && sc.axis2 === "pitch", "");
check("scan-arc yaw span", !!sc && Math.abs(sc.keys[0].v - 17.6) < 0.1 && Math.abs(sc.keys[sc.keys.length - 1].v + 17.6) < 0.1, "");
check("scan-arc pitch peak", !!sc && sc.keys2 && Math.abs(sc.keys2[2].v + 6.6) < 0.1, sc && sc.keys2 ? sc.keys2[2].v.toFixed(2) : "");
// 二轴采样：nod-diag 播放时 line.yaw 与 line.pitch 同时非零。
const t15 = new Tether(host);
for (let i = 0; i < 5; i += 1) step(t15, 0.05); // 先让 lastTick 有值，enqueue 才能以它为起点。
t15.enqueue(nd);
step(t15, 0.2);
const d15 = t15.debug();
check("dual axis both write", Math.abs(d15.out.yaw) > 1 && Math.abs(d15.out.pitch) > 1, `${d15.out.yaw.toFixed(1)},${d15.out.pitch.toFixed(1)}`);

// 情绪映射：中性=null；joy=NE；sadness=SW；强度=max|a_i|；正负并存不抵消。
check("emotion va 13", Object.keys(EMOTION_VA).length === 13, String(Object.keys(EMOTION_VA).length));
const neu = { joy: 5000, sadness: 5000, anger: 5000 };
check("emotion neutral null", emotionToDirection(neu) === null);
const joy = emotionToDirection({ joy: 9000, sadness: 5000, anger: 5000 });
check("emotion joy NE", !!joy && joy.dir === "NE" && Math.abs(joy.k - 0.8) < 0.01, joy ? `${joy.dir},${joy.k.toFixed(2)}` : "");
const sad = emotionToDirection({ joy: 5000, sadness: 9000, anger: 5000 });
check("emotion sadness SW", !!sad && sad.dir === "SW" && Math.abs(sad.k - 0.8) < 0.01, sad ? `${sad.dir},${sad.k.toFixed(2)}` : "");
const mixed = emotionToDirection({ joy: 9000, sadness: 9000, anger: 5000 });
check("emotion mixed has intensity", !!mixed && mixed.k > 0.6, mixed ? `${mixed.dir},${mixed.k.toFixed(2)}` : "");
const pose = poseFromEmotion({ dir: "NE", k: 0.5 });
check("pose from emotion NE k0.5", Math.abs(pose.yaw - 11) < 0.1 && Math.abs(pose.pitch - 6) < 0.1 && Math.abs(pose.eyeX - 0.475) < 0.05, `${pose.yaw},${pose.pitch},${pose.eyeX}`);

// 姿态绝对化回归：拖过头线后点姿态，manual 要被清掉，头回到姿态的绝对位置。
const specC = { id: "pose_C_C", label: "正视前方", yaw: 0, pitch: 0, roll: 0, eyeX: 0, eyeY: 0, ms: 260 };
const t16 = new Tether(host);
t16.setHeadLine(22, 12, 0);
step(t16, 0.05);
check("manual dragged to NE", Math.abs(t16.debug().manual.yaw - 22) < 0.05 && Math.abs(t16.debug().manual.pitch - 12) < 0.05, `${t16.debug().manual.yaw.toFixed(1)},${t16.debug().manual.pitch.toFixed(1)}`);
t16.setPose(specC);
for (let i = 0; i < 20; i += 1) step(t16, 0.05);
const d16 = t16.debug();
check("pose clears manual residual", Math.abs(d16.manual.yaw) < 0.05 && Math.abs(d16.manual.pitch) < 0.05, `${d16.manual.yaw.toFixed(2)},${d16.manual.pitch.toFixed(2)}`);
check("pose absolute head center", Math.abs(d16.out.yaw) < 0.1 && Math.abs(d16.out.pitch) < 0.1, `${d16.out.yaw.toFixed(2)},${d16.out.pitch.toFixed(2)}`);

// 先拖左再点「头右」：头落到 yaw=22（不是 -22+22 的叠加）。
const t17 = new Tether(host);
t17.setHeadLine(-22, 0, 0);
step(t17, 0.05);
t17.setPose({ id: "pose_E_C", label: "头右·眼正", yaw: 22, pitch: 0, roll: 0, eyeX: 0, eyeY: 0, ms: 260 });
for (let i = 0; i < 20; i += 1) step(t17, 0.05);
check("pose lands absolute yaw", Math.abs(t17.debug().out.yaw - 22) < 0.2, t17.debug().out.yaw.toFixed(2));

// 头线状态判定：最近参考点。
check("headState center", headState(0, 0) === "C");
check("headState NE", headState(0.9, 0.9) === "NE");
check("headState E", headState(0.6, 0.1) === "E");
check("headState SW", headState(-0.8, -0.7) === "SW");

// 路径表：8 条动作路径、20 条几何路径；眼线路径受入侵限制。
check("head paths 7", HEAD_PATHS.length === 7, String(HEAD_PATHS.length));
check("head path pairs 20", HEAD_PATH_PAIRS.length === 20, String(HEAD_PATH_PAIRS.length));
check("eye path pairs 20", EYE_PATH_PAIRS.length === 20, String(EYE_PATH_PAIRS.length));
check("eye path reachable at h=0", eyePathReachable("C", "W", { x: 0, y: 0 }) === true);
check("eye path blocked at h=E", eyePathReachable("C", "W", { x: 1, y: 0 }) === false);

// ---- 头捕提线：θ 滚转（5 档 → ParamAngleZ）与 d 前倾（5 档 → ParamBodyAngleY + 绿圈 r(d)）----
const tt = new Tether(host);
tt.setThetaTier(2);
for (let i = 0; i < 30; i += 1) step(tt, 0.05);
check("theta +2 → roll +16", Math.abs(tt.debug().out.roll - 16) < 0.2, tt.debug().out.roll.toFixed(2));
tt.setThetaTier(-2);
for (let i = 0; i < 30; i += 1) step(tt, 0.05);
check("theta -2 → roll -16", Math.abs(tt.debug().out.roll + 16) < 0.2, tt.debug().out.roll.toFixed(2));
tt.setThetaTier(-9);
check("theta clamps to -2", tt.thetaTierValue() === -2, String(tt.thetaTierValue()));
tt.setThetaTier(9);
check("theta clamps to +2", tt.thetaTierValue() === 2, String(tt.thetaTierValue()));
for (let i = 0; i < 30; i += 1) step(tt, 0.05);
check("theta writes ParamAngleZ", Math.abs(written["ParamAngleZ"] - 16) < 0.5, String(written["ParamAngleZ"]));

// θ 是唯一 roll 来源：头捕位置推边不再产生 base.roll 倾身。
const tr = new Tether(host);
tr.setCaptureImmediate(true);
tr.setHeadCapture(host.width(), 450, 1);
step(tr, 0.05);
check("capture no longer rolls", Math.abs(tr.debug().base.roll) < 0.01, tr.debug().base.roll.toFixed(3));

const dd = new Tether(host);
check("green radius base = region.h/4", Math.abs(dd.greenRadius() - dd.getRegion().h / 4) < 0.01, dd.greenRadius().toFixed(2));
dd.setDepthTier(2);
for (let i = 0; i < 30; i += 1) step(dd, 0.05);
check("depth +2 → ParamBodyAngleY -30 (满幅前倾)", Math.abs(written["ParamBodyAngleY"] + 30) < 0.5, String(written["ParamBodyAngleY"]));
check("green radius +2 → ×0.80", Math.abs(dd.greenRadius() / (dd.getRegion().h / 4) - 0.8) < 0.01, (dd.greenRadius() / (dd.getRegion().h / 4)).toFixed(3));
dd.setDepthTier(-2);
for (let i = 0; i < 30; i += 1) step(dd, 0.05);
check("green radius -2 → ×1.20", Math.abs(dd.greenRadius() / (dd.getRegion().h / 4) - 1.2) < 0.01, (dd.greenRadius() / (dd.getRegion().h / 4)).toFixed(3));
dd.setDepthTier(-9);
check("depth clamps to -2", dd.depthTierValue() === -2, String(dd.depthTierValue()));

process.exit(fails ? 1 : 0);

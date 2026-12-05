const path = require("path");
const { Tether, TETHER_PARAMS } = require(path.join(__dirname, "..", ".tmp-tether", "tether.js"));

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
t3.setEyeLine(0.8, -0.3, 80);
for (let i = 0; i < 8; i += 1) step(t3, 0.02);
check("eye saccade", Math.abs(t3.debug().out.eyeX - 0.8) < 0.12, t3.debug().out.eyeX.toFixed(2));

const t4 = new Tether(host);
t4.setEnabled(false);
written[TETHER_PARAMS.angleX] = 123;
step(t4, 0.05);
check("disabled no write", written[TETHER_PARAMS.angleX] === 123);

// 通道独立性：头捕只动头、眼线只动眼（头部仅受 eyeLead 的 15% 影响）。
const t5 = new Tether(host);
t5.setHeadCapture(host.width(), host.height() * 0.2, 1);
for (let i = 0; i < 12; i += 1) step(t5, 0.05);
const cap = t5.debug();
check("head capture turns head", cap.base.yaw > 12, cap.base.yaw.toFixed(2));
check("head capture keeps eye", Math.abs(cap.eye.x) < 0.02 && Math.abs(cap.eye.y) < 0.02, `${cap.eye.x.toFixed(2)},${cap.eye.y.toFixed(2)}`);

const t6 = new Tether(host);
t6.setEyeWander(false);
t6.setEyeLine(-0.6, 0.3, 80);
for (let i = 0; i < 12; i += 1) step(t6, 0.03);
const eye = t6.debug();
check("eye line moves eyes only", Math.abs(eye.eye.x + 0.6) < 0.12 && Math.abs(eye.eye.y - 0.3) < 0.12, `${eye.eye.x.toFixed(2)},${eye.eye.y.toFixed(2)}`);
check("eye lead stays small", Math.abs(eye.base.yaw) < 0.001 && Math.abs(eye.out.yaw - eye.eye.x * 0.15 * 22) < 0.6, eye.out.yaw.toFixed(2));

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

process.exit(fails ? 1 : 0);

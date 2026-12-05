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
for (let i = 0; i < 6; i += 1) step(t2, 0.03);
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

process.exit(fails ? 1 : 0);

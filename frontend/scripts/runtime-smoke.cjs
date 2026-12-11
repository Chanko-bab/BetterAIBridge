// CoordRuntime 假宿主冒烟测试（P0）。
// 验证 resolve 路由 + 夹制 + pair + stage。
// 编译 + 运行（在 BetterAIBridge 仓库根目录执行）：
//   tsc frontend/src/tether/runtime.ts --outDir .tmp-runtime --rootDir . \
//     --module commonjs --target es2020 --skipLibCheck --moduleResolution node \
//     --resolveJsonModule --esModuleInterop
//   node frontend/scripts/runtime-smoke.cjs
const { CoordRuntime } = require("../../.tmp-runtime/frontend/src/tether/runtime.js");

function makeHost() {
  const writes = {};
  const offsets = [];
  const host = {
    hasParam: () => true,
    writeParam: (id, v) => {
      writes[id] = v;
    },
    setOffset: (x, y) => {
      offsets.push({ x, y });
    },
  };
  return { host, writes, offsets };
}

function assert(cond, msg) {
  if (!cond) throw new Error("FAIL: " + msg);
}
function close(a, b, eps = 1e-9) {
  return Math.abs(a - b) < eps;
}

// 1. 头线 x 满量程 → ParamAngleX [-30, 30]
{
  const { host, writes } = makeHost();
  const rt = new CoordRuntime(host);
  rt.setDof("HeadLine", "x", -60); rt.tick();
  assert(close(writes.ParamAngleX, -30), `HeadLine.x lo → -30, got ${writes.ParamAngleX}`);
  rt.setDof("HeadLine", "x", 0); rt.tick();
  assert(close(writes.ParamAngleX, 0), `HeadLine.x mid → 0, got ${writes.ParamAngleX}`);
  rt.setDof("HeadLine", "x", 60); rt.tick();
  assert(close(writes.ParamAngleX, 30), `HeadLine.x hi → 30, got ${writes.ParamAngleX}`);
}

// 2. 夹制：越界几何值夹到 range
{
  const { host, writes } = makeHost();
  const rt = new CoordRuntime(host);
  rt.setDof("HeadLine", "x", 999); rt.tick();
  assert(close(writes.ParamAngleX, 30), `夹制 hi → 30, got ${writes.ParamAngleX}`);
  rt.setDof("HeadLine", "x", -999); rt.tick();
  assert(close(writes.ParamAngleX, -30), `夹制 lo → -30, got ${writes.ParamAngleX}`);
}

// 3. pair：眨眼线同步写双眼
{
  const { host, writes } = makeHost();
  const rt = new CoordRuntime(host);
  rt.setDof("BlinkLine", "y", 40); rt.tick();
  assert(close(writes.ParamEyeLOpen, 0.2), `眨眼 hi → 0.2, got ${writes.ParamEyeLOpen}`);
  assert(close(writes.ParamEyeROpen, 0.2), `pair 同步 → 0.2, got ${writes.ParamEyeROpen}`);
}

// 4. stage：捕线 x/y 走 setOffset（归一化 [0,1]）
{
  const { host, offsets } = makeHost();
  const rt = new CoordRuntime(host);
  rt.setDof("CaptureLine", "x", 0);
  rt.setDof("CaptureLine", "y", 0);
  rt.tick();
  assert(offsets.length === 1, `setOffset 调用一次, got ${offsets.length}`);
  assert(
    close(offsets[0].x, 0.5) && close(offsets[0].y, 0.5),
    `捕线中点 → offset 0.5/0.5, got ${offsets[0] && offsets[0].x}/${offsets[0] && offsets[0].y}`,
  );
}

// 5. arm [0,1]：gain1/offset0
{
  const { host, writes } = makeHost();
  const rt = new CoordRuntime(host);
  rt.setDof("ArmLine", "elbowL", 1); rt.tick();
  assert(close(writes.ParamArmLA, 1), `elbow hi → 1, got ${writes.ParamArmLA}`);
  rt.setDof("ArmLine", "elbowL", 0); rt.tick();
  assert(close(writes.ParamArmLA, 0), `elbow lo → 0, got ${writes.ParamArmLA}`);
}

console.log("runtime-smoke: all passed");

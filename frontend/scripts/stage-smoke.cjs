// P1 冒烟：stageAdapter 桥接 CoordRuntime → 模型写参。
// 用「假模型」模仿 live2d-stage.ts 的 coreModel API（setParameterValueById 语义）。
// 编译 + 运行（在 BetterAIBridge 仓库根目录执行；outDir 放工作区根以避开 sandbox EPERM）：
//   node frontend/node_modules/typescript/lib/tsc.js frontend/src/tether/stageAdapter.ts \
//     --outDir E:/MyProgram/.tmp-runtime --rootDir . \
//     --module commonjs --target es2020 --skipLibCheck --moduleResolution node \
//     --resolveJsonModule --esModuleInterop
//   node frontend/scripts/stage-smoke.cjs
const { CoordRuntime } = require("../../../../.tmp-runtime/frontend/src/tether/runtime.js");
const { makeStageAdapter } = require("../../../../.tmp-runtime/frontend/src/tether/stageAdapter.js");

function assert(cond, msg) {
  if (!cond) throw new Error("FAIL: " + msg);
}
function close(a, b, eps = 1e-9) {
  return Math.abs(a - b) < eps;
}

// 假模型：param id → 值；setOffset 记录位移。
function makeFakeModel() {
  const params = new Map();
  const register = (id, def = 0) => params.set(id, { value: def });
  for (const id of [
    "ParamAngleX", "ParamAngleY", "ParamAngleZ", "ParamBodyAngleY",
    "ParamEyeBallX", "ParamEyeBallY", "ParamBodyAngleX", "ParamBodyAngleZ",
    "ParamShoulderY", "ParamArmLA", "ParamArmLB", "ParamHandL",
    "ParamArmRA", "ParamArmRB", "ParamHandR", "ParamBreath",
    "ParamEyeLOpen", "ParamEyeROpen",
  ]) register(id);

  let offset = null;
  const model = {
    hasParam: (id) => params.has(id),
    writeParam: (id, v) => {
      const p = params.get(id);
      if (p) p.value = v;
    },
    setOffset: (x, y) => {
      offset = { x, y };
    },
  };
  return {
    model,
    get: (id) => params.get(id).value,
    getOffset: () => offset,
  };
}

// 冒烟：写死一组输入，确认头/眼/身/位都动。
{
  const { model, get, getOffset } = makeFakeModel();
  const host = makeStageAdapter(model);
  const rt = new CoordRuntime(host);

  rt.setMany({
    HeadLine: { x: 60, y: 40 },     // 头右转满、仰头满
    EyeLine: { x: 30, y: 0 },       // 眼看右满、垂直居中
    BodyLine: { x: 60, y: 40 },     // 身体右倾满、右扭满
    CaptureLine: { x: 60, y: 40 },  // 真身位置到活动区右上角
  });
  rt.tick();

  assert(close(get("ParamAngleX"), 30), `HeadLine.x=60 → ParamAngleX=30, got ${get("ParamAngleX")}`);
  assert(close(get("ParamAngleY"), 30), `HeadLine.y=40 → ParamAngleY=30, got ${get("ParamAngleY")}`);
  assert(close(get("ParamEyeBallX"), 1), `EyeLine.x=30 → ParamEyeBallX=1, got ${get("ParamEyeBallX")}`);
  assert(close(get("ParamEyeBallY"), 0), `EyeLine.y=0 → ParamEyeBallY=0, got ${get("ParamEyeBallY")}`);
  assert(close(get("ParamBodyAngleX"), 10), `BodyLine.x=60 → ParamBodyAngleX=10, got ${get("ParamBodyAngleX")}`);
  assert(close(get("ParamBodyAngleZ"), 10), `BodyLine.y=40 → ParamBodyAngleZ=10, got ${get("ParamBodyAngleZ")}`);

  const off = getOffset();
  assert(off && close(off.x, 1) && close(off.y, 1), `CaptureLine 60/40 → setOffset 1/1, got ${off && off.x}/${off && off.y}`);
}

console.log("stage-smoke: all passed");

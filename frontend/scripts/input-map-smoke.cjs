// P2 冒烟：inputMap 像素↔du 换算 + 三通道路由 + 全链路（px→du→setDof→tick→参数）。
// 编译 + 运行（在 BetterAIBridge 仓库根目录执行；outDir 放工作区根以避开 sandbox EPERM）：
//   node frontend/node_modules/typescript/lib/tsc.js \
//     frontend/src/tether/inputMap.ts frontend/src/tether/runtime.ts \
//     --outDir E:/MyProgram/.tmp-runtime --rootDir . \
//     --module commonjs --target es2020 --skipLibCheck --moduleResolution node \
//     --resolveJsonModule --esModuleInterop
//   node frontend/scripts/input-map-smoke.cjs
const { pxToDu, duToPx, mapHeadCapture, mapHeadAngle, mapGaze } = require("../../../../.tmp-runtime/frontend/src/tether/inputMap.js");
const { CoordRuntime } = require("../../../../.tmp-runtime/frontend/src/tether/runtime.js");

let failures = 0;
function ok(name, cond, detail) {
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.log(`  ✗ ${name}${detail ? " :: " + detail : ""}`);
  }
}
function near(a, b, eps = 1e-9) {
  return Math.abs(a - b) <= eps;
}

// 1920×1080 区域的中心 960×540，半宽 480 / 半高 360。
const region = { cx: 960, cy: 540, halfW: 480, halfH: 360 };

console.log("== pxToDu / duToPx ==");
const c = pxToDu(960, 540, region);
ok("中心→(0,0)", near(c.x, 0) && near(c.y, 0), `got ${c.x},${c.y}`);
const r = pxToDu(1440, 540, region);
ok("右缘→(60,0)", near(r.x, 60) && near(r.y, 0), `got ${r.x},${r.y}`);
const l = pxToDu(480, 540, region);
ok("左缘→(-60,0)", near(l.x, -60) && near(l.y, 0), `got ${l.x},${l.y}`);
const t = pxToDu(960, 180, region);
ok("上缘→(0,40)", near(t.x, 0) && near(t.y, 40), `got ${t.x},${t.y}`);
const b = pxToDu(960, 900, region);
ok("下缘→(0,-40)", near(b.x, 0) && near(b.y, -40), `got ${b.x},${b.y}`);

const back = duToPx(60, 40, region);
ok("duToPx 反推右缘", near(back.x, 1440) && near(back.y, 180), `got ${back.x},${back.y}`);
const backC = duToPx(0, 0, region);
ok("duToPx 反推中心", near(backC.x, 960) && near(backC.y, 540), `got ${backC.x},${backC.y}`);

console.log("== 三通道路由 ==");
const hc = mapHeadCapture(1440, 180, region);
ok("头捕→CaptureLine", hc.CaptureLine && near(hc.CaptureLine.x, 60) && near(hc.CaptureLine.y, 40), JSON.stringify(hc));
const ha = mapHeadAngle(1440, 540, region);
ok("头部角→HeadLine", ha.HeadLine && near(ha.HeadLine.x, 60) && near(ha.HeadLine.y, 0), JSON.stringify(ha));
const gz = mapGaze(480, 540, region);
ok("视线→EyeLine（原始 du，不夹制）", gz.EyeLine && near(gz.EyeLine.x, -60) && near(gz.EyeLine.y, 0), JSON.stringify(gz));

console.log("== 全链路 px→du→setDof→tick→参数 ==");
function makeHost() {
  const written = {};
  let offset = null;
  return {
    written,
    host: {
      hasParam: () => true,
      writeParam: (id, v) => { written[id] = v; },
      setOffset: (x, y) => { offset = { x, y }; },
    },
    getOffset: () => offset,
  };
}

// 头捕到右缘+上缘 → 真身位移满（translation 归一 [0,1]，0.5=中心）
{
  const { written, host, getOffset } = makeHost();
  const rt = new CoordRuntime(host);
  rt.setMany(mapHeadCapture(1440, 180, region));
  rt.tick();
  const off = getOffset();
  ok("头捕满 → setOffset(1,1)", off && near(off.x, 1) && near(off.y, 1), JSON.stringify(off));
}

// 头部角右缘 → ParamAngleX=30（右转满）
{
  const { written, host } = makeHost();
  const rt = new CoordRuntime(host);
  rt.setMany(mapHeadAngle(1440, 540, region));
  rt.tick();
  ok("头角右缘 → ParamAngleX=30", near(written.ParamAngleX, 30), JSON.stringify(written));
}

// 视线右缘 → ParamEyeBallX=1（看右满），EyeLine.x 夹到 30 再满
{
  const { written, host } = makeHost();
  const rt = new CoordRuntime(host);
  rt.setMany(mapGaze(1440, 540, region));
  rt.tick();
  ok("视线右缘 → ParamEyeBallX=1", near(written.ParamEyeBallX, 1), JSON.stringify(written));
}

// 视线左缘 → ParamEyeBallX=-1（看左满）
{
  const { written, host } = makeHost();
  const rt = new CoordRuntime(host);
  rt.setMany(mapGaze(480, 540, region));
  rt.tick();
  ok("视线左缘 → ParamEyeBallX=-1", near(written.ParamEyeBallX, -1), JSON.stringify(written));
}

console.log(failures === 0 ? "input-map-smoke: all passed" : `input-map-smoke: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);

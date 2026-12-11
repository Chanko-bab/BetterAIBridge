# 文件大小闸：冻结现状、只减不增、新文件 ≤ 300 行
#
# 用法：
#   .\tools\check-size.ps1          # 超限 → 退出码 1（可用于 CI / 提交前）
#   .\tools\check-size.ps1 -Warn    # 只报告，不失败（build.ps1 用这个）
#
# 规则见 文档\开发约定.md §3：
#   - 每个已存在的源文件在 $caps 里有一个上限，等于"冻结时的行数"；
#   - 只允许变短，变长即失败；拆出新文件后把条目改小或删掉；
#   - 不在 $caps 里的新文件，上限 $newFileCap 行。
param([switch]$Warn)
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)   # ...\BetterAIbridge-GO版
$App = Join-Path $Root "BetterAIBridge"
$Front = Join-Path $App "frontend\src"

# —— 冻结基线（2026-12-11，panel 拆分完成时）——
# 键是相对 frontend\src 的路径（正斜杠），值是行数上限。
$caps = @{
  # 入口：组装器，允许大，但不允许再长
  'main.ts'                    = 1033
  # Live2D 舞台（待拆：probe/expression 可下沉）
  'live2d-stage.ts'            = 1122
  # 页面与引擎大件
  'panel/settings.ts'          = 783
  'panel/chat.ts'              = 555
  'panel/mods.ts'              = 456
  'panel/live2d.ts'            = 370
  'panel/live2d/calib.ts'      = 309
  'panel/appearance.ts'        = 216
  'panel/shell.ts'             = 189
  'panel/logs.ts'              = 173
  'panel/live2d/wiring.ts'     = 154
  'panel/live2d/mount/background.ts' = 152
  'panel/live2d/mount/tether.ts'     = 126
  'panel/live2d/mount/view.ts'       = 101
  'panel/types.ts'             = 133
  'panel/router.ts'            = 127
  # 提线 / 能力层
  'tether/probe.ts'            = 658
  'capability.ts'              = 511
  'tether/debugOverlay.ts'     = 468
  'tether/wiring.ts'           = 332
  'tether/coordinateSystem.ts' = 185
  'tether/probeRunner.ts'      = 150
  'tether/runtime.ts'          = 145
  'stageAdapter.ts'            = 60
}
$newFileCap = 300

function Get-Lines([string]$path) { return (Get-Content -LiteralPath $path | Measure-Object -Line).Lines }

$problems = New-Object System.Collections.Generic.List[string]
$files = Get-ChildItem -LiteralPath $Front -Recurse -File -Filter *.ts |
  Where-Object { $_.FullName -notmatch '\\node_modules\\|\\docs\\legacy\\' }

foreach ($f in $files) {
  $rel = $f.FullName.Substring($Front.Length + 1).Replace('\', '/')
  $n = Get-Lines $f.FullName
  $cap = if ($caps.ContainsKey($rel)) { $caps[$rel] } else { $newFileCap }
  if ($n -gt $cap) {
    $problems.Add(("{0}  {1} 行 > 上限 {2}（超 {3}）" -f $rel, $n, $cap, ($n - $cap)))
  }
}

if ($problems.Count -eq 0) {
  Write-Host ("check-size：{0} 个 TS 文件全部在上限内" -f $files.Count) -ForegroundColor Green
  exit 0
}

Write-Host "check-size：以下文件超出冻结上限（只许变短，新增请拆文件）：" -ForegroundColor Yellow
$problems | ForEach-Object { Write-Host ("  - " + $_) -ForegroundColor Yellow }
if ($Warn) { exit 0 }
Write-Host "规则见 文档\开发约定.md §3" -ForegroundColor Yellow
exit 1

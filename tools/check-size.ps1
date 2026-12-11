# 文件大小闸：概念优先（200 行警告 / 400 行失败）
#
# 用法：
#   .\tools\check-size.ps1          # 超过硬阈值 → 退出码 1（可用于 CI / 提交前）
#   .\tools\check-size.ps1 -Warn    # 只报告，不失败（build.ps1 用这个）
#
# 规则见 文档\开发约定.md §3：
#   - 第一判据是概念：每个文件头 docblock 第一行要能一句话说清它是什么；
#   - 软阈值 200：超过时先问"是不是装了两个概念"，不是则写一句为什么；
#   - 硬阈值 400：超过必须拆，或在台账记例外；
#   - 行数是结果，不是目标。
param([switch]$Warn)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)   # ...\BetterAIbridge-GO版
$App = Join-Path $Root "BetterAIBridge"
$Front = Join-Path $App "frontend\src"

$warnAt = 200
$failAt = 400

# 已登记例外：超过硬阈值但判定为"单个概念"或"正在拆"的文件。
# 每一条都要在 文档\开发约定.md §3 的清单里留痕；新增例外必须先写理由。
$exceptions = @{
  'main.ts'                = '组装器：接线与壳，行数随功能增长，不承载业务概念'
  'live2d-stage.ts'        = '拆分中：概念优先版计划执行期间'
  'panel/settings.ts'      = '资料/模型/记忆/情绪/语音多区合一，待拆'
  'panel/chat.ts'          = '消息流/输入区/保姆栏三区，待拆'
  'panel/mods.ts'          = '列表+详情抽屉，待拆'
  'tether/probe.ts'        = '探测纯计算层，单概念（定帧快照与事实枚举共用参数表）'
  'capability.ts'          = '提线能力自检：数据模型 + 纯计算，单概念'
  'tether/debugOverlay.ts' = '调试叠层，临时入口，单概念'
  'panel/live2d.ts'        = '立绘页：舞台挂载 + 标定/接线抽屉接线，单页面概念，docblock 待补'
}

function Get-Lines([string]$path) { return [IO.File]::ReadAllLines($path, [Text.Encoding]::UTF8).Length }

# 取 docblock 第一句：从 /** 开始，第一条带文字的 * 行，截到第一个句号。
function Get-Concept([string]$path) {
  $lines = [IO.File]::ReadAllLines($path, [Text.Encoding]::UTF8) | Select-Object -First 20
  $inDoc = $false
  foreach ($line in $lines) {
    $t = $line.Trim()
    if (-not $inDoc) {
      if ($t -eq '') { continue }
      if ($t.StartsWith('/**')) { $inDoc = $true; $t = $t.Substring(3).Trim() }
      elseif ($t.StartsWith('//')) { $t = $t.Substring(2).Trim() }
      else { break }
      if ($t -eq '') { continue }
    } else {
      if ($t.StartsWith('*/')) { break }
      if (-not $t.StartsWith('*')) { break }
      $t = $t.Substring(1).Trim()
      if ($t -eq '' -or $t.StartsWith('@')) { continue }
    }
    $m = [regex]::Match($t, '^(.{2,60}?)[。．.]')
    if ($m.Success) { return $m.Groups[1].Value }
    if ($t.Length -gt 2) { return $t }
  }
  return '(no docblock)'
}

$warns = New-Object System.Collections.Generic.List[string]
$fails = New-Object System.Collections.Generic.List[string]
$files = Get-ChildItem -LiteralPath $Front -Recurse -File -Filter *.ts |
  Where-Object { $_.FullName -notmatch '\\node_modules\\|\\docs\\legacy\\' }

foreach ($f in $files) {
  $rel = $f.FullName.Substring($Front.Length + 1).Replace('\', '/')
  $n = Get-Lines $f.FullName
  $concept = Get-Concept $f.FullName
  $isExcepted = $exceptions.ContainsKey($rel)
  if ($n -gt $failAt) {
    if ($isExcepted) {
      $warns.Add(("{0}  {1} 行（已登记例外：{2}）" -f $rel, $n, $exceptions[$rel]))
    } else {
      $fails.Add(("{0}  {1} 行 > 硬阈值 {2}  「{3}」" -f $rel, $n, $failAt, $concept))
    }
  } elseif ($n -gt $warnAt -and -not $isExcepted) {
    $warns.Add(("{0}  {1} 行 > 软阈值 {2}  「{3}」" -f $rel, $n, $warnAt, $concept))
  }
}

Write-Host ("check-size：{0} 个 TS 文件（软阈值 {1} / 硬阈值 {2}）" -f $files.Count, $warnAt, $failAt)

if ($warns.Count -gt 0) {
  Write-Host "超过软阈值（先问：是不是装了两个概念？）："
  $warns | ForEach-Object { Write-Host ("  - " + $_) }
}

if ($fails.Count -eq 0) {
  if ($warns.Count -eq 0) { Write-Host "check-size：全部在软阈值内" }
  exit 0
}

Write-Host "超过硬阈值（必须拆，或先在台账登记例外）："
$fails | ForEach-Object { Write-Host ("  - " + $_) }
if ($Warn) { exit 0 }
Write-Host "规则见 文档\开发约定.md §3"
exit 1

# BetterAIBridge 构建脚本（便携工具链，无需安装 Go/Node 到系统）
# 用法：
#   .\tools\build.ps1                 # 前端 typecheck + vite build + 生成 syso + go build → bin\betteraibridge.exe
#   .\tools\build.ps1 -SkipFrontend   # 只重编 Go（改了 .go 时用，快）
#   .\tools\build.ps1 -OutDir 工具\out  # 产物另放（默认 bin\；-NoInstall 是它的旧别名）
#
# 产物与 wails3 build 等价：带 icon/manifest/版本资源（syso）、GUI 子系统（不弹控制台）。
# 为什么 GOCACHE/GOTMPDIR 要指到开发树内：本机 %TEMP% 与 C:\Users 下的默认缓存
# 会被沙箱/权限挡住，构建会报 permission denied。
param(
  [switch]$SkipFrontend,
  [string]$OutDir = "",
  [switch]$NoInstall   # 兼容旧用法：等价于 -OutDir 工具\out
)

# 注意：不要用 "Stop"——Windows PowerShell 5.1 会把 node/vite/wails3 写到 stderr 的
# 正常输出（vite reporter、wails 日志）当成 NativeCommandError 抛出。这里用 "Continue"，
# 每个原生命令后面都显式检查 $LASTEXITCODE。
$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)  # ...\BetterAIbridge-GO版
$App  = Split-Path -Parent $PSScriptRoot                     # ...\BetterAIBridge（仓库根）
$Go   = Join-Path $Root "toolchain\go\bin\go.exe"
$Node = $env:BETTERAI_NODE
if (-not $Node -or -not (Test-Path $Node)) { $Node = "D:\node\node.exe" }
if (-not (Test-Path $Node)) { $Node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source }
$Out  = Join-Path $Root "工具\out"
$Cache = Join-Path $Root ".cache"
$Wails = $env:BETTERAI_WAILS
if (-not $Wails -or -not (Test-Path $Wails)) { $Wails = Join-Path $env:USERPROFILE "go\bin\wails3.exe" }
if (-not (Test-Path $Wails)) { $Wails = (Get-Command wails3.exe -ErrorAction SilentlyContinue).Source }
$Version = (Get-Content (Join-Path $App "VERSION") -Raw).Trim()

if (-not (Test-Path $Go))    { throw "找不到便携 Go：$Go" }
if (-not $Node -or -not (Test-Path $Node)) { throw "找不到 Node：设 `$env:BETTERAI_NODE 或把 node.exe 放进 PATH" }
if (-not $Wails -or -not (Test-Path $Wails)) { throw "找不到 wails3：设 `$env:BETTERAI_WAILS 或 wails3 install" }

$env:GOCACHE  = Join-Path $Cache "gocache"
$env:GOTMPDIR = Join-Path $Cache "gotmp"
$env:TEMP     = $env:GOTMPDIR
$env:TMP      = $env:GOTMPDIR
New-Item -ItemType Directory -Force -Path $env:GOCACHE, $env:GOTMPDIR, $Out | Out-Null

if (-not $Version) { throw "VERSION 文件为空：$App\VERSION" }

# 文件大小闸：冻结上限，只许变短（规则见 文档\开发约定.md §3）。这里只警告，不阻断构建。
Write-Host "== check-size ==" -ForegroundColor Cyan
& (Join-Path $PSScriptRoot "check-size.ps1") -Warn


if (-not $SkipFrontend) {
  Write-Host "== typecheck ==" -ForegroundColor Cyan
  Push-Location (Join-Path $App "frontend")
  try {
    & $Node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
    if ($LASTEXITCODE -ne 0) { throw "tsc 失败（exit $LASTEXITCODE）" }
    Write-Host "== vite build ==" -ForegroundColor Cyan
    Write-Host "== vite build ==" -ForegroundColor Cyan
    # vite 把 chunk 过大之类的提示写到 stderr，直接 & 调用会被 Windows PowerShell 当成
    # NativeCommandError，让整个构建退出码变 1。这里 stdout/stderr 各自落文件，只按进程 exit code 判定。
    $viteOut = Join-Path $Cache "vite-out.log"
    $viteErr = Join-Path $Cache "vite-err.log"
    Remove-Item $viteOut, $viteErr -Force -ErrorAction SilentlyContinue
    $viteProc = Start-Process -FilePath $Node -ArgumentList @("node_modules/vite/bin/vite.js", "build") -WorkingDirectory (Get-Location).Path -NoNewWindow -Wait -PassThru -RedirectStandardOutput $viteOut -RedirectStandardError $viteErr
    if (Test-Path $viteOut) { Get-Content $viteOut | ForEach-Object { Write-Host $_ } }
    if (Test-Path $viteErr) { Get-Content $viteErr | ForEach-Object { Write-Host $_ -ForegroundColor DarkYellow } }
    if ($viteProc.ExitCode -ne 0) { throw "vite build 失败（exit $($viteProc.ExitCode)）" }
  } finally { Pop-Location }
}

# syso：把 build\windows 下的 icon / manifest / info.json 打进 exe
# 版本号单一来源：仓库根的 VERSION；这里把它注入 info.json 的临时副本，
# 不改动受版本控制的文件，避免每次构建产生脏 diff。
Write-Host "== generate syso ==" -ForegroundColor Cyan
$syso = Join-Path $App "wails_windows_amd64.syso"
$infoSrc = Join-Path $App "build\windows\info.json"
$infoTmp = Join-Path $Out "info.json"
$infoJson = [IO.File]::ReadAllText($infoSrc)
$infoJson = [regex]::Replace($infoJson, '"(file_version|product_version|FileVersion|ProductVersion)"\s*:\s*"[^"]*"', '"$1": "' + $Version + '"')
[IO.File]::WriteAllText($infoTmp, $infoJson, (New-Object System.Text.UTF8Encoding($false)))
Push-Location (Join-Path $App "build")
try {
  & $Wails generate syso -arch amd64 -icon windows/icon.ico -manifest windows/wails.exe.manifest -info $infoTmp -out ../wails_windows_amd64.syso
  if ($LASTEXITCODE -ne 0) { throw "wails3 generate syso 失败（exit $LASTEXITCODE）" }
} finally { Pop-Location }

# 单一默认产物：bin\；需要一次性试跑产物时用 -OutDir（-NoInstall 为旧别名）。
if ($NoInstall -and -not $OutDir) { $OutDir = $Out }
# -o 是相对 go 的 -C $App 解析的，OutDir 必须先转绝对路径，否则会写到 App 下的同名目录。
if ($OutDir -and -not [IO.Path]::IsPathRooted($OutDir)) { $OutDir = [IO.Path]::GetFullPath((Join-Path $Root $OutDir)) }
$exe = if ($OutDir) {
  New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
  Join-Path $OutDir "betteraibridge.exe"
} else {
  Join-Path $App "bin\betteraibridge.exe"
}

# 程序在跑时 exe 被锁，先停掉
Get-Process betteraibridge -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 1

Write-Host "== go build ==" -ForegroundColor Cyan
& $Go -C $App build -trimpath -tags production -ldflags "-s -w -H windowsgui -X main.appVersion=$Version" -o $exe .
if ($LASTEXITCODE -ne 0) { throw "go build 失败（exit $LASTEXITCODE）" }

Write-Host "== go vet ==" -ForegroundColor Cyan
& $Go -C $App vet ./...
if ($LASTEXITCODE -ne 0) { throw "go vet 失败（exit $LASTEXITCODE）" }

Remove-Item $syso, $infoTmp -Force -ErrorAction SilentlyContinue

$info = Get-Item $exe
$v = $info.VersionInfo
Write-Host ("产物：{0}  ({1:N0} B, {2:yyyy-MM-dd HH:mm:ss})" -f $exe, $info.Length, $info.LastWriteTime) -ForegroundColor Green
Write-Host ("版本资源：{0} / {1}" -f $v.ProductName, $v.FileVersion) -ForegroundColor Green

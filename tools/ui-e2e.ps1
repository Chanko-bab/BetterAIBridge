# 启动器 UI 端到端（Playwright + WebView2 CDP）
#
# 前置：
#   cd frontend
#   npm i -D @playwright/test
#   npx playwright install chromium
#
# 用法：powershell -ExecutionPolicy Bypass -File tools/ui-e2e.ps1 [-SkipBuild]
param(
    [switch]$SkipBuild,
    [int]$CdpPort = 9222
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$frontend = Join-Path $root 'frontend'
$exe = Join-Path $root 'bin\betteraibridge.exe'

if (-not $SkipBuild) {
    & (Join-Path $root 'tools\build.ps1')
    if ($LASTEXITCODE -ne 0) { throw "build.ps1 失败" }
}

Get-Process betteraibridge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 500

$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$CdpPort"
$app = Start-Process -FilePath $exe -WorkingDirectory $root -PassThru
try {
    $deadline = (Get-Date).AddSeconds(40)
    while ((Get-Date) -lt $deadline) {
        try {
            Invoke-RestMethod -Uri "http://127.0.0.1:$CdpPort/json/version" -TimeoutSec 2 | Out-Null
            break
        } catch {
            Start-Sleep -Milliseconds 500
        }
    }
    Push-Location $frontend
    try {
        $env:BAB_CDP_URL = "http://127.0.0.1:$CdpPort"
        & npx playwright test --reporter=list
        if ($LASTEXITCODE -ne 0) { throw "playwright 失败：$LASTEXITCODE" }
    } finally {
        Pop-Location
    }
} finally {
    if (-not $app.HasExited) { Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue }
    Remove-Item Env:\WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS -ErrorAction SilentlyContinue
    Remove-Item Env:\BAB_CDP_URL -ErrorAction SilentlyContinue
}

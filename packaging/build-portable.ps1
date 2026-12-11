param(
    [string]$OutDir = "dist",
    [string]$Version = "",
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
if (-not $Version) { $Version = (Get-Content (Join-Path $root "VERSION") -Raw).Trim() }
try {
    $wsRoot = Split-Path -Parent $root  # ...\BetterAIbridge-GO版
    $goRoot = Join-Path $wsRoot "toolchain\go"
    if (-not (Test-Path -LiteralPath (Join-Path $goRoot "bin\go.exe"))) {
        throw "找不到便携 Go：$goRoot\bin\go.exe（从工作区根推导，不再写死盘符）"
    }
    $goPath = Join-Path $env:USERPROFILE "go"
    $env:GOROOT = $goRoot
    $env:GOPATH = $goPath
    $env:PATH = "$goRoot\bin;$goPath\bin;$env:PATH"

    $exe = Join-Path $root "bin\betteraibridge.exe"
    $before = if (Test-Path -LiteralPath $exe) { (Get-Item -LiteralPath $exe).LastWriteTimeUtc } else { [datetime]::MinValue }
    if (-not $SkipBuild) {
        & "$goPath\bin\wails3.exe" build
        $buildCode = $LASTEXITCODE
        $after = if (Test-Path -LiteralPath $exe) { (Get-Item -LiteralPath $exe).LastWriteTimeUtc } else { [datetime]::MinValue }
        # wails3 exits 1 when its trailing "Remove-item *.syso" fails, even though the
        # exe was built. Only treat it as failure when the exe was not refreshed.
        if ($buildCode -ne 0 -and $after -le $before) { throw "wails3 build failed with exit code $buildCode" }
    }
    if (-not (Test-Path -LiteralPath $exe)) { throw "bin\betteraibridge.exe 不存在，先跑一次 wails3 build" }

    $stage = Join-Path $OutDir "BetterAIBridge"
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
    New-Item -ItemType Directory -Path $stage -Force | Out-Null

    Copy-Item -LiteralPath (Join-Path $root "bin\betteraibridge.exe") -Destination (Join-Path $stage "BetterAIBridge.exe")
    foreach ($name in @("README.md", "LICENSE", "THIRD-PARTY-NOTICES.md")) {
        $src = Join-Path $root $name
        if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $stage }
    }

    $zip = Join-Path $OutDir ("BetterAIBridge-{0}-win64.zip" -f $Version)
    if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
    Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zip -CompressionLevel Optimal
    $hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
    $size = (Get-Item -LiteralPath $zip).Length
    "zip=$zip"
    "size=$size"
    "sha256=$hash"
    "payload=$((Get-ChildItem -LiteralPath $stage -Recurse -File | Measure-Object).Count) files"
}
finally {
    Pop-Location
}
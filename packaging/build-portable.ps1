param(
    [string]$OutDir = "dist",
    [string]$Version = "0.7.0"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
    $goRoot = "E:\NEWBABprogram\toolchain\go"
    $goPath = Join-Path $env:USERPROFILE "go"
    $env:GOROOT = $goRoot
    $env:GOPATH = $goPath
    $env:PATH = "$goRoot\bin;$goPath\bin;$env:PATH"

    $exe = Join-Path $root "bin\betteraibridge.exe"
    $before = if (Test-Path -LiteralPath $exe) { (Get-Item -LiteralPath $exe).LastWriteTimeUtc } else { [datetime]::MinValue }
    & "$goPath\bin\wails3.exe" build
    $buildCode = $LASTEXITCODE
    $after = if (Test-Path -LiteralPath $exe) { (Get-Item -LiteralPath $exe).LastWriteTimeUtc } else { [datetime]::MinValue }
    # wails3 exits 1 when its trailing "Remove-item *.syso" fails, even though the
    # exe was built. Only treat it as failure when the exe was not refreshed.
    if ($buildCode -ne 0 -and $after -le $before) { throw "wails3 build failed with exit code $buildCode" }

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
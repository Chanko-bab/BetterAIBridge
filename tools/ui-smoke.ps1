# 启动器 UI 冒烟（Windows UI Automation）
#
# 为什么不用 Playwright：Wails v3 创建 WebView2 时自己传 AdditionalBrowserArguments，
# WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port 不生效（实测浏览器进程无该参数），
# 所以 CDP 连不上。这里改用 UIA 真正驱动窗口：选智能体 → PBAB → 模组页。
#
# 用法：powershell -ExecutionPolicy Bypass -File tools/ui-smoke.ps1 [-SkipBuild] [-KeepOpen]
param(
    [switch]$SkipBuild,
    [switch]$KeepOpen,
    [string]$DataDir = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $root 'bin\betteraibridge.exe'

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms

$AE = [System.Windows.Automation.AutomationElement]
$CT = [System.Windows.Automation.ControlType]
$TS = [System.Windows.Automation.TreeScope]

function Find-Window([string]$title, [int]$timeoutSec = 30) {
    $deadline = (Get-Date).AddSeconds($timeoutSec)
    while ((Get-Date) -lt $deadline) {
        foreach ($w in $AE::RootElement.FindAll($TS::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
            if ($w.Current.Name -eq $title -and $w.Current.ControlType -eq $CT::Window) { return $w }
        }
        Start-Sleep -Milliseconds 300
    }
    return $null
}

function Find-ByName($parent, [string]$name, [int]$timeoutSec = 15) {
    $cond = New-Object System.Windows.Automation.AndCondition(
        (New-Object System.Windows.Automation.PropertyCondition($AE::NameProperty, $name)),
        (New-Object System.Windows.Automation.PropertyCondition($AE::IsOffscreenProperty, $false))
    )
    $deadline = (Get-Date).AddSeconds($timeoutSec)
    while ((Get-Date) -lt $deadline) {
        $el = $parent.FindFirst($TS::Descendants, $cond)
        if ($el) { return $el }
        Start-Sleep -Milliseconds 300
    }
    return $null
}

function Invoke-Element($el) {
    try {
        $p = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
        $p.Invoke()
        return $true
    } catch {
        # 没有 Invoke 的（卡片之类）就点矩形中心。
        $r = $el.Current.BoundingRectangle
        [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
        Start-Sleep -Milliseconds 80
        Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(int f,int x,int y,int d,int e);' -Name U -Namespace W -PassThru | Out-Null
        [W.U]::mouse_event(0x0002, 0, 0, 0, 0); [W.U]::mouse_event(0x0004, 0, 0, 0, 0)
        return $true
    }
}

function Step([string]$label, [scriptblock]$body) {
    Write-Host "== $label" -ForegroundColor Cyan
    & $body
}

if (-not $SkipBuild) {
    & (Join-Path $root 'tools\build.ps1')
    if ($LASTEXITCODE -ne 0) { throw "build.ps1 失败" }
}

Get-Process betteraibridge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 600
if ($DataDir) {
    $app = Start-Process -FilePath $exe -WorkingDirectory $root -ArgumentList @('--data', $DataDir) -PassThru
} else {
    $app = Start-Process -FilePath $exe -WorkingDirectory $root -PassThru
}
$failed = $false
try {
    Step '选择智能体' {
        $win = Find-Window 'BetterAIBridge' 30
        if (-not $win) { throw '没等到选择智能体窗口' }
        $card = Find-ByName $win '库容' 20
        if (-not $card) { throw '没找到智能体卡片「库容」' }
        Invoke-Element $card | Out-Null
        Start-Sleep -Seconds 2
        $win = Find-Window '家' 30
        if (-not $win) { throw '选完智能体后没出现主窗口「家」' }
    }
    Step '进入 PBAB 页' {
        $win = Find-Window '家' 30
        $nav = Find-ByName $win 'PBAB' 20
        if (-not $nav) { throw '没找到左侧导航 PBAB' }
        Invoke-Element $nav | Out-Null
        Start-Sleep -Seconds 1
        if (-not (Find-ByName $win '安装 .pbab' 10)) { throw 'PBAB 页没出现「安装 .pbab」' }
    }
    Step '进入模组页（视图演示）' {
        $win = Find-Window '家' 10
        $nav = Find-ByName $win '视图演示' 10
        if (-not $nav) { throw '中菜单栏没有「视图演示」' }
        Invoke-Element $nav | Out-Null
        Start-Sleep -Seconds 2
        if (-not (Find-ByName $win '看板' 10)) { throw '模组页没出现看板栏' }
        if (Find-ByName $win '详细日志' 2) { Write-Host '  （顺带看到配置字段：详细日志）' }
    }
    Step '门页换选弹层' {
        $win = Find-Window '家' 10
        Invoke-Element (Find-ByName $win 'PBAB' 10) | Out-Null
        Start-Sleep -Seconds 1
        $pick = Find-ByName $win '换选' 10
        if (-not $pick) { throw 'PBAB 页没找到「换选」' }
        Invoke-Element $pick | Out-Null
        Start-Sleep -Milliseconds 600
        if (-not (Find-ByName $win '换选：谁走门' 5)) { throw '换选弹层没出现' }
        $cancel = Find-ByName $win '取消' 5
        if ($cancel) { Invoke-Element $cancel | Out-Null }
    }
    Step '模组配置必填红框' {
        $win = Find-Window '家' 10
        Invoke-Element (Find-ByName $win '视图演示' 10) | Out-Null
        Start-Sleep -Seconds 2
        $name = Find-ByName $win '名字 *' 5
        if (-not $name) { $name = Find-ByName $win '名字' 5 }
        if (-not $name) { throw '配置卡没找到名字输入框' }
        try {
            $vp = $name.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $vp.SetValue('')
        } catch { throw "清空名字失败：$($_.Exception.Message)" }
        $save = Find-ByName $win '保存' 5
        if (-not $save) { throw '配置卡没找到保存按钮' }
        Invoke-Element $save | Out-Null
        Start-Sleep -Milliseconds 800
        if (-not (Find-ByName $win '必填' 5)) { throw '空名字保存后没出现「必填」红框' }
    }
    Write-Host 'UI 冒烟 PASS' -ForegroundColor Green
} catch {
    $failed = $true
    Write-Host "UI 冒烟 FAIL: $($_.Exception.Message)" -ForegroundColor Red
    $failDir = 'E:\MyProgram\_run-data\ui-e2e'
    New-Item -ItemType Directory -Force -Path $failDir | Out-Null
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    try {
        Add-Type -AssemblyName System.Drawing
        $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.CopyFromScreen($b.X, $b.Y, 0, 0, $bmp.Size)
        $png = Join-Path $failDir "fail-$stamp.png"
        $bmp.Save($png, [System.Drawing.Imaging.ImageFormat]::Png)
        Write-Host "截图：$png" -ForegroundColor Yellow
    } catch {
        Write-Host "截图失败：$($_.Exception.Message)" -ForegroundColor Yellow
    }
    $dbg = Join-Path $env:LOCALAPPDATA 'BetterAIBridgeNext\debug.log'
    if (Test-Path $dbg) {
        Write-Host '--- debug.log 尾 30 行 ---' -ForegroundColor Yellow
        Get-Content $dbg -Tail 30 -Encoding UTF8
    }
} finally {
    if (-not $KeepOpen -and -not $app.HasExited) {
        Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue
    }
}
if ($failed) { exit 1 }

# P2 参考实现：最小 PBAB HTTP 服务（PowerShell，TcpListener，不需要管理员/URL ACL）。
# 启动器会通过环境变量给出：
#   BAB_MODULE_PORT    监听端口
#   BAB_MODULE_TOKEN   回调/调用共用的临时 token
#   BAB_LAUNCHER_URL   启动器回调地址（http://127.0.0.1:<port>）
#   BAB_MODULE_ID      module.json 里的 id
# 行为：起来后向启动器注册一个功能实例；对 /health 与四个动词各回一份固定样例。

$ErrorActionPreference = "Stop"

$port = [int]$env:BAB_MODULE_PORT
$token = $env:BAB_MODULE_TOKEN
$launcher = $env:BAB_LAUNCHER_URL
$moduleID = $env:BAB_MODULE_ID

if (-not $port) { Write-Error "BAB_MODULE_PORT 未设置"; exit 1 }

function Send-Register {
    if (-not $launcher) { return }
    try {
        $body = @{ kind = "msg"; local = "demo-1"; name = "演示群 demo-1" } | ConvertTo-Json -Compress
        Invoke-RestMethod -Method Post -Uri "$launcher/v1/functions/register" `
            -Headers @{ "X-Bab-Token" = $token; "X-Bab-Module" = $moduleID } `
            -ContentType "application/json; charset=utf-8" -Body $body | Out-Null
        Write-Host "registered msg:demo-1"
    } catch {
        Write-Host "register failed: $($_.Exception.Message)"
    }
}

function Write-Response($stream, [int]$status, [string]$body) {
    $reason = @{ 200 = "OK"; 401 = "Unauthorized"; 404 = "Not Found"; 405 = "Method Not Allowed" }[$status]
    if (-not $reason) { $reason = "OK" }
    $bytes = [Text.Encoding]::UTF8.GetBytes($body)
    $head = "HTTP/1.1 $status $reason`r`nContent-Type: application/json; charset=utf-8`r`nContent-Length: $($bytes.Length)`r`nConnection: close`r`n`r`n"
    $hb = [Text.Encoding]::ASCII.GetBytes($head)
    $stream.Write($hb, 0, $hb.Length)
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
}

$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $port)
$listener.Start()
Write-Host "listen 127.0.0.1:$port"
Send-Register

try {
    while ($true) {
        $client = $listener.AcceptTcpClient()
        try {
            $stream = $client.GetStream()
            $stream.ReadTimeout = 5000
            $buffer = New-Object byte[] 8192
            $read = $stream.Read($buffer, 0, $buffer.Length)
            if ($read -le 0) { continue }
            $text = [Text.Encoding]::UTF8.GetString($buffer, 0, $read)
            $lines = $text -split "`r`n"
            $requestLine = $lines[0]
            $parts = $requestLine -split " "
            $method = $parts[0]
            $path = ($parts[1] -split "\?")[0]

            $headers = @{}
            foreach ($line in $lines[1..($lines.Length - 1)]) {
                if ($line -eq "") { break }
                $i = $line.IndexOf(":")
                if ($i -gt 0) { $headers[$line.Substring(0, $i).Trim().ToLower()] = $line.Substring($i + 1).Trim() }
            }
            $got = $headers["x-bab-token"]
            if (-not $got) { $got = ($headers["authorization"] -replace "(?i)^bearer\s+", "") }
            if ($got -ne $token) {
                Write-Response $stream 401 '{"error":"bad token"}'
                continue
            }

            switch -Regex ("$method $path") {
                "^GET /health$" { Write-Response $stream 200 '{"ok":true,"app":"pbab-http-demo"}' }
                "^POST /v1/detail$" {
                    Write-Response $stream 200 '{"rows":[{"group":"演示群 demo-1","members":12,"last":"刚刚"}]}'
                }
                "^POST /v1/run$" {
                    Write-Response $stream 200 '{"ok":true,"sent":1,"to":"演示群 demo-1"}'
                }
                "^POST /v1/append$" { Write-Response $stream 200 '{"ok":true}' }
                "^POST /v1/execute$" { Write-Response $stream 200 '{"ok":true}' }
                default { Write-Response $stream 404 '{"error":"no such endpoint"}' }
            }
        } catch {
            Write-Host "request error: $($_.Exception.Message)"
        } finally {
            $client.Close()
        }
    }
} finally {
    $listener.Stop()
}

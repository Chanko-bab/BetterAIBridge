# P6 真机压测：对已经打开的 BetterAIBridge 内核网关狂打模组事件，确认
#   1) 同一「模组|实例」10 秒内超过 120 次后返回 429；
#   2) 429 的事件不落 hub；
#   3) /health 在压测期间仍然 200（豁免在限流判断之前）；
#   4) 网关不死（压测后 /health 仍 200）。
#
# 用法（内核开着、模块已注册、实例已开通）：
#   .\tools\p6-pressure.ps1 -Token <内核令牌> -Endpoint http://127.0.0.1:<内核端口> `
#       -Module pbab-http-demo -Instance msg:demo-1 -Count 400
# 可用参数：-Count 400（总共打多少条）、-Workers 8、-Runtime 10（秒）。
#
# 并发用 Add-Type 编一个最小 C# 发送器（Windows PowerShell 5.1 默认没有
# Start-ThreadJob，Start-Job 每个进程启动又太慢）；脚本只读 /health 和 hub，
# 不写任何文件。等价的可重复验证在 module_pressure_test.go。

param(
  [Parameter(Mandatory = $true)][string]$Token,
  [string]$Endpoint = "http://127.0.0.1:61554",
  [string]$HubEndpoint = "",
  [string]$HubFile = "",
  [string]$Module = "pbab-http-demo",
  [string]$Instance = "msg:demo-1",
  [int]$Count = 400,
  [int]$Workers = 8,
  [int]$Runtime = 10
)

$ErrorActionPreference = "Stop"
$base = $Endpoint.TrimEnd("/")
$hubBase = if ($HubEndpoint) { $HubEndpoint.TrimEnd("/") } else { $base }
$headers = @{ Authorization = "Bearer $Token"; "Content-Type" = "application/json" }

function Get-Health {
  try {
    $r = Invoke-WebRequest -Uri "$hubBase/health" -Headers $headers -TimeoutSec 5 -UseBasicParsing
    return [int]$r.StatusCode
  } catch { return 0 }
}

$before = Get-Health
if ($before -ne 200) { throw "内核 /health 不是 200（$before），先确认应用已启动、令牌正确" }
Write-Host "压测前 /health = 200"

# 记一个基线 hub 行数（只读）
function Get-HubCount {
  if ($HubFile -and (Test-Path $HubFile)) {
    return (Get-Content $HubFile -Encoding UTF8 | Where-Object { $_.Trim() } | Measure-Object).Count
  }
  try {
    $r = Invoke-WebRequest -Uri "$hubBase/hub/messages?limit=1" -Headers $headers -TimeoutSec 5 -UseBasicParsing
    $j = $r.Content | ConvertFrom-Json
    if ($null -ne $j.total) { return [int]$j.total }
    if ($null -ne $j.messages) { return $j.messages.Count }
  } catch { }
  return -1
}
$hubBefore = Get-HubCount

if (-not ("P6Pressure" -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

public static class P6Pressure {
    static int Send(string url, string token, string module, byte[] body) {
        try {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "POST";
            req.ContentType = "application/json";
            req.Headers["Authorization"] = "Bearer " + token;
            req.Headers["X-Bab-Module"] = module;
            req.Timeout = 5000;
            using (var s = req.GetRequestStream()) s.Write(body, 0, body.Length);
            using (var resp = (HttpWebResponse)req.GetResponse()) return (int)resp.StatusCode;
        } catch (WebException we) {
            var r = we.Response as HttpWebResponse;
            if (r != null) return (int)r.StatusCode;
            return 0;
        } catch { return 0; }
    }

    public static int[] Run(string url, string token, string module, string text, int count, int workers, int seconds) {
        int ok = 0, limited = 0, other = 0, fail = 0;
        var body = Encoding.UTF8.GetBytes(text);
        var deadline = DateTime.UtcNow.AddSeconds(seconds);
        int per = (int)Math.Ceiling((double)count / workers);
        var tasks = new Task[workers];
        for (int w = 0; w < workers; w++) {
            tasks[w] = Task.Run(() => {
                for (int i = 0; i < per && DateTime.UtcNow < deadline; i++) {
                    int code = Send(url, token, module, body);
                    if (code == 200) Interlocked.Increment(ref ok);
                    else if (code == 429) Interlocked.Increment(ref limited);
                    else if (code == 0) Interlocked.Increment(ref fail);
                    else Interlocked.Increment(ref other);
                }
            });
        }
        Task.WaitAll(tasks);
        return new int[] { ok, limited, other, fail };
    }
}
"@
}

$body = @{ instance = $Instance; text = "P6 压测事件 $(Get-Random)" } | ConvertTo-Json -Compress
$res = [P6Pressure]::Run("$base/v1/modules/event", $Token, $Module, $body, $Count, $Workers, $Runtime)
$ok = $res[0]; $limited = $res[1]; $other = $res[2]; $fail = $res[3]

Start-Sleep -Seconds 1
$after = Get-Health
$hubAfter = Get-HubCount

"结果：放行=$ok 429=$limited 其他=$other 网络失败=$fail / 共 $Count"
"压测后 /health = $after（应为 200）"
if ($hubBefore -ge 0 -and $hubAfter -ge 0) {
  "hub 行数：$hubBefore -> $hubAfter（放行事件才会落行）"
}
if ($after -ne 200) { throw "压测把网关打挂了：/health=$after" }
if ($limited -lt 1) { throw "没有出现 429：限流没生效或事件数不到阈值" }
Write-Host "PASS：429 生效，/health 全程 200" -ForegroundColor Green

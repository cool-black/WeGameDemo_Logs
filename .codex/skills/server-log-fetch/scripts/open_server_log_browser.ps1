[CmdletBinding()]
param(
    [int]$Port = 9333,
    [string]$Url = 'https://gpeditor.qq.com/user#getProjectlog'
)

$ErrorActionPreference = 'Stop'
$profileDir = Join-Path $env:LOCALAPPDATA 'CodexBrowserProfiles\WeGameDemoLogs'
$edgeCandidates = @(
    'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
    'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
)
$edge = $edgeCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $edge) {
    throw '未找到 Microsoft Edge。'
}

New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
$arguments = @(
    "--remote-debugging-port=$Port",
    "--user-data-dir=$profileDir",
    '--no-first-run',
    '--no-default-browser-check',
    $Url
)
Start-Process -FilePath $edge -ArgumentList $arguments

for ($attempt = 0; $attempt -lt 20; $attempt++) {
    Start-Sleep -Milliseconds 500
    try {
        $version = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 1
        if ($version.webSocketDebuggerUrl) {
            Write-Output "专用 Edge 已启动。请在窗口中完成 QQ 登录并进入项目日志页面。"
            Write-Output "Profile: $profileDir"
            exit 0
        }
    }
    catch {
        # Edge 初始化期间端口暂不可用，继续短暂轮询。
    }
}

throw "Edge 已启动，但调试端口 $Port 未就绪。"

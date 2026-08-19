# fetch-client-log.ps1
# 从通过 MTP 连接的手机读取最新客户端日志，拷贝到本地并用 XOR 解密。
#
# 用法（从项目根目录执行）:
#   powershell -NoProfile -ExecutionPolicy Bypass -File WeGameDemo_Logs\.claude\skills\mobile-log-fetch\fetch-client-log.ps1
# 也可通过 DSH junction 调用:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .dsh\skills\mobile-log-fetch\fetch-client-log.ps1
#
# 依赖:
#   - 手机通过 USB 连接并处于「文件传输 (MTP)」模式，且屏幕未锁
#   - 本机装有 Python (py -3) 与 WeGameDemo_Logs\xor_decrypt.py

[CmdletBinding()]
param(
    [string]$DeviceName = 'Mate 20 Pro',
    [string[]]$MtpPath = @(
        '内部存储', 'Android', 'data', 'com.tencent.tmgp.projectg', 'files',
        'UE4Game', 'ShadowTrackerExtra', 'ShadowTrackerExtra', 'Saved', 'Logs'
    ),
    # 以下三项留空时自动定位到项目根目录下的 WeGameDemo_Logs（见脚本正文）
    [string]$BinaryLogsDir = '',
    [string]$DecryptLogsDir = '',
    [string]$XorScript = '',
    [string]$Key = '0x73',
    [switch]$BackupOnly
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# 定位项目根目录：从脚本所在位置向上查找 WeGameDemo.ugcproj。
# 兼容真实路径（WeGameDemo_Logs\.claude\skills\...）与 DSH junction 路径（.dsh\skills\...）。
function Find-ProjectRoot([string]$startPath) {
    $dir = $startPath
    while ($dir) {
        if (Test-Path (Join-Path $dir 'WeGameDemo.ugcproj')) { return $dir }
        $parent = Split-Path -Parent $dir
        if ($parent -eq $dir) { break }
        $dir = $parent
    }
    return $null
}

$projectRoot = Find-ProjectRoot $PSScriptRoot
if (-not $projectRoot) {
    throw "无法定位项目根目录（未找到 WeGameDemo.ugcproj，起点: $PSScriptRoot）"
}
if (-not $BinaryLogsDir) { $BinaryLogsDir = Join-Path $projectRoot 'WeGameDemo_Logs\Client\binarylogs' }
if (-not $DecryptLogsDir) { $DecryptLogsDir = Join-Path $projectRoot 'WeGameDemo_Logs\Client\decryptylogs' }
if (-not $XorScript) { $XorScript = Join-Path $projectRoot 'WeGameDemo_Logs\xor_decrypt.py' }

# 在 COM 文件夹中按名称精确查找子项（不用 Where-Object，避免 COM 对象被包装后行为异常）。
function Find-ItemByName($folder, [string]$name) {
    foreach ($it in $folder.Items()) {
        if ($it.Name -eq $name) { return $it }
    }
    return $null
}

# 读取 MTP 项的修改时间。FolderItem.ModifyDate 对 MTP 往往为空(1899 年)，
# 需改用 ExtendedProperty('System.DateModified')，失败时回退到文件名时间戳。
function Get-DateModified($item) {
    $raw = $null
    try { $raw = $item.ExtendedProperty('System.DateModified') } catch { $raw = $null }

    if ($null -ne $raw -and $raw -is [datetime]) {
        $dt = [datetime]$raw
        # ExtendedProperty 返回 UTC 时间（Kind 为 Unspecified），统一按 UTC 转本地
        if ($dt.Kind -eq [DateTimeKind]::Utc) { return $dt.ToLocalTime() }
        if ($dt.Kind -eq [DateTimeKind]::Unspecified) { return [DateTime]::SpecifyKind($dt, [DateTimeKind]::Utc).ToLocalTime() }
        return $dt
    }

    if ($null -ne $raw -and $raw -ne '') {
        $str = [string]$raw
        $parsed = [DateTime]::MinValue
        # System.DateModified 返回 UTC 的 MM/dd/yyyy HH:mm:ss，转成本地时间
        foreach ($fmt in @('MM/dd/yyyy HH:mm:ss', 'M/d/yyyy H:mm:ss', 'yyyy/M/d H:mm:ss', 'yyyy-MM-dd HH:mm:ss')) {
            if ([DateTime]::TryParseExact($str, $fmt, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$parsed)) {
                return $parsed.ToLocalTime()
            }
        }
        if ([DateTime]::TryParse($str, [ref]$parsed) -and $parsed -ne [DateTime]::MinValue) { return $parsed }
    }

    # 回退：解析备份文件名中的时间戳 backup-YYYY.MM.DD-HH.MM.SS
    if ($item.Name -match 'backup-(\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.(\d{2})') {
        return [DateTime]::new(
            [int]$Matches[1], [int]$Matches[2], [int]$Matches[3],
            [int]$Matches[4], [int]$Matches[5], [int]$Matches[6]
        )
    }
    return [DateTime]::MinValue
}

# 1. 连接设备（This PC 命名空间 = 17）
$shell = New-Object -ComObject Shell.Application
$deviceItem = Find-ItemByName $shell.NameSpace(17) $DeviceName
if (-not $deviceItem) {
    throw "未找到设备: $DeviceName，请确认手机已通过 USB 连接并处于文件传输(MTP)模式。"
}

# 2. 进入 Logs 目录。MTP 首次枚举可能为空，做几次短暂重试。
$logsFolder = $null
for ($attempt = 0; $attempt -lt 3 -and -not $logsFolder; $attempt++) {
    if ($attempt -gt 0) { Start-Sleep -Seconds 2 }
    $folder = $deviceItem.GetFolder
    foreach ($name in $MtpPath) {
        $child = Find-ItemByName $folder $name
        if (-not $child) { $folder = $null; break }
        $folder = $child.GetFolder
    }
    if ($folder -and @($folder.Items()).Count -gt 0) { $logsFolder = $folder }
}
if (-not $logsFolder) {
    throw "无法读取设备内容。设备已连接但目录为空，通常是手机屏幕锁定或 USB 模式掉线——请解锁手机、确认处于「文件传输」模式后重试。"
}

# 3. 找出最新的 .log 文件（排除 .zip 等其它格式）
$latest = $null
$latestDate = [DateTime]::MinValue
$pattern = if ($BackupOnly) { '*backup-*.log' } else { '*.log' }
foreach ($item in $logsFolder.Items()) {
    if ($item.Name -notlike $pattern) { continue }
    $dt = Get-DateModified $item
    if ($dt -gt $latestDate) { $latestDate = $dt; $latest = $item }
}
if (-not $latest) { throw "日志目录中没有找到匹配的 .log 文件。" }

# 目标文件名：在原文件名基础上追加「_修改时间」时间戳（已转本地时间）。
# 若原名已带时间戳（如 ShadowTrackerExtra-backup-*.log），则保持原名。
# 注意：UGC 项目文件名只允许字母/数字/下划线，半角连字符 '-' 与点号 '.'
# （扩展名分隔符除外）都会让编辑器报错，落盘前统一替换为 '_'。
$stem = [IO.Path]::GetFileNameWithoutExtension($latest.Name)
$ext = [IO.Path]::GetExtension($latest.Name)
$ts = $latestDate.ToString('yyyy_MM_dd_HH_mm_ss')
if ($stem -match '-\d{4}\.\d{2}\.\d{2}-\d{2}\.\d{2}\.\d{2}$') {
    $destName = $latest.Name
} else {
    $destName = "{0}_{1}{2}" -f $stem, $ts, $ext
}
$destExt = [IO.Path]::GetExtension($destName)
$destStem = [IO.Path]::GetFileNameWithoutExtension($destName)
$destName = ($destStem -replace '[-.]', '_') + $destExt

Write-Output ("最新日志: {0}  (修改时间: {1})" -f $latest.Name, $latestDate.ToString('yyyy.MM.dd HH:mm:ss'))

# 4. 拷贝到 binarylogs
if (-not (Test-Path $BinaryLogsDir)) { New-Item -ItemType Directory -Path $BinaryLogsDir -Force | Out-Null }
$srcCopyPath = Join-Path $BinaryLogsDir $latest.Name   # CopyHere 会以源文件名落盘
$destPath = Join-Path $BinaryLogsDir $destName          # 最终目标名（带时间戳）
if (Test-Path $srcCopyPath) { Remove-Item $srcCopyPath -Force }
if (Test-Path $destPath) { Remove-Item $destPath -Force }
$destFolder = $shell.NameSpace($BinaryLogsDir)
$destFolder.CopyHere($latest, 1044)   # 0x04 静默 + 0x10 全部是 + 0x400 不弹错误框
# CopyHere 是异步的，轮询等待源文件名出现且大小稳定（连续 4 次不变）后再继续。
$lastSize = -1
$stable = 0
for ($i = 0; $i -lt 120; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-Path $srcCopyPath) {
        $size = (Get-Item $srcCopyPath).Length
        if ($size -eq $lastSize) { $stable++ } else { $stable = 0; $lastSize = $size }
        if ($size -gt 0 -and $stable -ge 4) { break }
    }
}
if (-not (Test-Path $srcCopyPath)) { throw "拷贝失败: 未生成 $srcCopyPath" }
# 重命名为带时间戳的目标名
if ($srcCopyPath -ne $destPath) { Move-Item -Path $srcCopyPath -Destination $destPath -Force }
Write-Output ("已拷贝: {0}  ({1} 字节)" -f $destPath, (Get-Item $destPath).Length)

# 5. 解密到 decryptylogs
if (-not (Test-Path $DecryptLogsDir)) { New-Item -ItemType Directory -Path $DecryptLogsDir -Force | Out-Null }
$decPath = Join-Path $DecryptLogsDir $destName
& py -3 $XorScript $destPath $decPath --key $Key
if ($LASTEXITCODE -ne 0) { throw "解密失败 (exit=$LASTEXITCODE)" }
Write-Output ("解密完成: {0}" -f $decPath)

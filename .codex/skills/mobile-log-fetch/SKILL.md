---
name: mobile-log-fetch
description: 从 MTP 连接的 Mate 20 Pro 手机读取最新客户端日志，拷贝到本地 binarylogs 并用 XOR 解密到 decryptylogs。
---

# 移动端客户端日志抓取 Skill

从通过 USB (MTP) 连接的手机里读取最新的 UE4 客户端日志，拷贝到本地并解密。

## 何时使用

- 用户说「抓取/读取/拉取 最新客户端日志」「同步手机日志」等
- 需要查看移动端最新一份客户端日志内容时

## 手机路径

```
此电脑\Mate 20 Pro\内部存储\Android\data\com.tencent.tmgp.projectg\files\UE4Game\ShadowTrackerExtra\ShadowTrackerExtra\Saved\Logs
```

日志文件命名：
- `ShadowTrackerExtra.log` — 游戏正在写入的当前日志
- `ShadowTrackerExtra-backup-YYYY.MM.DD-HH.MM.SS.log` — 轮转后的历史日志
- `ShadowTrackerExtra-backup-*.zip` — 压缩归档（忽略）

## 执行步骤

直接运行打包好的脚本（一条命令完成全部三步，从项目根目录执行）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File WeGameDemo_Logs\.codex\skills\mobile-log-fetch\fetch_client_log.ps1
```

脚本内部完成：

1. **读取**：通过 Shell.Application COM 导航到手机的 Logs 目录，按修改时间找出最新一份 `.log` 文件（排除 `.zip`）。
2. **拷贝**：用 `CopyHere` 把最新日志拷到 `Client\binarylogs\`，文件名追加「_修改时间」时间戳，如 `ShadowTrackerExtra_2026_08_19_12_10_52.log`；已带时间戳的 `-backup-*.log` 保持原名。**落盘文件名统一把 `-` 和 `.` 替换为 `_`**（UGC 项目文件名只允许字母/数字/下划线，扩展名分隔符除外，否则编辑器报错；手机源文件名里的 `-` 不受影响）。
3. **解密**：调用 `py -3 -B xor_decrypt.py <输入> <输出> --key 0x73`，输出到 `Client\decryptylogs\`（与拷贝文件同名）。

## 说明与注意

- **手机必须通过 USB 连接并处于「文件传输 (MTP)」模式**，否则会报「未找到设备」。
- **服务端日志命名约定**：从绿洲启元管理端「项目日志」下载的 DS 日志以数字 game_id 命名（如 `7654577450323831993.log`），放入 `Server\` 前必须加字母前缀重命名，如 `Game_7654577450323831993.log`（编辑器要求文件名以字母开头且基础名只含字母/数字/下划线）。
- MTP 不是真实文件系统，无法用 `Copy-Item`/`robocopy` 直接复制，必须走 Shell.Application 的 `CopyHere`。
- `FolderItem.ModifyDate` 对 MTP 项为空（1899 年），脚本改用 `ExtendedProperty('System.DateModified')` 精确判断「最新」，失败时回退到文件名时间戳。
- `ShadowTrackerExtra.log` 是游戏正在写的活跃日志，若游戏正在运行，拷贝到的可能是截断到某一时刻的内容；如需完整结束的日志，可指定抓取最新的 `-backup-*.log`。
- 路径、设备名、密钥均为脚本参数默认值，可按需覆盖：

```powershell
# 默认：抓最新日志（当前 ShadowTrackerExtra.log），文件名带修改时间戳
powershell -NoProfile -ExecutionPolicy Bypass -File WeGameDemo_Logs\.codex\skills\mobile-log-fetch\fetch_client_log.ps1

# 抓最新的 -backup-*.log（文件名保持原名，不追加时间戳）
powershell -NoProfile -ExecutionPolicy Bypass -File WeGameDemo_Logs\.codex\skills\mobile-log-fetch\fetch_client_log.ps1 -BackupOnly

# 覆盖默认参数
powershell -NoProfile -ExecutionPolicy Bypass -File WeGameDemo_Logs\.codex\skills\mobile-log-fetch\fetch_client_log.ps1 -Key 0x73 -DeviceName 'Mate 20 Pro'
```

## 手动执行（等价步骤）

如需单独执行某一步：

```powershell
# 2. 拷贝最新日志到 binarylogs（见脚本内 CopyHere 逻辑）

# 3. 解密（从项目根目录执行）
cd <项目根目录>
py -3 -B .\WeGameDemo_Logs\xor_decrypt.py WeGameDemo_Logs\Client\binarylogs\ShadowTrackerExtra.log WeGameDemo_Logs\Client\decryptylogs\ShadowTrackerExtra.log --key 0x73
```

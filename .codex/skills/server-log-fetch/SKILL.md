---
name: server-log-fetch
description: 从绿洲启元管理平台项目日志页按 Game ID 查找并下载 WeGameDemo 服务端日志。用于“下载/拷贝指定 Game ID 的 DS 日志”或核对后台是否已生成对应日志。
---

# 服务端日志抓取

通过专用 Edge 登录态访问 `https://gpeditor.qq.com/user#getProjectlog`，按精确 Game ID 遍历分页，下载并解压后台返回的 ZIP，最终保存为 `WeGameDemo_Logs\Server\Game_<GameID>.log`。

## 工作流

1. 从用户请求或最新客户端日志取得 19 位 Game ID。
2. 若 `Server\Game_<GameID>.log` 已存在，先验证文件非空且开头包含该 ID；验证通过则不得覆盖。
3. 检查 `http://127.0.0.1:9333/json/version`。若专用 Edge 未启动，运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File WeGameDemo_Logs\.codex\skills\server-log-fetch\scripts\open_server_log_browser.ps1
```

4. 首次使用时让用户在新窗口亲自完成 QQ 登录；不得索要密码或 Cookie。登录态只保存在 `%LOCALAPPDATA%\CodexBrowserProfiles\WeGameDemoLogs`。
5. 仅查询后台是否存在记录时使用 `--dry-run`：

```powershell
node WeGameDemo_Logs\.codex\skills\server-log-fetch\scripts\fetch_server_log.js --game-id 7654577450323832407 --dry-run
```

6. 用户明确要求下载或拷贝后，执行：

```powershell
node WeGameDemo_Logs\.codex\skills\server-log-fetch\scripts\fetch_server_log.js --game-id 7654577450323832407
```

已有正式日志但需要验证真实下载链路时，使用 `--verify-download`。该模式会下载、解压、校验并与现有日志计算 SHA-256；完成后清理全部探针文件，不覆盖正式日志：

```powershell
node WeGameDemo_Logs\.codex\skills\server-log-fetch\scripts\fetch_server_log.js --game-id 7654577450323832407 --verify-download
```

## 依赖与边界

- 使用本机 Edge 和用户目录下的 `playwright-core`，不在仓库安装 npm 依赖。缺失时安装到：

```powershell
npm install --prefix "$env:LOCALAPPDATA\CodexBrowserAutomation\WeGameDemoLogs" playwright-core@1.62.1
```

- 精确匹配 `<GameID>.log` 所在表格行，只点击该行的“下载”。
- 后台当前返回 `<GameID>.log.zip`，日志位于 ZIP 的 `./user/localfile/<GameID>.log`；脚本也兼容直接返回纯文本日志。
- 浏览器下载和解压都在系统临时目录 `Server_Log_Fetch_*` 中完成。解压前拒绝绝对路径、盘符路径和 `..` 路径穿越，并要求压缩包内只有一个精确命名为 `<GameID>.log` 的候选日志。
- 提取后先验证日志非空且开头包含 Game ID，再复制为 `Server\Game_<GameID>.log.partial`，复验后原子重命名为正式文件。
- 无论成功或失败，都清理下载压缩包、解压目录及本次创建的 `.partial`；不得删除任务开始前已存在的文件。
- 目标文件已存在时不覆盖；若内容不匹配，停止并报告冲突。
- 页面未登录、记录未生成、分页结构变化或下载失败时停止，不猜测或下载相邻记录。

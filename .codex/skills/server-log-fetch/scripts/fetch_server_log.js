'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

function parseArgs(argv) {
  const result = { dryRun: false, verifyDownload: false, port: 9333 };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--game-id') result.gameId = argv[++index];
    else if (arg === '--port') result.port = Number(argv[++index]);
    else if (arg === '--dry-run') result.dryRun = true;
    else if (arg === '--verify-download') result.verifyDownload = true;
    else throw new Error(`未知参数: ${arg}`);
  }
  if (!/^\d{19}$/.test(result.gameId || '')) {
    throw new Error('必须通过 --game-id 提供 19 位数字 Game ID。');
  }
  if (!Number.isInteger(result.port) || result.port < 1 || result.port > 65535) {
    throw new Error('--port 必须是有效端口号。');
  }
  if (result.dryRun && result.verifyDownload) {
    throw new Error('--dry-run 与 --verify-download 不能同时使用。');
  }
  return result;
}

function findProjectRoot(startDir) {
  let current = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(current, 'WeGameDemo.ugcproj'))) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error('无法定位 WeGameDemo 项目根目录。');
}

function validateExistingLog(filePath, gameId) {
  const stat = fs.statSync(filePath);
  if (stat.size <= 0) throw new Error(`目标文件为空: ${filePath}`);
  const handle = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(stat.size, 256 * 1024));
    fs.readSync(handle, buffer, 0, buffer.length, 0);
    if (!buffer.toString('utf8').includes(gameId)) {
      throw new Error(`现有文件开头不包含目标 Game ID，停止覆盖: ${filePath}`);
    }
  } finally {
    fs.closeSync(handle);
  }
  return stat.size;
}

function createWorkDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'Server_Log_Fetch_'));
}

function removeWorkDir(workDir) {
  const resolved = path.resolve(workDir);
  const tempRoot = path.resolve(os.tmpdir());
  if (path.dirname(resolved) !== tempRoot || !path.basename(resolved).startsWith('Server_Log_Fetch_')) {
    throw new Error(`拒绝清理未验证的临时目录: ${resolved}`);
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}

function isZipFile(filePath) {
  const handle = fs.openSync(filePath, 'r');
  try {
    const signature = Buffer.alloc(4);
    const count = fs.readSync(handle, signature, 0, signature.length, 0);
    if (count !== 4 || signature[0] !== 0x50 || signature[1] !== 0x4b) return false;
    const suffix = `${signature[2].toString(16)}:${signature[3].toString(16)}`;
    return ['3:4', '5:6', '7:8'].includes(suffix);
  } finally {
    fs.closeSync(handle);
  }
}

function runTar(args) {
  const result = spawnSync('tar.exe', args, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`ZIP 处理失败: ${(result.stderr || result.stdout || '').trim()}`);
  }
  return result.stdout;
}

function validateArchiveEntry(entryName) {
  const normalized = entryName.replace(/\\/g, '/');
  const segments = normalized.split('/').filter((segment) => segment && segment !== '.');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || segments.includes('..')) {
    throw new Error(`ZIP 包含不安全路径: ${entryName}`);
  }
  return normalized;
}

function findFiles(rootDir) {
  const files = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const entryPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) files.push(...findFiles(entryPath));
    else if (entry.isFile()) files.push(entryPath);
  }
  return files;
}

function extractDownloadedLog(payloadPath, workDir, gameId) {
  if (!isZipFile(payloadPath)) return payloadPath;
  const entries = runTar(['-tf', payloadPath])
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) throw new Error('下载的 ZIP 为空。');
  entries.forEach(validateArchiveEntry);

  const extractDir = path.join(workDir, 'Extracted');
  fs.mkdirSync(extractDir);
  runTar(['-xf', payloadPath, '-C', extractDir]);
  const expectedName = `${gameId}.log`;
  const candidates = findFiles(extractDir).filter(
    (filePath) => path.basename(filePath).toLowerCase() === expectedName.toLowerCase()
  );
  if (candidates.length !== 1) {
    throw new Error(`ZIP 中精确匹配 ${expectedName} 的日志数量为 ${candidates.length}，停止提取。`);
  }
  return candidates[0];
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function waitForStableFile(filePath, timeoutMs) {
  const startedAt = Date.now();
  let lastSize = -1;
  let stableCount = 0;
  while (Date.now() - startedAt < timeoutMs) {
    if (fs.existsSync(filePath)) {
      const size = fs.statSync(filePath).size;
      if (size > 0 && size === lastSize) stableCount += 1;
      else stableCount = 0;
      lastSize = size;
      if (stableCount >= 4) return size;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`等待浏览器下载文件超时: ${filePath}`);
}

function loadPlaywright() {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) throw new Error('缺少 LOCALAPPDATA 环境变量。');
  const modulePath = path.join(
    localAppData,
    'CodexBrowserAutomation',
    'WeGameDemoLogs',
    'node_modules',
    'playwright-core'
  );
  if (!fs.existsSync(modulePath)) {
    throw new Error(
      '缺少 playwright-core。请按 SKILL.md 的依赖命令安装到用户本地应用数据目录。'
    );
  }
  return require(modulePath);
}

async function selectPage(page, pageNumber) {
  const items = page.locator('.el-pager li.number');
  const count = await items.count();
  for (let index = 0; index < count; index += 1) {
    const item = items.nth(index);
    if ((await item.innerText()).trim() === String(pageNumber)) {
      if (!(await item.evaluate((element) => element.classList.contains('active')))) {
        await item.click();
        await page.waitForTimeout(800);
      }
      return;
    }
  }
  throw new Error(`无法选择日志分页 ${pageNumber}。`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const projectRoot = findProjectRoot(__dirname);
  const serverDir = path.join(projectRoot, 'WeGameDemo_Logs', 'Server');
  const targetPath = path.join(serverDir, `Game_${options.gameId}.log`);

  if (!options.dryRun && !options.verifyDownload && fs.existsSync(targetPath)) {
    const size = validateExistingLog(targetPath, options.gameId);
    console.log(JSON.stringify({ status: 'exists', gameId: options.gameId, size, path: targetPath }));
    return;
  }

  const { chromium } = loadPlaywright();
  let browser;
  let workDir = null;
  let createdPartial = false;
  let cdpSession = null;
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${options.port}`);
  } catch (error) {
    throw new Error(`无法连接专用 Edge 端口 ${options.port}，请先运行打开浏览器脚本。`);
  }

  try {
    const context = browser.contexts()[0];
    if (!context) throw new Error('专用 Edge 没有可用浏览器上下文。');
    let page = context.pages().find((item) => item.url().startsWith('https://gpeditor.qq.com/'));
    if (!page) page = await context.newPage();

    await page.goto('https://gpeditor.qq.com/user#getProjectlog');
    await page.waitForSelector('table tbody tr', { timeout: 30000 });
    if ((await page.locator('body').innerText()).includes('登录')) {
      throw new Error('项目日志页面可能尚未登录，请在专用 Edge 中完成 QQ 登录。');
    }

    const maxValue = await page.locator('.el-pagination__editor input').getAttribute('max');
    const maxPage = Number(maxValue || 1);
    const expectedName = `${options.gameId}.log`;
    let matchedRow = null;
    let matchedPage = null;

    for (let pageNumber = 1; pageNumber <= maxPage; pageNumber += 1) {
      await selectPage(page, pageNumber);
      const rows = page.locator('table tbody tr');
      const rowCount = await rows.count();
      for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
        const row = rows.nth(rowIndex);
        const text = await row.innerText();
        if (text.split(/\s+/).includes(expectedName)) {
          matchedRow = row;
          matchedPage = pageNumber;
          break;
        }
      }
      if (matchedRow) break;
    }

    if (!matchedRow) {
      throw new Error(`后台 ${maxPage} 页日志中未找到 ${expectedName}。`);
    }

    const rowText = (await matchedRow.innerText()).replace(/\s+/g, ' ').trim();
    if (options.dryRun) {
      console.log(JSON.stringify({ status: 'found', gameId: options.gameId, page: matchedPage, row: rowText }));
      return;
    }

    fs.mkdirSync(serverDir, { recursive: true });
    if (!options.verifyDownload && fs.existsSync(targetPath)) {
      throw new Error(`下载前发现目标文件已存在，停止覆盖: ${targetPath}`);
    }
    const partialPath = `${targetPath}.partial`;
    if (!options.verifyDownload && fs.existsSync(partialPath)) {
      throw new Error(`发现上次遗留的临时文件，请先审计: ${partialPath}`);
    }

    workDir = createWorkDir();
    cdpSession = await context.newCDPSession(page);
    await cdpSession.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: workDir });
    const downloadPromise = page.waitForEvent('download', { timeout: 180000 });
    await matchedRow.getByText('下载', { exact: true }).click();
    const download = await downloadPromise;
    const suggestedName = download.suggestedFilename();
    if (!suggestedName || path.basename(suggestedName) !== suggestedName) {
      throw new Error(`浏览器返回了不安全的下载文件名: ${suggestedName}`);
    }
    const payloadPath = path.join(workDir, suggestedName);
    await waitForStableFile(payloadPath, 180000);
    const extractedLog = extractDownloadedLog(payloadPath, workDir, options.gameId);
    const extractedSize = validateExistingLog(extractedLog, options.gameId);

    if (options.verifyDownload) {
      let matchesExisting = null;
      let downloadedHash = null;
      let existingHash = null;
      if (fs.existsSync(targetPath)) {
        validateExistingLog(targetPath, options.gameId);
        [downloadedHash, existingHash] = await Promise.all([
          hashFile(extractedLog),
          hashFile(targetPath)
        ]);
        matchesExisting = downloadedHash === existingHash;
        if (!matchesExisting) throw new Error('真实下载日志与现有正式日志的 SHA-256 不一致。');
      }
      console.log(JSON.stringify({
        status: 'verified-download',
        gameId: options.gameId,
        size: extractedSize,
        matchesExisting,
        sha256: downloadedHash
      }));
      return;
    }

    fs.copyFileSync(extractedLog, partialPath, fs.constants.COPYFILE_EXCL);
    createdPartial = true;
    validateExistingLog(partialPath, options.gameId);
    fs.renameSync(partialPath, targetPath);
    createdPartial = false;
    const size = fs.statSync(targetPath).size;
    console.log(JSON.stringify({ status: 'downloaded', gameId: options.gameId, size, path: targetPath }));
  } finally {
    if (cdpSession) {
      try {
        await cdpSession.send('Page.setDownloadBehavior', { behavior: 'default' });
      } catch (error) {
        // 浏览器已断开时无需恢复当前页面的下载设置。
      }
    }
    const partialPath = `${targetPath}.partial`;
    if (createdPartial && fs.existsSync(partialPath)) fs.rmSync(partialPath, { force: true });
    if (workDir && fs.existsSync(workDir)) removeWorkDir(workDir);
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});

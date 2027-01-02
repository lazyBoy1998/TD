'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, shell, clipboard } = require('electron');
const fs = require('fs');
const path = require('path');
const workspaceSearch = require('./workspace-search');

let mainWindow = null;
let recentFiles = [];
let openedFileArg = null;

const MARKDOWN_FILTERS = [
  { name: 'Markdown 文档', extensions: ['md', 'markdown', 'mdown', 'mkd', 'mdx'] },
  { name: '纯文本', extensions: ['txt'] },
  { name: '所有文件', extensions: ['*'] }
];

const HTML_FILTERS = [{ name: 'HTML 文档', extensions: ['html'] }];

function sessionStorePath() {
  return path.join(app.getPath('userData'), 'session.json');
}

const IGNORED_DIRS = new Set([
  '.git', '.svn', '.hg', 'node_modules', '.vscode', '.idea',
  'dist', 'build', '__pycache__', '.DS_Store'
]);

function recentStorePath() {
  return path.join(app.getPath('userData'), 'recent-files.json');
}

function loadRecent() {
  try {
    const raw = fs.readFileSync(recentStorePath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      recentFiles = parsed.filter(p => typeof p === 'string' && fs.existsSync(p)).slice(0, 20);
    }
  } catch (_) {
    recentFiles = [];
  }
}

function saveRecent() {
  try {
    fs.mkdirSync(path.dirname(recentStorePath()), { recursive: true });
    fs.writeFileSync(recentStorePath(), JSON.stringify(recentFiles, null, 2), 'utf8');
  } catch (_) {
    // Recent files are non-critical; ignore persistence errors.
  }
}

function addRecent(filePath) {
  const resolved = path.resolve(filePath);
  recentFiles = [resolved, ...recentFiles.filter(p => p !== resolved)].slice(0, 20);
  saveRecent();
  rebuildMenu();
  return recentFiles;
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

/* ---------- Auto update (electron-updater) ---------- */

let autoUpdater = null;

function setupAutoUpdater() {
  if (!app.isPackaged) return; // Never check updates when running from source.
  try {
    autoUpdater = require('electron-updater').autoUpdater;
  } catch (_) {
    return;
  }
  autoUpdater.autoDownload = true;          // Found a new version -> download in background.
  autoUpdater.autoInstallOnAppQuit = true;  // If user ignores the prompt, install on next quit.

  autoUpdater.on('update-downloaded', (info) => {
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: '更新已就绪',
      message: `新版本 ${info.version} 已下载完成`,
      detail: '重启应用后即会安装更新。',
      buttons: ['立即重启安装', '稍后（退出时自动安装）'],
      defaultId: 0,
      cancelId: 1
    }).then(({ response }) => {
      if (response === 0) autoUpdater.quitAndInstall();
    });
  });

  // Silent startup check; network failures are ignored so offline use is unaffected.
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 5000);
}

function checkForUpdatesManually() {
  if (!app.isPackaged) {
    dialog.showMessageBox(mainWindow, {
      type: 'info', title: '检查更新', message: '开发模式下不检查更新',
      detail: '自动更新仅在打包后的应用中生效。'
    });
    return;
  }
  if (!autoUpdater) setupAutoUpdater();
  autoUpdater.checkForUpdates()
    .then((result) => {
      const current = autoUpdater.currentVersion.version;
      const latest = result && result.updateInfo ? result.updateInfo.version : null;
      if (!latest || latest === current) {
        dialog.showMessageBox(mainWindow, {
          type: 'info', title: '检查更新', message: `已是最新版本（${current}）`
        });
      }
    })
    .catch(() => {
      dialog.showMessageBox(mainWindow, {
        type: 'warning', title: '检查更新', message: '检查更新失败',
        detail: '无法连接更新服务器，请检查网络后重试。'
      });
    });
}

/* ---------- External file change detection ---------- */

const watchedFiles = new Map();
let watchPollTimer = null;

async function statMtime(filePath) {
  try {
    const stat = await fs.promises.stat(filePath);
    return stat.mtimeMs;
  } catch (_) {
    return null;
  }
}

function rearmWatcher(entry) {
  if (entry.watcher) {
    try { entry.watcher.close(); } catch (_) {}
    entry.watcher = null;
  }
  try {
    // Re-arming after a detected change covers atomic save (delete + rename).
    entry.watcher = fs.watch(entry.filePath, { persistent: false }, () => scheduleWatchCheck(entry));
    entry.watcher.on('error', () => {});
  } catch (_) {
    // Polling below still detects modifications when fs.watch is unavailable.
  }
}

function scheduleWatchCheck(entry) {
  if (entry.timer) return;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    checkWatchedFile(entry);
  }, 180);
  if (entry.timer.unref) entry.timer.unref();
}

async function checkWatchedFile(entry) {
  if (entry.checking) return;
  entry.checking = true;
  try {
    const current = await statMtime(entry.filePath);
    if (current === null || current === entry.mtimeMs) return;
    if (Date.now() < entry.selfWriteUntil && current <= entry.mtimeMs) return;
    entry.mtimeMs = current;
    rearmWatcher(entry);
    sendToRenderer('file:changedExternal', { filePath: entry.filePath, mtimeMs: current });
  } finally {
    entry.checking = false;
  }
}

function startWatchPoll() {
  if (watchPollTimer || watchedFiles.size === 0) return;
  watchPollTimer = setInterval(() => {
    for (const entry of watchedFiles.values()) checkWatchedFile(entry);
  }, 2000);
  if (watchPollTimer.unref) watchPollTimer.unref();
}

function stopWatchPoll() {
  if (!watchPollTimer) return;
  clearInterval(watchPollTimer);
  watchPollTimer = null;
}

function touchWatchBaseline(filePath, mtimeMs) {
  const entry = watchedFiles.get(path.resolve(filePath));
  if (!entry) return;
  entry.mtimeMs = mtimeMs;
  entry.selfWriteUntil = Date.now() + 800;
}

function clearAllWatchers() {
  for (const entry of watchedFiles.values()) {
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.watcher) { try { entry.watcher.close(); } catch (_) {} }
  }
  watchedFiles.clear();
  stopWatchPoll();
}

function escapeForHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildPrintHtml(bodyHtml, title) {
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><title>${escapeForHtml(title)}</title>
<style>
@page { size: A4; margin: 18mm 16mm 20mm; }
* { box-sizing: border-box; }
body { margin: 0; color: #24262b; font: 11pt/1.75 -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
h1, h2, h3, h4, h5, h6 { line-height: 1.35; margin: 1.1em 0 0.45em; font-weight: 700; }
h1 { font-size: 2em; border-bottom: 1px solid #e6e6e8; padding-bottom: 0.25em; }
h2 { font-size: 1.55em; border-bottom: 1px solid #e6e6e8; padding-bottom: 0.2em; }
h3 { font-size: 1.3em; } h4 { font-size: 1.12em; } h5 { font-size: 1em; } h6 { font-size: 0.92em; color: #5b606a; }
p { margin: 0 0 0.7em; }
blockquote { border-left: 3px solid #d0d7e2; margin: 0.8em 0; padding: 0.2em 0 0.2em 14px; color: #5b606a; }
ul, ol { padding-left: 1.6em; margin: 0.5em 0; }
li { margin: 0.2em 0; }
pre { background: #f4f5f7; border: 1px solid #e6e6e8; border-radius: 6px; padding: 10px 14px 10px 48px; white-space: pre-wrap; word-break: break-word; font: 9pt/1.6 Consolas, monospace; page-break-inside: avoid; }
pre[data-line-numbers="true"] { counter-reset: codeline; position: relative; }
pre[data-line-numbers="true"] > code { display: block; }
pre[data-line-numbers="true"] > code::before { content: none; }
pre[data-line-numbers="true"] > code .code-line { display: block; counter-increment: codeline; position: relative; }
pre[data-line-numbers="true"] > code .code-line::before { content: counter(codeline); position: absolute; left: -34px; width: 24px; text-align: right; color: #a0a6b0; }
.footnotes { margin-top: 1.4em; font-size: 0.92em; color: #5b606a; }
.footnotes hr { margin-bottom: 0.6em; }
.task-list-item { list-style: none; margin-left: -1.4em; }
.task-list-item input { margin-right: 0.4em; }
sup.footnote-ref { font-size: 0.75em; color: #2f7cf6; }
code { font-family: Consolas, monospace; background: #f4f5f7; border-radius: 3px; padding: 0.1em 0.3em; font-size: 0.9em; }
pre code { background: none; padding: 0; font-size: inherit; }
.tok-keyword { color: #a626a4; font-weight: 600; }
.tok-literal { color: #a626a4; font-weight: 600; }
.tok-string { color: #50a14f; }
.tok-comment { color: #8a9199; font-style: italic; }
.tok-number { color: #986801; }
.tok-function { color: #4078f2; }
.tok-type { color: #c18401; }
.tok-operator { color: #383a42; }
.tok-tag { color: #e45649; }
.tok-attr { color: #986801; }
.tok-selector { color: #c18401; font-weight: 600; }
.tok-property { color: #4078f2; }
table { width: 100%; border-collapse: collapse; margin: 0.8em 0; page-break-inside: avoid; font-size: 10pt; }
th, td { border: 1px solid #d4d4d8; padding: 6px 10px; text-align: left; vertical-align: top; }
th { background: #f4f5f7; font-weight: 600; }
hr { border: 0; border-top: 1px solid #d4d4d8; margin: 1.2em 0; }
img { max-width: 100%; }
a { color: #2f7cf6; }
strong { font-weight: 700; }
</style></head><body>${bodyHtml}</body></html>`;
}

function rebuildMenu() {
  const isMac = process.platform === 'darwin';
  const recentSubmenu = recentFiles.length
    ? recentFiles.map((filePath, index) => ({
        label: `${index + 1}. ${path.basename(filePath)}`,
        toolTip: filePath,
        accelerator: index < 9 ? `CmdOrCtrl+${index + 1}` : undefined,
        click: () => sendToRenderer('app:openPath', filePath)
      }))
    : [{ label: '暂无最近文件', enabled: false }];

  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: '文件',
      submenu: [
        { label: '新建文档', accelerator: 'CmdOrCtrl+N', click: () => sendToRenderer('menu:action', 'new') },
        { label: '打开文件...', accelerator: 'CmdOrCtrl+O', click: () => sendToRenderer('menu:action', 'open') },
        { label: '打开文件夹...', accelerator: 'CmdOrCtrl+Shift+O', click: () => sendToRenderer('menu:action', 'openFolder') },
        { type: 'separator' },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => sendToRenderer('menu:action', 'save') },
        { label: '另存为...', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendToRenderer('menu:action', 'saveAs') },
        { label: '导出 PDF...', accelerator: 'CmdOrCtrl+Shift+E', click: () => sendToRenderer('menu:action', 'exportPdf') },
        { label: '导出 HTML...', accelerator: 'CmdOrCtrl+Shift+H', click: () => sendToRenderer('menu:action', 'exportHtml') },
        { type: 'separator' },
        { label: '快速打开...', accelerator: 'CmdOrCtrl+P', click: () => sendToRenderer('menu:action', 'quickOpen') },
        { label: '命令面板...', accelerator: 'CmdOrCtrl+Shift+P', click: () => sendToRenderer('menu:action', 'commandPalette') },
        { label: '打开最近的文件', submenu: recentSubmenu },
        { type: 'separator' },
        { label: '在文件管理器中显示', click: () => sendToRenderer('menu:action', 'reveal') },
        { type: 'separator' },
        { label: '关闭标签页', accelerator: 'CmdOrCtrl+W', click: () => sendToRenderer('menu:action', 'closeTab') },
        isMac ? { role: 'close' } : { label: '退出', accelerator: 'Alt+F4', click: () => mainWindow.close() }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', click: () => sendToRenderer('menu:action', 'undo') },
        { label: '重做', click: () => sendToRenderer('menu:action', 'redo') },
        { type: 'separator' },
        { label: '查找', click: () => sendToRenderer('menu:action', 'find') },
        { label: '查找并替换', click: () => sendToRenderer('menu:action', 'replace') },
        { label: '在工作区中查找...', accelerator: 'CmdOrCtrl+Alt+F', click: () => sendToRenderer('menu:action', 'findInWorkspace') },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
        { type: 'separator' },
        { label: '加粗', accelerator: 'CmdOrCtrl+B', click: () => sendToRenderer('menu:action', 'bold') },
        { label: '斜体', accelerator: 'CmdOrCtrl+I', click: () => sendToRenderer('menu:action', 'italic') },
        { label: '行内代码', accelerator: 'CmdOrCtrl+E', click: () => sendToRenderer('menu:action', 'code') },
        { label: '插入链接', accelerator: 'CmdOrCtrl+K', click: () => sendToRenderer('menu:action', 'link') }
      ]
    },
    {
      label: '视图',
      submenu: [
        { label: '切换侧边栏', accelerator: 'CmdOrCtrl+\\', click: () => sendToRenderer('menu:action', 'toggleSidebar') },
        { label: '切换主题', accelerator: 'CmdOrCtrl+Shift+L', click: () => sendToRenderer('menu:action', 'toggleTheme') },
        { label: '专注模式', accelerator: 'CmdOrCtrl+Shift+F', click: () => sendToRenderer('menu:action', 'focusMode') },
        { label: '源码模式', accelerator: 'CmdOrCtrl+/', click: () => sendToRenderer('menu:action', 'toggleSourceMode') },
        { type: 'separator' },
        { role: 'resetZoom', label: '重置缩放' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' }
      ]
    },
    {
      label: '帮助',
      submenu: [
        { label: '快捷键说明', click: () => sendToRenderer('menu:action', 'shortcuts') },
        { label: '检查更新...', click: () => checkForUpdatesManually() },
        { type: 'separator' },
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const initialFile = process.argv.slice(1).find(
    arg => /\.(md|markdown|mdown|mkd|mdx|txt)$/i.test(arg) && fs.existsSync(arg)
  );
  openedFileArg = initialFile ? path.resolve(initialFile) : null;
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 880,
    minHeight: 580,
    show: false,
    backgroundColor: '#ffffff',
    title: 'TD',
    icon: path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'logo.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });

  // Block navigation and popups initiated from renderer content.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  if (initialFile) {
    mainWindow.webContents.once('did-finish-load', () => {
      sendToRenderer('app:openPath', path.resolve(initialFile));
    });
  }
}

function registerIpc() {
  ipcMain.handle('dialog:openFile', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '打开 Markdown 文档',
      properties: ['openFile', 'multiSelections'],
      filters: MARKDOWN_FILTERS
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('dialog:openFolder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '打开文件夹',
      properties: ['openDirectory', 'createDirectory']
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('dialog:saveAs', async (_, { defaultPath, filters }) => {
    const candidate = defaultPath || '未命名.md';
    const resolvedDefault = path.isAbsolute(candidate)
      ? candidate
      : path.join(app.getPath('documents'), candidate);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '另存为',
      defaultPath: resolvedDefault,
      filters: filters || MARKDOWN_FILTERS
    });
    return result.canceled ? null : result.filePath;
  });

  ipcMain.handle('dialog:confirm', async (_, { title, message, detail }) => {
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['保存', '不保存', '取消'],
      defaultId: 0,
      cancelId: 2,
      title: title || '文件未保存',
      message: message || '文档有未保存的更改，是否保存？',
      detail: detail || ''
    });
    return result.response; // 0 = Save, 1 = Discard, 2 = Cancel
  });

  ipcMain.handle('dialog:notice', async (_, { title, message, type }) => {
    await dialog.showMessageBox(mainWindow, {
      type: type || 'info',
      buttons: ['确定'],
      title: title || '提示',
      message
    });
  });

  ipcMain.handle('file:read', async (_, filePath) => {
    const text = await fs.promises.readFile(filePath, 'utf8');
    const stat = await fs.promises.stat(filePath);
    return { content: text.replace(/\r\n/g, '\n'), mtimeMs: stat.mtimeMs };
  });

  ipcMain.handle('file:write', async (_, { filePath, content }) => {
    const resolved = path.resolve(filePath);
    await fs.promises.mkdir(path.dirname(resolved), { recursive: true });
    await fs.promises.writeFile(resolved, content, 'utf8');
    const stat = await fs.promises.stat(resolved);
    touchWatchBaseline(resolved, stat.mtimeMs);
    addRecent(resolved);
    return { mtimeMs: stat.mtimeMs };
  });

  ipcMain.handle('file:exists', async (_, filePath) => fs.existsSync(filePath));

  /* ---------- Session restore ---------- */

  ipcMain.handle('session:get', async () => {
    try {
      const raw = await fs.promises.readFile(sessionStorePath(), 'utf8');
      const parsed = JSON.parse(raw);
      const tabs = Array.isArray(parsed && parsed.tabs)
        ? parsed.tabs.filter(p => typeof p === 'string' && fs.existsSync(p))
        : [];
      return {
        tabs,
        active: typeof (parsed && parsed.active) === 'string' ? parsed.active : '',
        // A file passed on the command line takes precedence over session restore.
        skipRestore: !!openedFileArg
      };
    } catch (_) {
      return { tabs: [], active: '', skipRestore: !!openedFileArg };
    }
  });

  ipcMain.handle('session:save', (_, data) => {
    try {
      const tabs = Array.isArray(data && data.tabs) ? data.tabs.filter(p => typeof p === 'string').slice(0, 50) : [];
      const payload = { tabs, active: typeof (data && data.active) === 'string' ? data.active : '' };
      fs.mkdirSync(path.dirname(sessionStorePath()), { recursive: true });
      fs.writeFileSync(sessionStorePath(), JSON.stringify(payload), 'utf8');
    } catch (_) {
      // Session state is non-critical; ignore persistence errors.
    }
    return true;
  });

  /* ---------- File tree operations ---------- */

  function assertSafeName(name) {
    if (!name || /[\\/]/.test(name) || name === '.' || name === '..') {
      throw new Error('名称不能包含路径分隔符');
    }
  }

  ipcMain.handle('fs:createFile', async (_, { dirPath, name }) => {
    assertSafeName(name);
    const resolved = path.resolve(path.resolve(dirPath), name);
    if (fs.existsSync(resolved)) throw new Error('文件已存在：' + name);
    await fs.promises.writeFile(resolved, '', 'utf8');
    const stat = await fs.promises.stat(resolved);
    touchWatchBaseline(resolved, stat.mtimeMs);
    return resolved;
  });

  ipcMain.handle('fs:createDir', async (_, { dirPath, name }) => {
    assertSafeName(name);
    const resolved = path.resolve(path.resolve(dirPath), name);
    if (fs.existsSync(resolved)) throw new Error('文件夹已存在：' + name);
    await fs.promises.mkdir(resolved);
    return resolved;
  });

  ipcMain.handle('fs:rename', async (_, { oldPath, newPath }) => {
    const resolvedOld = path.resolve(oldPath);
    const resolvedNew = path.resolve(newPath);
    if (resolvedOld === resolvedNew) return resolvedNew;
    if (fs.existsSync(resolvedNew)) throw new Error('目标已存在：' + path.basename(newPath));
    await fs.promises.rename(resolvedOld, resolvedNew);
    const stat = await fs.promises.stat(resolvedNew);
    touchWatchBaseline(resolvedNew, stat.mtimeMs);
    const entry = watchedFiles.get(resolvedOld);
    if (entry) {
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.watcher) { try { entry.watcher.close(); } catch (_) {} }
      watchedFiles.delete(resolvedOld);
      entry.filePath = resolvedNew;
      entry.mtimeMs = stat.mtimeMs;
      watchedFiles.set(resolvedNew, entry);
      rearmWatcher(entry);
    }
    return resolvedNew;
  });

  ipcMain.handle('fs:trash', async (_, targetPath) => {
    const resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved)) return false;
    const ok = await shell.trashItem(resolved);
    if (ok) {
      const entry = watchedFiles.get(resolved);
      if (entry) {
        if (entry.timer) clearTimeout(entry.timer);
        if (entry.watcher) { try { entry.watcher.close(); } catch (_) {} }
        watchedFiles.delete(resolved);
      }
    }
    return ok;
  });

  ipcMain.handle('watch:file', async (_, { filePath, mtimeMs }) => {
    if (!filePath) return null;
    const resolved = path.resolve(filePath);
    const current = await statMtime(resolved);
    if (current === null) return null;
    let entry = watchedFiles.get(resolved);
    if (!entry) {
      entry = {
        filePath: resolved,
        watcher: null,
        timer: null,
        checking: false,
        mtimeMs: typeof mtimeMs === 'number' ? mtimeMs : current,
        selfWriteUntil: 0
      };
      watchedFiles.set(resolved, entry);
      rearmWatcher(entry);
      startWatchPoll();
    } else {
      entry.mtimeMs = typeof mtimeMs === 'number' ? mtimeMs : current;
      entry.selfWriteUntil = 0;
    }
    return current;
  });

  ipcMain.handle('unwatch:file', (_, filePath) => {
    if (!filePath) return;
    const resolved = path.resolve(filePath);
    const entry = watchedFiles.get(resolved);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.watcher) { try { entry.watcher.close(); } catch (_) {} }
    watchedFiles.delete(resolved);
    if (watchedFiles.size === 0) stopWatchPoll();
  });

  ipcMain.handle('export:pdf', async (_, { html, title, defaultPath }) => {
    const candidate = defaultPath || '未命名.pdf';
    const resolvedDefault = path.isAbsolute(candidate)
      ? candidate
      : path.join(app.getPath('documents'), candidate);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出 PDF',
      defaultPath: resolvedDefault,
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }]
    });
    if (result.canceled) return null;

    const tempHtml = path.join(app.getPath('temp'), `td-print-${Date.now()}.html`);
    let printWindow = null;
    try {
      await fs.promises.writeFile(tempHtml, buildPrintHtml(html, title), 'utf8');
      printWindow = new BrowserWindow({
        show: false,
        width: 794,
        height: 1123,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: false
        }
      });
      await printWindow.loadFile(tempHtml);
      const pdf = await printWindow.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        margins: { top: 0.7, bottom: 0.75, left: 0.65, right: 0.65 },
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate: '<div style="width:100%;font-size:9px;color:#9aa0aa;text-align:center;font-family:sans-serif;">'
          + escapeForHtml(title) + ' &nbsp;·&nbsp; 第 <span class="pageNumber"></span> / <span class="totalPages"></span> 页</div>'
      });
      await fs.promises.writeFile(result.filePath, pdf);
      return result.filePath;
    } finally {
      if (printWindow && !printWindow.isDestroyed()) printWindow.destroy();
      try { await fs.promises.unlink(tempHtml); } catch (_) {}
    }
  });

  ipcMain.handle('dir:list', async (_, dirPath) => {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    return entries
      .filter(entry => !entry.name.startsWith('.') && !IGNORED_DIRS.has(entry.name))
      .map(entry => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
        path: path.join(dirPath, entry.name)
      }))
      .sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
      });
  });

  ipcMain.handle('image:import', async (_, { docPath, payload }) => {
    const imagesDir = path.join(path.dirname(docPath), 'assets');
    await fs.promises.mkdir(imagesDir, { recursive: true });
    const stamps = new Set();
    for (const image of payload || []) {
      const ext = image.ext || 'png';
      let base = String(image.name || 'image').replace(/\.[^.]+$/, '') || 'image';
      base = base.replace(/[\\/:*?\"<>|]+/g, '-').slice(0, 48);
      let target = path.join(imagesDir, base + '.' + ext);
      let n = 1;
      while (stamps.has(target) || fs.existsSync(target)) {
        target = path.join(imagesDir, base + '-' + (++n) + '.' + ext);
      }
      stamps.add(target);
      await fs.promises.writeFile(target, Buffer.from(image.data || '', 'base64'));
    }
    return Array.from(stamps).map(p => ({
      path: path.relative(path.dirname(docPath), p).replace(/\\/g, '/'),
      name: path.basename(p)
    }));
  });
  ipcMain.handle('image:readClipboard', async () => {
    const image = clipboard.readImage();
    if (!image || image.isEmpty()) return null;
    return { ext: 'png', data: image.toPNG().toString('base64'), name: 'clipboard' };
  });

  /* ---------- Workspace (directory) search & replace ---------- */

  ipcMain.handle('workspace:files', async (_, root) => {
    if (!root || !fs.existsSync(root)) return [];
    return workspaceSearch.collectFiles(root, workspaceSearch.DEFAULTS);
  });

  ipcMain.handle('search:find', async (_, options) => {
    return workspaceSearch.searchDirectory(options || {});
  });

  ipcMain.handle('search:replaceAll', async (_, options) => {
    const result = await workspaceSearch.replaceInDirectory(options || {});
    for (const entry of result.changed) touchWatchBaseline(entry.path, entry.mtimeMs);
    return result;
  });

  ipcMain.handle('dialog:ask', async (_, { title, message, detail, confirmLabel, cancelLabel }) => {
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      buttons: [confirmLabel || '确定', cancelLabel || '取消'],
      defaultId: 0,
      cancelId: 1,
      title: title || '请确认',
      message: message || '',
      detail: detail || ''
    });
    return result.response === 0;
  });

  ipcMain.handle('clipboard:readText', () => clipboard.readText());
  ipcMain.handle('clipboard:writeText', (_, text) => {
    clipboard.writeText(String(text == null ? '' : text));
    return true;
  });

  ipcMain.handle('recent:get', () => recentFiles.slice());
  ipcMain.handle('recent:add', (_, filePath) => addRecent(filePath));
  ipcMain.handle('window:setTitle', (_, title) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle(title);
  });
  ipcMain.handle('shell:reveal', (_, filePath) => {
    if (filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
  });
  ipcMain.handle('shell:openExternal', async (_, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  });
}

app.whenReady().then(() => {
  loadRecent();
  registerIpc();
  rebuildMenu();
  createWindow();
  setupAutoUpdater();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  clearAllWatchers();
  if (process.platform !== 'darwin') app.quit();
});

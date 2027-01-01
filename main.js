'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');

let mainWindow = null;
let recentFiles = [];

const MARKDOWN_FILTERS = [
  { name: 'Markdown 文档', extensions: ['md', 'markdown', 'mdown', 'mkd', 'mdx'] },
  { name: '纯文本', extensions: ['txt'] },
  { name: '所有文件', extensions: ['*'] }
];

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
        { type: 'separator' },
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
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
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
        { type: 'separator' },
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 880,
    minHeight: 580,
    show: false,
    backgroundColor: '#ffffff',
    title: 'Typora Lite',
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

  const initialFile = process.argv.slice(1).find(
    arg => /\.(md|markdown|mdown|mkd|mdx|txt)$/i.test(arg) && fs.existsSync(arg)
  );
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

  ipcMain.handle('dialog:saveAs', async (_, { defaultPath }) => {
    const candidate = defaultPath || '未命名.md';
    const resolvedDefault = path.isAbsolute(candidate)
      ? candidate
      : path.join(app.getPath('documents'), candidate);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '另存为',
      defaultPath: resolvedDefault,
      filters: MARKDOWN_FILTERS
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
    addRecent(resolved);
    return { mtimeMs: stat.mtimeMs };
  });

  ipcMain.handle('file:exists', async (_, filePath) => fs.existsSync(filePath));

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

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

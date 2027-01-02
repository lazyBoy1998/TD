'use strict';

(function () {
  // Browser-preview fallback: Electron provides window.api through preload.js.
  // When opened as a plain HTML page, keep the editor usable with a sample doc.
  const isBrowserPreview = !window.api;
  if (isBrowserPreview) {
    window.api = {
      openFileDialog: async () => [],
      openFolderDialog: async () => null,
      saveAsDialog: async () => null,
      confirm: async () => 1,
      notice: async () => {},
      readFile: async () => ({ content: '' }),
      getSession: async () => null,
      saveSession: async () => true,
      createFile: async () => { throw new Error('浏览器预览不支持文件操作'); },
      createDir: async () => { throw new Error('浏览器预览不支持文件操作'); },
      renamePath: async () => { throw new Error('浏览器预览不支持文件操作'); },
      trashPath: async () => false,
      listWorkspaceFiles: async () => [],
      searchDirectory: async () => ({ error: '浏览器预览不支持目录搜索', root: '', files: [], totalMatches: 0, fileCount: 0, scannedFiles: 0, skippedLarge: 0, truncated: false, elapsedMs: 0 }),
      replaceInDirectory: async () => ({ error: '浏览器预览不支持目录替换', changed: [], totalReplaced: 0, skipped: [], failed: [] }),
      ask: async () => false,
      importImage: async () => [],
      readClipboardImage: async () => null,
      readClipboardText: async () => '',
      writeClipboardText: async () => true,
      writeFile: async () => ({ mtimeMs: Date.now() }),
      fileExists: async () => false,
      watchFile: async () => null,
      unwatchFile: async () => {},
      exportPdf: async () => null,
      listDir: async () => [],
      getRecent: async () => [],
      addRecent: async () => [],
      setTitle: (title) => { document.title = title; },
      reveal: async () => {},
      openExternal: async () => {},
      onMenuAction: () => () => {},
      onOpenPath: () => () => {},
      onFileChanged: () => () => {}
    };
  }

  const $ = (id) => document.getElementById(id);
  const esc = MD.escapeHtml;

  const els = {
    app: $('app'),
    sidebar: $('sidebar'),
    tabs: $('tabs'),
    crumb: $('crumb'),
    saveState: $('save-state'),
    editor: $('editor'),
    sourceEditor: $('source-editor'),
    btnSource: $('btn-source'),
    editorWrap: document.querySelector('.editor-wrap'),
    fileTree: $('file-tree'),
    outline: $('outline'),
    recentPopover: $('recent-popover'),
    statusStats: $('status-stats'),
    statusPath: $('status-path'),
    shortcutsModal: $('shortcuts-modal'),
    findPanel: $('find-panel'),
    findInput: $('find-input'),
    findCount: $('find-count'),
    findReplaceRow: $('find-replace-row'),
    replaceInput: $('replace-input'),
    btnFindCase: $('btn-find-case'),
    btnFindWord: $('btn-find-word'),
    btnFindRegex: $('btn-find-regex'),
    btnFindScope: $('btn-find-scope'),
    btnReplace: $('btn-replace'),
    btnReplaceAll: $('btn-replace-all'),
    wsResults: $('ws-results'),
    conflictBanner: $('conflict-banner'),
    conflictText: $('conflict-text'),
    paletteOverlay: $('palette-overlay'),
    paletteInput: $('palette-input'),
    paletteList: $('palette-list'),
    promptOverlay: $('prompt-overlay'),
    promptTitle: $('prompt-title'),
    promptInput: $('prompt-input'),
    btnPromptOk: $('btn-prompt-ok'),
    btnPromptCancel: $('btn-prompt-cancel')
  };

  const state = {
    tabs: [],
    activeId: null,
    nextId: 1,
    workspaceRoot: null,
    collapsedDirs: new Set(),
    theme: localStorage.getItem('td-theme') || 'light',
    focusMode: false,
    sourceMode: false,
    autosaveTimer: null,
    sessionTimer: null,
    sessionRestored: false,
    externalChanges: [],
    find: {
      open: false,
      replaceMode: false,
      query: '',
      replacement: '',
      caseSensitive: false,
      wholeWord: false,
      regex: false,
      matches: [],
      index: -1,
      error: ''
    },
    ws: {
      scope: 'document', // 'document' | 'workspace'
      loading: false,
      error: '',
      files: [],        // [{ path, rel, tabId, dirty, hits: [{ start, end, text, groups, line, col, before, after }] }]
      flat: [],         // flattened hits across files
      index: -1,        // active hit in `flat`
      totalMatches: 0,
      scannedFiles: 0,
      skippedLarge: 0,
      truncated: false,
      elapsedMs: 0,
      stale: false,
      seq: 0,
      timer: null
    },
    palette: {
      open: false,
      mode: 'files',   // 'files' | 'commands'
      items: [],       // [{ title, hint, value, action? }]
      filtered: [],
      index: 0
    }
  };

  const editor = new Editor(els.editor, onEditorChange);

  /* ---------- Image import (paste / drop image files into the document) ---------- */

  function bufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function guessExt(name) {
    const m = String(name || '').match(/\.([A-Za-z0-9]+)$/);
    return m ? m[1].toLowerCase() : 'png';
  }

  /** Converts clipboard/dropped image files into IPC payloads (sandbox-safe). */
  function filesToImagePayload(files) {
    return Promise.all(files.map(async (file) => ({
      name: file.name || 'image',
      ext: guessExt(file.name),
      data: bufferToBase64(await file.arrayBuffer())
    })));
  }

  editor.onImageImport = async (files) => {
    const tab = activeTab();
    if (!tab || !tab.filePath) {
      await window.api.notice({
        title: '无法插入图片',
        message: '请先保存文档，图片会复制到文档同目录的 assets 文件夹。'
      });
      return [];
    }
    try {
      const payload = await filesToImagePayload(files);
      return await window.api.importImage(tab.filePath, payload);
    } catch (err) {
      await window.api.notice({ title: '插入图片失败', message: String(err.message || err), type: 'error' });
      return [];
    }
  };

  /** Electron clipboard.readImage() fallback: copies a bitmap from the OS clipboard. */
  editor.onClipboardImage = async () => {
    const tab = activeTab();
    if (!tab || !tab.filePath) return false;
    const image = await window.api.readClipboardImage();
    if (!image) return false;
    try {
      const results = await window.api.importImage(tab.filePath, [image]);
      const images = (results || []).filter(Boolean);
      if (!images.length) return true;
      const snippet = images.map(r => '![' + (r.name || '') + '](' + r.path + ')').join('\n');
      const offset = editor.globalCaretOffset();
      const doc = editor.getContent();
      const prefix = doc && offset > 0 && doc[offset - 1] !== '\n' ? '\n' : '';
      const insertion = prefix + snippet + '\n';
      editor.mutate('structural', () => {
        editor.setContent(doc.slice(0, offset) + insertion + doc.slice(offset), { resetHistory: false });
        editor.setGlobalCaret(offset + insertion.length);
        editor.emitChange();
      });
      return true;
    } catch (err) {
      await window.api.notice({ title: '插入图片失败', message: String(err.message || err), type: 'error' });
      return true;
    }
  };

  /* ---------- Context menus (editor, tabs, file tree, inputs) ---------- */

  const INPUT_SELECTOR = 'input[type="text"], input:not([type]), textarea';

  function selectedTextOf(el) {
    if (!el) return '';
    const start = typeof el.selectionStart === 'number' ? el.selectionStart : 0;
    const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : 0;
    return end > start ? String(el.value || '').slice(start, end) : '';
  }

  async function copyText(text) {
    if (!text) return false;
    if (window.api && window.api.writeClipboardText) {
      return Promise.resolve(window.api.writeClipboardText(text)).then(() => true, () => false);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(() => true, () => false);
    }
    return false;
  }

  async function readClipboardText() {
    if (window.api && window.api.readClipboardText) {
      return String((await window.api.readClipboardText()) || '');
    }
    if (navigator.clipboard && navigator.clipboard.readText) {
      return String((await navigator.clipboard.readText()) || '');
    }
    return '';
  }

  function insertIntoInput(el, text) {
    if (!el || !text) return;
    const start = typeof el.selectionStart === 'number' ? el.selectionStart : String(el.value || '').length;
    const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
    const value = String(el.value || '');
    el.value = value.slice(0, start) + text + value.slice(end);
    const caret = start + text.length;
    try { el.setSelectionRange(caret, caret); } catch (_) {}
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function buildInputContextMenu(el) {
    const hasSelection = !!selectedTextOf(el);
    return [
      { label: '剪切', shortcut: 'Ctrl+X', disabled: !hasSelection, action: () => {
        const text = selectedTextOf(el);
        copyText(text).then(() => insertIntoInput(el, ''));
      } },
      { label: '复制', shortcut: 'Ctrl+C', disabled: !hasSelection, action: () => copyText(selectedTextOf(el)) },
      { label: '粘贴', shortcut: 'Ctrl+V', action: () => readClipboardText().then((text) => insertIntoInput(el, text)) },
      { label: '全选', shortcut: 'Ctrl+A', action: () => { try { el.select(); } catch (_) {} } },
      { type: 'separator' },
      { label: '删除', danger: true, disabled: !hasSelection, action: () => insertIntoInput(el, '') }
    ];
  }

  function buildTabContextMenu(tab) {
    const items = [
      { label: '保存', disabled: !isDirty(tab), action: () => saveTab(tab) },
      { label: '另存为...', action: () => saveAsTab(tab) }
    ];
    if (tab.filePath) {
      items.push({ label: '在文件管理器中显示', action: () => window.api.reveal(tab.filePath) });
      items.push({ label: '复制文件路径', action: () => copyText(tab.filePath) });
    }
    items.push({ type: 'separator' });
    items.push({ label: '关闭标签页', action: () => closeTab(tab) });
    items.push({ label: '关闭其他标签页', disabled: state.tabs.length <= 1, action: () => closeOtherTabs(tab) });
    items.push({ label: '关闭右侧标签页', disabled: state.tabs.indexOf(tab) >= state.tabs.length - 1, action: () => closeTabsToRight(tab) });
    return items;
  }

  async function closeOtherTabs(keep) {
    for (const tab of state.tabs.slice()) {
      if (tab !== keep) await closeTab(tab);
    }
    activateTab(keep.id);
  }

  async function closeTabsToRight(anchor) {
    const startIndex = state.tabs.indexOf(anchor);
    if (startIndex === -1) return;
    for (const tab of state.tabs.slice(startIndex + 1)) {
      await closeTab(tab);
    }
    activateTab(anchor.id);
  }

  function buildFileTreeContextMenu(filePath) {
    const exists = state.tabs.find(t => t.filePath === filePath);
    return [
      { label: '打开', action: () => openFile(filePath) },
      { label: '在新标签页中打开', disabled: !!exists, action: () => openFile(filePath) },
      { type: 'separator' },
      { label: '重命名...', action: () => renameTreePath(filePath) },
      { label: '删除（移到回收站）', danger: true, action: () => trashTreePath(filePath) },
      { type: 'separator' },
      { label: '在文件管理器中显示', action: () => window.api.reveal(filePath) },
      { label: '复制完整路径', action: () => copyText(filePath) },
      { type: 'separator' },
      { label: '关闭该文件标签页', disabled: !exists, action: () => closeTab(exists) }
    ];
  }

  function buildDirContextMenu(dirPath) {
    const isRoot = normPathKey(dirPath) === normPathKey(state.workspaceRoot);
    const items = [
      { label: '新建文件...', action: () => createTreeItem(dirPath, false) },
      { label: '新建文件夹...', action: () => createTreeItem(dirPath, true) },
      { type: 'separator' }
    ];
    if (!isRoot) {
      items.push({ label: '重命名...', action: () => renameTreePath(dirPath) });
      items.push({ label: '删除（移到回收站）', danger: true, action: () => trashTreePath(dirPath) });
      items.push({ type: 'separator' });
    }
    items.push({ label: '在文件管理器中显示', action: () => window.api.reveal(dirPath) });
    items.push({ label: '复制完整路径', action: () => copyText(dirPath) });
    return items;
  }

  function buildLinkContextMenu(linkEl) {
    const url = linkEl.dataset.url || linkEl.getAttribute('href') || '';
    return [
      { label: '打开链接', disabled: !url, action: () => window.api.openExternal(url) },
      { label: '复制链接地址', disabled: !url, action: () => copyText(url) }
    ];
  }

  function handleWindowContextMenu(e) {
    if (!window.ContextMenu) return;
    const target = e.target && e.target.closest ? e.target : null;
    if (!target) return;
    // Right-clicks on the context menu itself are swallowed by the menu module.
    if (target.closest('.ctx-menu')) return;

    // The editor manages its own menu (block/code/table aware).
    if (target.closest('#editor')) return;

    const input = target.closest(INPUT_SELECTOR);
    if (input) {
      e.preventDefault();
      window.ContextMenu.open({ x: e.clientX, y: e.clientY, items: buildInputContextMenu(input) });
      return;
    }

    const tabEl = target.closest('.tab');
    if (tabEl) {
      const tab = state.tabs.find(t => t.id === Number(tabEl.dataset.id));
      if (!tab) return;
      e.preventDefault();
      window.ContextMenu.open({ x: e.clientX, y: e.clientY, items: buildTabContextMenu(tab) });
      return;
    }

    const fileRow = target.closest('.tree-file');
    if (fileRow && fileRow.dataset.file) {
      e.preventDefault();
      window.ContextMenu.open({ x: e.clientX, y: e.clientY, items: buildFileTreeContextMenu(fileRow.dataset.file) });
      return;
    }

    const dirRow = target.closest('.tree-row.is-dir');
    if (dirRow && dirRow.dataset.dir) {
      e.preventDefault();
      window.ContextMenu.open({ x: e.clientX, y: e.clientY, items: buildDirContextMenu(dirRow.dataset.dir) });
      return;
    }

    const treeArea = target.closest('#file-tree');
    if (treeArea && state.workspaceRoot) {
      e.preventDefault();
      window.ContextMenu.open({ x: e.clientX, y: e.clientY, items: buildDirContextMenu(state.workspaceRoot) });
      return;
    }

    const linkEl = target.closest('a.md-link');
    if (linkEl) {
      e.preventDefault();
      window.ContextMenu.open({ x: e.clientX, y: e.clientY, items: buildLinkContextMenu(linkEl) });
      return;
    }

    // Anywhere else: a small clipboard menu so text selection in panels stays usable.
    const hasSelection = !!(window.getSelection && String(window.getSelection()));
    e.preventDefault();
    window.ContextMenu.open({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: '复制', shortcut: 'Ctrl+C', disabled: !hasSelection, action: () => {
          copyText(String(window.getSelection()));
        } },
        { label: '全选', shortcut: 'Ctrl+A', action: () => {
          const sel = window.getSelection();
          if (sel && document.body) {
            const range = document.createRange();
            range.selectNodeContents(document.body);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        } }
      ]
    });
  }

  window.addEventListener('contextmenu', handleWindowContextMenu, true);

  /* ---------- Path helpers (renderer has no Node path module) ---------- */

  function dirname(p) {
    if (!p) return '';
    const norm = p.replace(/\\/g, '/');
    const idx = norm.lastIndexOf('/');
    return idx < 0 ? '' : norm.slice(0, idx);
  }

  function basename(p) {
    if (!p) return '未命名';
    const norm = p.replace(/\\/g, '/');
    return norm.split('/').filter(Boolean).pop() || p;
  }

  function isMarkdownFile(name) {
    return /\.(md|markdown|mdown|mkd|mdx|txt)$/i.test(name);
  }

  function activeTab() {
    return state.tabs.find(t => t.id === state.activeId) || null;
  }

  function isDirty(tab) {
    return !!tab && tab.content !== tab.savedContent;
  }

  function tabTitle(tab) {
    return tab && tab.filePath ? basename(tab.filePath) : '未命名';
  }

  /* ---------- Tab lifecycle ---------- */

  function createTab(filePath, content) {
    const tab = {
      id: state.nextId++,
      filePath: filePath || null,
      content: content || '',
      savedContent: content || '',
      dirty: false
    };
    state.tabs.push(tab);
    return tab;
  }

  function activateTab(id) {
    flushAutosave();
    const tab = state.tabs.find(t => t.id === id);
    if (!tab) return;
    state.activeId = id;
    MD.setBaseDir(dirname(tab.filePath));
    editor.setContent(tab.content);
    if (state.sourceMode) els.sourceEditor.value = tab.content;
    refreshFindOnDocumentLoad();
    renderTabs();
    renderTitle();
    renderOutline();
    renderStatus();
    if (state.workspaceRoot) renderTree();
  }

  function newTab() {
    flushAutosave();
    const tab = createTab(null, '');
    state.activeId = tab.id;
    MD.setBaseDir('');
    editor.setContent('');
    if (state.sourceMode) els.sourceEditor.value = '';
    refreshFindOnDocumentLoad();
    renderTabs();
    renderTitle();
    renderOutline();
    renderStatus();
    if (state.workspaceRoot) renderTree();
    editor.focus();
  }

  async function openFile(filePath) {
    if (!filePath) return;
    const existing = state.tabs.find(t => t.filePath === filePath);
    if (existing) {
      activateTab(existing.id);
      return;
    }
    try {
      const { content, mtimeMs } = await window.api.readFile(filePath);
      flushAutosave();
      const tab = createTab(filePath, content);
      tab.mtimeMs = mtimeMs;
      state.activeId = tab.id;
      MD.setBaseDir(dirname(filePath));
      await window.api.watchFile(filePath, mtimeMs);
      editor.setContent(content);
      if (state.sourceMode) els.sourceEditor.value = content;
      refreshFindOnDocumentLoad();
      await window.api.addRecent(filePath);
      if (!state.workspaceRoot) state.workspaceRoot = dirname(filePath);
      renderTabs();
      renderTitle();
      renderOutline();
      renderStatus();
      renderTree();
      editor.focus();
    } catch (err) {
      await window.api.notice({ title: '打开文件失败', message: String(err.message || err), type: 'error' });
    }
  }

  async function closeTab(tab) {
    if (!tab) return;
    if (isDirty(tab)) {
      const choice = await window.api.confirm({
        title: '未保存的更改',
        message: `「${tabTitle(tab)}」有未保存的更改，是否保存？`
      });
      if (choice === 2) return;
      if (choice === 0) {
        const saved = await saveTab(tab);
        if (!saved) return;
      }
    }
    const index = state.tabs.indexOf(tab);
    if (index === -1) return;
    state.tabs.splice(index, 1);
    if (tab.filePath && !state.tabs.some(t => t.filePath === tab.filePath)) {
      window.api.unwatchFile(tab.filePath);
    }
    state.externalChanges = state.externalChanges.filter(c => c.tabId !== tab.id);
    renderConflictBanner();
    if (state.tabs.length === 0) {
      createTab(null, '');
    }
    const next = state.tabs[Math.min(index, state.tabs.length - 1)];
    activateTab(next.id);
  }

  /* ---------- Save ---------- */

  function scheduleAutosave() {
    clearTimeout(state.autosaveTimer);
    state.autosaveTimer = setTimeout(() => {
      state.autosaveTimer = null;
      const tab = activeTab();
      if (tab && tab.filePath && isDirty(tab)) saveTab(tab, true);
    }, 900);
  }

  function flushAutosave() {
    if (!state.autosaveTimer) return;
    clearTimeout(state.autosaveTimer);
    state.autosaveTimer = null;
    const tab = activeTab();
    if (tab && tab.filePath && isDirty(tab)) saveTab(tab, true);
  }

  async function saveTab(tab, silent) {
    if (!tab) return false;
    if (!tab.filePath) return saveAsTab(tab);
    try {
      const { mtimeMs } = await window.api.writeFile(tab.filePath, tab.content);
      tab.savedContent = tab.content;
      tab.dirty = false;
      tab.mtimeMs = mtimeMs;
      await window.api.watchFile(tab.filePath, mtimeMs);
      if (activeTab() === tab) {
        renderSaveState('已保存 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }));
        renderTabs();
        renderTitle();
        if (state.workspaceRoot) renderTree();
      }
      return true;
    } catch (err) {
      if (!silent) {
        await window.api.notice({ title: '保存失败', message: String(err.message || err), type: 'error' });
      }
      return false;
    }
  }

  async function saveAsTab(tab, suggestedPath) {
    if (!tab) return false;
    const target = await window.api.saveAsDialog(
      suggestedPath || (tab.filePath || tabTitle(tab) + '.md')
    );
    if (!target) return false;
    try {
      const { mtimeMs } = await window.api.writeFile(target, tab.content);
      tab.filePath = target;
      tab.savedContent = tab.content;
      tab.dirty = false;
      tab.mtimeMs = mtimeMs;
      await window.api.watchFile(target, mtimeMs);
      MD.setBaseDir(dirname(target));
      await window.api.addRecent(target);
      if (!state.workspaceRoot) state.workspaceRoot = dirname(target);
      renderTabs();
      renderTitle();
      renderStatus();
      renderTree();
      renderSaveState('已保存');
      return true;
    } catch (err) {
      await window.api.notice({ title: '另存为失败', message: String(err.message || err), type: 'error' });
      return false;
    }
  }

  /* ---------- External file changes ---------- */

  function onExternalFileChanged({ filePath, mtimeMs }) {
    const tab = state.tabs.find(t => t.filePath === filePath);
    if (!tab || mtimeMs === tab.mtimeMs) return;
    if (state.externalChanges.some(c => c.tabId === tab.id && c.mtimeMs === mtimeMs)) return;
    state.externalChanges.push({ tabId: tab.id, filePath, mtimeMs });
    renderConflictBanner();
  }

  function renderConflictBanner() {
    const change = state.externalChanges[0];
    if (!change) {
      els.conflictBanner.classList.add('hidden');
      return;
    }
    const tab = state.tabs.find(t => t.id === change.tabId);
    if (!tab) {
      state.externalChanges.shift();
      renderConflictBanner();
      return;
    }
    const dirtyHint = isDirty(tab) ? '（当前有未保存的编辑）' : '';
    els.conflictText.textContent = '「' + tabTitle(tab) + '」在编辑器外被修改' + dirtyHint + '，请选择处理方式。';
    els.conflictBanner.classList.remove('hidden');
  }

  async function resolveExternalChange(action) {
    const change = state.externalChanges.shift();
    renderConflictBanner();
    if (!change) return;
    const tab = state.tabs.find(t => t.id === change.tabId);
    if (!tab) return;

    if (action === 'reload') {
      try {
        const { content, mtimeMs } = await window.api.readFile(tab.filePath);
        tab.content = content;
        tab.savedContent = content;
        tab.dirty = false;
        tab.mtimeMs = mtimeMs;
        await window.api.watchFile(tab.filePath, mtimeMs);
        if (activeTab() === tab) {
          editor.setContent(content);
          if (state.sourceMode) els.sourceEditor.value = content;
          refreshFindOnDocumentLoad();
          renderTabs();
          renderTitle();
          renderOutline();
          renderStatus();
          if (state.workspaceRoot) renderTree();
        }
        renderSaveState('已从外部重新加载');
      } catch (err) {
        await window.api.notice({ title: '重新加载失败', message: String(err.message || err), type: 'error' });
      }
    } else if (action === 'keep') {
      tab.mtimeMs = change.mtimeMs;
      await window.api.watchFile(tab.filePath, change.mtimeMs);
      renderSaveState('已保留编辑器内容（磁盘文件未改动）');
    }
    // 'dismiss' only closes the notice without changing editor content; tab.mtimeMs
    // stays at the old value so the next external modification still surfaces.
  }

  async function exportPdf() {
    const tab = activeTab();
    if (!tab) return;
    const title = tabTitle(tab);
    const html = MD.renderDocumentHtml(editor.getContent());
    const base = tab.filePath ? tab.filePath.replace(/\.[^.\\/]+$/, '') : title;

    if (isBrowserPreview) {
      const frame = document.createElement('iframe');
      frame.style.display = 'none';
      frame.srcdoc = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">'
        + '<title>' + esc(title) + '</title><style>'
        + '@page{size:A4;margin:18mm 16mm}body{font:11pt/1.75 sans-serif;color:#24262b}'
        + 'h1,h2,h3,h4,h5,h6{line-height:1.35}pre{background:#f4f5f7;padding:10px 14px;white-space:pre-wrap;page-break-inside:avoid}'
        + '.tok-keyword,.tok-literal{color:#a626a4;font-weight:600}.tok-string{color:#50a14f}.tok-comment{color:#8a9199;font-style:italic}'
        + '.tok-number,.tok-attr{color:#986801}.tok-function,.tok-property{color:#4078f2}.tok-type,.tok-selector{color:#c18401}'
        + '.tok-tag{color:#e45649}.tok-operator{color:#383a42}'
        + 'table{width:100%;border-collapse:collapse;page-break-inside:avoid}th,td{border:1px solid #d4d4d8;padding:6px 10px;text-align:left}'
        + 'th{background:#f4f5f7}blockquote{border-left:3px solid #d0d7e2;padding-left:14px;color:#5b606a}img{max-width:100%}'
        + '</style></head><body>' + html + '</body></html>';
      document.body.appendChild(frame);
      frame.addEventListener('load', () => {
        frame.contentWindow.focus();
        frame.contentWindow.print();
        setTimeout(() => frame.remove(), 1500);
      });
      return;
    }

    try {
      const target = await window.api.exportPdf({ html, title, defaultPath: base + '.pdf' });
      if (target) {
        renderSaveState('已导出 PDF：' + basename(target));
      }
    } catch (err) {
      await window.api.notice({ title: '导出 PDF 失败', message: String(err.message || err), type: 'error' });
    }
  }

  /* ---------- Renderers ---------- */

  function renderTabs() {
    els.tabs.innerHTML = state.tabs.map(tab => {
      const active = tab.id === state.activeId;
      return '<div class="tab ' + (active ? 'active' : '') + '" data-id="' + tab.id + '">'
        + (isDirty(tab) ? '<span class="dirty-dot"></span>' : '')
        + '<span class="tab-title">' + esc(tabTitle(tab)) + '</span>'
        + '<button class="tab-close" data-close="' + tab.id + '" type="button" title="关闭标签页">×</button>'
        + '</div>';
    }).join('');
    scheduleSessionSave();
  }

  function renderTitle() {
    const tab = activeTab();
    const title = tab ? (isDirty(tab) ? '● ' : '') + tabTitle(tab) : '未命名';
    window.api.setTitle(title + ' - TD');
    els.crumb.textContent = title;
  }

  function renderSaveState(text) {
    els.saveState.textContent = text || '';
  }

  function renderStatus() {
    const stats = editor.getStats();
    els.statusStats.textContent = stats.lines + ' 行 · ' + stats.words + ' 字 · ' + stats.chars + ' 字符';
    const tab = activeTab();
    els.statusPath.textContent = tab ? (tab.filePath || '未保存的文档') : '';
  }

  function renderOutline() {
    const items = editor.getOutline();
    if (!items.length) {
      els.outline.innerHTML = '<div class="outline-empty">当前文档没有标题</div>';
      return;
    }
    els.outline.innerHTML = items.map(item =>
      '<div class="outline-row level-' + item.level + '" data-index="' + item.index + '" title="'
      + esc(item.text) + '">'
      + '<span class="tree-icon">H' + item.level + '</span>'
      + '<span class="tree-name">' + esc(item.text || '（无标题）') + '</span>'
      + '</div>'
    ).join('');
  }

  async function buildTree(dirPath, depth) {
    if (depth > 6) return '';
    let entries;
    try {
      entries = await window.api.listDir(dirPath);
    } catch (_) {
      return '';
    }
    entries = entries.filter(e => e.isDirectory || isMarkdownFile(e.name)).slice(0, 300);
    const current = activeTab();
    let html = '';

    for (const entry of entries) {
      if (entry.isDirectory) {
        const collapsed = state.collapsedDirs.has(entry.path);
        html += '<div class="tree-node' + (collapsed ? ' collapsed' : '') + '" data-path="' + esc(entry.path) + '">'
          + '<div class="tree-row is-dir" data-dir="' + esc(entry.path) + '">'
          + '<span class="tree-caret">▾</span><span class="tree-icon">📁</span>'
          + '<span class="tree-name">' + esc(entry.name) + '</span>'
          + '</div>'
          + '<div class="tree-children">' + (collapsed ? '' : await buildTree(entry.path, depth + 1)) + '</div>'
          + '</div>';
      } else {
        const isActive = current && current.filePath === entry.path;
        html += '<div class="tree-row tree-file' + (isActive ? ' active' : '') + '" data-file="' + esc(entry.path) + '">'
          + '<span class="tree-caret"></span><span class="tree-icon">📄</span>'
          + '<span class="tree-name">' + esc(entry.name) + '</span>'
          + (isActive && isDirty(current) ? '<span class="dirty-dot"></span>' : '')
          + '</div>';
      }
    }
    return html;
  }

  let treeRenderSeq = 0;

  async function renderTree() {
    const seq = ++treeRenderSeq;
    if (!state.workspaceRoot) {
      els.fileTree.innerHTML = '<div class="empty-hint">尚未打开文件夹<br>可拖拽 .md 文件到窗口</div>';
      return;
    }
    const root = state.workspaceRoot;
    const collapsed = state.collapsedDirs.has(root);
    const children = collapsed ? '' : await buildTree(root, 0);
    if (seq !== treeRenderSeq) return;
    els.fileTree.innerHTML =
      '<div class="tree-node' + (collapsed ? ' collapsed' : '') + '" data-path="' + esc(root) + '">'
      + '<div class="tree-row is-dir" data-dir="' + esc(root) + '">'
      + '<span class="tree-caret">▾</span><span class="tree-icon">📁</span>'
      + '<span class="tree-name">' + esc(basename(root)) + '</span>'
      + '</div>'
      + '<div class="tree-children">' + children + '</div>'
      + '</div>';
  }

  async function renderRecent() {
    const recent = await window.api.getRecent();
    if (!recent.length) {
      els.recentPopover.innerHTML = '<div class="outline-empty">暂无最近文件</div>';
      return;
    }
    els.recentPopover.innerHTML = recent.map(p =>
      '<button class="recent-item" data-recent="' + esc(p) + '" type="button">'
      + esc(basename(p)) + '<small>' + esc(dirname(p)) + '</small></button>'
    ).join('');
  }

  /* ---------- Editor change handler ---------- */

  function onEditorChange(content, meta) {
    const tab = activeTab();
    if (tab) {
      const wasDirty = isDirty(tab);
      tab.content = content;
      const nowDirty = isDirty(tab);
      tab.dirty = nowDirty;
      if (wasDirty !== nowDirty) {
        renderTabs();
        renderTitle();
        if (state.workspaceRoot) renderTree();
      }
      if (tab.filePath && nowDirty) scheduleAutosave();
      else if (!nowDirty) renderSaveState('');
    }
    els.statusStats.textContent = meta.stats.lines + ' 行 · ' + meta.stats.words + ' 字 · ' + meta.stats.chars + ' 字符';
    renderOutline();
    if (state.find.open) {
      if (state.ws.scope === 'workspace') {
        // Editing a workspace file changes both its hits and (when it becomes dirty) which
        // source (buffer vs disk) the directory scan should use. Delayed so typing inside
        // the 900 ms autosave window still sees the dirty buffer instead of re-reading disk.
        if (state.ws.loading) state.ws.stale = true;
        else scheduleWorkspaceSearch(450);
      } else {
        refreshFind();
      }
    }
  }

  /* ---------- Find & replace ---------- */

  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function buildFindRegExp() {
    const f = state.find;
    const source = f.regex ? f.query : escapeRegExp(f.query);
    const body = f.wholeWord
      ? '(?<![\\w\\u4e00-\\u9fa5])(?:' + source + ')(?![\\w\\u4e00-\\u9fa5])'
      : source;
    return new RegExp(body, f.caseSensitive ? 'g' : 'gi');
  }

  function buildFindPattern() {
    const f = state.find;
    const source = f.regex ? f.query : escapeRegExp(f.query);
    return {
      source: f.wholeWord ? '(?<![\\w\\u4e00-\\u9fa5])(?:' + source + ')(?![\\w\\u4e00-\\u9fa5])' : source,
      flags: f.caseSensitive ? 'g' : 'gi'
    };
  }

  function computeMatches() {
    const f = state.find;
    f.matches = [];
    f.error = '';
    if (!f.query) return;
    let re;
    try {
      re = buildFindRegExp();
    } catch (_) {
      f.error = '正则无效';
      return;
    }
    const doc = editor.getContent();
    let m;
    while ((m = re.exec(doc)) !== null) {
      if (m[0].length === 0) { re.lastIndex++; continue; }
      f.matches.push({ start: m.index, end: m.index + m[0].length, text: m[0], groups: m.slice(1) });
      if (f.matches.length >= 2000) break;
    }
  }

  /* ---------- Workspace (all-files) search ---------- */

  function workspaceAvailable() {
    return !!(state.workspaceRoot && window.api && typeof window.api.searchDirectory === 'function');
  }

  function scheduleWorkspaceSearch(delay) {
    const ws = state.ws;
    clearTimeout(ws.timer);
    if (!state.find.query) {
      ws.files = [];
      ws.flat = [];
      ws.index = -1;
      ws.totalMatches = 0;
      ws.error = '';
      ws.stale = false;
      renderFindState();
      return;
    }
    if (!workspaceAvailable()) {
      ws.files = [];
      ws.flat = [];
      ws.index = -1;
      ws.totalMatches = 0;
      ws.error = state.workspaceRoot ? '当前环境不支持目录搜索' : '请先打开文件夹（工作区）';
      renderFindState();
      return;
    }
    ws.timer = setTimeout(() => { runWorkspaceSearch(); }, typeof delay === 'number' ? delay : 160);
  }

  function workspacePayload() {
    const pattern = buildFindPattern();
    // Unsaved buffers override their on-disk content, so exclude them from the disk scan.
    const exclude = state.tabs.filter(t => t.filePath && isDirty(t)).map(t => t.filePath);
    return {
      root: state.workspaceRoot,
      source: pattern.source,
      flags: pattern.flags,
      exclude
    };
  }

  async function runWorkspaceSearch() {
    const ws = state.ws;
    const seq = ++ws.seq;
    const query = state.find.query;
    if (!query) {
      ws.files = [];
      ws.flat = [];
      ws.index = -1;
      ws.totalMatches = 0;
      ws.error = '';
      ws.loading = false;
      ws.stale = false;
      renderFindState();
      return;
    }
    const payload = workspacePayload();
    ws.loading = true;
    ws.stale = false;
    ws.error = '';
    renderFindState();
    let result;
    try {
      result = await window.api.searchDirectory(payload);
    } catch (err) {
      result = { error: String((err && err.message) || err), files: [], totalMatches: 0 };
    }
    if (seq !== ws.seq) return; // a newer search superseded this one

    const previous = ws.index >= 0 && ws.flat[ws.index] ? ws.flat[ws.index] : null;
    const files = [];
    const flat = [];
    for (const file of result.files || []) {
      const tab = state.tabs.find(t => t.filePath === file.path);
      const entry = { path: file.path, rel: file.rel, tabId: tab ? tab.id : null, dirty: false, hits: file.hits };
      files.push(entry);
      for (const hit of entry.hits) {
        hit._flat = flat.length;
        flat.push({ file: entry, hit });
      }
    }

    // Dirty open tabs are excluded from the disk scan; search their unsaved buffers here.
    let re = null;
    try {
      re = new RegExp(payload.source, payload.flags);
    } catch (_) {}
    if (re) {
      for (const tab of state.tabs) {
        if (!tab.filePath || !isDirty(tab)) continue;
        const rel = relativeToRoot(state.workspaceRoot, tab.filePath);
        if (rel === null) continue;
        const hits = findHitsInText(tab.content, re, tab.filePath, rel);
        if (!hits.length) continue;
        const entry = { path: tab.filePath, rel, tabId: tab.id, dirty: true, hits };
        files.push(entry);
        for (const hit of hits) {
          hit._flat = flat.length;
          flat.push({ file: entry, hit });
        }
      }
    }

    ws.files = files;
    ws.flat = flat;
    // Keep the active hit selected across automatic re-searches when it still exists.
    ws.index = -1;
    if (previous) {
      const same = flat.findIndex(item =>
        item.file.path === previous.file.path
        && item.hit.start === previous.hit.start
        && item.hit.end === previous.hit.end);
      if (same !== -1) ws.index = same;
    }
    ws.totalMatches = flat.length;
    ws.scannedFiles = result.scannedFiles || 0;
    ws.skippedLarge = result.skippedLarge || 0;
    ws.truncated = !!result.truncated;
    ws.elapsedMs = result.elapsedMs || 0;
    ws.loading = false;
    ws.error = result.error || '';
    renderFindState();
    // Edits that happened while the scan was running (a dirty buffer flips a file from disk
    // source to buffer source) must trigger one more pass once the current one settles.
    if (ws.stale && state.find.open && ws.scope === 'workspace') {
      ws.stale = false;
      scheduleWorkspaceSearch();
    }
  }

  /** Relative path of `filePath` under `root`, or null when outside it. */
  function relativeToRoot(root, filePath) {
    if (!root || !filePath) return null;
    const normRoot = String(root).replace(/\\/g, '/').replace(/\/+$/, '');
    const normFile = String(filePath).replace(/\\/g, '/');
    const lowerRoot = normRoot.toLowerCase();
    const lowerFile = normFile.toLowerCase();
    if (lowerFile === lowerRoot) return '';
    if (!lowerFile.startsWith(lowerRoot + '/')) return null;
    return normFile.slice(normRoot.length + 1);
  }

  /** Finds matches of `re` in an unsaved buffer with line/col and snippets. */
  function findHitsInText(text, re, filePath, rel) {
    const hits = [];
    const buf = new RegExp(re.source, re.flags);
    let m;
    let line = 1;
    let countedTo = 0;
    while ((m = buf.exec(text)) !== null) {
      if (m[0].length === 0) {
        buf.lastIndex++;
        if (buf.lastIndex > text.length) break;
        continue;
      }
      const start = m.index;
      const end = start + m[0].length;
      const lineStart = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
      while (countedTo < lineStart) {
        if (text.charCodeAt(countedTo) === 10) line++;
        countedTo++;
      }
      let lineEnd = text.indexOf('\n', end);
      if (lineEnd === -1) lineEnd = text.length;
      hits.push({
        path: filePath,
        rel,
        line,
        col: start - lineStart + 1,
        start,
        end,
        before: text.slice(Math.max(lineStart, start - 60), start),
        match: m[0].replace(/\r?\n/g, ' ⏎ '),
        after: text.slice(end, Math.min(lineEnd, end + 90)),
        text: m[0],
        groups: m.slice(1)
      });
      if (hits.length >= 1000) break;
    }
    return hits;
  }

  function workspaceFileCountText() {
    const ws = state.ws;
    if (ws.loading) return '搜索中…';
    if (ws.error) return ws.error;
    if (!state.find.query) return '';
    if (!ws.totalMatches) return '0 / 0';
    const position = ws.index >= 0 ? (ws.index + 1) + ' / ' + ws.totalMatches : ws.totalMatches + ' 处';
    return position + ' · ' + ws.files.length + ' 个文件';
  }

  function renderWorkspaceResults() {
    const ws = state.ws;
    const box = els.wsResults;
    if (!box) return;
    if (ws.scope !== 'workspace') {
      box.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    if (!state.find.query) {
      box.innerHTML = '<div class="ws-empty">输入关键词后会在工作区所有 Markdown / 文本文件中搜索。</div>';
      return;
    }
    if (ws.error) {
      box.innerHTML = '<div class="ws-empty">' + esc(ws.error) + '</div>';
      return;
    }
    if (!ws.files.length) {
      box.innerHTML = '<div class="ws-empty">' + (ws.loading ? '搜索中…' : '没有匹配结果') + '</div>';
      return;
    }
    const rows = [];
    for (const file of ws.files) {
      rows.push('<div class="ws-file" data-path="' + esc(file.path) + '">'
        + '<span class="ws-file-name">' + esc(basename(file.path)) + '</span>'
        + (file.dirty ? '<span class="ws-dirty" title="已修改但未保存">未保存</span>' : '')
        + '<span class="ws-file-path">' + esc(dirname(file.rel || file.path)) + '</span>'
        + '<span class="ws-file-count">' + file.hits.length + '</span>'
        + '</div>');
      for (const hit of file.hits) {
        const flatIndex = hit._flat;
        const active = flatIndex === ws.index;
        rows.push('<div class="ws-hit' + (active ? ' active' : '') + '" data-flat="' + flatIndex + '">'
          + '<span class="ws-hit-line">' + hit.line + ':' + hit.col + '</span>'
          + '<span class="ws-hit-text">' + esc(hit.before) + '<mark>' + esc(hit.text) + '</mark>' + esc(hit.after) + '</span>'
          + '</div>');
      }
    }
    box.innerHTML = rows.join('');
    const activeRow = box.querySelector('.ws-hit.active');
    if (activeRow && activeRow.scrollIntoView) activeRow.scrollIntoView({ block: 'nearest' });
  }

  function updateWorkspaceButtons() {
    const inWs = state.ws.scope === 'workspace';
    const replaceRow = els.findReplaceRow;
    if (replaceRow && !replaceRow.classList.contains('hidden')) {
      els.btnReplace.textContent = inWs ? '替换（本文件）' : '替换';
      els.btnReplace.title = inWs ? '替换当前文档中的当前命中' : '';
      els.btnReplaceAll.textContent = inWs ? '全部替换（全目录）' : '全部替换';
      els.btnReplaceAll.title = inWs ? '把工作区所有文件中的匹配替换为「替换为」输入框内容' : '';
    }
    if (els.btnFindScope) {
      els.btnFindScope.classList.toggle('active', inWs);
      els.btnFindScope.title = inWs ? '搜索范围：全目录（工作区），点击切回当前文档' : '搜索范围：当前文档，点击切换到全目录（工作区）';
    }
  }

  function nearestMatchIndex() {
    const f = state.find;
    if (!f.matches.length) return -1;
    const caret = editor.globalCaretOffset();
    let last = 0;
    for (let i = 0; i < f.matches.length; i++) {
      if (f.matches[i].start >= caret) return i;
      last = i;
    }
    return last;
  }

  function renderFindState() {
    const f = state.find;
    if (f.matches.length) f.index = Math.max(0, Math.min(f.index, f.matches.length - 1));
    else f.index = -1;
    const ws = state.ws;
    const wsMode = ws.scope === 'workspace';
    els.findCount.classList.toggle('invalid', wsMode ? !!ws.error : !!f.error);
    if (wsMode) {
      els.findCount.textContent = workspaceFileCountText();
    } else if (f.error) {
      els.findCount.textContent = f.error;
    } else if (!f.query) {
      els.findCount.textContent = '';
    } else {
      els.findCount.textContent = f.matches.length ? (f.index + 1) + ' / ' + f.matches.length : '0 / 0';
    }
    editor.highlightMatches(f.matches, f.index);
    renderWorkspaceResults();
    updateWorkspaceButtons();
  }

  function refreshFind() {
    computeMatches();
    state.find.index = nearestMatchIndex();
    renderFindState();
    if (state.ws.scope === 'workspace') scheduleWorkspaceSearch();
  }

  function refreshFindOnDocumentLoad() {
    editor.clearHighlights();
    if (state.find.open) refreshFind();
  }

  function openFind(replaceMode, scope) {
    if (state.sourceMode) {
      renderSaveState('源码模式下不支持查找，按 Ctrl+/ 返回编辑视图');
      return;
    }
    const f = state.find;
    f.open = true;
    f.replaceMode = !!replaceMode;
    if (scope === 'workspace') {
      if (!workspaceAvailable()) {
        state.ws.scope = 'document';
        state.ws.error = '';
      } else {
        state.ws.scope = 'workspace';
      }
    } else if (scope === 'document') {
      state.ws.scope = 'document';
    }
    f.query = els.findInput.value;
    f.replacement = els.replaceInput.value;
    els.findPanel.classList.remove('hidden');
    els.findReplaceRow.classList.toggle('hidden', !f.replaceMode);
    els.btnFindCase.classList.toggle('active', f.caseSensitive);
    els.btnFindWord.classList.toggle('active', f.wholeWord);
    els.btnFindRegex.classList.toggle('active', f.regex);
    refreshFind();
    els.findInput.focus();
    els.findInput.select();
  }

  function closeFind() {
    const ws = state.ws;
    clearTimeout(ws.timer);
    ws.seq++;
    ws.loading = false;
    state.find.open = false;
    els.findPanel.classList.add('hidden');
    editor.clearHighlights();
    els.editor.focus();
  }

  function setFindScope(scope) {
    const ws = state.ws;
    if (scope === 'workspace' && !workspaceAvailable()) {
      ws.error = state.workspaceRoot ? '当前环境不支持目录搜索' : '请先打开文件夹（工作区）';
      renderFindState();
      return false;
    }
    ws.scope = scope === 'workspace' ? 'workspace' : 'document';
    if (ws.scope === 'workspace') {
      ws.error = '';
      ws.stale = false;
      scheduleWorkspaceSearch();
    } else {
      clearTimeout(ws.timer);
      ws.seq++;
      ws.loading = false;
      ws.files = [];
      ws.flat = [];
      ws.index = -1;
      ws.totalMatches = 0;
      ws.error = '';
      ws.stale = false;
    }
    renderFindState();
    return true;
  }

  function toggleFindScope() {
    if (state.ws.scope === 'workspace') setFindScope('document');
    else setFindScope('workspace');
  }

  function goToMatch(step) {
    const f = state.find;
    const ws = state.ws;
    if (ws.scope === 'workspace') {
      const total = ws.flat.length;
      if (!total) return;
      if (ws.index < 0) ws.index = step >= 0 ? 0 : total - 1;
      else ws.index = ((ws.index + step) % total + total) % total;
      renderFindState();
      return;
    }
    if (!f.matches.length) return;
    const len = f.matches.length;
    f.index = ((f.index + step) % len + len) % len;
    renderFindState();
  }

  /** Opens a workspace hit: switches to its tab, selects the match, highlights in-document. */
  async function openWorkspaceHit(flatIndex) {
    const ws = state.ws;
    const item = ws.flat[flatIndex];
    if (!item) return false;
    ws.index = flatIndex;
    const file = item.file;
    let tab = state.tabs.find(t => t.filePath === file.path);
    if (!tab) {
      await openFile(file.path);
      tab = state.tabs.find(t => t.filePath === file.path);
      if (!tab) {
        ws.index = -1;
        renderFindState();
        return false;
      }
    }
    file.tabId = tab.id;
    if (activeTab() !== tab) activateTab(tab.id);
    computeMatches();
    state.find.index = Math.max(0, state.find.matches.findIndex(m => m.start === item.hit.start));
    // Highlight first: highlightMatches() rebuilds <mark> wrappers and resets the caret,
    // so the selection has to be applied afterwards to survive.
    renderFindState();
    editor.selectDocumentRange(item.hit.start, item.hit.end);
    return true;
  }

  function expandReplacement(replacement, match) {
    if (!state.find.regex) return replacement;
    return replacement.replace(/\$(\d+|\$|&)/g, (token, code) => {
      if (code === '$') return '$';
      if (code === '&') return match.text;
      const n = Number(code);
      return match.groups[n - 1] !== undefined ? match.groups[n - 1] : token;
    });
  }

  function replaceCurrent() {
    const f = state.find;
    if (!f.open || !f.matches.length) return;
    if (f.index < 0) f.index = 0;
    const match = f.matches[f.index];
    const replacement = expandReplacement(els.replaceInput.value, match);
    editor.replaceRange(match.start, match.end, replacement, match.start + replacement.length);
  }

  /** Replaces the currently selected workspace hit inside the active editor buffer. */
  async function replaceActiveWorkspaceHit() {
    const ws = state.ws;
    if (ws.index < 0 || !ws.flat[ws.index]) return;
    // Select the hit first (opens/activates its tab when needed), then reuse the in-document replace path.
    const ok = await openWorkspaceHit(ws.index);
    if (!ok) return;
    replaceCurrent();
    // The document changed: re-run the directory search and keep the list in sync.
    scheduleWorkspaceSearch();
  }

  function onReplaceClick() {
    if (state.ws.scope === 'workspace') {
      replaceActiveWorkspaceHit();
      return;
    }
    replaceCurrent();
  }

  function onReplaceAllClick() {
    if (state.ws.scope === 'workspace') {
      replaceWorkspaceAll();
      return;
    }
    replaceAll();
  }

  function replaceAll() {
    const f = state.find;
    if (!f.open || !f.matches.length) return;
    const doc = editor.getContent();
    const replacement = els.replaceInput.value;
    let out = '';
    let last = 0;
    for (const match of f.matches) {
      if (match.start < last) continue;
      out += doc.slice(last, match.start) + expandReplacement(replacement, match);
      last = match.end;
    }
    out += doc.slice(last);
    if (out !== doc) editor.replaceRange(0, doc.length, out, 0);
  }

  /** Replaces every match in all workspace files, writing directly to disk. */
  async function replaceWorkspaceAll() {
    const ws = state.ws;
    if (!state.find.open || ws.scope !== 'workspace') return;
    if (!state.find.query) return;
    const replacement = els.replaceInput.value;
    const dirtyTabs = state.tabs.filter(t => t.filePath && isDirty(t));
    const dirtyPaths = dirtyTabs.map(t => t.filePath);
    const dirtyInfo = dirtyTabs.length
      ? '当前有 ' + dirtyTabs.length + ' 个文件有未保存的编辑，这些文件将被跳过。'
      : '';
    const ok = await window.api.ask({
      title: '全目录替换',
      message: '将在工作区所有 Markdown / 文本文件中替换匹配内容，并直接写入磁盘。',
      detail: '匹配：' + state.find.query + ' → ' + (replacement || '（空）') + '。此操作无法在编辑器内整体撤销。' + dirtyInfo,
      confirmLabel: '全部替换',
      cancelLabel: '取消'
    });
    if (!ok) return;
    const pattern = buildFindPattern();
    ws.loading = true;
    renderFindState();
    let result;
    try {
      result = await window.api.replaceInDirectory({
        root: state.workspaceRoot,
        source: pattern.source,
        flags: pattern.flags,
        replacement,
        exclude: dirtyPaths
      });
    } catch (err) {
      result = { error: String((err && err.message) || err), changed: [], totalReplaced: 0, skipped: [], failed: [] };
    }
    ws.loading = false;
    if (result.error) {
      ws.error = result.error;
      renderFindState();
      return;
    }
    // Reload clean open tabs whose files changed on disk.
    const changedByPath = new Map((result.changed || []).map(c => [c.path, c]));
    for (const tab of state.tabs) {
      const change = tab.filePath && changedByPath.get(tab.filePath);
      if (!change || isDirty(tab)) continue;
      try {
        const disk = await window.api.readFile(tab.filePath);
        tab.content = disk.content;
        tab.savedContent = disk.content;
        tab.dirty = false;
        tab.mtimeMs = disk.mtimeMs;
        await window.api.watchFile(tab.filePath, disk.mtimeMs);
        if (activeTab() === tab) {
          editor.setContent(disk.content);
          if (state.sourceMode) els.sourceEditor.value = disk.content;
          renderOutline();
          renderStatus();
        }
      } catch (_) {}
    }
    if (state.workspaceRoot) renderTree();
    await runWorkspaceSearch();
    const changed = (result.changed || []).length;
    const failed = (result.failed || []).length;
    renderSaveState('全目录替换：' + changed + ' 个文件，共 ' + (result.totalReplaced || 0) + ' 处'
      + (failed ? '，' + failed + ' 个失败' : '') + (dirtyPaths.length ? '，跳过 ' + dirtyPaths.length + ' 个未保存文件' : ''));
  }

  /* ---------- Tier-1 features: source mode / quick open / palette / session / tree ops / HTML export ---------- */

  /** Current document content, regardless of which editing surface is active. */
  function currentContent() {
    return state.sourceMode ? els.sourceEditor.value : editor.getContent();
  }

  /* ---------- Source mode ---------- */

  function setSourceMode(on) {
    if (state.sourceMode === on) return;
    if (on) {
      if (state.find.open) closeFind();
      const tab = activeTab();
      els.sourceEditor.value = tab ? tab.content : '';
      state.sourceMode = true;
      els.editorWrap.classList.add('source-mode');
      els.sourceEditor.classList.remove('hidden');
      updateSourceStats();
      els.sourceEditor.focus();
      renderSaveState('源码模式：编辑原始 Markdown，Ctrl+/ 返回');
    } else {
      applySourceContent();
      state.sourceMode = false;
      els.editorWrap.classList.remove('source-mode');
      els.sourceEditor.classList.add('hidden');
      els.editor.focus();
      renderSaveState('');
    }
    if (els.btnSource) els.btnSource.classList.toggle('active', state.sourceMode);
  }

  function toggleSourceMode() {
    setSourceMode(!state.sourceMode);
  }

  /** Commits the raw textarea content back into the tab and re-renders the editor. */
  function applySourceContent() {
    const tab = activeTab();
    if (!tab) return;
    const raw = els.sourceEditor.value;
    // Compare against the rendered editor (not tab.content): onSourceInput already keeps
    // tab.content in sync while typing, so the DOM is what may still be stale here.
    if (raw === editor.getContent()) return;
    tab.content = raw;
    editor.setContent(raw);
    renderTabs();
    renderTitle();
    renderOutline();
    renderStatus();
    if (state.workspaceRoot) renderTree();
    if (tab.filePath && isDirty(tab)) scheduleAutosave();
  }

  function onSourceInput() {
    const tab = activeTab();
    if (!tab) return;
    const wasDirty = isDirty(tab);
    tab.content = els.sourceEditor.value;
    const nowDirty = isDirty(tab);
    tab.dirty = nowDirty;
    if (wasDirty !== nowDirty) {
      renderTabs();
      renderTitle();
      if (state.workspaceRoot) renderTree();
    }
    if (tab.filePath && nowDirty) scheduleAutosave();
    else if (!nowDirty) renderSaveState('');
    updateSourceStats();
  }

  function updateSourceStats() {
    const doc = els.sourceEditor.value;
    els.statusStats.textContent = doc.split('\n').length + ' 行 · '
      + ((doc.match(/[\u4e00-\u9fa5]|[A-Za-z0-9_]+/g) || []).length) + ' 字 · '
      + doc.replace(/\s/g, '').length + ' 字符';
  }

  /* ---------- Session restore (open tabs across restarts) ---------- */

  function scheduleSessionSave() {
    if (isBrowserPreview || !state.sessionRestored) return;
    clearTimeout(state.sessionTimer);
    state.sessionTimer = setTimeout(async () => {
      state.sessionTimer = null;
      const tabs = state.tabs.filter(t => t.filePath).map(t => t.filePath);
      const active = activeTab();
      try {
        await window.api.saveSession({ tabs, active: active && active.filePath ? active.filePath : '' });
      } catch (_) {}
    }, 400);
  }

  async function restoreSession() {
    if (isBrowserPreview || state.sessionRestored) return;
    let session = null;
    try {
      session = await window.api.getSession();
    } catch (_) {
      state.sessionRestored = true;
      return;
    }
    if (!session || session.skipRestore || !Array.isArray(session.tabs) || !session.tabs.length) {
      state.sessionRestored = true;
      return;
    }
    let restored = 0;
    for (const filePath of session.tabs) {
      try {
        if (!(await window.api.fileExists(filePath))) continue;
        await openFile(filePath);
        restored++;
      } catch (_) {}
    }
    if (restored) {
      // Drop the bootstrap "untitled" tab once real documents took its place.
      const empty = state.tabs.find(t => !t.filePath && !t.content && !isDirty(t));
      if (empty && state.tabs.length > 1) {
        const index = state.tabs.indexOf(empty);
        if (state.activeId !== empty.id) state.tabs.splice(index, 1);
      }
      const target = session.active
        ? state.tabs.find(t => t.filePath === session.active)
        : null;
      if (target) activateTab(target.id);
      renderTabs();
      renderSaveState('已恢复上次会话：' + restored + ' 个文档');
    }
    state.sessionRestored = true;
    scheduleSessionSave();
  }

  /* ---------- Quick open (Ctrl+P) & command palette (Ctrl+Shift+P) ---------- */

  /** Subsequence fuzzy match; returns a score or null when `query` does not match `text`. */
  function fuzzyScore(query, text) {
    const q = query.toLowerCase();
    const t = text.toLowerCase();
    if (!q) return 0;
    let score = 0;
    let ti = 0;
    let streak = 0;
    for (let qi = 0; qi < q.length; qi++) {
      const ch = q[qi];
      const found = t.indexOf(ch, ti);
      if (found === -1) return null;
      streak = found === ti ? streak + 1 : 0;
      score += 1 + streak * 2;
      // Start-of-string or right after a separator counts as a word start.
      if (found === 0 || /[\s/\\._\-]/.test(t[found - 1] || '')) score += 4;
      if (found === 0) score += 2;
      ti = found + 1;
    }
    if (t.includes(q)) score += 8;
    if (t === q) score += 16;
    return score;
  }

  function paletteCommands() {
    return [
      { title: '新建文档', hint: 'Ctrl+N', value: 'new' },
      { title: '打开文件...', hint: 'Ctrl+O', value: 'open' },
      { title: '打开文件夹...', hint: 'Ctrl+Shift+O', value: 'openFolder' },
      { title: '保存', hint: 'Ctrl+S', value: 'save' },
      { title: '另存为...', hint: 'Ctrl+Shift+S', value: 'saveAs' },
      { title: '导出 PDF...', hint: 'Ctrl+Shift+E', value: 'exportPdf' },
      { title: '导出 HTML...', hint: 'Ctrl+Shift+H', value: 'exportHtml' },
      { title: '查找', hint: 'Ctrl+F', value: 'find' },
      { title: '查找并替换', hint: 'Ctrl+H', value: 'replace' },
      { title: '全目录（工作区）查找', hint: 'Ctrl+Alt+F', value: 'findInWorkspace' },
      { title: '源码模式', hint: 'Ctrl+/', value: 'toggleSourceMode' },
      { title: '切换侧边栏', hint: 'Ctrl+\\', value: 'toggleSidebar' },
      { title: '切换主题', hint: 'Ctrl+Shift+L', value: 'toggleTheme' },
      { title: '专注模式', hint: 'Ctrl+Shift+F', value: 'focusMode' },
      { title: '撤销', hint: 'Ctrl+Z', value: 'undo' },
      { title: '重做', hint: 'Ctrl+Y', value: 'redo' },
      { title: '关闭标签页', hint: 'Ctrl+W', value: 'closeTab' },
      { title: '在文件管理器中显示', value: 'reveal' },
      { title: '快捷键说明', value: 'shortcuts' }
    ];
  }

  async function openPalette(mode) {
    if (state.find.open) closeFind();
    state.palette.mode = mode;
    state.palette.open = true;
    state.palette.index = 0;
    els.paletteOverlay.classList.remove('hidden');
    els.paletteInput.value = '';
    if (mode === 'files') {
      els.paletteInput.placeholder = state.workspaceRoot
        ? '搜索工作区文件...'
        : '未打开文件夹，搜索最近文件...';
      state.palette.items = [];
      if (state.workspaceRoot) {
        try {
          const files = await window.api.listWorkspaceFiles(state.workspaceRoot);
          state.palette.items = files.map(p => ({
            title: basename(p),
            hint: relativeToRoot(state.workspaceRoot, p) || p,
            value: p
          }));
        } catch (_) {}
      }
      if (!state.palette.items.length) {
        try {
          const recent = await window.api.getRecent();
          state.palette.items = recent.map(p => ({ title: basename(p), hint: dirname(p), value: p }));
        } catch (_) {}
      }
    } else {
      els.paletteInput.placeholder = '输入命令...';
      state.palette.items = paletteCommands();
    }
    renderPalette();
    els.paletteInput.focus();
  }

  function closePalette() {
    state.palette.open = false;
    els.paletteOverlay.classList.add('hidden');
    els.editor.focus();
  }

  function renderPalette() {
    const pal = state.palette;
    const query = els.paletteInput.value.trim();
    pal.filtered = pal.items
      .map(item => ({ item, score: fuzzyScore(query, item.title + ' ' + (item.hint || '')) }))
      .filter(entry => entry.score !== null)
      .sort((a, b) => b.score - a.score)
      .slice(0, 50)
      .map(entry => entry.item);
    if (pal.index >= pal.filtered.length) pal.index = Math.max(0, pal.filtered.length - 1);
    if (!pal.filtered.length) {
      els.paletteList.innerHTML = '<div class="palette-empty">' + (query ? '没有匹配结果' : '暂无可选项') + '</div>';
      return;
    }
    els.paletteList.innerHTML = pal.filtered.map((item, i) =>
      '<div class="palette-item' + (i === pal.index ? ' active' : '') + '" data-index="' + i + '">'
      + '<span class="palette-item-title">' + esc(item.title) + '</span>'
      + (item.shortcut ? '<span class="palette-item-shortcut">' + esc(item.shortcut) + '</span>' : '')
      + (item.hint ? '<span class="palette-item-hint">' + esc(item.hint) + '</span>' : '')
      + '</div>'
    ).join('');
    const active = els.paletteList.querySelector('.palette-item.active');
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  function executePaletteItem(item) {
    if (!item) return;
    closePalette();
    if (state.palette.mode === 'files') openFile(item.value);
    else handleAction(item.value);
  }

  function movePaletteIndex(step) {
    const pal = state.palette;
    if (!pal.filtered.length) return;
    pal.index = ((pal.index + step) % pal.filtered.length + pal.filtered.length) % pal.filtered.length;
    renderPalette();
  }

  /* ---------- In-app text prompt (file tree create / rename) ---------- */

  function promptText(title, value) {
    return new Promise((resolve) => {
      els.promptTitle.textContent = title;
      els.promptInput.value = value || '';
      els.promptOverlay.classList.remove('hidden');
      els.promptInput.focus();
      els.promptInput.select();
      const finish = (result) => {
        els.promptOverlay.classList.add('hidden');
        els.promptInput.removeEventListener('keydown', onKey);
        els.btnPromptOk.removeEventListener('click', onOk);
        els.btnPromptCancel.removeEventListener('click', onCancel);
        resolve(result);
      };
      const onOk = () => finish(els.promptInput.value);
      const onCancel = () => finish(null);
      const onKey = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); onOk(); }
        else if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      };
      els.promptInput.addEventListener('keydown', onKey);
      els.btnPromptOk.addEventListener('click', onOk);
      els.btnPromptCancel.addEventListener('click', onCancel);
    });
  }

  /* ---------- File tree operations (new / rename / delete) ---------- */

  function joinPath(dir, name) {
    return String(dir).replace(/[\\/]+$/, '') + '/' + name;
  }

  function normPathKey(p) {
    return String(p).replace(/\\/g, '/').toLowerCase();
  }

  /** Tabs pointing at `p` (or, for directories, any file below it). */
  function tabsUnderPath(p) {
    const key = normPathKey(p).replace(/\/+$/, '');
    return state.tabs.filter(t => {
      if (!t.filePath) return false;
      const tk = normPathKey(t.filePath);
      return tk === key || tk.startsWith(key + '/');
    });
  }

  async function createTreeItem(dirPath, isDir) {
    const name = await promptText(
      isDir ? '新建文件夹（位于 ' + basename(dirPath) + '）' : '新建文件（位于 ' + basename(dirPath) + '）',
      isDir ? '新建文件夹' : '未命名.md'
    );
    if (!name || !name.trim()) return;
    try {
      if (isDir) {
        await window.api.createDir(dirPath, name.trim());
        renderSaveState('已创建文件夹 ' + name.trim());
      } else {
        const created = await window.api.createFile(dirPath, name.trim());
        renderSaveState('已创建 ' + name.trim());
        await renderTree();
        await openFile(created);
        return;
      }
      await renderTree();
    } catch (err) {
      await window.api.notice({ title: '创建失败', message: String((err && err.message) || err), type: 'error' });
    }
  }

  async function renameTreePath(targetPath) {
    const isDir = normPathKey(targetPath) === normPathKey(state.workspaceRoot);
    if (isDir) return;
    const name = await promptText('重命名', basename(targetPath));
    if (!name || !name.trim() || name.trim() === basename(targetPath)) return;
    const newPath = joinPath(dirname(targetPath), name.trim());
    const affected = tabsUnderPath(targetPath);
    try {
      await window.api.renamePath(targetPath, newPath);
    } catch (err) {
      await window.api.notice({ title: '重命名失败', message: String((err && err.message) || err), type: 'error' });
      return;
    }
    for (const tab of affected) {
      const oldPath = tab.filePath;
      const updated = normPathKey(oldPath).replace(normPathKey(targetPath), newPath).replace(/^\/+/, '');
      tab.filePath = updated;
      window.api.unwatchFile(oldPath);
      window.api.watchFile(updated);
    }
    if (state.workspaceRoot === targetPath) state.workspaceRoot = newPath;
    renderTabs();
    renderTitle();
    renderStatus();
    await renderTree();
    renderSaveState('已重命名为 ' + name.trim());
  }

  async function trashTreePath(targetPath) {
    const affected = tabsUnderPath(targetPath);
    const label = basename(targetPath) + (affected.length ? ('（' + affected.length + ' 个标签页将关闭）') : '');
    const ok = await window.api.ask({
      title: '删除',
      message: '确定将「' + label + '」移到回收站？',
      confirmLabel: '删除',
      cancelLabel: '取消'
    });
    if (!ok) return;
    try {
      const done = await window.api.trashPath(targetPath);
      if (!done) throw new Error('系统拒绝移到回收站');
    } catch (err) {
      await window.api.notice({ title: '删除失败', message: String((err && err.message) || err), type: 'error' });
      return;
    }
    for (const tab of affected) {
      if (tab.filePath) window.api.unwatchFile(tab.filePath);
      const index = state.tabs.indexOf(tab);
      if (index !== -1) state.tabs.splice(index, 1);
    }
    state.externalChanges = state.externalChanges.filter(c => !affected.some(t => t.id === c.tabId));
    if (!state.tabs.length) createTab(null, '');
    const next = state.tabs[Math.min(0, state.tabs.length - 1)];
    activateTab(next.id);
    await renderTree();
    renderSaveState('已移到回收站：' + basename(targetPath));
  }

  /* ---------- Export HTML ---------- */

  const EXPORT_CSS = [
    '@page{size:A4;margin:18mm 16mm}',
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;',
    'font-size:15px;line-height:1.8;color:#24262b;margin:0;background:#fff}',
    '.td-doc{max-width:800px;margin:0 auto;padding:40px 24px}',
    'h1,h2,h3,h4,h5,h6{line-height:1.35;margin:1.4em 0 0.6em}',
    'h1{font-size:2em;border-bottom:1px solid #e6e6e8;padding-bottom:8px}',
    'h2{font-size:1.5em;border-bottom:1px solid #eee}',
    'a{color:#2f7cf6;text-decoration:none}',
    'pre{background:#f4f5f7;padding:12px 16px;border-radius:6px;overflow-x:auto;white-space:pre-wrap;page-break-inside:avoid}',
    'pre code{font-family:Consolas,"JetBrains Mono","Courier New",monospace;font-size:13px;line-height:1.6}',
    '.tok-keyword,.tok-literal{color:#a626a4;font-weight:600}.tok-string{color:#50a14f}',
    '.tok-comment{color:#8a9199;font-style:italic}.tok-number,.tok-attr{color:#986801}',
    '.tok-function,.tok-property{color:#4078f2}.tok-type,.tok-selector{color:#c18401}',
    '.tok-tag{color:#e45649}.tok-operator{color:#383a42}',
    '.code-ln{color:#b0b6bf;display:inline-block;width:2.4em;text-align:right;margin-right:12px;user-select:none}',
    'table{width:100%;border-collapse:collapse;page-break-inside:avoid}',
    'th,td{border:1px solid #d4d4d8;padding:6px 10px;text-align:left}',
    'th{background:#f4f5f7}',
    'blockquote{border-left:3px solid #d0d7e2;margin:1em 0;padding:2px 0 2px 14px;color:#5b606a}',
    'img{max-width:100%}',
    'hr{border:0;border-top:1px solid #e6e6e8;margin:2em 0}',
    'sup[data-footnote-id]{font-size:0.75em;color:#2f7cf6}',
    '.footnotes{font-size:0.9em;color:#5b606a}',
    '@media print{.td-doc{max-width:none;padding:0}}'
  ].join('');

  function buildExportHtml(title, bodyHtml) {
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">'
      + '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
      + '<title>' + esc(title) + '</title><style>' + EXPORT_CSS + '</style></head>'
      + '<body><article class="td-doc">' + bodyHtml + '</article></body></html>';
  }

  async function exportHtml() {
    const tab = activeTab();
    if (!tab) return;
    const title = tabTitle(tab);
    const html = buildExportHtml(title, MD.renderDocumentHtml(currentContent()));
    const base = tab.filePath ? tab.filePath.replace(/\.[^.\\/]+$/, '') : title;

    if (isBrowserPreview) {
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = title.replace(/\.(md|markdown|mdown|mkd|mdx|txt)$/i, '') + '.html';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      return;
    }

    try {
      const target = await window.api.saveAsDialog(base + '.html', [{ name: 'HTML 文档', extensions: ['html'] }]);
      if (!target) return;
      await window.api.writeFile(target, html);
      renderSaveState('已导出 HTML：' + basename(target));
    } catch (err) {
      await window.api.notice({ title: '导出 HTML 失败', message: String((err && err.message) || err), type: 'error' });
    }
  }

  /* ---------- Actions ---------- */

  async function handleAction(action) {
    const tab = activeTab();
    switch (action) {
      case 'new': newTab(); break;
      case 'open': {
        const paths = await window.api.openFileDialog();
        for (const p of paths) await openFile(p);
        break;
      }
      case 'openFolder': {
        const dir = await window.api.openFolderDialog();
        if (dir) {
          state.workspaceRoot = dir;
          state.collapsedDirs.clear();
          showPanel('files');
          els.app.classList.remove('sidebar-hidden');
          await renderTree();
          if (state.find.open && state.ws.scope === 'workspace') {
            state.ws.error = '';
            scheduleWorkspaceSearch();
          }
        }
        break;
      }
      case 'save': await saveTab(tab); break;
      case 'saveAs': await saveAsTab(tab); break;
      case 'exportPdf': await exportPdf(); break;
      case 'exportHtml': await exportHtml(); break;
      case 'quickOpen': openPalette('files'); break;
      case 'commandPalette': openPalette('commands'); break;
      case 'toggleSourceMode': toggleSourceMode(); break;
      case 'closeTab': await closeTab(tab); break;
      case 'reveal':
        if (tab && tab.filePath) await window.api.reveal(tab.filePath);
        break;
      case 'toggleSidebar': els.app.classList.toggle('sidebar-hidden'); break;
      case 'toggleTheme': setTheme(state.theme === 'light' ? 'dark' : 'light'); break;
      case 'focusMode': toggleFocusMode(); break;
      case 'shortcuts': els.shortcutsModal.classList.toggle('hidden'); break;
      case 'undo': editor.undo(); break;
      case 'redo': editor.redo(); break;
      case 'find': openFind(false); break;
      case 'findInWorkspace': openFind(false, 'workspace'); break;
      case 'replace': openFind(true); break;
      case 'bold': editor.toggleInline('**'); break;
      case 'italic': editor.toggleInline('*'); break;
      case 'code': editor.toggleInline('`'); break;
      case 'link': editor.insertLink(); break;
      default: break;
    }
  }

  function setTheme(theme) {
    state.theme = theme;
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('td-theme', theme);
  }

  function toggleFocusMode() {
    state.focusMode = !state.focusMode;
    els.app.classList.toggle('focus-mode', state.focusMode);
  }

  function showPanel(name) {
    document.querySelectorAll('.side-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.panel === name);
    });
    $('panel-files').classList.toggle('active', name === 'files');
    $('panel-outline').classList.toggle('active', name === 'outline');
  }

  /* ---------- Event wiring ---------- */

  document.querySelectorAll('.side-tab').forEach(btn => {
    btn.addEventListener('click', () => showPanel(btn.dataset.panel));
  });

  $('btn-new').addEventListener('click', () => handleAction('new'));
  $('btn-open').addEventListener('click', () => handleAction('open'));
  $('btn-open-folder').addEventListener('click', () => handleAction('openFolder'));
  $('btn-save').addEventListener('click', () => handleAction('save'));
  $('btn-export-pdf').addEventListener('click', () => handleAction('exportPdf'));
  $('btn-theme').addEventListener('click', () => handleAction('toggleTheme'));
  $('btn-focus').addEventListener('click', () => handleAction('focusMode'));
  $('btn-source').addEventListener('click', () => handleAction('toggleSourceMode'));
  $('btn-toggle-sidebar').addEventListener('click', () => handleAction('toggleSidebar'));
  $('btn-close-modal').addEventListener('click', () => els.shortcutsModal.classList.add('hidden'));
  els.shortcutsModal.addEventListener('click', (e) => {
    if (e.target === els.shortcutsModal) els.shortcutsModal.classList.add('hidden');
  });

  /* ---------- Source mode & palette events ---------- */

  els.sourceEditor.addEventListener('input', onSourceInput);
  els.sourceEditor.addEventListener('keydown', (e) => {
    // Native textarea undo/redo handles history; keep Tab inserting spaces like the editor.
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      document.execCommand('insertText', false, '  ');
    }
  });
  els.sourceEditor.addEventListener('blur', () => {
    // Commit raw edits immediately on focus loss so saves/switches never miss them.
    if (state.sourceMode) applySourceContent();
  });

  els.paletteInput.addEventListener('input', () => {
    state.palette.index = 0;
    renderPalette();
  });
  els.paletteInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); movePaletteIndex(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); movePaletteIndex(-1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      executePaletteItem(state.palette.filtered[state.palette.index]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closePalette();
    }
  });
  els.paletteList.addEventListener('click', (e) => {
    const itemEl = e.target.closest('.palette-item');
    if (!itemEl) return;
    executePaletteItem(state.palette.filtered[Number(itemEl.dataset.index)]);
  });
  els.paletteList.addEventListener('mousemove', (e) => {
    const itemEl = e.target.closest('.palette-item');
    if (!itemEl) return;
    const index = Number(itemEl.dataset.index);
    if (index !== state.palette.index) {
      state.palette.index = index;
      renderPalette();
    }
  });
  els.paletteOverlay.addEventListener('mousedown', (e) => {
    if (e.target === els.paletteOverlay) closePalette();
  });
  els.promptOverlay.addEventListener('mousedown', (e) => {
    if (e.target === els.promptOverlay) {
      // Simulate cancel: the active prompt listeners resolve null on Escape via the input.
      els.promptInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    }
  });

  $('btn-conflict-reload').addEventListener('click', () => resolveExternalChange('reload'));
  $('btn-conflict-keep').addEventListener('click', () => resolveExternalChange('keep'));
  $('btn-conflict-dismiss').addEventListener('click', () => resolveExternalChange('dismiss'));

  $('btn-find-close').addEventListener('click', closeFind);
  $('btn-find-prev').addEventListener('click', () => goToMatch(-1));
  $('btn-find-next').addEventListener('click', () => goToMatch(1));
  $('btn-replace').addEventListener('click', onReplaceClick);
  $('btn-replace-all').addEventListener('click', onReplaceAllClick);
  if (els.btnFindScope) els.btnFindScope.addEventListener('click', toggleFindScope);

  els.wsResults.addEventListener('click', (e) => {
    const hitRow = e.target.closest('.ws-hit');
    if (hitRow) {
      openWorkspaceHit(Number(hitRow.dataset.flat));
      return;
    }
    const fileRow = e.target.closest('.ws-file');
    if (fileRow && fileRow.dataset.path) {
      const file = state.ws.files.find(f => f.path === fileRow.dataset.path);
      if (file && file.hits.length) openWorkspaceHit(file.hits[0]._flat);
    }
  });

  els.findInput.addEventListener('input', () => {
    state.find.query = els.findInput.value;
    refreshFind();
  });

  els.replaceInput.addEventListener('input', () => {
    state.find.replacement = els.replaceInput.value;
  });

  els.btnFindCase.addEventListener('click', () => {
    state.find.caseSensitive = !state.find.caseSensitive;
    els.btnFindCase.classList.toggle('active', state.find.caseSensitive);
    refreshFind();
  });

  els.btnFindWord.addEventListener('click', () => {
    state.find.wholeWord = !state.find.wholeWord;
    els.btnFindWord.classList.toggle('active', state.find.wholeWord);
    refreshFind();
  });

  els.btnFindRegex.addEventListener('click', () => {
    state.find.regex = !state.find.regex;
    els.btnFindRegex.classList.toggle('active', state.find.regex);
    refreshFind();
  });

  els.findPanel.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      goToMatch(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeFind();
    }
  });

  els.tabs.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('.tab-close');
    if (closeBtn) {
      const tab = state.tabs.find(t => t.id === Number(closeBtn.dataset.close));
      closeTab(tab);
      return;
    }
    const tabEl = e.target.closest('.tab');
    if (tabEl) activateTab(Number(tabEl.dataset.id));
  });

  els.fileTree.addEventListener('click', (e) => {
    const dirRow = e.target.closest('.tree-row.is-dir');
    if (dirRow) {
      const node = dirRow.closest('.tree-node');
      const collapsed = node.classList.toggle('collapsed');
      if (collapsed) state.collapsedDirs.add(dirRow.dataset.dir);
      else state.collapsedDirs.delete(dirRow.dataset.dir);
      return;
    }
    const fileRow = e.target.closest('.tree-file');
    if (fileRow) openFile(fileRow.dataset.file);
  });

  els.outline.addEventListener('click', (e) => {
    const row = e.target.closest('.outline-row');
    if (row) editor.focusBlock(Number(row.dataset.index));
  });

  $('btn-recent').addEventListener('click', async () => {
    els.recentPopover.classList.toggle('hidden');
    if (!els.recentPopover.classList.contains('hidden')) await renderRecent();
  });

  els.recentPopover.addEventListener('click', (e) => {
    const item = e.target.closest('.recent-item');
    if (!item) return;
    els.recentPopover.classList.add('hidden');
    openFile(item.dataset.recent);
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.sidebar-footer')) els.recentPopover.classList.add('hidden');
  });

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      openFind(state.find.replaceMode, 'workspace');
      return;
    }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      openPalette('commands');
      return;
    }
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      openPalette('files');
      return;
    }
    if (mod && !e.shiftKey && e.key === '/') {
      e.preventDefault();
      toggleSourceMode();
      return;
    }
    if (mod && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === 'f') { e.preventDefault(); openFind(false); return; }
      if (key === 'h') { e.preventDefault(); openFind(true); return; }
      const target = e.target;
      const inTextInput = target && (
        els.editor.contains(target)
        || target.tagName === 'INPUT'
        || target.tagName === 'TEXTAREA'
        || target.isContentEditable
      );
      if (!inTextInput && (key === 'z' || key === 'y')) {
        e.preventDefault();
        if (key === 'y' || e.shiftKey) editor.redo();
        else editor.undo();
        return;
      }
    }
    if (isBrowserPreview && mod && !e.altKey) {
      const key = e.key.toLowerCase();
      const map = { b: 'bold', i: 'italic', e: 'code', k: 'link', s: 'save', n: 'new', o: 'open' };
      if (e.shiftKey && key === 'e') { e.preventDefault(); handleAction('exportPdf'); return; }
      if (map[key]) { e.preventDefault(); handleAction(map[key]); }
    }
    if (e.key === 'Escape') {
      if (state.palette.open) { e.preventDefault(); closePalette(); return; }
      if (!els.promptOverlay.classList.contains('hidden')) return; // prompt handles its own Escape
      if (state.find.open) { e.preventDefault(); closeFind(); return; }
      els.shortcutsModal.classList.add('hidden');
      els.recentPopover.classList.add('hidden');
      if (state.focusMode) toggleFocusMode();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Tab') {
      e.preventDefault();
      const idx = state.tabs.findIndex(t => t.id === state.activeId);
      const next = state.tabs[(idx + (e.shiftKey ? -1 : 1) + state.tabs.length) % state.tabs.length];
      if (next) activateTab(next.id);
    }
  });

  // Drag & drop Markdown or text files into the window.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files || []);
    for (const file of files) {
      if (file.path && isMarkdownFile(file.name)) await openFile(file.path);
    }
  });

  window.addEventListener('blur', flushAutosave);

  window.api.onMenuAction(handleAction);
  window.api.onOpenPath(openFile);
  window.api.onFileChanged(onExternalFileChanged);

  /* ---------- Bootstrap ---------- */
  setTheme(state.theme);
  newTab();
  restoreSession();

  if (isBrowserPreview) {
    const sample = [
      '# TD',
      '',
      '这是一个**所见即所得**的 Markdown 编辑器。光标移入当前段落时，语法标记会淡入显示；移出后自动隐藏。',
      '',
      '## 支持的基础语法',
      '',
      '- 标题、*斜体*、**加粗**、~~删除线~~、`行内代码`',
      '- 有序列表与嵌套缩进（Tab 缩进）',
      '- 引用块与分割线',
      '',
      '> 输入 `#` + 空格、`>` + 空格、`-` + 空格、```` ``` ```` + 空格即可自动转换块类型。',
      '',
      '## 表格',
      '',
      '| 功能 | 快捷键 | 说明 |',
      '| :--- | :---: | ---: |',
      '| 加粗 | Ctrl+B | 行内格式化 |',
      '| 导出 PDF | Ctrl+Shift+E | A4 排版输出 |',
      '',
      '---',
      '',
      '```js',
      '/* 跨行块注释：续行保持着色 */',
      'const editor = new Editor(document.getElementById("editor"));',
      'editor.setContent(`# Hello, Markdown',
      '第二行模板字符串也保持着色`);',
      '```',
      '',
      '代码块右上角可切换语言或复制代码。桌面版（Electron）另提供本地目录树、多标签、自动保存、外部文件变更检测与 A4 PDF 导出。'
    ].join('\n');
    const tab = activeTab();
    tab.content = sample;
    tab.savedContent = sample;
    editor.setContent(sample);
    renderTabs();
    renderTitle();
    renderOutline();
    renderStatus();
  }
})();

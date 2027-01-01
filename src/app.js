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
      writeFile: async () => ({ mtimeMs: Date.now() }),
      fileExists: async () => false,
      exportPdf: async () => null,
      listDir: async () => [],
      getRecent: async () => [],
      addRecent: async () => [],
      setTitle: (title) => { document.title = title; },
      reveal: async () => {},
      openExternal: async () => {},
      onMenuAction: () => () => {},
      onOpenPath: () => () => {}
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
    fileTree: $('file-tree'),
    outline: $('outline'),
    recentPopover: $('recent-popover'),
    statusStats: $('status-stats'),
    statusPath: $('status-path'),
    shortcutsModal: $('shortcuts-modal')
  };

  const state = {
    tabs: [],
    activeId: null,
    nextId: 1,
    workspaceRoot: null,
    collapsedDirs: new Set(),
    theme: localStorage.getItem('typora-lite-theme') || 'light',
    focusMode: false,
    autosaveTimer: null
  };

  const editor = new Editor(els.editor, onEditorChange);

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
      const { content } = await window.api.readFile(filePath);
      flushAutosave();
      const tab = createTab(filePath, content);
      state.activeId = tab.id;
      MD.setBaseDir(dirname(filePath));
      editor.setContent(content);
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
  }

  function renderTitle() {
    const tab = activeTab();
    const title = tab ? (isDirty(tab) ? '● ' : '') + tabTitle(tab) : '未命名';
    window.api.setTitle(title + ' - Typora Lite');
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
        }
        break;
      }
      case 'save': await saveTab(tab); break;
      case 'saveAs': await saveAsTab(tab); break;
      case 'exportPdf': await exportPdf(); break;
      case 'closeTab': await closeTab(tab); break;
      case 'reveal':
        if (tab && tab.filePath) await window.api.reveal(tab.filePath);
        break;
      case 'toggleSidebar': els.app.classList.toggle('sidebar-hidden'); break;
      case 'toggleTheme': setTheme(state.theme === 'light' ? 'dark' : 'light'); break;
      case 'focusMode': toggleFocusMode(); break;
      case 'shortcuts': els.shortcutsModal.classList.toggle('hidden'); break;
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
    localStorage.setItem('typora-lite-theme', theme);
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
  $('btn-toggle-sidebar').addEventListener('click', () => handleAction('toggleSidebar'));
  $('btn-close-modal').addEventListener('click', () => els.shortcutsModal.classList.add('hidden'));
  els.shortcutsModal.addEventListener('click', (e) => {
    if (e.target === els.shortcutsModal) els.shortcutsModal.classList.add('hidden');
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
    if (isBrowserPreview && (e.ctrlKey || e.metaKey) && !e.altKey) {
      const key = e.key.toLowerCase();
      const map = { b: 'bold', i: 'italic', e: 'code', k: 'link', s: 'save', n: 'new', o: 'open' };
      if (e.shiftKey && key === 'e') { e.preventDefault(); handleAction('exportPdf'); return; }
      if (map[key]) { e.preventDefault(); handleAction(map[key]); }
    }
    if (e.key === 'Escape') {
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

  /* ---------- Bootstrap ---------- */
  setTheme(state.theme);
  newTab();

  if (isBrowserPreview) {
    const sample = [
      '# Typora Lite',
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
      'const editor = new Editor(document.getElementById("editor"));',
      'editor.setContent("# Hello, Markdown");',
      '```',
      '',
      '桌面版（Electron）另提供本地目录树、多标签、自动保存与 A4 PDF 导出。'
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

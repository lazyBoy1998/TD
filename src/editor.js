'use strict';

/**
 * WYSIWYG Markdown editor built on a single contenteditable surface.
 * Each line-group is a `.block` whose textContent is its exact Markdown source;
 * MD.renderBlockInner() only changes presentation, never the characters.
 */
const CODE_LANGUAGES = [
  ['', '纯文本'], ['js', 'JavaScript'], ['ts', 'TypeScript'], ['jsx', 'JSX'],
  ['tsx', 'TSX'], ['py', 'Python'], ['html', 'HTML/XML'], ['css', 'CSS/SCSS'],
  ['json', 'JSON'], ['sql', 'SQL'], ['sh', 'Shell'], ['c', 'C'], ['cpp', 'C++'],
  ['java', 'Java'], ['go', 'Go'], ['rs', 'Rust'], ['php', 'PHP'], ['swift', 'Swift'],
  ['kt', 'Kotlin']
];

window.Editor = class Editor {
  constructor(root, onChange) {
    this.root = root;
    this.onChange = onChange || (() => {});
    this.blocks = [{ type: 'blank', raw: '' }];
    this.isComposing = false;
    this.undoStack = [];
    this.redoStack = [];
    this.lastEditKind = null;
    this.lastEditTime = 0;
    this.historyLimit = 200;
    this.historyCharBudget = 4 * 1024 * 1024;
    this.historyChars = 0;
    this._contentCache = '';
    this._cacheValid = false;
    this.bindEvents();
  }

  /* ---------- Public API ---------- */

  setContent(text, options) {
    this.invalidateContentCache();
    this.blocks = MD.parseBlocks(text);
    if (this.blocks.length === 0) this.blocks.push({ type: 'blank', raw: '' });
    this.refreshLinkDefs();
    this.renderAll();
    this.updateActiveBlock();
    if (!options || options.resetHistory !== false) this.resetHistory();
  }

  /** Keeps the reference-link registry in sync with `[id]: url` definitions. */
  refreshLinkDefs() {
    MD.setLinkDefs(MD.collectLinkDefs(this.blocks));
  }

  /** Cached serialization: recomputed only after a content mutation. */
  getContent() {
    if (this._cacheValid) return this._contentCache;
    this._contentCache = MD.serializeBlocks(this.blocks);
    this._cacheValid = true;
    return this._contentCache;
  }

  invalidateContentCache() {
    this._cacheValid = false;
    this._contentCache = '';
  }

  /* ---------- History (structurally shared block snapshots) ---------- */

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  resetHistory() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.historyChars = 0;
    this.lastEditKind = null;
    this.lastEditTime = 0;
  }

  /** Snapshot stores a shallow copy of block references: unchanged block
   *  objects (and their source strings) are shared across snapshots. */
  makeSnapshot(blocks, caret, prevBlocks) {
    return { blocks: blocks.slice(), caret, size: this.estimateNewChars(blocks, prevBlocks) };
  }

  snapshotText(snapshot) {
    return MD.serializeBlocks(snapshot.blocks);
  }

  /** Keeps both stacks within entry count and newly allocated character budget. */
  trimHistory() {
    while (this.historyChars > this.historyCharBudget || this.undoStack.length > this.historyLimit) {
      if (this.undoStack.length > 1) {
        this.historyChars -= this.undoStack.shift().size;
      } else if (this.redoStack.length) {
        this.historyChars -= this.redoStack.shift().size;
      } else {
        break;
      }
    }
  }

  pushUndo(before, kind) {
    const now = Date.now();
    const coalesce = kind === 'typing'
      && this.lastEditKind === 'typing'
      && now - this.lastEditTime < 700
      && this.undoStack.length > 0;
    if (!coalesce) {
      const prev = this.undoStack.length ? this.undoStack[this.undoStack.length - 1].blocks : null;
      const size = this.estimateNewChars(before.blocks, prev);
      this.undoStack.push({ blocks: before.blocks, caret: before.caret, size });
      this.historyChars += size;
      for (const snap of this.redoStack) this.historyChars += snap.size;
      this.redoStack.length = 0;
      this.trimHistory();
    }
    this.lastEditKind = kind;
    this.lastEditTime = now;
  }

  estimateNewChars(blocks, prev) {
    if (!prev) return 0; // baseline snapshot shares its blocks with all descendants
    let size = 0;
    const prevLen = prev.length;
    const shared = Math.min(blocks.length, prevLen);
    for (let i = 0; i < shared; i++) if (blocks[i] !== prev[i]) size += blocks[i].raw.length;
    for (let i = shared; i < blocks.length; i++) size += blocks[i].raw.length;
    return size;
  }

  blocksEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const x = a[i], y = b[i];
      if (x !== y && (x.raw !== y.raw || x.type !== y.type || x.level !== y.level)) return false;
    }
    return true;
  }

  /** Executes a mutation and records the pre-mutation state only if blocks changed. */
  mutate(kind, fn, captureBefore) {
    const before = captureBefore
      ? captureBefore()
      : { blocks: this.blocks.slice(), caret: this.globalCaretOffset() };
    this.invalidateContentCache();
    const result = fn();
    if (!this.blocksEqual(before.blocks, this.blocks)) {
      this.refreshLinkDefs();
      this.pushUndo(before, kind);
    }
    return result;
  }

  restoreSnapshot(snapshot) {
    const previous = this.blocks.slice();
    this.invalidateContentCache();
    this.blocks = snapshot.blocks.slice();
    this.refreshLinkDefs();
    this.renderDiff(previous, this.blocks);
    this.updateActiveBlock();
    this.setGlobalCaret(Math.min(snapshot.caret, this.getContent().length));
    this.lastEditKind = 'history';
    this.emitChange();
  }

  undo() {
    if (!this.undoStack.length) return false;
    const previous = this.undoStack.pop();
    this.historyChars -= previous.size;
    const current = this.makeSnapshot(this.blocks, this.globalCaretOffset(), previous.blocks);
    this.redoStack.push(current);
    this.historyChars += current.size;
    this.trimHistory();
    this.restoreSnapshot(previous);
    return true;
  }

  redo() {
    if (!this.redoStack.length) return false;
    const next = this.redoStack.pop();
    this.historyChars -= next.size;
    const current = this.makeSnapshot(this.blocks, this.globalCaretOffset(), next.blocks);
    this.undoStack.push(current);
    this.historyChars += current.size;
    this.trimHistory();
    this.restoreSnapshot(next);
    return true;
  }

  replaceRange(start, end, replacement, caret) {
    const doc = this.getContent();
    const from = Math.max(0, Math.min(start, doc.length));
    const to = Math.max(from, Math.min(end, doc.length));
    const next = doc.slice(0, from) + replacement + doc.slice(to);
    if (next === doc) return false;
    this.mutate('structural', () => {
      this.setContent(next, { resetHistory: false });
      this.setGlobalCaret(caret === undefined ? from + replacement.length : caret);
    });
    this.emitChange();
    return true;
  }

  getStats() {
    const doc = this.getContent();
    return {
      lines: doc.split('\n').length,
      chars: doc.replace(/\s/g, '').length,
      words: (doc.match(/[\u4e00-\u9fa5]|[A-Za-z0-9_]+/g) || []).length
    };
  }

  getOutline() {
    const outline = [];
    this.blocks.forEach((block, index) => {
      if (block.type !== 'heading') return;
      const m = block.raw.match(/^(#{1,6})[ \t]+(.*)$/);
      if (m) outline.push({ level: m[1].length, text: m[2].trim(), index });
    });
    return outline;
  }

  focus() {
    const first = this.root.children[0];
    if (first) {
      MD.setCaretOffset(first, 0);
      this.updateActiveBlock();
    } else {
      this.root.focus();
    }
  }

  focusBlock(index) {
    const el = this.root.children[index];
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    MD.setCaretOffset(el, this.prefixLength(this.blocks[index]));
    this.updateActiveBlock();
  }

  toggleInline(marker, placeholder) {
    this.mutate('structural', () => {
      const el = this.activeBlockEl();
      if (!el) return;
      const idx = this.blockIndex(el);
      const raw = this.readRaw(el, this.blocks[idx]);
      const bounds = this.selectionBounds(el);

      let start = bounds.start;
      let end = bounds.end;
      let inner = raw.slice(start, end);
      if (!inner && placeholder) inner = placeholder;

      const nextRaw = raw.slice(0, start) + marker + inner + marker + raw.slice(end);
      this.replaceBlock(idx, nextRaw);
      const caret = start + marker.length + inner.length + (placeholder ? 0 : marker.length);
      MD.setCaretOffset(this.root.children[idx], caret);
      this.updateActiveBlock();
      this.emitChange();
    });
  }

  insertLink() {
    this.mutate('structural', () => {
      const el = this.activeBlockEl();
      if (!el) return;
      const idx = this.blockIndex(el);
      const raw = this.readRaw(el, this.blocks[idx]);
      const bounds = this.selectionBounds(el);
      const label = raw.slice(bounds.start, bounds.end) || '链接文字';
      const snippet = '[' + label + '](https://)';
      const nextRaw = raw.slice(0, bounds.start) + snippet + raw.slice(bounds.end);
      this.replaceBlock(idx, nextRaw);
      // Place caret inside the URL parentheses.
      MD.setCaretOffset(this.root.children[idx], bounds.start + snippet.length - 1);
      this.updateActiveBlock();
      this.emitChange();
    });
  }

  /* ---------- DOM helpers ---------- */

  createBlockEl(block, index) {
    const el = document.createElement('div');
    el.className = 'block';
    el.dataset.index = String(index);
    el.dataset.type = block.type;
    if (block.level) el.dataset.level = String(block.level);
    el.innerHTML = MD.renderBlockInner(block.raw, block.type);
    if (block.type === 'code') el.appendChild(this.createCodeToolbar(block));
    return el;
  }

  /** Non-text widget: ignored by domToText() and caret offset calculation. */
  createCodeToolbar(block) {
    const lang = MD.codeLanguage(block.raw);
    const options = CODE_LANGUAGES.map(([value, label]) =>
      '<option value="' + MD.escapeHtml(value) + '"' + (value === lang ? ' selected' : '') + '>'
      + MD.escapeHtml(label || value) + '</option>'
    );
    if (lang && !CODE_LANGUAGES.some(([value]) => value === lang)) {
      options.unshift('<option value="' + MD.escapeHtml(lang) + '" selected>'
        + MD.escapeHtml(lang) + '</option>');
    }
    const toolbar = document.createElement('div');
    toolbar.className = 'code-toolbar';
    toolbar.dataset.decorator = 'true';
    toolbar.setAttribute('contenteditable', 'false');
    toolbar.innerHTML = '<select class="code-lang-select" data-code-lang title="切换代码语言">'
      + options.join('') + '</select>'
      + '<button class="code-copy-btn" data-code-copy type="button" title="复制代码">复制</button>';
    return toolbar;
  }

  renderAll() {
    const frag = document.createDocumentFragment();
    this.blocks.forEach((b, i) => frag.appendChild(this.createBlockEl(b, i)));
    this.root.innerHTML = '';
    this.root.appendChild(frag);
  }

  /** Reuses unchanged block DOM nodes; rebuilds only the changed middle span. */
  renderDiff(prevBlocks, nextBlocks) {
    const minLen = Math.min(prevBlocks.length, nextBlocks.length);
    let start = 0;
    while (start < minLen && this.sameBlockDom(prevBlocks[start], nextBlocks[start])) start++;
    let endPrev = prevBlocks.length;
    let endNext = nextBlocks.length;
    while (endPrev > start && endNext > start && this.sameBlockDom(prevBlocks[endPrev - 1], nextBlocks[endNext - 1])) {
      endPrev--;
      endNext--;
    }
    const children = this.root.children;
    const anchor = children[endPrev] || null;
    const oldNodes = Array.prototype.slice.call(children, start, endPrev);
    const frag = document.createDocumentFragment();
    for (let i = start; i < endNext; i++) frag.appendChild(this.createBlockEl(nextBlocks[i], i));
    for (const old of oldNodes) {
      if (old.parentNode) old.parentNode.removeChild(old);
    }
    this.root.insertBefore(frag, anchor);
    for (let i = 0; i < nextBlocks.length; i++) this.root.children[i].dataset.index = String(i);
  }

  sameBlockDom(a, b) {
    return a.raw === b.raw && a.type === b.type && a.level === b.level;
  }

  renderBlock(index) {
    const el = this.root.children[index];
    const block = this.blocks[index];
    if (!el || !block) return;
    el.dataset.index = String(index);
    el.dataset.type = block.type;
    if (block.level) el.dataset.level = block.level;
    else delete el.dataset.level;
    el.innerHTML = MD.renderBlockInner(block.raw, block.type);
  }

  makeBlock(raw, fallbackType) {
    if (raw === '') return { type: fallbackType || 'blank', raw: '' };
    const info = MD.tableInfo(raw);
    if (info) return { type: 'table', raw, cols: info.cols, aligns: info.aligns };
    const type = MD.classifyLine(raw.split('\n')[0]).type;
    const block = { type, raw };
    const heading = raw.match(/^(#{1,6})[ \t]+/);
    if (type === 'heading' && heading) block.level = heading[1].length;
    return block;
  }

  replaceBlock(index, raw) {
    const block = this.makeBlock(raw);
    this.blocks[index] = block;
    this.refreshLinkDefs();
    this.renderBlock(index);
    return block.type;
  }

  readRaw(el, block) {
    if (block.type === 'blank') {
      return MD.domToText(el).replace(/^\n|\n$/g, '');
    }
    return MD.getBlockRaw(el, block.type);
  }

  blockIndex(el) {
    return Array.prototype.indexOf.call(this.root.children, el);
  }

  activeBlockEl() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return this.root.children[0] || null;
    const range = sel.getRangeAt(0);
    let node = range.startContainer;
    if (node === this.root) {
      return this.root.children[Math.min(range.startOffset, this.root.children.length - 1)] || null;
    }
    if (node.nodeType === Node.TEXT_NODE) node = node.parentNode;
    const el = node && node.nodeType === Node.ELEMENT_NODE ? node.closest('.block') : null;
    return el && this.root.contains(el) ? el : (this.root.children[0] || null);
  }

  updateActiveBlock() {
    const active = this.activeBlockEl();
    for (const el of this.root.children) {
      el.classList.toggle('active', el === active);
    }
  }

  selectionBounds(root) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return { start: 0, end: 0 };
    const range = sel.getRangeAt(0);
    const startRange = document.createRange();
    startRange.selectNodeContents(root);
    startRange.setEnd(range.startContainer, range.startOffset);
    const endRange = document.createRange();
    endRange.selectNodeContents(root);
    endRange.setEnd(range.endContainer, range.endOffset);
    return {
      start: MD.domToText(startRange.cloneContents()).length,
      end: MD.domToText(endRange.cloneContents()).length
    };
  }

  /** Document-wide selection offsets (newlines between blocks match getContent()). */
  globalSelectionBounds() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!this.root.contains(range.startContainer) || !this.root.contains(range.endContainer)) return null;
    const startRange = document.createRange();
    startRange.selectNodeContents(this.root);
    startRange.setEnd(range.startContainer, range.startOffset);
    const endRange = document.createRange();
    endRange.selectNodeContents(this.root);
    endRange.setEnd(range.endContainer, range.endOffset);
    return {
      start: MD.domToText(startRange.cloneContents()).length,
      end: MD.domToText(endRange.cloneContents()).length
    };
  }

  /** Deletes a non-collapsed selection, including ranges spanning multiple blocks. */
  deleteSelection() {
    const bounds = this.globalSelectionBounds();
    if (!bounds || bounds.start >= bounds.end) return false;
    this.replaceRange(bounds.start, bounds.end, '', bounds.start);
    return true;
  }

  /* ---------- Find-result highlighting (text-preserving DOM wrappers) ---------- */

  blockSegments(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    const segments = [];
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeType === Node.TEXT_NODE) segments.push({ node, len: node.nodeValue.length });
      else if (node.tagName === 'BR') segments.push({ node, len: 1 });
    }
    return segments;
  }

  clearHighlights() {
    const marks = this.root.querySelectorAll('mark.find-hit');
    if (!marks.length) return;
    const hadFocus = this.root.contains(document.activeElement);
    const caret = hadFocus ? this.globalCaretOffset() : 0;
    for (const mark of marks) {
      const parent = mark.parentNode;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
    }
    this.root.normalize();
    if (hadFocus) this.setGlobalCaret(Math.min(caret, this.getContent().length));
  }

  wrapTextRange(node, from, to, active) {
    let target = node;
    if (to < target.nodeValue.length) target.splitText(to);
    if (from > 0) target = target.splitText(from);
    const mark = document.createElement('mark');
    mark.className = active ? 'find-hit active' : 'find-hit';
    target.parentNode.insertBefore(mark, target);
    mark.appendChild(target);
  }

  highlightBlock(el, ranges, activeIndex) {
    let pos = 0;
    for (const seg of this.blockSegments(el)) {
      const segStart = pos;
      const segEnd = pos + seg.len;
      pos = segEnd;
      if (seg.node.nodeType !== Node.TEXT_NODE || seg.len === 0) continue;
      const hits = ranges
        .filter(r => r.end > segStart && r.start < segEnd)
        .map(r => ({
          from: Math.max(0, r.start - segStart),
          to: Math.min(seg.len, r.end - segStart),
          active: r.idx === activeIndex
        }))
        .filter(r => r.to > r.from)
        .sort((a, b) => b.from - a.from);
      for (const hit of hits) this.wrapTextRange(seg.node, hit.from, hit.to, hit.active);
    }
  }

  /** matches: [{ start, end }] in serialized document offsets. */
  highlightMatches(matches, activeIndex) {
    const hadFocus = this.root.contains(document.activeElement);
    const caret = hadFocus ? this.globalCaretOffset() : 0;
    this.clearHighlights();
    if (!matches || !matches.length) return;
    let blockStart = 0;
    for (let i = 0; i < this.blocks.length; i++) {
      const blockEnd = blockStart + this.blocks[i].raw.length;
      const el = this.root.children[i];
      const ranges = [];
      matches.forEach((m, idx) => {
        if (m.end > m.start && m.start < blockEnd && m.end > blockStart) {
          ranges.push({
            start: m.start - blockStart,
            end: Math.min(m.end, blockEnd) - blockStart,
            idx
          });
        }
      });
      if (ranges.length && el) this.highlightBlock(el, ranges, activeIndex);
      blockStart = blockEnd + 1;
    }
    if (hadFocus) this.setGlobalCaret(Math.min(caret, this.getContent().length));
    const active = this.root.querySelector('mark.find-hit.active');
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  tableRowTemplate(cols) {
    return '|' + '  |'.repeat(Math.max(1, cols || 1));
  }

  prefixLength(block) {
    if (!block || block.type === 'paragraph' || block.type === 'blank') return 0;
    const m = block.raw.match(/^([ \t]*#{1,6}[ \t]+|[ \t]*>[ \t]?|[ \t]*[-*+][ \t]+|[ \t]*\d+[.)][ \t]+|[ \t]*(`{3,}|~{3,})[ \t]*)/);
    return m ? m[1].length : 0;
  }

  globalCaretOffset() {
    const el = this.activeBlockEl();
    const idx = el ? this.blockIndex(el) : 0;
    let total = 0;
    for (let i = 0; i < idx; i++) total += this.blocks[i].raw.length + 1;
    return total + (el ? MD.getCaretOffset(el) : 0);
  }

  setGlobalCaret(offset) {
    let remaining = offset;
    for (let i = 0; i < this.blocks.length; i++) {
      const len = this.blocks[i].raw.length;
      if (remaining <= len || i === this.blocks.length - 1) {
        MD.setCaretOffset(this.root.children[i], Math.min(remaining, len));
        this.updateActiveBlock();
        return;
      }
      remaining -= len + 1; // consume block content and the joining newline
    }
  }

  emitChange() {
    this.invalidateContentCache();
    this.onChange(this.getContent(), {
      stats: this.getStats(),
      outline: this.getOutline()
    });
  }

  /* ---------- Event binding ---------- */

  bindEvents() {
    this.root.addEventListener('compositionstart', () => { this.isComposing = true; });
    this.root.addEventListener('compositionend', () => {
      this.isComposing = false;
      this.handleInput();
    });

    this.root.addEventListener('input', () => {
      if (!this.isComposing) this.handleInput();
    });

    this.root.addEventListener('keydown', (e) => this.handleKeyDown(e));
    this.root.addEventListener('paste', (e) => this.handlePaste(e));
    this.root.addEventListener('drop', (e) => this.handleDrop(e));
    this.root.addEventListener('dragover', (e) => {
      if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') !== -1) {
        e.preventDefault();
      }
    });
    this.root.addEventListener('click', (e) => this.handleClick(e));
    this.root.addEventListener('change', (e) => this.handleLanguageChange(e));
    this.root.addEventListener('focusin', () => this.updateActiveBlock());
    this.root.addEventListener('keyup', () => this.updateActiveBlock());
    this.root.addEventListener('mouseup', () => this.updateActiveBlock());
  }

  handleInput() {
    // The browser has already updated the DOM, while this.blocks still holds
    // the pre-keystroke source: capture that state as the undo baseline.
    this.mutate('typing', () => this.handleInputCore(), () => ({
      blocks: this.blocks.slice(),
      caret: this.globalCaretOffset()
    }));
  }

  handleInputCore() {
    const el = this.activeBlockEl();
    if (!el) {
      this.renderAll();
      this.updateActiveBlock();
      this.emitChange();
      return;
    }
    const idx = this.blockIndex(el);
    const offset = MD.getCaretOffset(el);
    const raw = this.readRaw(el, this.blocks[idx]);

    // Typing a GFM delimiter row directly under a single-line pipe header creates a table.
    if (idx > 0 && MD.isDelimiterRow(raw) && this.blocks[idx - 1].raw.includes('|')
      && !this.blocks[idx - 1].raw.includes('\n')) {
      const headerRaw = this.blocks[idx - 1].raw;
      const info = MD.tableInfo(headerRaw + '\n' + raw);
      if (info) {
        const newRow = '|' + '  |'.repeat(info.cols);
        const merged = headerRaw + '\n' + raw + '\n' + newRow;
        const blocks = this.blocks.slice();
        blocks.splice(idx - 1, 2, { type: 'table', raw: merged, cols: info.cols, aligns: info.aligns });
        this.blocks = blocks;
        this.renderAll();
        MD.setCaretOffset(this.root.children[idx - 1], merged.length - newRow.length + 2);
        this.updateActiveBlock();
        this.emitChange();
        return;
      }
    }

    this.replaceBlock(idx, raw);
    MD.setCaretOffset(this.root.children[idx], Math.min(offset, raw.length));
    this.updateActiveBlock();
    this.emitChange();
  }

  handleKeyDown(e) {
    if (this.isComposing || e.isComposing || e.keyCode === 229) return;

    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) { e.preventDefault(); this.undo(); return; }
      if (key === 'y' || (key === 'z' && e.shiftKey)) { e.preventDefault(); this.redo(); return; }
    }

    if (this.handleInlineShortcut(e)) return;

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      this.mutate('structural', () => this.handleEnter());
      return;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      if (this.deleteSelection()) { e.preventDefault(); return; }
      if (e.key === 'Backspace') this.mutate('structural', () => this.handleBackspace(e));
      else this.mutate('structural', () => this.handleDelete(e));
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      this.mutate('structural', () => this.handleTab(e.shiftKey));
      return;
    }
    if (e.key === ' ' && !mod && !e.altKey) {
      if (this.mutate('structural', () => this.handleSpaceAutoConvert(e))) return;
    }
  }

  insertBlocksAt(index, newBlocks) {
    this.blocks.splice(index, 0, ...newBlocks);
    this.renderAll();
  }

  setBlocksAndCaret(blocks, targetIndex, targetOffset) {
    this.blocks = blocks.length ? blocks : [{ type: 'blank', raw: '' }];
    this.refreshLinkDefs();
    this.renderAll();
    const el = this.root.children[Math.min(targetIndex, this.blocks.length - 1)];
    if (el) MD.setCaretOffset(el, Math.max(0, targetOffset));
    this.updateActiveBlock();
    this.emitChange();
  }

  /** Wraps a selection with paired markers when the user types an opening delimiter. */
  handleInlineShortcut(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const pairs = {
      '*': ['**', '**'],
      '`': ['`', '`'],
      '~': ['~~', '~~'],
      '[': ['[', ']'],
      '(': ['(', ')']
    };
    const pair = pairs[e.key];
    if (!pair) return false;
    const bounds = this.globalSelectionBounds();
    if (!bounds || bounds.start >= bounds.end) return false;
    e.preventDefault();
    const doc = this.getContent();
    const inner = doc.slice(bounds.start, bounds.end);
    const replacement = pair[0] + inner + pair[1];
    this.replaceRange(bounds.start, bounds.end, replacement, bounds.start + replacement.length);
    return true;
  }

  handleEnter() {
    const el = this.activeBlockEl();
    if (!el) {
      this.insertBlocksAt(0, [{ type: 'blank', raw: '' }, { type: 'blank', raw: '' }]);
      MD.setCaretOffset(this.root.children[1], 0);
      this.updateActiveBlock();
      this.emitChange();
      return;
    }

    const idx = this.blockIndex(el);
    const block = this.blocks[idx];
    const offset = MD.getCaretOffset(el);
    const raw = this.readRaw(el, block);
    const before = raw.slice(0, offset);
    const after = raw.slice(offset);

    // Code block: Enter inside inserts a newline and keeps the current indentation;
    // Enter at the closing fence exits.
    if (block.type === 'code') {
      const lines = raw.split('\n');
      const lastLine = lines[lines.length - 1];
      const caretOnClosingFence = lines.length > 1
        && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(lastLine)
        && offset >= raw.length - lastLine.length;
      if (caretOnClosingFence) {
        this.insertBlocksAt(idx + 1, [{ type: 'blank', raw: '' }]);
        MD.setCaretOffset(this.root.children[idx + 1], 0);
        this.updateActiveBlock();
        this.emitChange();
      } else {
        const lineStart = before.lastIndexOf('\n') + 1;
        const lineBefore = before.slice(lineStart);
        const indent = (lineBefore.match(/^[ \t]*/) || [''])[0];
        const nextRaw = before + '\n' + indent + after;
        const caret = offset + 1 + indent.length;
        this.blocks[idx] = { ...block, raw: nextRaw };
        this.renderBlock(idx);
        MD.setCaretOffset(this.root.children[idx], caret);
        this.updateActiveBlock();
        this.emitChange();
      }
      return;
    }

    // Table: Enter adds a row below the current one; an empty row exits the table.
    if (block.type === 'table') {
      const cols = block.cols || 1;
      const nextBreak = raw.indexOf('\n', offset);
      const lineEnd = nextBreak === -1 ? raw.length : nextBreak;
      const lineStart = raw.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
      const currentLine = raw.slice(lineStart, lineEnd);
      const cells = MD.tokenizeTableRow(currentLine).filter(t => !t.mark);
      const isEmptyRow = cells.length > 0 && cells.every(t => t.text.trim() === '');

      if (isEmptyRow) {
        const prefix = raw.slice(0, lineStart);
        const suffix = raw.slice(lineEnd + 1);
        const remaining = [prefix, suffix].filter(Boolean).join('\n');
        const blocks = this.blocks.slice();
        const replacements = [];
        if (remaining) replacements.push(this.makeBlock(remaining));
        replacements.push({ type: 'blank', raw: '' });
        blocks.splice(idx, 1, ...replacements);
        this.setBlocksAndCaret(blocks, idx + (remaining ? 1 : 0), 0);
        return;
      }

      const newRow = this.tableRowTemplate(cols);
      const nextRaw = raw.slice(0, lineEnd) + '\n' + newRow + raw.slice(lineEnd);
      this.blocks[idx] = this.makeBlock(nextRaw);
      this.renderBlock(idx);
      MD.setCaretOffset(this.root.children[idx], lineEnd + 3);
      this.updateActiveBlock();
      this.emitChange();
      return;
    }

    // Heading: Enter on an empty heading cancels it, otherwise starts a paragraph below.
    if (block.type === 'heading') {
      if (/^#{1,6}[ \t]*$/.test(before)) {
        this.replaceBlock(idx, after);
        MD.setCaretOffset(this.root.children[idx], 0);
        this.updateActiveBlock();
        this.emitChange();
      } else {
        const kept = before || '';
        const keptType = kept === '' ? 'blank' : 'heading';
        const next = this.classifyRaw(after, 'paragraph');
        this.setBlocksAndCaret(
          this.withReplaced(idx, [{ type: keptType, raw: kept }, next]),
          idx + 1,
          this.prefixLength(next)
        );
      }
      return;
    }

    // Quote and list: continue the structure; empty item exits it.
    if (block.type === 'quote' || block.type === 'ul' || block.type === 'ol') {
      const lineStart = before.lastIndexOf('\n') + 1;
      const lineBefore = before.slice(lineStart);
      const firstRest = after.split('\n')[0];
      const tail = after.includes('\n') ? after.slice(after.indexOf('\n')) : '';
      const prefixPattern = block.type === 'quote'
        ? /^([ \t]*>[ \t]?)(.*)$/
        : block.type === 'ul'
          ? /^([ \t]*[-*+][ \t]+)(.*)$/
          : /^([ \t]*\d+[.)][ \t]+)(.*)$/;
      const m = lineBefore.match(prefixPattern);

      if (m && m[2].trim() === '') {
        const removedLine = before.slice(0, lineStart) + firstRest + tail;
        const updated = removedLine === ''
          ? null
          : { type: block.type, raw: removedLine };
        const blocks = this.blocks.slice();
        if (updated) blocks[idx] = updated;
        else blocks.splice(idx, 1);
        const insertAt = updated ? idx + 1 : idx;
        blocks.splice(insertAt, 0, { type: 'blank', raw: '' });
        this.setBlocksAndCaret(blocks, insertAt, 0);
        return;
      }

      const nextPrefix = this.nextContinuationPrefix(raw, block.type, lineStart, lineBefore);
      const nextRaw = before + '\n' + nextPrefix + firstRest + tail;
      this.blocks[idx] = { ...block, raw: nextRaw };
      this.renderBlock(idx);
      MD.setCaretOffset(this.root.children[idx], offset + 1 + nextPrefix.length);
      this.updateActiveBlock();
      this.emitChange();
      return;
    }

    // Blank line: Enter creates another blank line.
    if (block.type === 'blank') {
      this.insertBlocksAt(idx + 1, [{ type: 'blank', raw: '' }]);
      MD.setCaretOffset(this.root.children[idx + 1], 0);
      this.updateActiveBlock();
      this.emitChange();
      return;
    }

    // Paragraph: split into two blocks.
    const left = this.classifyRaw(before, 'blank');
    const right = this.classifyRaw(after, 'paragraph');
    this.setBlocksAndCaret(
      this.withReplaced(idx, [left, right]),
      idx + 1,
      this.prefixLength(right)
    );
  }

  nextContinuationPrefix(raw, type, lineStart, lineBefore) {
    if (type === 'quote') {
      const indentMatch = lineBefore.match(/^[ \t]*/);
      return (indentMatch ? indentMatch[0] : '') + '> ';
    }
    const lines = raw.slice(0, lineStart).split('\n');
    const currentMatch = lineBefore.match(/^([ \t]*)([-*+])[ \t]+|^([ \t]*)(\d+)([.)])[ \t]+/);
    if (!currentMatch) return type === 'ul' ? '- ' : '1. ';
    const indent = currentMatch[1] !== undefined ? currentMatch[1] : currentMatch[3];
    if (type === 'ul') return indent + (currentMatch[2] || '-') + ' ';
    const number = parseInt(currentMatch[4] || '1', 10) + 1;
    const dot = currentMatch[5] || '.';
    // Count preceding consecutive ordered list items for accurate numbering.
    let ordinal = 1;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (/^[ \t]*\d+[.)][ \t]+/.test(lines[i])) ordinal++;
      else break;
    }
    return indent + (lines.length ? ordinal : number) + dot + ' ';
  }

  classifyRaw(raw, emptyType) {
    return this.makeBlock(raw, emptyType);
  }

  withReplaced(index, replacements) {
    const blocks = this.blocks.slice();
    blocks.splice(index, 1, ...replacements);
    return blocks;
  }

  handleBackspace(e) {
    const el = this.activeBlockEl();
    if (!el) return;
    const idx = this.blockIndex(el);
    const block = this.blocks[idx];
    const offset = MD.getCaretOffset(el);
    if (offset > 0) return;

    const raw = this.readRaw(el, block);
    const prefix = raw.match(/^([ \t]*#{1,6}[ \t]+|[ \t]*>[ \t]?|[ \t]*[-*+][ \t]+|[ \t]*\d+[.)][ \t]+)/);
    if (prefix) {
      e.preventDefault();
      this.replaceBlock(idx, raw.slice(prefix[1].length));
      MD.setCaretOffset(this.root.children[idx], 0);
      this.updateActiveBlock();
      this.emitChange();
      return;
    }
    if (idx === 0) return; // Nothing before the first block: do not swallow the key.

    e.preventDefault();
    const prev = this.blocks[idx - 1];
    const prevRaw = prev.raw;
    if (prevRaw === '' && raw === '') {
      const blocks = this.blocks.slice();
      blocks.splice(idx - 1, 1);
      this.setBlocksAndCaret(blocks, idx - 1, 0);
      return;
    }
    const separator = prevRaw && raw ? '\n' : '';
    const merged = prevRaw + separator + raw;
    const blocks = this.blocks.slice();
    blocks.splice(idx - 1, 2, this.classifyRaw(merged, 'blank'));
    this.setBlocksAndCaret(blocks, idx - 1, prevRaw.length + separator.length);
  }

  handleDelete(e) {
    const el = this.activeBlockEl();
    if (!el) return;
    const idx = this.blockIndex(el);
    if (idx >= this.blocks.length - 1) return;
    const currentRaw = this.readRaw(el, this.blocks[idx]);
    if (MD.getCaretOffset(el) < currentRaw.length) return;

    e.preventDefault();
    const nextRaw = this.blocks[idx + 1].raw;
    const separator = currentRaw && nextRaw ? '\n' : '';
    const merged = currentRaw + separator + nextRaw;
    const blocks = this.blocks.slice();
    blocks.splice(idx, 2, this.classifyRaw(merged, 'blank'));
    this.setBlocksAndCaret(blocks, idx, currentRaw.length + separator.length);
  }

  handleTab(shift) {
    const el = this.activeBlockEl();
    if (!el) return;
    const idx = this.blockIndex(el);
    const raw = this.readRaw(el, this.blocks[idx]);
    const offset = MD.getCaretOffset(el);

    if (this.blocks[idx].type === 'code') {
      this.shiftCodeLines(idx, raw, offset, !!shift);
      return;
    }

    if (this.blocks[idx].type === 'table') {
      if (shift) {
        const lineStart = raw.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
        const prevPipe = raw.lastIndexOf('|', Math.max(lineStart, offset - 2));
        if (prevPipe !== -1 && prevPipe >= lineStart) {
          MD.setCaretOffset(el, prevPipe + 1);
          this.updateActiveBlock();
        }
        return;
      }
      const lineStart = raw.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
      const lineEnd = raw.indexOf('\n', offset) === -1 ? raw.length : raw.indexOf('\n', offset);
      const currentLine = raw.slice(lineStart, lineEnd);
      const nextPipe = currentLine.indexOf('|', offset - lineStart);
      if (nextPipe !== -1) {
        MD.setCaretOffset(el, lineStart + nextPipe + 2);
        this.updateActiveBlock();
        return;
      }
      const cols = this.blocks[idx].cols || 1;
      const newRow = this.tableRowTemplate(cols);
      const nextRaw = raw.slice(0, lineEnd) + '\n' + newRow + raw.slice(lineEnd);
      this.blocks[idx] = this.makeBlock(nextRaw);
      this.renderBlock(idx);
      MD.setCaretOffset(this.root.children[idx], lineEnd + 3);
      this.updateActiveBlock();
      this.emitChange();
      return;
    }

    if (this.blocks[idx].type === 'ul' || this.blocks[idx].type === 'ol') {
      const lineStart = raw.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
      const nextRaw = raw.slice(0, lineStart) + '  ' + raw.slice(lineStart);
      this.replaceBlock(idx, nextRaw);
      MD.setCaretOffset(this.root.children[idx], offset + 2);
      this.updateActiveBlock();
      this.emitChange();
      return;
    }

    const nextRaw = raw.slice(0, offset) + '  ' + raw.slice(offset);
    this.replaceBlock(idx, nextRaw);
    MD.setCaretOffset(this.root.children[idx], offset + 2);
    this.updateActiveBlock();
    this.emitChange();
  }

  /** Tab indents the current code line (or selection block); Shift+Tab unindents it. */
  shiftCodeLines(idx, raw, offset, unindent) {
    const lines = raw.split('\n');
    const lineIndex = raw.slice(0, offset).split('\n').length - 1;
    const target = lines[lineIndex];
    if (target === undefined) return;
    if (!unindent) {
      lines[lineIndex] = '  ' + target;
    } else if (target.startsWith('  ')) {
      lines[lineIndex] = target.slice(2);
    } else if (target.startsWith('\t')) {
      lines[lineIndex] = target.slice(1);
    } else if (target.startsWith(' ')) {
      lines[lineIndex] = target.slice(1);
    }
    const nextRaw = lines.join('\n');
    if (nextRaw === raw) return;
    const delta = (lines[lineIndex].length - target.length);
    this.blocks[idx] = this.makeBlock(nextRaw);
    this.renderBlock(idx);
    MD.setCaretOffset(this.root.children[idx], Math.max(0, offset + (unindent ? Math.min(0, delta) : 2)));
    this.updateActiveBlock();
    this.emitChange();
  }

  /** Returns true when the space was consumed to create Markdown syntax. */
  handleSpaceAutoConvert(e) {
    const el = this.activeBlockEl();
    if (!el) return false;
    const idx = this.blockIndex(el);
    const block = this.blocks[idx];
    if (block.type === 'code') return false;

    const raw = this.readRaw(el, block);
    const offset = MD.getCaretOffset(el);
    const before = raw.slice(0, offset);
    const after = raw.slice(offset);
    const lineStart = before.lastIndexOf('\n') + 1;
    const lineBefore = before.slice(lineStart);
    if (lineStart !== 0) return false;

    let matched = false;
    if (/^#{1,6}$/.test(lineBefore)) matched = true;
    else if (/^(>|[-*+]|\d+[.)])$/.test(lineBefore)) matched = true;
    else if (/^(`{3,}|~{3,})$/.test(lineBefore)) matched = true;

    if (!matched) return false;

    e.preventDefault();
    let nextRaw = before + ' ' + after;
    let type = MD.classifyLine(nextRaw.split('\n')[0]).type;
    if (type === 'code' && !nextRaw.includes('\n')) nextRaw += '\n```';
    this.blocks[idx] = { type, raw: nextRaw };
    this.renderBlock(idx);
    MD.setCaretOffset(this.root.children[idx], offset + 1);
    this.updateActiveBlock();
    this.emitChange();
    return true;
  }

  handlePaste(e) {
    const cd = e.clipboardData || window.clipboardData;
    const files = cd && cd.files ? Array.from(cd.files).filter(f => /^image\//i.test(f.type)) : [];
    if (files.length) {
      e.preventDefault();
      this.importImages(files);
      return;
    }
    e.preventDefault();
    const text = (cd ? cd.getData('text/plain') : '').replace(/\r\n/g, '\n');
    if (!text) {
      // Some sources put only a bitmap on the clipboard: ask the OS clipboard.
      if (this.onClipboardImage) this.onClipboardImage();
      return;
    }
    this.mutate('structural', () => {
      const offset = this.globalCaretOffset();
      const doc = this.getContent();
      const next = doc.slice(0, offset) + text + doc.slice(offset);
      this.setContent(next, { resetHistory: false });
      this.setGlobalCaret(offset + text.length);
      this.emitChange();
    });
  }

  /** Imports image files through the app-provided handler and inserts Markdown at the caret. */
  importImages(files) {
    if (!this.onImageImport) return;
    Promise.resolve(this.onImageImport(files)).then(results => {
      const images = (results || []).filter(Boolean);
      if (!images.length) return;
      const snippet = images.map(r => '![' + (r.name || '') + '](' + r.path + ')').join('\n');
      const offset = this.globalCaretOffset();
      const doc = this.getContent();
      const prefix = doc && offset > 0 && doc[offset - 1] !== '\n' ? '\n' : '';
      const insertion = prefix + snippet + '\n';
      const next = doc.slice(0, offset) + insertion + doc.slice(offset);
      this.mutate('structural', () => {
        this.setContent(next, { resetHistory: false });
        this.setGlobalCaret(offset + insertion.length);
        this.emitChange();
      });
    });
  }

  handleDrop(e) {
    const dt = e.dataTransfer;
    if (!dt || !dt.files || !dt.files.length) return;
    const files = Array.from(dt.files).filter(f => /^image\//i.test(f.type));
    if (!files.length) return;
    e.preventDefault();
    this.importImages(files);
  }

  handleLanguageChange(e) {
    const select = e.target;
    if (!select || !select.matches || !select.matches('[data-code-lang]')) return;
    const blockEl = select.closest('.block');
    if (!blockEl) return;
    const idx = this.blockIndex(blockEl);
    if (idx < 0 || !this.blocks[idx] || this.blocks[idx].type !== 'code') return;
    const lines = this.blocks[idx].raw.split('\n');
    const fence = lines[0].match(/^([ \t]*)(`{3,}|~{3,})[ \t]*([^\s]*)(.*)$/);
    if (!fence) return;
    const lang = select.value;
    const extra = fence[4].trim();
    const info = lang ? (lang + (extra ? ' ' + extra : '')) : extra;
    const head = fence[1] + fence[2] + (info ? (lang ? '' : ' ') + info : '');
    const nextRaw = [head].concat(lines.slice(1)).join('\n');
    const caret = MD.getCaretOffset(blockEl);
    this.mutate('structural', () => {
      this.replaceBlock(idx, nextRaw);
      MD.setCaretOffset(this.root.children[idx], Math.min(caret, nextRaw.length));
      this.updateActiveBlock();
      this.emitChange();
    });
  }

  handleCopyCode(e) {
    const btn = e.target.closest && e.target.closest('[data-code-copy]');
    if (!btn) return false;
    e.preventDefault();
    e.stopPropagation();
    const blockEl = btn.closest('.block');
    const idx = blockEl ? this.blockIndex(blockEl) : -1;
    const block = idx >= 0 ? this.blocks[idx] : null;
    if (!block || block.type !== 'code') return true;
    const lines = block.raw.split('\n');
    const hasClosing = lines.length > 1
      && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(lines[lines.length - 1]);
    const code = lines.slice(1, hasClosing ? -1 : undefined).join('\n');

    const feedback = (copied) => {
      const label = copied ? '已复制' : '复制失败';
      btn.textContent = label;
      setTimeout(() => { if (btn.isConnected) btn.textContent = '复制'; }, 1200);
    };
    const fallback = () => {
      const ta = document.createElement('textarea');
      ta.value = code;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) {}
      document.body.removeChild(ta);
      feedback(ok);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(() => feedback(true), fallback);
    } else {
      fallback();
    }
    return true;
  }

  handleClick(e) {
    if (this.handleCopyCode(e)) return;
    if (this.handleTaskToggle(e)) return;
    if (this.handleFootnoteClick(e)) return;
    const link = e.target.closest && e.target.closest('a.md-link');
    if (!link) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const url = link.dataset.url || link.getAttribute('href');
      if (window.api && url) window.api.openExternal(url);
    }
    this.updateActiveBlock();
  }

  /** Toggles a task-list checkbox by rewriting the source marker and pushing an undo step. */
  handleTaskToggle(e) {
    const box = e.target && e.target.closest ? e.target.closest('[data-task-box]') : null;
    if (!box) return false;
    e.preventDefault();
    const blockEl = box.closest('.block');
    const idx = blockEl ? this.blockIndex(blockEl) : -1;
    if (idx < 0) return true;
    const boxes = Array.prototype.slice.call(blockEl.querySelectorAll('[data-task-box]'));
    const boxIndex = boxes.indexOf(box);
    const lines = this.blocks[idx].raw.split('\n');
    let seen = 0;
    let targetLine = -1;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^([ \t]*[-*+][ \t]+)\[([ xX])\](?=[ \t]|$)/);
      if (!m) continue;
      if (seen === boxIndex) { targetLine = i; break; }
      seen++;
    }
    if (targetLine === -1) return true;
    const m = lines[targetLine].match(/^([ \t]*[-*+][ \t]+)\[([ xX])\](?=[ \t]|$)/);
    lines[targetLine] = m[1] + (m[2] === ' ' ? '[x]' : '[ ]') + lines[targetLine].slice(m[0].length);
    const nextRaw = lines.join('\n');
    if (nextRaw === this.blocks[idx].raw) return true;
    this.mutate('structural', () => {
      this.replaceBlock(idx, nextRaw);
      this.updateActiveBlock();
      this.emitChange();
    });
    return true;
  }

  /** Footnote reference: jumps to its `[^id]: ...` definition block when one exists. */
  handleFootnoteClick(e) {
    const ref = e.target && e.target.closest ? e.target.closest('.md-footnote-ref') : null;
    if (!ref) return false;
    e.preventDefault();
    const id = (ref.dataset.footnoteId || '').trim();
    if (!id) return true;
    for (let i = 0; i < this.blocks.length; i++) {
      const raw = this.blocks[i].raw;
      if (raw.startsWith('[^' + id + ']:') || raw.includes('\n[^' + id + ']:')) {
        const el = this.root.children[i];
        if (el) {
          el.scrollIntoView({ block: 'center', behavior: 'smooth' });
          MD.setCaretOffset(el, this.prefixLength(this.blocks[i]));
          this.updateActiveBlock();
        }
        break;
      }
    }
    return true;
  }
};

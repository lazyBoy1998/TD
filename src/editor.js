'use strict';

/**
 * WYSIWYG Markdown editor built on a single contenteditable surface.
 * Each line-group is a `.block` whose textContent is its exact Markdown source;
 * MD.renderBlockInner() only changes presentation, never the characters.
 */
window.Editor = class Editor {
  constructor(root, onChange) {
    this.root = root;
    this.onChange = onChange || (() => {});
    this.blocks = [{ type: 'blank', raw: '' }];
    this.isComposing = false;
    this.bindEvents();
  }

  /* ---------- Public API ---------- */

  setContent(text) {
    this.blocks = MD.parseBlocks(text);
    if (this.blocks.length === 0) this.blocks.push({ type: 'blank', raw: '' });
    this.renderAll();
    this.updateActiveBlock();
  }

  getContent() {
    return MD.serializeBlocks(this.blocks);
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
  }

  insertLink() {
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
  }

  /* ---------- DOM helpers ---------- */

  renderAll() {
    this.root.innerHTML = this.blocks
      .map((b, i) => '<div class="block" data-index="' + i + '" data-type="' + b.type + '"'
        + (b.level ? ' data-level="' + b.level + '"' : '') + '>'
        + MD.renderBlockInner(b.raw, b.type) + '</div>')
      .join('');
  }

  renderBlock(index) {
    const el = this.root.children[index];
    const block = this.blocks[index];
    if (!el || !block) return;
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
    this.root.addEventListener('click', (e) => this.handleClick(e));
    this.root.addEventListener('focusin', () => this.updateActiveBlock());
    this.root.addEventListener('keyup', () => this.updateActiveBlock());
    this.root.addEventListener('mouseup', () => this.updateActiveBlock());
  }

  handleInput() {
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

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      this.handleEnter();
      return;
    }
    if (e.key === 'Backspace') {
      this.handleBackspace(e);
      return;
    }
    if (e.key === 'Delete') {
      this.handleDelete(e);
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      this.handleTab();
      return;
    }
    if (e.key === ' ' && !mod && !e.altKey) {
      if (this.handleSpaceAutoConvert(e)) return;
    }
  }

  insertBlocksAt(index, newBlocks) {
    this.blocks.splice(index, 0, ...newBlocks);
    this.renderAll();
  }

  setBlocksAndCaret(blocks, targetIndex, targetOffset) {
    this.blocks = blocks.length ? blocks : [{ type: 'blank', raw: '' }];
    this.renderAll();
    const el = this.root.children[Math.min(targetIndex, this.blocks.length - 1)];
    if (el) MD.setCaretOffset(el, Math.max(0, targetOffset));
    this.updateActiveBlock();
    this.emitChange();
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

    // Code block: Enter inside inserts a newline; Enter at the closing fence exits.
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
        const nextRaw = before + '\n' + after;
        this.blocks[idx] = { ...block, raw: nextRaw };
        this.renderBlock(idx);
        MD.setCaretOffset(this.root.children[idx], offset + 1);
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

    e.preventDefault();
    const raw = this.readRaw(el, block);
    const prefix = raw.match(/^([ \t]*#{1,6}[ \t]+|[ \t]*>[ \t]?|[ \t]*[-*+][ \t]+|[ \t]*\d+[.)][ \t]+)/);
    if (prefix) {
      this.replaceBlock(idx, raw.slice(prefix[1].length));
      MD.setCaretOffset(this.root.children[idx], 0);
      this.updateActiveBlock();
      this.emitChange();
      return;
    }
    if (idx === 0) return;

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

  handleTab() {
    const el = this.activeBlockEl();
    if (!el) return;
    const idx = this.blockIndex(el);
    const raw = this.readRaw(el, this.blocks[idx]);
    const offset = MD.getCaretOffset(el);

    if (this.blocks[idx].type === 'table') {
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
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text/plain').replace(/\r\n/g, '\n');
    if (!text) return;
    const offset = this.globalCaretOffset();
    const doc = this.getContent();
    const next = doc.slice(0, offset) + text + doc.slice(offset);
    this.setContent(next);
    this.setGlobalCaret(offset + text.length);
    this.emitChange();
  }

  handleClick(e) {
    const link = e.target.closest && e.target.closest('a.md-link');
    if (!link) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const url = link.dataset.url || link.getAttribute('href');
      if (window.api && url) window.api.openExternal(url);
    }
    this.updateActiveBlock();
  }
};

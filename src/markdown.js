'use strict';

/**
 * Markdown kernel for a WYSIWYG editor.
 *
 * Core invariant: for any rendered block element, `domToText(el)` equals the
 * original Markdown source string of that block. Syntax delimiters live in
 * `<span class="md-mark">` text nodes, so they can be hidden visually while
 * remaining editable and preserving exact round-trip serialization.
 */
window.MD = (function () {
  let baseDir = '';
  let linkDefs = {};

  function setBaseDir(dir) {
    baseDir = dir || '';
  }

  /* ---------- Reference link / footnote definitions ---------- */

  function setLinkDefs(defs) {
    linkDefs = defs || {};
  }

  /** Scans block sources for `[id]: url` definitions (footnote defs are skipped). */
  function collectLinkDefs(blocks) {
    const defs = {};
    for (const block of blocks) {
      if (!block || !block.raw || block.type === 'code' || block.raw.indexOf(']:') === -1) continue;
      for (const line of block.raw.split('\n')) {
        const m = line.match(/^[ \t]*\[([^\[\]\n]+)\]:[ \t]*<?([^\s>]+)>?/);
        if (!m) continue;
        const id = m[1].trim().toLowerCase();
        if (!id || id.startsWith('^')) continue;
        if (!Object.prototype.hasOwnProperty.call(defs, id)) defs[id] = m[2];
      }
    }
    return defs;
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function mark(text) {
    return '<span class="md-mark">' + escapeHtml(text) + '</span>';
  }

  function safeUrl(url) {
    const trimmed = String(url || '').trim();
    if (/^(javascript|vbscript|data:text\/html)/i.test(trimmed)) return '';
    return trimmed;
  }

  function resolveAsset(url) {
    const clean = safeUrl(url);
    if (!clean) return '';
    if (/^(https?:|data:|file:|mailto:)/i.test(clean)) return clean;
    if (!baseDir) return clean;
    const dir = baseDir.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!dir) return clean;
    const joined = dir + '/' + clean.replace(/^\/+/, '');
    const encoded = joined.replace(/\s/g, '%20').replace(/#/g, '%23').replace(/\?/g, '%3F');
    return (joined.startsWith('/') ? 'file://' : 'file:///') + encoded;
  }

  function parseLinkAt(text, bracketIndex) {
    let depth = 1;
    let i = bracketIndex + 1;
    while (i < text.length && depth > 0) {
      if (text[i] === '\\') { i += 2; continue; }
      if (text[i] === '[') depth++;
      else if (text[i] === ']') depth--;
      i++;
    }
    if (depth !== 0 || text[i] !== '(') return null;
    const label = text.slice(bracketIndex + 1, i - 1);
    let p = i + 1;
    let parenDepth = 1;
    while (p < text.length && parenDepth > 0) {
      if (text[p] === '\\') { p += 2; continue; }
      if (text[p] === '(') parenDepth++;
      else if (text[p] === ')') parenDepth--;
      p++;
    }
    if (parenDepth !== 0) return null;
    const url = text.slice(i + 1, p - 1);
    return { label, url, end: p };
  }

  /** Parses `[label][id]` / `[label][]` reference links; returns null when not a reference form. */
  function parseRefLinkAt(text, bracketIndex) {
    let depth = 1;
    let i = bracketIndex + 1;
    while (i < text.length && depth > 0) {
      if (text[i] === '\\') { i += 2; continue; }
      if (text[i] === '[') depth++;
      else if (text[i] === ']') depth--;
      i++;
    }
    if (depth !== 0 || text[i] !== '[') return null;
    const label = text.slice(bracketIndex + 1, i - 1);
    const close = text.indexOf(']', i + 1);
    if (close === -1 || text.slice(i + 1, close).includes('[')) return null;
    return { label, id: text.slice(i + 1, close), end: close + 1 };
  }

  /** Parses `[label][id]` / `[label][]` reference links; null when not a reference form. */
  function parseRefLinkAt(text, bracketIndex) {
    let depth = 1;
    let i = bracketIndex + 1;
    while (i < text.length && depth > 0) {
      if (text[i] === '\\') { i += 2; continue; }
      if (text[i] === '[') depth++;
      else if (text[i] === ']') depth--;
      i++;
    }
    if (depth !== 0 || text[i] !== '[') return null;
    const label = text.slice(bracketIndex + 1, i - 1);
    const close = text.indexOf(']', i + 1);
    if (close === -1 || text.slice(i + 1, close).includes('[')) return null;
    return { label, id: text.slice(i + 1, close), end: close + 1 };
  }

  function tryWrapped(text, i, open, tag, inline) {
    if (!text.startsWith(open, i)) return null;
    const start = i + open.length;
    if (start >= text.length || /\s/.test(text[start])) return null;
    const close = text.indexOf(open, start);
    if (close <= start) return null;
    const inner = text.slice(start, close);
    if (!inner.trim() || /\s$/.test(inner) || inner.includes('\n')) return null;
    return {
      html: mark(open) + '<' + tag + '>' + inline(inner) + '</' + tag + '>' + mark(open),
      end: close + open.length
    };
  }

  function renderInline(text) {
    let out = '';
    let i = 0;
    const n = text.length;

    while (i < n) {
      const ch = text[i];

      if (ch === '\n') {
        out += '<br>';
        i++;
        continue;
      }

      if (ch === '\\' && i + 1 < n) {
        out += mark('\\') + escapeHtml(text[i + 1]);
        i += 2;
        continue;
      }

      if (ch === '`') {
        let j = i;
        while (j < n && text[j] === '`') j++;
        const ticks = text.slice(i, j);
        const close = text.indexOf(ticks, j);
        if (close !== -1) {
          const content = text.slice(j, close);
          if (content.trim() && !content.includes('\n')) {
            out += mark(ticks) + '<code>' + escapeHtml(content) + '</code>' + mark(ticks);
            i = close + ticks.length;
            continue;
          }
        }
      }

      if (ch === '[' && text[i + 1] === '^') {
        const close = text.indexOf(']', i + 2);
        if (close > i + 2 && text.slice(i + 2, close).trim()) {
          const id = text.slice(i + 2, close).trim();
          // Everything visible is a decorator; the literal "[^id]" stays in the hidden
          // md-mark span so domToText() returns the original source unchanged.
          out += '<sup class="md-footnote-ref" data-footnote-id="' + escapeHtml(id) + '">'
            + '<span class="md-mark">[^' + escapeHtml(id) + ']</span></sup>';
          i = close + 1;
          continue;
        }
      }

      if (ch === '!' && text[i + 1] === '[') {
        const link = parseLinkAt(text, i + 1);
        if (link) {
          const src = escapeHtml(resolveAsset(link.url));
          out += mark('![')
            + '<span class="md-img-label">' + escapeHtml(link.label) + '</span>'
            + '<img class="md-img" src="' + src + '" alt="' + escapeHtml(link.label) + '">'
            + mark('](' + link.url + ')');
          i = link.end;
          continue;
        }
      }

      if (ch === '[') {
        const link = parseLinkAt(text, i);
        if (link) {
          const href = escapeHtml(resolveAsset(link.url));
          out += mark('[')
            + '<a class="md-link" href="' + href + '" data-url="' + escapeHtml(link.url) + '">'
            + escapeHtml(link.label) + '</a>'
            + mark('](' + link.url + ')');
          i = link.end;
          continue;
        }
      }

      if (ch === '[') {
        const ref = parseRefLinkAt(text, i);
        if (ref) {
          const defId = (ref.id || ref.label).trim().toLowerCase();
          const defUrl = linkDefs[defId];
          if (defUrl !== undefined) {
            const href = escapeHtml(resolveAsset(defUrl));
            out += mark('[')
              + '<a class="md-link" href="' + href + '" data-url="' + escapeHtml(defUrl) + '">'
              + escapeHtml(ref.label) + '</a>'
              + mark('][' + ref.id + ']');
            i = ref.end;
            continue;
          }
        }
      }

      const wrappers = [
        ['**', 'strong'],
        ['__', 'strong'],
        ['~~', 'del'],
        ['*', 'em'],
        ['_', 'em']
      ];
      let matched = false;
      for (const [open, tag] of wrappers) {
        if (open === '_' && i > 0 && /[\w\u4e00-\u9fa5]/.test(text[i - 1])) continue;
        const result = tryWrapped(text, i, open, tag, renderInline);
        if (result) {
          out += result.html;
          i = result.end;
          matched = true;
          break;
        }
      }
      if (matched) continue;

      out += escapeHtml(ch);
      i++;
    }
    return out;
  }

  const PATTERNS = {
    fence: /^([ \t]*)(`{3,}|~{3,})(.*)$/,
    heading: /^(#{1,6})([ \t]+)(.*)$/,
    hr: /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/,
    quote: /^[ \t]*>[ \t]?/,
    ul: /^[ \t]*[-*+][ \t]+/,
    ol: /^[ \t]*\d+[.)][ \t]+/
  };

  function classifyLine(line) {
    if (PATTERNS.fence.test(line)) return { type: 'code' };
    const heading = line.match(PATTERNS.heading);
    if (heading) return { type: 'heading', level: heading[1].length };
    if (PATTERNS.hr.test(line)) return { type: 'hr' };
    if (PATTERNS.quote.test(line)) return { type: 'quote' };
    if (PATTERNS.ul.test(line)) return { type: 'ul' };
    if (PATTERNS.ol.test(line)) return { type: 'ol' };
    return { type: 'paragraph' };
  }

  /* ---------- GFM tables ---------- */

  function splitTableCells(line) {
    const trimmed = String(line).trim();
    const body = trimmed.replace(/^\|/, '').replace(/\|$/, '');
    return body.split('|').map(cell => cell.trim());
  }

  function isDelimiterRow(line) {
    const trimmed = String(line).trim();
    if (!trimmed.includes('|')) return false;
    const cells = splitTableCells(trimmed);
    return cells.length >= 1 && cells.every(cell => /^:?-{1,}:?$/.test(cell));
  }

  function tableInfo(raw) {
    const lines = String(raw).replace(/\r\n/g, '\n').split('\n');
    if (lines.length < 2 || !lines[0].includes('|') || !isDelimiterRow(lines[1])) return null;
    const header = splitTableCells(lines[0]);
    const delim = splitTableCells(lines[1]);
    if (header.length !== delim.length || delim.length < 1) return null;
    const aligns = delim.map(cell => {
      if (cell.startsWith(':') && cell.endsWith(':')) return 'center';
      if (cell.endsWith(':')) return 'right';
      if (cell.startsWith(':')) return 'left';
      return '';
    });
    return { cols: delim.length, aligns };
  }

  /** Split a table line into exact text tokens so concatenation equals the original line. */
  function tokenizeTableRow(line) {
    const tokens = [];
    let body = String(line);
    let prefix = '';
    let suffix = '';
    const leading = body.match(/^[ \t]*\|/);
    if (leading) {
      prefix = leading[0];
      body = body.slice(prefix.length);
    }
    const trailing = body.match(/\|[ \t]*$/);
    if (trailing && body.slice(0, body.length - trailing[0].length).includes('|')) {
      suffix = trailing[0];
      body = body.slice(0, body.length - trailing[0].length);
    }
    if (prefix) tokens.push({ mark: true, text: prefix });
    body.split('|').forEach((cell, idx) => {
      if (idx > 0) tokens.push({ mark: true, text: '|' });
      tokens.push({ mark: false, text: cell });
    });
    if (suffix) tokens.push({ mark: true, text: suffix });
    return tokens;
  }

  function alignAttr(align) {
    return align ? ' style="text-align:' + align + '"' : '';
  }

  /* ---------- Task list / footnote helpers ---------- */

  function isTaskListItem(rest) {
    return /^\[[ xX]\](?=[ \t]|$)/.test(rest);
  }

  function isFootnoteDef(raw) {
    return /^\[\^[^\]]+\]:/.test(String(raw || '').trim());
  }

  /** Returns sorted footnote ids referenced anywhere except inside code blocks. */
  function collectFootnoteIds(blocks) {
    const ids = [];
    const seen = new Set();
    for (const block of blocks) {
      if (!block || !block.raw || block.type === 'code') continue;
      const re = /\[\^([^\]]+)\]/g;
      let m;
      while ((m = re.exec(block.raw)) !== null) {
        const id = m[1].trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
      }
    }
    return ids;
  }

  function parseBlocks(text) {
    const lines = String(text).replace(/\r\n/g, '\n').split('\n');
    const blocks = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      if (line === '') {
        blocks.push({ type: 'blank', raw: '' });
        i++;
        continue;
      }

      const kind = classifyLine(line);

      if (kind.type === 'code') {
        const fenceInfo = line.match(PATTERNS.fence);
        const fenceChars = fenceInfo[2];
        const buf = [line];
        i++;
        while (i < lines.length) {
          const current = lines[i];
          buf.push(current);
          const closing = current.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
          i++;
          if (closing && closing[1][0] === fenceChars[0] && closing[1].length >= fenceChars.length) break;
        }
        blocks.push({
          type: 'code',
          raw: buf.join('\n'),
          lang: fenceInfo[3].trim().split(/\s+/)[0] || ''
        });
        continue;
      }

      if (i + 1 < lines.length && line.includes('|')) {
        const info = tableInfo(line + '\n' + lines[i + 1]);
        if (info) {
          const buf = [line, lines[i + 1]];
          i += 2;
          while (i < lines.length && lines[i].trim() !== ''
            && lines[i].includes('|') && classifyLine(lines[i]).type === 'paragraph') {
            buf.push(lines[i]);
            i++;
          }
          blocks.push({ type: 'table', raw: buf.join('\n'), cols: info.cols, aligns: info.aligns });
          continue;
        }
      }

      if (kind.type === 'heading' || kind.type === 'hr') {
        blocks.push({ type: kind.type, raw: line, level: kind.level });
        i++;
        continue;
      }

      if (kind.type === 'quote' || kind.type === 'ul' || kind.type === 'ol') {
        const buf = [line];
        i++;
        while (i < lines.length) {
          const next = lines[i];
          if (next === '') break;
          const nextKind = classifyLine(next);
          if (nextKind.type === kind.type) {
            buf.push(next);
            i++;
          } else if (kind.type === 'quote' && nextKind.type === 'paragraph') {
            buf.push(next);
            i++;
          } else {
            break;
          }
        }
        blocks.push({ type: kind.type, raw: buf.join('\n') });
        continue;
      }

      const buf = [line];
      i++;
      while (i < lines.length && lines[i] !== '' && classifyLine(lines[i]).type === 'paragraph') {
        buf.push(lines[i]);
        i++;
      }
      blocks.push({ type: 'paragraph', raw: buf.join('\n') });
    }

    return blocks;
  }

  function codeLanguage(raw) {
    const fence = String(raw).split('\n')[0].match(/^[ \t]*(`{3,}|~{3,})[ \t]*([^\s]*)/);
    return fence ? fence[2].toLowerCase() : '';
  }

  function renderBlockInner(raw, type) {
    if (type === 'blank') return '<br>';

    const lines = String(raw).split('\n');

    if (type === 'table') {
      const info = tableInfo(raw) || { cols: 1, aligns: [] };
      return lines.map((line, rowIdx) => {
        const rowClass = rowIdx === 1 ? 'md-table-row md-table-sep'
          : (rowIdx === 0 ? 'md-table-row md-table-head' : 'md-table-row');
        if (rowIdx === 1) {
          return '<span class="' + rowClass + '" style="--cols:' + info.cols + '">'
            + mark(line) + '</span>';
        }
        let cells = '';
        let cellIndex = 0;
        for (const token of tokenizeTableRow(line)) {
          if (token.mark) {
            if (token.text) cells += mark(token.text);
          } else {
            cells += '<span class="md-table-cell"' + alignAttr(info.aligns[cellIndex]) + '>'
              + renderInline(token.text) + '</span>';
            cellIndex++;
          }
        }
        for (let c = cellIndex; c < info.cols; c++) cells += '<span class="md-table-cell"></span>';
        return '<span class="' + rowClass + '" style="--cols:' + info.cols + '">' + cells + '</span>';
      }).join('<br>');
    }

    if (type === 'heading') {
      const m = lines[0].match(PATTERNS.heading);
      if (m) return mark(m[1] + m[2]) + renderInline(m[3]);
      return renderInline(raw);
    }

    if (type === 'hr') {
      return '<span class="md-mark md-hr-mark">' + escapeHtml(lines[0].trim()) + '</span>';
    }

    if (type === 'code') {
      const lang = codeLanguage(raw);
      const hasClosing = lines.length > 1
        && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(lines[lines.length - 1]);
      const bodyText = lines.slice(1, hasClosing ? -1 : undefined).join('\n');
      const bodyLines = window.Highlight && window.Highlight.codeToLines
        ? window.Highlight.codeToLines(bodyText, lang)
        : bodyText.split('\n').map(escapeHtml);
      const html = lines.map((line, idx) => {
        const isFence = idx === 0 || (hasClosing && idx === lines.length - 1);
        if (isFence) return mark(line);
        const body = bodyLines[idx - 1] !== undefined ? bodyLines[idx - 1] : escapeHtml(line);
        return '<span class="md-code-line">' + body + '</span>';
      }).join('<br>');
      // Line numbers live in a sibling decorator element so they never enter domToText().
      return html
        + '<span class="code-ln" data-decorator="true" contenteditable="false" aria-hidden="true">'
        + bodyLines.map((_, idx) => '<span class="code-ln-num">' + (idx + 1) + '</span>').join('')
        + '</span>';
    }

    if (type === 'quote') {
      return lines.map(line => {
        const m = line.match(/^([ \t]*>[ \t]?)(.*)$/);
        return m ? mark(m[1]) + renderInline(m[2]) : renderInline(line);
      }).join('<br>');
    }

    if (type === 'ul' || type === 'ol') {
      const linePattern = type === 'ul'
        ? /^([ \t]*[-*+][ \t]+)(.*)$/
        : /^([ \t]*\d+[.)][ \t]+)(.*)$/;
      return lines.map(line => {
        const m = line.match(linePattern);
        if (!m) return renderInline(line);
        const indent = m[1].replace(/\t/g, '  ').length;
        const task = type === 'ul' && isTaskListItem(m[2]);
        let prefixHtml = mark(m[1]);
        let restHtml = renderInline(m[2]);
        if (task) {
          // Checkbox is a non-text decorator; the source marker stays in an editable md-mark span.
          restHtml = restHtml.replace(/^\[[ xX]\]/, '');
          const checked = /^\[[xX]\]/.test(m[2]) ? ' checked' : '';
          prefixHtml += '<input class="md-task-box" type="checkbox" data-task-box'
            + ' data-decorator="true" contenteditable="false"' + checked + '>'
            + '<span class="md-task-mark">' + escapeHtml(m[2].slice(0, 3)) + '</span>';
        }
        return '<span class="md-list-line' + (task ? ' md-task-line' : '') + '" style="--indent:'
          + Math.min(indent, 8) + '">' + prefixHtml + restHtml + '</span>';
      }).join('<br>');
    }

    if (isFootnoteDef(raw)) {
      const m = raw.match(/^(\[\^[^\]]+\]:[ \t]?)([\s\S]*)$/);
      if (m) return mark(m[1]) + renderInline(m[2]);
    }

    return renderInline(raw);
  }

  /** Convert a rendered block element back to exact Markdown source. */
  function domToText(root) {
    let out = '';
    function isDecorator(node) {
      return node.nodeType === Node.ELEMENT_NODE
        && node.dataset && node.dataset.decorator === 'true';
    }
    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        out += node.nodeValue;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      // Non-text UI decorators (language switcher, copy button, line numbers, checkboxes)
      // never contribute source text.
      if (isDecorator(node)) return;
      if (node.tagName === 'BR') {
        out += '\n';
        return;
      }
      if (/^(DIV|P|LI|H[1-6]|PRE|BLOCKQUOTE|UL|OL)$/.test(node.tagName) && out && !out.endsWith('\n')) {
        out += '\n';
      }
      for (const child of node.childNodes) {
        // The checkbox decorator replaced the literal "[ ]" marker in the list source;
        // its sibling md-task-mark span carries that source text instead.
        if (child.nodeType === Node.ELEMENT_NODE && child.dataset && child.dataset.taskBox !== undefined) continue;
        walk(child);
      }
    }
    for (const child of root.childNodes) {
      if (child.nodeType === Node.ELEMENT_NODE && child.dataset && child.dataset.taskBox !== undefined) continue;
      walk(child);
    }
    return out;
  }

  function getBlockRaw(el, type) {
    if (type === 'blank') return '';
    return domToText(el);
  }

  function getCaretOffset(root) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return 0;
    const caret = sel.getRangeAt(0);
    if (!root.contains(caret.endContainer)) return 0;
    const range = document.createRange();
    range.selectNodeContents(root);
    range.setEnd(caret.endContainer, caret.endOffset);
    return domToText(range.cloneContents()).length;
  }

  function caretCharacterAt(root) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return '';
    const caret = sel.getRangeAt(0);
    if (!root.contains(caret.startContainer)) return '';
    const range = document.createRange();
    range.selectNodeContents(root);
    range.setEnd(caret.startContainer, caret.startOffset);
    return domToText(range.cloneContents()).slice(-1);
  }

  function applyCaret(range) {
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function isInvisibleText(node) {
    const parent = node.parentElement;
    if (!parent) return false;
    if (parent.classList.contains('md-img-label')) return true;
    if (parent.classList.contains('md-task-mark')) return true;
    if (parent.classList.contains('md-mark')) {
      const block = parent.closest('.block');
      if (block && block.dataset.type === 'table') return true;
    }
    return false;
  }

  function caretTreeWalker(root) {
    return document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE && node.dataset && node.dataset.decorator === 'true') {
          return NodeFilter.FILTER_REJECT;
        }
        if (node.nodeType === Node.ELEMENT_NODE && node.dataset && node.dataset.taskBox !== undefined) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
  }

  function setCaretOffset(root, offset) {
    const target = Math.max(0, offset);
    const walker = caretTreeWalker(root);
    let pos = 0;
    let redirect = false;
    let node;

    while ((node = walker.nextNode())) {
      if (node.nodeType === Node.TEXT_NODE) {
        const len = node.nodeValue.length;
        if (redirect && !isInvisibleText(node)) {
          const range = document.createRange();
          range.setStart(node, 0);
          range.collapse(true);
          applyCaret(range);
          return;
        }
        if (!redirect && target <= pos + len) {
          if (!isInvisibleText(node)) {
            const range = document.createRange();
            range.setStart(node, target - pos);
            range.collapse(true);
            applyCaret(range);
            return;
          }
          redirect = true; // target falls inside a hidden marker: snap to next visible text
        }
        pos += len;
      } else if (node.tagName === 'BR') {
        const hiddenBr = node.parentElement && node.parentElement.dataset.type === 'table';
        if (!redirect && !hiddenBr && target === pos) {
          const range = document.createRange();
          range.setStartBefore(node);
          range.collapse(true);
          applyCaret(range);
          return;
        }
        pos += 1;
        if (!redirect && !hiddenBr && target <= pos) {
          const range = document.createRange();
          range.setStartAfter(node);
          range.collapse(true);
          applyCaret(range);
          return;
        }
      }
    }

    const range = document.createRange();
    range.selectNodeContents(root);
    range.collapse(false);
    applyCaret(range);
  }

  function caretAtStart(root) {
    return getCaretOffset(root) === 0;
  }

  function caretAtEnd(root) {
    return getCaretOffset(root) === getBlockRaw(root, root.dataset.type);
  }

  function serializeBlocks(blocks) {
    return blocks.map(b => b.raw).join('\n');
  }

  /** Strip editing-only markers from inline HTML to produce clean semantic HTML. */
  function renderPlainInline(text) {
    return renderInline(text)
      .replace(/<span class="md-mark">[\s\S]*?<\/span>/g, '')
      .replace(/<span class="md-img-label">[\s\S]*?<\/span>/g, '')
      .replace(/<sup class="md-footnote-ref" data-footnote-id="([^"]*)">[\s\S]*?<\/sup>/g, '<sup class="footnote-ref">$1</sup>')
      .replace(/ data-url="[^"]*"/g, '');
  }

  /** Render a full Markdown document to static semantic HTML for PDF printing. */
  function renderDocumentHtml(markdown) {
    const blocks = parseBlocks(markdown);
    setLinkDefs(collectLinkDefs(blocks));
    const footnotes = [];
    const bodyHtml = blocks.map(block => {
      const lines = block.raw.split('\n');
      switch (block.type) {
        case 'heading': {
          const m = lines[0].match(PATTERNS.heading);
          return m
            ? '<h' + m[1].length + '>' + renderPlainInline(m[3]) + '</h' + m[1].length + '>'
            : '<p>' + renderPlainInline(block.raw) + '</p>';
        }
        case 'hr':
          return '<hr>';
        case 'blank':
          return '';
        case 'code': {
          const lang = codeLanguage(block.raw);
          const hasClosing = lines.length > 1
            && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(lines[lines.length - 1]);
          const content = lines.slice(1, hasClosing ? -1 : undefined).join('\n');
          const body = window.Highlight
            ? window.Highlight.codeToLines(content, lang).map(l => '<span class="code-line">' + l + '</span>').join('')
            : content.split('\n').map(l => '<span class="code-line">' + escapeHtml(l) + '</span>').join('');
          return '<pre class="code-ln-pre" data-line-numbers="true"><code class="lang-'
            + escapeHtml(lang) + '">' + body + '</code></pre>';
        }
        case 'quote': {
          const inner = lines.map(line => {
            const m = line.match(/^[ \t]*>[ \t]?(.*)$/);
            return renderPlainInline(m ? m[1] : line);
          }).join('<br>');
          return '<blockquote><p>' + inner + '</p></blockquote>';
        }
        case 'ul':
        case 'ol': {
          const items = lines.map(line => {
            const m = line.match(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(.*)$/);
            const indent = (line.match(/^[ \t]*/) || [''])[0].replace(/\t/g, '  ').length;
            const style = indent ? ' style="margin-left:' + Math.min(indent, 8) + 'em"' : '';
            let content = m ? m[1] : line;
            const itemClass = [];
            if (block.type === 'ul' && isTaskListItem(content)) {
              const checked = /^\[[xX]\]/.test(content);
              itemClass.push('task-list-item');
              content = '<input type="checkbox" disabled' + (checked ? ' checked' : '') + '> ' + content.slice(3).replace(/^ /, '');
            }
            const cls = itemClass.length ? ' class="' + itemClass.join(' ') + '"' : '';
            return '<li' + cls + style + '>' + renderPlainInline(content) + '</li>';
          }).join('');
          return '<' + block.type + '>' + items + '</' + block.type + '>';
        }
        case 'table': {
          const info = tableInfo(block.raw) || { cols: 1, aligns: [] };
          const head = tokenizeTableRow(lines[0]).filter(t => !t.mark)
            .map((t, i) => '<th' + alignAttr(info.aligns[i]) + '>' + renderPlainInline(t.text) + '</th>').join('');
          const body = lines.slice(2).map(line =>
            '<tr>' + tokenizeTableRow(line).filter(t => !t.mark)
              .map((t, i) => '<td' + alignAttr(info.aligns[i]) + '>' + renderPlainInline(t.text) + '</td>')
              .join('') + '</tr>'
          ).join('');
          return '<table><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>';
        }
        default: {
          if (isFootnoteDef(block.raw)) {
            const fm = block.raw.match(/^\[\^([^\]]+)\]:[ \t]?([\s\S]*)$/);
            if (fm) footnotes.push({ id: fm[1].trim(), text: fm[2] });
            return '';
          }
          return '<p>' + renderPlainInline(block.raw).replace(/\n/g, '<br>') + '</p>';
        }
      }
    }).join('\n');

    if (!footnotes.length) return bodyHtml;
    const order = collectFootnoteIds(blocks);
    const byId = new Map(footnotes.map(f => [f.id, f.text]));
    const ordered = order.filter(id => byId.has(id)).map(id => ({ id, text: byId.get(id) }))
      .concat(footnotes.filter(f => !order.includes(f.id)));
    const listHtml = ordered.map((f, i) =>
      '<li id="fn-' + escapeHtml(f.id) + '">' + renderPlainInline(f.text) + '</li>').join('');
    return bodyHtml + '\n<section class="footnotes"><hr><ol>' + listHtml + '</ol></section>';
  }

  return {
    setBaseDir,
    setLinkDefs,
    collectLinkDefs,
    collectFootnoteIds,
    isFootnoteDef,
    isTaskListItem,
    escapeHtml,
    renderInline,
    renderPlainInline,
    classifyLine,
    codeLanguage,
    parseBlocks,
    renderBlockInner,
    renderDocumentHtml,
    isDelimiterRow,
    tableInfo,
    tokenizeTableRow,
    domToText,
    getBlockRaw,
    getCaretOffset,
    setCaretOffset,
    caretCharacterAt,
    caretAtStart,
    caretAtEnd,
    serializeBlocks
  };
})();

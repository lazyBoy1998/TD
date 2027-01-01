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

  function setBaseDir(dir) {
    baseDir = dir || '';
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

  function renderBlockInner(raw, type) {
    if (type === 'blank') return '<br>';

    const lines = String(raw).split('\n');

    if (type === 'heading') {
      const m = lines[0].match(PATTERNS.heading);
      if (m) return mark(m[1] + m[2]) + renderInline(m[3]);
      return renderInline(raw);
    }

    if (type === 'hr') {
      return '<span class="md-mark md-hr-mark">' + escapeHtml(lines[0].trim()) + '</span>';
    }

    if (type === 'code') {
      return lines.map((line, idx) => {
        const isFence = idx === 0 || (idx === lines.length - 1 && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(line));
        return isFence ? mark(line) : '<span class="md-code-line">' + escapeHtml(line) + '</span>';
      }).join('<br>');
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
        return '<span class="md-list-line" style="--indent:' + Math.min(indent, 8) + '">'
          + mark(m[1]) + renderInline(m[2]) + '</span>';
      }).join('<br>');
    }

    return renderInline(raw);
  }

  /** Convert a rendered block element back to exact Markdown source. */
  function domToText(root) {
    let out = '';
    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        out += node.nodeValue;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.tagName === 'BR') {
        out += '\n';
        return;
      }
      if (/^(DIV|P|LI|H[1-6]|PRE|BLOCKQUOTE|UL|OL)$/.test(node.tagName) && out && !out.endsWith('\n')) {
        out += '\n';
      }
      for (const child of node.childNodes) walk(child);
    }
    for (const child of root.childNodes) walk(child);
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
    return domToText(range.cloneContents());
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

  function setCaretOffset(root, offset) {
    const target = Math.max(0, offset);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let pos = 0;
    let node;

    while ((node = walker.nextNode())) {
      if (node.nodeType === Node.TEXT_NODE) {
        const len = node.nodeValue.length;
        if (target <= pos + len) {
          const range = document.createRange();
          range.setStart(node, target - pos);
          range.collapse(true);
          applyCaret(range);
          return;
        }
        pos += len;
      } else if (node.tagName === 'BR') {
        if (target === pos) {
          const range = document.createRange();
          range.setStartBefore(node);
          range.collapse(true);
          applyCaret(range);
          return;
        }
        pos += 1;
        if (target <= pos) {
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

  return {
    setBaseDir,
    escapeHtml,
    renderInline,
    classifyLine,
    parseBlocks,
    renderBlockInner,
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

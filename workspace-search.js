'use strict';

/**
 * Workspace (directory) search & replace for TD.
 *
 * Pure Node module (no Electron imports) so it can be unit-tested directly.
 * Files are matched with the same RegExp semantics as in-document search: the
 * pattern runs against the whole text normalized to LF line endings, so capture
 * groups, lookbehind whole-word boundaries and multi-line patterns behave the
 * same way as in the editor. Reported offsets always refer to the normalized
 * text; CRLF files are restored when written back.
 */

const fs = require('fs');
const path = require('path');

const SEARCH_FILE_RE = /\.(md|markdown|mdown|mkd|mdx|txt)$/i;

const IGNORED_DIRS = new Set([
  '.git', '.svn', '.hg', 'node_modules', '.vscode', '.idea',
  'dist', 'build', 'release', '__pycache__', '.DS_Store'
]);

const DEFAULTS = {
  maxDepth: 8,
  maxFiles: 400,
  maxMatches: 1000,
  maxFileBytes: 2 * 1024 * 1024,
  snippetBefore: 60,
  snippetAfter: 90
};

function mergeLimits(overrides) {
  const limits = Object.assign({}, DEFAULTS);
  for (const key of Object.keys(overrides || {})) {
    const value = overrides[key];
    if (typeof value === 'number' && isFinite(value) && value >= 0) limits[key] = value;
  }
  return limits;
}

function isIgnoredDir(name) {
  return String(name).startsWith('.') || IGNORED_DIRS.has(name);
}

/** Normalizes CRLF/CR to LF; all offsets in results refer to this normalized text. */
function normalizeEol(text) {
  return String(text == null ? '' : text).replace(/\r\n?/g, '\n');
}

/** Restores CRLF line endings when the original file used them. */
function restoreEol(normalized, crlf) {
  return crlf ? normalized.replace(/\n/g, '\r\n') : normalized;
}

function buildRegExp(source, flags) {
  const f = typeof flags === 'string' ? flags : '';
  return new RegExp(source, f.indexOf('g') === -1 ? f + 'g' : f);
}

/** Collects Markdown/text files below root, skipping ignored/hidden directories. */
async function collectFiles(root, limits) {
  const out = [];
  async function walk(dir, depth) {
    if (out.length >= limits.maxFiles || depth > limits.maxDepth) return;
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    const subdirs = [];
    for (const entry of entries) {
      if (out.length >= limits.maxFiles) break;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!isIgnoredDir(entry.name)) subdirs.push(path.join(dir, entry.name));
      } else if (entry.isFile() && !entry.name.startsWith('.') && SEARCH_FILE_RE.test(entry.name)) {
        out.push(path.join(dir, entry.name));
      }
    }
    for (const sub of subdirs) {
      if (out.length >= limits.maxFiles) break;
      await walk(sub, depth + 1);
    }
  }
  await walk(root, 0);
  return out;
}

function clipSnippet(before, after, limits) {
  let head = before.replace(/\t/g, ' ');
  let tail = after.replace(/\t/g, ' ');
  let cutHead = false;
  let cutTail = false;
  if (head.length > limits.snippetBefore) {
    head = head.slice(head.length - limits.snippetBefore);
    cutHead = true;
  }
  if (tail.length > limits.snippetAfter) {
    tail = tail.slice(0, limits.snippetAfter);
    cutTail = true;
  }
  return {
    before: (cutHead ? '…' : '') + head,
    after: tail + (cutTail ? '…' : '')
  };
}

/** Finds all non-empty matches of re in normalized text with line/col and snippet. */
function findMatchesInText(text, filePath, rel, re, limit, limits) {
  const hits = [];
  let line = 1;
  let countedTo = 0;
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex++;
      if (re.lastIndex > text.length) break;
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
    const snip = clipSnippet(text.slice(lineStart, start), text.slice(end, lineEnd), limits);
    hits.push({
      path: filePath,
      rel,
      line,
      col: start - lineStart + 1,
      start,
      end,
      before: snip.before,
      match: m[0].replace(/\r?\n/g, ' ⏎ '),
      after: snip.after,
      text: m[0],
      groups: m.slice(1)
    });
    if (hits.length >= limit) break;
  }
  return hits;
}

function emptySearchResult(started, error) {
  return {
    error: error || '',
    root: '',
    files: [],
    totalMatches: 0,
    fileCount: 0,
    scannedFiles: 0,
    skippedLarge: 0,
    truncated: false,
    elapsedMs: Date.now() - started
  };
}

/**
 * Searches every Markdown/text file below `root`.
 * options: { root, source, flags }
 * returns: { error, root, files: [{ path, rel, mtimeMs, size, hits }],
 *            totalMatches, fileCount, scannedFiles, skippedLarge, truncated, elapsedMs }
 */
async function searchDirectory(options, overrides) {
  const started = Date.now();
  const limits = mergeLimits(overrides);
  const payload = options || {};
  const root = payload.root ? path.resolve(String(payload.root)) : '';
  const source = payload.source == null ? '' : String(payload.source);
  if (!root || !source) return emptySearchResult(started, '');
  let stat;
  try {
    stat = await fs.promises.stat(root);
  } catch (_) {
    return emptySearchResult(started, '工作区目录不存在');
  }
  if (!stat.isDirectory()) return emptySearchResult(started, '工作区路径不是文件夹');
  let re;
  try {
    re = buildRegExp(source, payload.flags);
  } catch (_) {
    return emptySearchResult(started, '正则无效');
  }

  const list = await collectFiles(root, limits);
  const excludeSet = new Set();
  for (const p of payload.exclude || []) {
    if (p) excludeSet.add(path.resolve(String(p)));
  }
  const files = [];
  let totalMatches = 0;
  let scannedFiles = 0;
  let skippedLarge = 0;
  let truncated = false;

  for (let i = 0; i < list.length; i++) {
    if (totalMatches >= limits.maxMatches) {
      truncated = true;
      break;
    }
    const filePath = list[i];
    if (excludeSet.has(path.resolve(filePath))) continue;
    let fileStat;
    try {
      fileStat = await fs.promises.stat(filePath);
    } catch (_) {
      continue;
    }
    if (fileStat.size > limits.maxFileBytes) {
      skippedLarge++;
      scannedFiles++;
      continue;
    }
    let raw;
    try {
      raw = await fs.promises.readFile(filePath, 'utf8');
    } catch (_) {
      continue;
    }
    scannedFiles++;
    if (raw.indexOf('\u0000') !== -1) continue; // binary content: skip
    const text = normalizeEol(raw);
    const rel = path.relative(root, filePath).replace(/\\/g, '/');
    const remaining = limits.maxMatches - totalMatches;
    const hits = findMatchesInText(text, filePath, rel, re, remaining, limits);
    if (!hits.length) continue;
    totalMatches += hits.length;
    files.push({ path: filePath, rel, mtimeMs: fileStat.mtimeMs, size: fileStat.size, hits });
    if (totalMatches >= limits.maxMatches && i < list.length - 1) truncated = true;
  }

  return {
    error: '',
    root,
    files,
    totalMatches,
    fileCount: files.length,
    scannedFiles,
    skippedLarge,
    truncated,
    elapsedMs: Date.now() - started
  };
}

/** Counts non-empty matches of re in text without disturbing the caller's RegExp. */
function countMatches(re, text) {
  const counter = new RegExp(re.source, re.flags);
  let count = 0;
  let m;
  while ((m = counter.exec(text)) !== null) {
    if (m[0].length === 0) {
      counter.lastIndex++;
      if (counter.lastIndex > text.length) break;
      continue;
    }
    count++;
  }
  return count;
}

/**
 * Replaces every match of the pattern in all files below root.
 * options: { root, source, flags, replacement, exclude: [absolute paths] }
 * returns: { error, changed: [{ path, count, mtimeMs }], totalReplaced, skipped, failed }
 */
async function replaceInDirectory(options, overrides) {
  const limits = mergeLimits(overrides);
  const payload = options || {};
  const root = payload.root ? path.resolve(String(payload.root)) : '';
  const source = payload.source == null ? '' : String(payload.source);
  const replacement = payload.replacement == null ? '' : String(payload.replacement);
  const exclude = new Set();
  for (const p of payload.exclude || []) {
    if (p) exclude.add(path.resolve(String(p)));
  }
  const changed = [];
  const skipped = [];
  const failed = [];
  let totalReplaced = 0;

  if (!root || !source) return { error: '参数不完整', changed, totalReplaced, skipped, failed };
  let stat;
  try {
    stat = await fs.promises.stat(root);
  } catch (_) {
    return { error: '工作区目录不存在', changed, totalReplaced, skipped, failed };
  }
  if (!stat.isDirectory()) return { error: '工作区路径不是文件夹', changed, totalReplaced, skipped, failed };
  let re;
  try {
    re = buildRegExp(source, payload.flags);
  } catch (_) {
    return { error: '正则无效', changed, totalReplaced, skipped, failed };
  }

  const list = await collectFiles(root, limits);
  for (const filePath of list) {
    const resolved = path.resolve(filePath);
    if (exclude.has(resolved)) {
      skipped.push(resolved);
      continue;
    }
    let fileStat;
    try {
      fileStat = await fs.promises.stat(filePath);
    } catch (_) {
      continue;
    }
    if (fileStat.size > limits.maxFileBytes) {
      skipped.push(resolved);
      continue;
    }
    let raw;
    try {
      raw = await fs.promises.readFile(filePath, 'utf8');
    } catch (err) {
      failed.push({ path: resolved, error: String((err && err.message) || err) });
      continue;
    }
    if (raw.indexOf('\u0000') !== -1) continue;
    const crlf = raw.indexOf('\r\n') !== -1;
    const text = normalizeEol(raw);
    const count = countMatches(re, text);
    if (!count) continue;
    const next = text.replace(re, replacement);
    if (next === text) continue;
    try {
      await fs.promises.writeFile(resolved, restoreEol(next, crlf), 'utf8');
      const after = await fs.promises.stat(resolved);
      changed.push({ path: resolved, count, mtimeMs: after.mtimeMs });
      totalReplaced += count;
    } catch (err) {
      failed.push({ path: resolved, error: String((err && err.message) || err) });
    }
  }
  return { error: '', changed, totalReplaced, skipped, failed };
}

module.exports = {
  DEFAULTS,
  SEARCH_FILE_RE,
  IGNORED_DIRS,
  collectFiles,
  normalizeEol,
  searchDirectory,
  replaceInDirectory
};

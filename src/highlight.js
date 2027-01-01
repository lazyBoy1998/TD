'use strict';

/**
 * Minimal, dependency-free lexical highlighter with multi-line state.
 * Tokenizes an entire code block once (so block comments, template strings
 * and triple-quoted strings span lines), then splits tokens per line.
 * Every character is escaped and emitted exactly once, so token spans never
 * alter the underlying code text.
 */
window.Highlight = (function () {
  const esc = (text) => window.MD
    ? window.MD.escapeHtml(text)
    : String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  function wordRule(words, type, insensitive) {
    return {
      type,
      re: new RegExp('\\b(?:' + words.join('|') + ')\\b', insensitive ? 'iy' : 'y')
    };
  }

  const JS_KEYWORDS = [
    'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do',
    'switch', 'case', 'break', 'continue', 'new', 'class', 'extends', 'import', 'export',
    'from', 'default', 'async', 'await', 'try', 'catch', 'finally', 'throw', 'typeof',
    'instanceof', 'in', 'of', 'this', 'super', 'delete', 'void', 'yield', 'static',
    'get', 'set', 'interface', 'type', 'enum', 'implements', 'public', 'private',
    'protected', 'readonly', 'declare', 'namespace', 'as', 'satisfies', 'debugger'
  ];
  const JS_LITERALS = ['true', 'false', 'null', 'undefined', 'NaN', 'Infinity'];
  const JS_TYPES = [
    'String', 'Number', 'Boolean', 'Object', 'Array', 'Map', 'Set', 'Promise',
    'Symbol', 'Date', 'RegExp', 'Error', 'Function', 'Math', 'JSON', 'window',
    'document', 'console', 'HTMLElement', 'Record', 'Partial', 'PromiseLike'
  ];

  const PY_KEYWORDS = [
    'def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'in', 'not',
    'and', 'or', 'is', 'import', 'from', 'as', 'with', 'try', 'except', 'finally',
    'raise', 'pass', 'break', 'continue', 'global', 'nonlocal', 'lambda', 'yield',
    'assert', 'del', 'async', 'await', 'self', 'cls'
  ];
  const PY_LITERALS = ['True', 'False', 'None', 'Ellipsis', 'NotImplemented'];

  const CLIKE_KEYWORDS = [
    'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break',
    'continue', 'return', 'goto', 'typedef', 'struct', 'enum', 'union', 'sizeof',
    'static', 'const', 'volatile', 'extern', 'inline', 'register', 'auto', 'void',
    'int', 'char', 'short', 'long', 'float', 'double', 'signed', 'unsigned', 'bool',
    'class', 'public', 'private', 'protected', 'virtual', 'override', 'new',
    'delete', 'this', 'try', 'catch', 'throw', 'namespace', 'template', 'typename',
    'using', 'func', 'defer', 'package', 'import', 'var', 'let', 'fn', 'mut', 'impl',
    'trait', 'pub', 'match', 'loop', 'ref', 'unsafe', 'interface', 'extends',
    'implements', 'throws', 'final', 'abstract', 'synchronized', 'instanceof'
  ];

  const SQL_KEYWORDS = [
    'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET',
    'DELETE', 'CREATE', 'TABLE', 'DROP', 'ALTER', 'INDEX', 'VIEW', 'JOIN',
    'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS', 'ON', 'GROUP', 'BY',
    'ORDER', 'HAVING', 'LIMIT', 'OFFSET', 'AS', 'AND', 'OR', 'NOT', 'IS',
    'IN', 'LIKE', 'BETWEEN', 'DISTINCT', 'UNION', 'ALL', 'PRIMARY', 'KEY',
    'FOREIGN', 'REFERENCES', 'ASC', 'DESC', 'CASE', 'WHEN', 'THEN', 'END',
    'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'NULL'
  ];

  const SH_KEYWORDS = [
    'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while',
    'case', 'esac', 'function', 'return', 'export', 'local', 'readonly',
    'echo', 'cd', 'set', 'unset', 'source', 'exit', 'trap', 'shift', 'eval'
  ];

  const NUMBER = /\b(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?[nLfFuU]*)\b/y;
  const STRING = /(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/y;
  const OPERATOR = /=>|===|!==|\?\?|&&|\|\||\+\+|--|<<|>>|==|!=|<=|>=|[+\-*/%=<>!&|^~?:]/y;

  function codeRules(keywords, literals, types, opts) {
    const rules = [];
    if (opts && opts.hashComment) rules.push({ type: 'comment', re: /#[^\n]*/y });
    else rules.push({ type: 'comment', re: /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y });
    if (opts && opts.templateString) {
      rules.push({ type: 'string', re: /`(?:\\.|[^`\\])*(?:`|$)/y });
    }
    rules.push({ type: 'string', re: STRING });
    rules.push({ type: 'number', re: NUMBER });
    rules.push(wordRule(keywords, 'keyword', opts && opts.insensitive));
    if (literals && literals.length) rules.push(wordRule(literals, 'literal', opts && opts.insensitive));
    if (types && types.length) rules.push(wordRule(types, 'type'));
    rules.push({ type: 'function', re: /\b[A-Za-z_$][\w$]*(?=\s*\()/y });
    rules.push({ type: 'operator', re: OPERATOR });
    return rules;
  }

  const RULES = {
    js: codeRules(JS_KEYWORDS, JS_LITERALS, JS_TYPES, { templateString: true }),
    py: [
      { type: 'comment', re: /#[^\n]*/y },
      { type: 'string', re: /"""(?:\\.|[^\\])*?(?:"""|$)|'''(?:\\.|[^\\])*?(?:'''|$)/y },
      { type: 'attr', re: /@[A-Za-z_][\w.]*/y },
      { type: 'string', re: /[rRfFbBuU]{0,2}(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/y },
      { type: 'number', re: NUMBER },
      wordRule(PY_KEYWORDS, 'keyword'),
      wordRule(PY_LITERALS, 'literal'),
      { type: 'function', re: /\b[A-Za-z_][\w]*(?=\s*\()/y },
      { type: 'operator', re: OPERATOR }
    ],
    html: [
      { type: 'comment', re: /<!--[\s\S]*?(?:-->|$)|<!DOCTYPE[^>]*>/iy },
      { type: 'tag', re: /<\/?[A-Za-z][\w:-]*/y },
      { type: 'attr', re: /\b[A-Za-z_:][\w:.-]*(?=\s*=)/y },
      { type: 'string', re: STRING },
      { type: 'tag', re: /\/?>/y },
      { type: 'literal', re: /&[A-Za-z#][\w#]*;/y }
    ],
    css: [
      { type: 'comment', re: /\/\*[\s\S]*?(?:\*\/|$)/y },
      { type: 'string', re: STRING },
      { type: 'property', re: /[a-zA-Z-]+(?=\s*:)/y },
      { type: 'number', re: /#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|s|ms|deg|fr)?\b/y },
      { type: 'selector', re: /[.#][\w-]+|@[a-z-]+|\b[a-z][\w-]*(?=\s*[,{])/y }
    ],
    json: [
      { type: 'property', re: /"(?:\\.|[^"\\])*"(?=\s*:)/y },
      { type: 'string', re: STRING },
      { type: 'number', re: /-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/y },
      { type: 'literal', re: /\b(?:true|false|null)\b/y }
    ],
    sql: [
      { type: 'comment', re: /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y },
      { type: 'string', re: STRING },
      { type: 'number', re: NUMBER },
      wordRule(SQL_KEYWORDS, 'keyword', true),
      { type: 'operator', re: OPERATOR }
    ],
    sh: [
      { type: 'comment', re: /#[^\n]*/y },
      { type: 'attr', re: /\$\{[^}]*\}|\$[A-Za-z_][\w]*/y },
      { type: 'string', re: STRING },
      { type: 'number', re: NUMBER },
      wordRule(SH_KEYWORDS, 'keyword'),
      { type: 'operator', re: /&&|\|\||>>|<<|[|&;<>]/y }
    ],
    clike: codeRules(CLIKE_KEYWORDS, ['true', 'false', 'NULL', 'nullptr', 'nil'], [], {}),
    generic: codeRules(
      JS_KEYWORDS.concat(PY_KEYWORDS, CLIKE_KEYWORDS),
      JS_LITERALS.concat(PY_LITERALS),
      JS_TYPES,
      { hashComment: false, templateString: false }
    )
  };

  const FAMILY_MAP = {
    js: 'js', jsx: 'js', ts: 'js', tsx: 'js', mjs: 'js', cjs: 'js',
    javascript: 'js', typescript: 'js', node: 'js',
    py: 'py', python: 'py', python3: 'py',
    html: 'html', htm: 'html', xml: 'html', svg: 'html', vue: 'html',
    css: 'css', scss: 'css', less: 'css',
    json: 'json', jsonc: 'json',
    sql: 'sql', mysql: 'sql', pgsql: 'sql',
    sh: 'sh', bash: 'sh', zsh: 'sh', shell: 'sh', console: 'sh',
    c: 'clike', h: 'clike', cpp: 'clike', 'c++': 'clike', cc: 'clike',
    hpp: 'clike', java: 'clike', cs: 'clike', csharp: 'clike',
    go: 'clike', rs: 'clike', rust: 'clike', kt: 'clike', swift: 'clike',
    php: 'clike', dart: 'clike', scala: 'clike'
  };

  function rulesFor(lang) {
    const key = String(lang || '').toLowerCase().trim();
    return RULES[FAMILY_MAP[key]] || RULES.generic;
  }

  function tokenizeBlock(code, lang) {
    const rules = rulesFor(lang);
    const text = String(code || '');
    const tokens = [];
    let i = 0;

    while (i < text.length) {
      let matched = false;
      for (const rule of rules) {
        rule.re.lastIndex = i;
        const m = rule.re.exec(text);
        if (m && m[0].length > 0) {
          tokens.push({ type: rule.type || '', text: m[0] });
          i += m[0].length;
          matched = true;
          break;
        }
      }
      if (!matched) {
        const last = tokens[tokens.length - 1];
        if (last && !last.type) last.text += text[i];
        else tokens.push({ type: '', text: text[i] });
        i++;
      }
    }
    return tokens;
  }

  /** Tokenize the whole block once, then split tokens into per-line HTML. */
  function codeToLines(code, lang) {
    const lines = [''];
    for (const token of tokenizeBlock(code, lang)) {
      const parts = token.text.split('\n');
      for (let p = 0; p < parts.length; p++) {
        if (p > 0) lines.push('');
        if (!parts[p]) continue;
        lines[lines.length - 1] += token.type
          ? '<span class="tok-' + token.type + '">' + esc(parts[p]) + '</span>'
          : esc(parts[p]);
      }
    }
    return lines;
  }

  function codeToHtml(code, lang) {
    return codeToLines(code, lang).join('\n');
  }

  return { codeToHtml, codeToLines, rulesFor };
})();

# TD

English | [简体中文](README.md)

An open-source, lightweight Typora-style WYSIWYG Markdown desktop editor built on Electron — **zero build tooling, zero third-party Markdown/highlighting dependencies**. Repository: [github.com/lazyBoy1998/TD-markdown-editor](https://github.com/lazyBoy1998/TD-markdown-editor) (Windows installer and portable builds are available on the [Releases](https://github.com/lazyBoy1998/TD-markdown-editor/releases) page).

## Features

### WYSIWYG Editing

![image-20270102095719027](README/image-20270102095719027.png)

- Block-based single `contenteditable` editing: Markdown markers render into formatted output as you type, and restore to source when the caret enters the block.
- Supports headings (`#`–`######`), bold, italic, strikethrough, inline code, fenced code blocks, blockquotes, ordered/unordered lists, horizontal rules, links, and images.
- Space-triggered auto-conversion: `#`+space, `>`+space, `-`+space, `` ``` ``+space; `Ctrl+Click` opens links in the browser.
- Deletion behavior: `Backspace` / `Delete` on cross-block selections performs a document-level range replacement; backspace at line start can strip a Markdown prefix or merge with the previous block — all recorded in the undo stack.
- **Auto-pairing and selection wrapping**: with text selected, typing `*`, `` ` ``, `~`, `[`, or `(` wraps the selection in paired markers (`**`, `` ` ``, `~~`, `[]`, `()`); the wrap is committed as a single undo step.
- **Task lists**: unordered list items written as `- [ ]` / `- [x]` render as checkboxes; clicking a checkbox flips `[ ]` ↔ `[x]` in the source in place, recorded in the undo stack.
- **Footnotes and reference links**: `[^id]` in body text renders as a clickable superscript that jumps to the matching `[^id]: content` definition block; `[label][id]` reference links resolve via the `[id]: url` definitions at the end of the document, falling back to plain text when undefined.
- **Image drag-and-drop and paste insertion**: dropping an image file into the editor, or pasting a clipboard image / screenshot, writes it to the `assets/` folder next to the document (auto-deduplicated naming) and inserts `![name](assets/name)` as a relative path; unsaved documents are prompted to save first.
- IME composition is never interrupted: re-rendering is skipped during Chinese IME composition; the caret is tracked by character offset.

### GFM Tables
- Recognizes header rows, separator rows, and `:---` / `:---:` / `---:` alignment; cells are rendered with CSS Grid.
- Typing `| Column |` then Enter, followed by `| --- | --- |`, auto-creates a table and lands the caret in the first cell.
- Enter adds a row, an empty row exits the table, Tab moves between cells (a new row is appended automatically at the last column).

### Syntax Highlighting & Code Block Toolbar
- Zero-dependency lexer `src/highlight.js`; the editor and PDF export share the same rules and light/dark palettes.
- Covers JavaScript/TypeScript, Python, HTML/XML, CSS/SCSS, JSON, SQL, Shell/Bash, and C-family languages (C/C++/Java/Go/Rust); a generic ruleset applies when no language is specified.
- **Cross-line lexer state**: whole-block tokenization with per-line splitting keeps `/* ... */` block comments, JS template literals, Python triple-quoted strings, and HTML comments highlighted across continuation lines; unclosed structures extend to the end of the block.
- Each code block has a **language dropdown** and **one-click copy** button in its top-right corner; the toolbar is a non-text node with `data-decorator="true"`, excluded from source serialization and caret offset math. Switching language rewrites the fence's language tag and joins the undo stack.
- **Line numbers**: shown left of code blocks in both the editor and PDF export (an absolutely positioned `.code-ln` decorator in the editor, excluded from serialization and caret offsets); numbering counts code body lines only, excluding fence lines.
- **Editing inside code blocks**: `Tab` inserts 2 spaces at line start, `Shift+Tab` removes one indent level (2 spaces or 1 tab); `Enter` inherits the current line's indent, and the caret on a closing fence line exits the block.
- **PDF line numbers & footnotes**: the print HTML uses CSS counters for line numbers; footnote definitions are collected at the end of the document as a numbered list, with `[^id]` rendered as superscript references.

### Undo / Redo & Performance
- Custom dual-stack history: consecutive typing is merged into one step within a 700 ms window; structural operations (Enter, Backspace, Tab, formatting, paste) commit independently.
- **Block-shared snapshots**: snapshots store an array of block pointers instead of full-text copies; unchanged blocks are shared across snapshots.
- Current-content caching with per-block short-circuit comparison replaces full serialization on every edit; undo/redo re-uses shared prefix/suffix nodes via diff-based DOM rendering.
- Double cap: 200 steps plus a 4-million-character budget (~8 MB of text delta); when exceeded, the oldest entries are dropped first while a restorable baseline is kept.

### Find & Replace
- `Ctrl+F` find, `Ctrl+H` find and replace; case sensitivity, whole-word matching (with CJK boundary support), and regular expressions.
- ![image-20270102095446850](README/image-20270102095446850.png)
- Enter / Shift+Enter jump between matches; matched text is wrapped in `<mark class="find-hit">` without altering the source.
- Regex replacement supports `$1`–`$9`, `$&`, `$$`; "Replace All" commits as a single undo step; invalid regex shows "Invalid regex".
- **Workspace (directory-wide) search**: the "All files" button in the find panel (or `Ctrl+Alt+F` / menu "Edit → Find in Workspace...") switches the scope to the opened folder and scans all Markdown/text files; hits are grouped by file, each showing `line:col` and a highlighted snippet; clicking opens the file's tab and selects the match; Enter / Shift+Enter or the next/previous buttons cycle through workspace hits; switching back to "Current document" restores single-document find.
- **Workspace replace**: in directory scope, the replace buttons become "Replace (this file)" (replaces the active hit in its file) and "Replace All (workspace)" (writes to disk after a confirmation dialog; clean tabs affected by the write re-read their disk content and the file tree refreshes; files with unsaved edits are skipped, and the operation cannot be undone as a whole in the editor).
- **Unsaved buffers take priority**: open files with unsaved edits are excluded from the disk scan and searched in memory instead, flagged with an "unsaved" badge; hits are clickable for navigation. Content typed but not yet auto-saved is instantly searchable; results refresh automatically after save (~900 ms).

### Source Mode
- `Ctrl+/` (or the toolbar "Source" button / menu "View → Source Mode") toggles between the WYSIWYG view and raw Markdown text; the source view is a monospaced `textarea` with Tab indentation and native undo.
- Source edits sync dirty flags, tab state, and the 900 ms autosave in real time; exiting re-renders the formatted view.
- Entering source mode closes the find panel (find/replace is only available in the editing view); tab switches and external file reloads sync the textarea automatically.

### Quick Open & Command Palette

![image-20270102095424556](README/image-20270102095424556.png)

- `Ctrl+P` quick open: fuzzy-search all Markdown/text files in the workspace (`↑` `↓` to select, `Enter` to open, `Esc` to close), sorted by match score with relative paths; falls back to recent files when no folder is open.
- `Ctrl+Shift+P` command palette: keyboard access to every command (new/open/save/export, find, source mode, theme, focus mode, sidebar, undo/redo, close tab, shortcut help, etc.).
- Both share the same overlay component (close via `Esc` or clicking the mask; hovering switches the active item).

### Session Restore
- Reopening the app restores the previously opened tabs and active document (stored in `%APPDATA%\TD\session.json`; only saved files are recorded).
- When a file is passed via the command line, session restore is skipped in favor of the command-line file; missing files are skipped automatically; the blank "Untitled" tab is removed after a successful restore.

### File Tree Management
- File tree context menu: new file / new folder (in-app input dialog, duplicate names error out immediately), rename (syncs paths and file watching for open tabs), delete (moved to the system Recycle Bin after confirmation — never destroyed directly), reveal in file manager, copy full path.
- Folders and the workspace root can both create new items; renaming the workspace root is disabled; deleting a directory also closes its open tabs.

### HTML Export
- Menu "File → Export HTML..." (`Ctrl+Shift+H`) renders the current document as a standalone HTML file with inline styles (heading levels, code highlighting and line numbers, tables, blockquotes, task lists, and footnotes all preserved), openable directly in a browser.
- Falls back to a Blob download in browser preview.

### Local File Management
- Multi-tab editing, directory tree, outline navigation, recent files (native menu `Ctrl+1`–`Ctrl+9`), reveal in file manager.
- Open/new/save-as for `.md`, drag-and-drop files onto the window, close-tab confirmation for unsaved changes.
- 900 ms debounced autosave (for saved files only), with an immediate flush before tab switches or window close.
- **External change detection**: the main process watches open files with `fs.watch` plus a 2-second mtime poll (compatible with atomic-replace writes) and suppresses events triggered by the app's own saves; external modifications show a non-blocking banner offering "Reload", "Keep my edits", or "Decide later", preventing silent overwrites.

### PDF Export
- The main process calls Electron's native `webContents.printToPDF`, rendering semantic print HTML in a hidden window without sidebar or toolbar.
- A4 paper, print backgrounds, margins, and a "Document name · Page X / Y" footer; tables and code blocks set `page-break-inside: avoid`.
- Local images resolve to absolute paths relative to the document's directory; code blocks print with fence-language highlighting.
- Degrades to the system print dialog (save as PDF) in browser preview.

### Context Menus
- **Editor body**: right-click any block for — transform to (body / heading 1–6), blockquote, unordered list, code block, cut / copy / paste / select all, copy block Markdown / copy block quote, insert block above/below, duplicate block, move block up/down, delete block.
- **Code blocks**: copy code, switch language (same list as the toolbar dropdown), block-level insert / copy / move / delete.
- **Tables**: insert row above/below, delete row, insert column right, delete column, column alignment (left / center / right / default), copy table Markdown, delete table.
- **Links & images**: open link, copy link / image address, copy image Markdown.
- **Other UI**: tabs (save, save as, reveal in file manager, copy path, close current/others/to the right), file tree (open, reveal, copy full path), text inputs (cut / copy / paste / select all / clear).
- Menus are rendered by `src/contextmenu.js` as a `position: fixed` DOM layer, independent of the editor and excluded from serialization and caret offsets; supports submenus, keyboard up/down/left/right/Enter/Esc navigation, and automatic viewport edge flipping; all editing actions join the undo stack.
- **Right-click preserves selections**: right-clicking inside an existing selection keeps it; outside a selection, the caret is placed at the click point before locating the owning block or table cell.
- **Copy semantics**: the menu's "Cut / Copy" acts on the user-visible rendered text (hidden markers like `.md-mark` are stripped; images use their alt text); "Copy as Markdown" / "Copy Block Markdown" preserve the raw source and all markers, ideal for pasting into other Markdown editors.

### Appearance & Utilities
- **Brand logo**: `assets/logo.svg` is the vector source (blue-purple rounded square + white `TD` letters + an amber caret dot), referenced directly by the sidebar header and browser tab icon; `assets/logo.png` (256×256) and `assets/icon.ico` (16/24/32/48/64/128/256 multi-size) serve the desktop window and the Windows installer / portable executable icons.
- **Auto-update**: packaged builds use electron-updater against GitHub Releases; a silent check runs 5 seconds after launch, new versions download in the background automatically, and a dialog asks "Restart and install now / Later (installs on quit)" — even ignoring the prompt, the update installs on the next quit; menu "Help → Check for Updates..." triggers a manual check. Dev mode (`npm start`) never checks, and offline use is unaffected.
- Light/dark theme switching with persistence, focus mode, sidebar toggle, zoom, status bar (lines/words/characters and file path), and a shortcut help overlay.

## Project Structure

| File | Responsibility |
|---|---|
| `main.js` | Electron main process: window, native menus, file/directory/session IPC, file tree CRUD (Recycle Bin deletes), recent files, image import & clipboard IPC, PDF printing, workspace search & replace IPC |
| `workspace-search.js` | Pure-Node directory search & bulk replace module (file collection, ignored directories, large-file/binary skipping, match caps, CRLF normalization and restoration); its file list is reused by quick open |
| `preload.js` | Secure bridge (`contextIsolation: true`, `nodeIntegration: false`) exposing `searchDirectory` / `replaceInDirectory` / `ask` / session and file-tree operations |
| `index.html` / `styles.css` | App shell, sidebar brand header, find & replace panel with workspace results, light/dark themes, token colors, and context menu styles |
| `assets/` | Brand logo vector source `logo.svg`, PNG `logo.png`, and multi-size Windows icon `icon.ico` |
| `src/markdown.js` | Inline and block parsing, lossless source round-trip, task list/footnote/reference-link rendering, print HTML generation |
| `src/highlight.js` | Zero-dependency lexer (whole-block tokenization, per-line output) |
| `src/contextmenu.js` | Generic context menu rendering with submenus (keyboard navigation, viewport edge flipping, outside-click dismissal) |
| `src/editor.js` | Block editing interactions, caret offsets, IME compatibility, history cache, diff rendering, document-offset selections, editor context menus, and block/table transforms |
| `src/app.js` | Tabs/file tree/outline, autosave, session restore, find & replace with workspace search, source mode, quick open & command palette, HTML/PDF export, shortcuts, and context menus |

## Running

```bash
npm install
npm start
```

Requires Node.js and npm; `npm install` only installs Electron — no compilation or bundling step. Opening `index.html` directly in a browser gives you the degraded editor preview (sample document and shortcuts work; native file dialogs and the directory tree require the Electron build).

## Packaging

`electron-builder` produces the Windows installer and portable build; the app is pure JS with no native modules, loads everything via `loadFile` from `__dirname`, and ships directly inside asar.

```bash
npm install -D electron-builder --no-audit --no-fund
```

The `scripts` and `build` fields in `package.json` are preconfigured: `dist` targets the current platform, `dist:win` targets Windows (`nsis` + `portable`), and `dist:dir` produces an unpacked folder for quick verification; the `files` whitelist keeps `.git` and `node_modules` out of the package, `productName` is `TD`, and the user-data directory is `%APPDATA%\TD` (config from the old `typora-lite` directory is not migrated).

```bash
npm run dist:win
```

Artifacts land in `release/`: `TD Setup 0.1.0.exe` (NSIS installer with a choosable install directory), `TD 0.1.0.exe` (portable), and `win-unpacked/`.

In mainland-China network environments, use the bundled mirrors and make sure `ELECTRON_RUN_AS_NODE` is not inherited by the host process (it makes Electron tools run in Node mode):

```bash
env -u ELECTRON_RUN_AS_NODE \
  ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" \
  ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/" \
  npm run dist:win
```

**Distribution notes**: unsigned Windows installers trigger a SmartScreen prompt; proper distribution requires a code-signing certificate (`build.win.certificateFile`) or Azure Trusted Signing; macOS / Linux packaging requires the respective OS plus signing/notarization — this project is currently validated on Windows targets only.

### Auto-Update Release Flow

`build.publish` in `package.json` points at this repository's GitHub Releases (`lazyBoy1998/TD-markdown-editor`). To release a new version:

1. Bump `version` in `package.json` (e.g. `0.1.0` → `0.2.0`).
2. Run `npm run dist:win` to repackage (`latest.yml` is generated automatically by electron-builder).
3. Create a GitHub Release (tag such as `v0.2.0`) and **Publish** it — draft releases cannot be discovered by the auto-updater.
4. Upload four files: `TD Setup <version>.exe`, `TD <version>.exe`, the matching `.blockmap` (needed for delta updates), and `latest.yml` (update metadata, required by the auto-updater).

Installed older versions detect the Release automatically and download in the background; `autoInstallOnAppQuit` guarantees the update completes on the next quit even if the user dismisses the restart prompt.

## Shortcuts

| Action | Shortcut |
|---|---|
| New / Open / Open folder | `Ctrl+N` / `Ctrl+O` / `Ctrl+Shift+O` |
| Save / Save as / Export PDF / Export HTML | `Ctrl+S` / `Ctrl+Shift+S` / `Ctrl+Shift+E` / `Ctrl+Shift+H` |
| Quick open / Command palette | `Ctrl+P` / `Ctrl+Shift+P` |
| Source mode | `Ctrl+/` |
| Undo / Redo | `Ctrl+Z` / `Ctrl+Y` (or `Ctrl+Shift+Z`) |
| Find / Find and replace | `Ctrl+F` / `Ctrl+H` |
| Workspace (directory) find | `Ctrl+Alt+F` (or the "All files" button in the find panel / menu "Edit → Find in Workspace...") |
| Bold / Italic / Inline code / Link | `Ctrl+B` / `Ctrl+I` / `Ctrl+E` / `Ctrl+K` |
| Selection wrapping | with text selected, type `*` / `` ` `` / `~` / `[` / `(` |
| Code block indent / outdent, inherit-indent newline | `Tab` / `Shift+Tab`, `Enter` |
| Toggle sidebar / theme / focus mode | `Ctrl+\` / `Ctrl+Shift+L` / `Ctrl+Shift+F` |
| Open / navigate / expand / dismiss context menu | right-click / `↑` `↓` / `→` (`←` back) / `Esc` |
| Close tab | `Ctrl+W` |
| Recent files | `Ctrl+1`–`Ctrl+9` |
| Exit focus mode / dismiss overlays | `Esc` |

## Design Constraints & Known Limits

- **Source round-trip invariant**: syntax markers are kept as `<span class="md-mark">` text nodes and collapse visually; `domToText()` matches the raw Markdown exactly. Any new rendering logic must preserve this invariant.
- **Decorator invariant**: code line numbers `.code-ln`, checkbox `input[data-task-box]`, and the code block toolbar are all non-text nodes with `data-decorator="true"` / `data-task-box`, explicitly skipped by `domToText()` and `caretTreeWalker`; a task item's raw `[ ]` / `[x]` lives in the sibling `.md-task-mark`, and a footnote reference `[^id]` embeds its collapsed `.md-mark` inside `<sup data-footnote-id>`.
- **Lexer boundaries**: cross-line comments and strings are recognized per language-family rules; unclosed structures (e.g. a missing `*/`) extend highlighting to the end of the block; nested languages (HTML/JS inside template literals, etc.) are not parsed recursively.
- **External change detection boundaries**: changes are detected by `mtimeMs`; consecutive writes within the same millisecond or a manually backdated mtime may be indistinguishable; conflict banners apply only to open files on disk.
- **Code line numbering**: numbering counts code body lines (fence lines excluded) and stays consistent between editor and print output; `.code-ln-num` nodes grow linearly with very long blocks.
- **Footnote rendering boundaries**: body `[^id]` renders as superscript and definition blocks keep their collapsed source form in the editor; the collected footnote list is generated only in PDF / print output, with no in-editor reflow.
- **Image insertion boundaries**: only image files and clipboard bitmaps are supported, and the document must be saved to disk (images are written to `assets/` next to it with deduplicated naming); unsaved documents are prompted to save first; no base64 embedding.
- **Context menu boundaries**: menus are an app-drawn DOM layer that suppresses the browser's native menu; menu items target the block under the click point, not the whole document — whole-block transforms (quote/list/code) on multi-line paragraph blocks apply to every line of that block; table row/column operations require the caret inside a specific cell (items are disabled otherwise).
- **PDF enhancements not covered**: outline bookmarks, pre-export print preview, and custom headers/footers.
- **Workspace search boundaries**: only `.md` / `.markdown` / `.mdown` / `.mkd` / `.mdx` / `.txt` are scanned; symbolic links, hidden files and hidden directories (`.`-prefixed), and ignored directories such as `.git`, `node_modules`, `dist`, `build`, `release`, `.vscode`, `.idea` are skipped; files over 2 MB or containing NUL bytes (binary) are skipped; caps are 8 levels deep, 400 files, and 1000 hits (overflow is flagged as truncated); matching runs on LF-normalized text with CRLF preserved on write-back; workspace replace skips unsaved files, honors the current find options (case / whole word / regex) with `$1`–`$9` / `$&` / `$$` group support, requires a confirmation dialog, and cannot be undone as a whole in the editor; with no folder open, the "All files" button prompts to open one first.
- **Source mode boundaries**: the source view uses the `textarea`'s native undo stack, which is not continuous with the editing view's block-level stack; find/replace is unavailable while in source mode (the find panel closes automatically); block-level operations of the editing view (context-menu transforms, code block toolbar) are not visible in source mode.
- **Session restore boundaries**: only tabs of saved files are restored (untitled drafts and unsaved content are not recorded); file watching and dirty state are rebuilt from disk content; a corrupt `session.json` is silently ignored.
- **File tree operation boundaries**: create/rename error immediately on duplicate names; deletion always goes to the system Recycle Bin (`shell.trashItem`), with a failure notice if unavailable; rename does not update relative link references inside documents; renaming the root is unavailable.
- **Quick open boundaries**: the file list shares the same collection rules as workspace search (extensions / ignored directories / 400-file cap), falling back to the recent-files list when no folder is open.
- **History stack residual overhead**: each step copies one `blocks.slice()` pointer array, costing O(steps × blocks); documents with tens of thousands of blocks would need line-level incremental patching or chunked rendering.
- **Browser preview**: sandboxed by design — no local directory tree, autosave, or native PDF export (`window.api.importImage` / `readClipboardImage` are stubs returning empty results).

## Maintenance Conventions

This file is the project's feature inventory and source of truth: **every feature addition, modification, or removal must update the corresponding Features, Shortcuts, and Known Limits sections**, keeping the documentation in sync with the implementation.

## License

MIT License. See [LICENSE](LICENSE) for details.

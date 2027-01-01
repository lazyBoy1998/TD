# TD

开源、轻量的 Typora 风格所见即所得 Markdown 桌面编辑器，基于 Electron 构建，**零构建工具、零第三方 Markdown/高亮依赖**。

## 功能特性

### 所见即所得编辑
- 块级单 `contenteditable` 编辑：输入 Markdown 标记后即时渲染为排版效果，光标进入时还原源码。
- 支持标题（`#`–`######`）、加粗、斜体、删除线、行内代码、围栏代码块、引用、有序/无序列表、分割线、链接与图片。
- 空格自动转换：`#`+空格、`>`+空格、`-`+空格、`` ``` ``+空格；`Ctrl+点击`链接在浏览器中打开。
- 删除行为：`Backspace` / `Delete` 对跨块选区执行文档级范围替换；行首退格可剥离 Markdown 前缀或与上一块合并，均纳入撤销栈。
- 中文 IME 合成期间跳过重渲染，避免输入法被打断；光标按字符偏移保持。

### GFM 表格
- 识别表头、分隔行与 `:---` / `:---:` / `---:` 对齐方式，单元格以 CSS Grid 呈现。
- 输入 `| 列标题 |` 后回车，再输入 `| --- | --- |` 自动建表并落入首行单元格。
- 回车新增行、空行退出表格、Tab 在单元格间跳转（末列自动增行）。

### 代码语法着色与代码块工具栏
- 零依赖词法着色器 `src/highlight.js`，编辑器与 PDF 导出共用同一套规则与明暗配色。
- 覆盖 JavaScript/TypeScript、Python、HTML/XML、CSS/SCSS、JSON、SQL、Shell/Bash 与 C/C++/Java/Go/Rust 等 C 系语言，未标注语言时使用通用规则。
- **跨行词法状态**：整块一次分词后按行切分 Token，跨行 `/* ... */` 块注释、JS 模板字符串、Python 三引号字符串与 HTML 注释在续行保持着色；未闭合结构延续到块尾。
- 代码块右上角提供**语言切换下拉**与**一键复制代码**按钮；工具栏为 `data-decorator="true"` 的非文本节点，不参与原文序列化与光标偏移计算。语言切换直接改写围栏首行语言并纳入撤销栈。

### 撤销 / 重做与性能优化
- 自定义双栈历史：连续键入在 700 ms 窗口内合并为一步，Enter、Backspace、Tab、格式化、粘贴等结构操作独立提交。
- **块级结构共享快照**：快照保存块指针数组而非整篇文本副本；未改动块在多个快照间共享。
- 当前内容缓存 + 逐块短路比较，取代每次编辑的全量序列化；撤销/重做时通过差异 DOM 渲染复用公共前后缀节点。
- 双重上限：200 步 + 400 万新增字符预算（约 8 MB 文本增量），超限时优先丢弃最旧条目并保留可撤销基线。

### 查找与替换
- `Ctrl+F` 查找、`Ctrl+H` 查找并替换；支持区分大小写、全词匹配（兼容中文边界）、正则表达式。
- Enter / Shift+Enter 逐项跳转，命中文本以 `<mark class="find-hit">` 保真包裹，不改变原文。
- 正则替换支持 `$1`–`$9`、`$&`、`$$`；「全部替换」作为单次撤销步骤提交；非法正则显示「正则无效」。

### 本地文件管理
- 多标签页、目录树、大纲导航、最近文件（原生菜单 `Ctrl+1`–`Ctrl+9`）、在文件管理器中显示。
- 打开/新建/另存为 `.md`、拖拽文件到窗口打开、关闭标签与未保存更改确认。
- 900 ms 防抖自动保存（仅对已落盘文件），切换标签或关闭窗口前立即落盘。
- **外部文件变更检测**：主进程以 `fs.watch` 配合 2 秒 mtime 轮询监控已打开的文件（兼容原子替换写入），并抑制本应用自身保存触发的事件；检测到外部修改后显示非阻塞提示条，可选择「重新加载」「保留我的编辑」或「稍后处理」，避免静默覆盖。

### PDF 导出
- 主进程调用 Electron 原生 `webContents.printToPDF`，在隐藏窗口渲染语义化打印 HTML，不输出侧边栏与工具栏。
- A4 纸张、打印背景、页边距与「文档名 · 第 X / Y 页」页脚；表格与代码块设置 `page-break-inside: avoid`。
- 本地图片按当前文档目录解析为绝对路径嵌入；代码块按围栏语言着色输出。
- 浏览器预览环境下降级为调用系统打印对话框（可另存为 PDF）。

### 外观与辅助
- 明暗主题切换并持久化、专注模式、侧边栏开关、缩放、状态栏（行数/字数/字符数与文件路径）、快捷键说明弹层。

## 项目结构

| 文件 | 职责 |
|---|---|
| `main.js` | Electron 主进程：窗口、原生菜单、文件/目录 IPC、最近文件、PDF 打印 |
| `preload.js` | 安全桥接（`contextIsolation: true`、`nodeIntegration: false`） |
| `index.html` / `styles.css` | 界面外壳、查找替换面板、明暗主题与 Token 配色 |
| `src/markdown.js` | 行内与块级解析、无损原文往返、打印 HTML 生成 |
| `src/highlight.js` | 零依赖词法着色器（整块分词、按行输出） |
| `src/editor.js` | 块级编辑交互、光标偏移、IME 兼容、历史缓存、差异渲染 |
| `src/app.js` | 标签/文件树/大纲、自动保存、查找替换、导出与快捷键路由 |

## 运行

```bash
npm install
npm start
```

需要 Node.js 与 npm；`npm install` 仅安装 Electron，无编译或打包步骤。直接用浏览器打开 `index.html` 可体验编辑器降级版（示例文档与快捷键可用，原生文件对话框与目录树由 Electron 版提供）。

## 打包

使用 `electron-builder` 生成 Windows 安装程序与免安装便携版；应用为纯 JS、无原生模块，全部资源通过 `loadFile` 从 `__dirname` 加载，可直接封入 asar。

```bash
npm install -D electron-builder --no-audit --no-fund
```

`package.json` 中的 `scripts` 与 `build` 已预置：`dist` 为按当前平台打包，`dist:win` 为 Windows 目标（`nsis` + `portable`），`dist:dir` 仅生成免安装目录用于快速验证；`files` 白名单确保 `.git` 与 `node_modules` 不会混入包内，`productName` 为 `TD`，用户数据目录为 `%APPDATA%\TD`（旧版 `typora-lite` 目录的配置不会自动迁移）。

```bash
npm run dist:win
```

产物输出至 `release/`：`TD Setup 0.1.0.exe`（NSIS 安装版，可选择安装目录）、`TD 0.1.0.exe`（便携版）与 `win-unpacked/`。

国内网络环境下建议指定镜像，并清除宿主进程可能继承的 `ELECTRON_RUN_AS_NODE`（该变量会使 Electron 工具以 Node 模式运行）：

```bash
env -u ELECTRON_RUN_AS_NODE \
  ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" \
  ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/" \
  npm run dist:win
```

**分发注意**：未签名的 Windows 安装包会触发 SmartScreen 提示，正式分发需配置代码签名证书（`build.win.certificateFile`）或使用 Azure Trusted Signing；macOS / Linux 打包需相应系统与签名/公证条件，本项目目前仅针对 Windows 目标验证。

## 快捷键

| 功能 | 快捷键 |
|---|---|
| 新建 / 打开 / 打开文件夹 | `Ctrl+N` / `Ctrl+O` / `Ctrl+Shift+O` |
| 保存 / 另存为 / 导出 PDF | `Ctrl+S` / `Ctrl+Shift+S` / `Ctrl+Shift+E` |
| 撤销 / 重做 | `Ctrl+Z` / `Ctrl+Y`（或 `Ctrl+Shift+Z`） |
| 查找 / 查找并替换 | `Ctrl+F` / `Ctrl+H` |
| 加粗 / 斜体 / 行内代码 / 链接 | `Ctrl+B` / `Ctrl+I` / `Ctrl+E` / `Ctrl+K` |
| 切换侧边栏 / 主题 / 专注模式 | `Ctrl+\` / `Ctrl+Shift+L` / `Ctrl+Shift+F` |
| 关闭标签页 | `Ctrl+W` |
| 最近文件 | `Ctrl+1`–`Ctrl+9` |
| 退出专注模式 / 关闭弹层 | `Esc` |

## 设计约束与已知边界

- **原文往返不变量**：语法标记以 `<span class="md-mark">` 文本节点保留，视觉折叠；`domToText()` 与原始 Markdown 严格一致。新增渲染逻辑时必须维持该不变量。
- **词法着色边界**：跨行注释与字符串按语言族规则识别，未闭合结构（如缺少 `*/`）着色延续至代码块末尾；嵌套语言（如在模板字符串中嵌入 HTML/JS）不做递归解析。
- **外部变更检测边界**：以文件 `mtimeMs` 判定变更，同一毫秒内的连续写入或 mtime 被手动回拨的场景可能无法区分；冲突提示仅针对已打开的磁盘文件。
- **PDF 增强未覆盖**：代码行号、目录书签、导出前打印预览与自定义页眉页脚。
- **历史栈残余开销**：每步有一次 `blocks.slice()` 指针数组拷贝，成本为 O(步数 × 块数)；数万块超长文档需改为行级增量补丁或分卷渲染。
- **浏览器降级版**：受沙箱限制，无本地目录树、自动保存与原生 PDF 导出。

## 维护约定

本文件是该项目的功能清单与事实来源：**每次新增、修改或移除功能时，必须同步更新对应的功能特性、快捷键表和已知边界**，保证文档与实现一致。

## 许可

MIT License，详见 [LICENSE](LICENSE)。

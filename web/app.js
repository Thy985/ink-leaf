import { isAndroid, nativeFile, installMobileUI, compactViewport, narrowViewport } from './mobile.js';
import { parseBlocks, serialize, renderInline, buildDocContext, scanImageRanges, parseTable, updateTableCell, insertTableRow, deleteTableRow, insertTableColumn, deleteTableColumn, setTableColumnAlign, cycleTableAlign, escapeTableCellText, codeParts, mathParts } from './model.js';
import { shouldOpenExternalLink } from './link-activation.js';
import { previewMarkdown, needsPreview, renderDocumentHTML, renderInlineAtom } from './vendor/renderer.js';
import { beginFolderScan } from './folder-panel-state.js';
import { getAgentPanel, restoreAgentPanel, setAgentPanel, syncAgentDock, getViewMode, restoreViewMode, setViewMode, getAgentCollapsed, setAgentCollapsed } from './agent-panel-state.js';
import { initAI, isAIAvailable, toggleAIPanel, handleAICommand, setupSelectionToolbar, openAISettings, resetAIContext, moveAIContext, markAIDocumentChanged, syncPanelVisibility, ensureAgentPanelShell, toggleProposalSelection, focusProposal, handleDocumentHistoryChange } from './ai.js';
import { getProposals, blockRanges, blocksIn, applyEditsToText, subscribe as subscribeProposals } from './proposals.js';
import { initSearch, isSearchAvailable, toggleSearchPanel } from './search.js';
import { initEditorExtras } from './editor-extras.js';
import { createImageViewer } from './image-viewer.js';
import { APP_VERSION } from './version.js';
import { iconSvg } from './icons.js';
import { liquidGlassAvailable, setLiquidGlass } from './liquid-glass.js';

const $ = (id) => document.getElementById(id);
const editor = $('editor');
const source = $('source');
const desktop = window.desktop;
// 平台化快捷键文案：桌面端与 Windows/Linux 网页显 Ctrl，macOS 网页显 ⌘，Android 无物理键盘则不显示键帽。
const accelKey = desktop ? 'Ctrl' : isAndroid ? '' : /mac|iphone|ipad|darwin/i.test(`${navigator.platform} ${navigator.userAgent}`) ? '⌘' : 'Ctrl';
const STORAGE = desktop ? 'inkstone.desktop.draft.v03' : 'inkstone.draft.v03';
// 2026-12-19（D7）：图标按钮与悬停/聚焦释义。
// 图标来自 icons.js 的内联 SVG；提示统一走 data-tip（aria-label 与提示同源），不依赖原生 title。
// 工具栏是 overflow-x:auto; overflow-y:hidden，按钮内 ::after 气泡会被裁掉，所以只用一个全局
// fixed 的 #tooltip：鼠标悬停与键盘 :focus-visible 都能看到，且不改变按钮盒子尺寸。
function setTip(el, tip, accessibleName = tip) {
  el.dataset.tip = tip;
  if (accessibleName !== null) el.setAttribute('aria-label', accessibleName);
}
function mountIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    if (el.querySelector(':scope > .btn-icon')) return;
    const markup = iconSvg(el.dataset.icon);
    if (markup) el.insertAdjacentHTML('afterbegin', markup);
  });
}
const tipEl = $('tooltip');
let tipTarget = null;
function showTip(el) {
  const text = el?.dataset.tip;
  if (!text) return;
  tipTarget = el;
  tipEl.textContent = text;
  tipEl.hidden = false;
  const rect = el.getBoundingClientRect();
  const margin = 8;
  const x = Math.max(margin, Math.min(rect.left + rect.width / 2 - tipEl.offsetWidth / 2, innerWidth - tipEl.offsetWidth - margin));
  let y = rect.bottom + 6;
  if (y + tipEl.offsetHeight > innerHeight - margin) y = Math.max(margin, rect.top - tipEl.offsetHeight - 6);
  tipEl.style.left = `${Math.round(x)}px`;
  tipEl.style.top = `${Math.round(y)}px`;
}
function hideTip() { tipTarget = null; tipEl.hidden = true; }
mountIcons();
document.addEventListener('pointerover', (event) => {
  if (event.pointerType === 'touch') return;
  const el = event.target.closest?.('[data-tip]');
  if (el === tipTarget) return;
  if (el) showTip(el); else hideTip();
});
document.addEventListener('pointerout', (event) => {
  const from = event.target.closest?.('[data-tip]');
  if (from && !from.contains(event.relatedTarget)) hideTip();
});
document.addEventListener('focusin', (event) => {
  const el = event.target.closest?.('[data-tip]');
  if (el && el.matches(':focus-visible')) showTip(el);
});
document.addEventListener('focusout', () => hideTip());
document.addEventListener('pointerdown', hideTip, true);
window.addEventListener('scroll', hideTip, true);
window.addEventListener('resize', hideTip);
let desktopReady = false;
let desktopBusy = false;
let desktopPath = null;
// 首屏：一句话 + 一张安静的纸。能力清单不再写进默认文档（评审 P2-1：旧首屏是一张「已支持」发版表），
// 语法与能力说明收进「帮助」。保留一张中性小表与两条公式，仅为既有桌面 e2e 启动期契约锁定的样本占位。
const SAMPLE = "# 让文字，也让公式成形\n\n这里是 **墨页 v0.9**。继续安静地写。\n\n| 标题 | 正文 |\n| :--- | :--- |\n| 表格 | 点击任意单元格直接编辑，Tab 切换单元格 |\n\n行内公式 $E = mc^2$，也可以自然地写在句子中。\n\n$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$\n\n草稿只保存在当前浏览器、当前网址。Ctrl / ⌘ + S 保存，Ctrl / ⌘ + Shift + S 另存；工具栏可导出离线 HTML。\n"
  .replace('这里是 **墨页 v0.9**。', desktop ? `这里是 **墨页 Windows v${APP_VERSION}**。` : isAndroid ? '这里是 **墨页 Android 适配预览**。' : `这里是 **墨页 v${APP_VERSION}**。`)
  .replace('草稿只保存在当前浏览器、当前网址。Ctrl / ⌘ + S 保存，Ctrl / ⌘ + Shift + S 另存；工具栏可导出离线 HTML。', desktop ? '文字留在你的电脑。Ctrl+O 打开本地文档，Ctrl+S 保存到原文件，Ctrl+Shift+S 另存为，「文件」菜单可导出 HTML 或 PDF。截图可直接粘贴或拖入编辑器，一次可粘贴多张，图片会保存到文档目录并插入相对路径；导出时未加载的本地图片也会自动内嵌，并提示导出路径。尚未保存的内容会自动保留恢复草稿；关闭窗口时会询问是否保存。「帮助」菜单可检查更新。' : isAndroid ? '文字留在此设备。点「导入」打开 Markdown，点「导出 .md」通过系统文件选择器保存新文件；工具栏可导出 HTML。草稿在应用内自动保留；请定期导出备份。' : '草稿只保存在当前浏览器、当前网址。Ctrl / ⌘ + S 保存，Ctrl / ⌘ + Shift + S 另存；工具栏可导出离线 HTML；粘贴截图会以 data URL 内嵌进文档，一次可粘贴多张。');
let blocks = [];
let doc = null;
let activeId = null;
// 富块原文态（2026-12-19 D1）：只有显式动作（双击 / 「编辑原文」按钮 / 键盘）才进入，
// 单击与活动态都保持预览。退出后原文重新隐藏，光标必须离开已隐藏的 `.block-source`。
let sourceEditId = null;
// M5：HTML 块显式源码子编辑态。只由块内「编辑源码」按钮 / 双击 / F2 打开，
// 打开时只读安全预览与源码编辑区同时存在；离开块或 Esc 关闭，非编辑态不出现源码区。
let htmlEditId = null;
// 单击选中的富块（预览态、无光标）：记下选中那一刻的模型光标。只要光标还没动，松手时的
// 选区同步就不得把 activeId 改回光标所在块——否则「单击选中富块」的高亮与「编辑原文」入口
// 会在松手瞬间消失（复审 F1 的另一半）。光标一动（点击别处 / 方向键 / 输入）即失效。
let richSelect = null;
// 表格 WYSIWYG：同一时刻至多一个单元格进入编辑宿主；由 restore/选区同步从模型选区派生，
// 不是第二份独立状态。null 表示当前没有表格单元格在编辑。
let editingCell = null;
// 内部刷新表格 DOM 时会移除当前聚焦的 .cell-editor，浏览器同步派发 blur；这不是用户离开
// 编辑器，若在 blur 里清 editingCell 再 set innerHTML 会与正在进行的替换重入冲突。
let suppressBlur = 0;
// 跨只读表格网格的选区在真实按键前会被 Chromium 收成格内空选区；preserveCollapsedSelection
// 暂存被 selectionchange 覆盖前的非塌陷选区，供紧接着的 keydown 兜底删除/替换使用。
let preserveCollapsedSelection = null;
let composing = false;
let compositionTimer;
let mobileBusy = false;
let sourceMode = false;
let filename = '初见.md';
// 当前 AI 对话绑定的文档标识，换文档时用于清空旧的问答与提案。
let aiContextKey = null;
let savedText = SAMPLE;
let history = [];
let future = [];
let lastEdit = 0;
let lastKind = '';
let beforeSelection = null;
let renderTimer;
let persistTimer;
let toastTimer;
let currentText = SAMPLE;
let draftAvailable = true;
// 条目 21：多文档状态隔离。全局变量（history/future/activeId/currentText/savedText/
// filename/beforeSelection）是当前文档的镜像；切换文档时先把旧文档状态存入
// documentStates，再从新键恢复。草稿按文档分键持久化，切文档不再丢撤销栈。
const documentStates = new Map();
const DOC_STATE_LIMIT = 12; // 保留的文档状态数上限，超出丢最旧（会话级，草稿本身在磁盘）
const docKey = () => desktopPath || filename || '(untitled)';
// 切换文档时 documentStates 用切换前的旧键保存：桌面路径在 installNativeDocument
// 里先于 apply 写入新值，必须在改动前捕获旧键，否则旧状态会存到新键下。
let pendingSwitchKey = null;
// 各加载路径在重置撤销栈/选区之前调用：先把旧文档状态按当前键存好，再捕获旧键。
// 保存必须早于重置——否则存进 documentStates 的撤销栈恒为空。
function leaveDocState() {
  saveDocState();
  pendingSwitchKey = docKey();
}
function saveDocState(key = docKey()) {
  // 只存栈/光标/选区/滚动——正文由加载路径（磁盘或分键草稿）决定，不重复存；
  // text 只是状态的身份凭据，用来判断再按同一键加载进来的是不是同一份文档。
  documentStates.set(key, {
    history: history.slice(-100), future: future.slice(), activeId, beforeSelection,
    text: currentText,
    scrollTop: $('paper-scroll')?.scrollTop || 0,
  });
  while (documentStates.size > DOC_STATE_LIMIT) {
    const first = documentStates.keys().next().value;
    if (first === key) break; // 刚保存的键永远保留
    documentStates.delete(first);
  }
}
function restoreDocState(key, value) {
  const saved = documentStates.get(key);
  // 状态只属于它被保存时的那份内容：加载进来的正文必须是本文档曾出现过的文本
  // （当前正文或撤销栈里的快照）才算「切回」。Web 端按文件名分键，同名的不同文件
  // 共用一个键——若照常恢复，旧选区会落到新正文的任意结构上（例：落进公式内部，
  // 一打开就进入源码态），旧撤销栈还能把另一份文档的文本撤回来。
  const sameDoc = !!saved && (saved.text === value || (saved.history || []).some((h) => h.text === value));
  if (saved && !sameDoc) documentStates.delete(key);
  if (sameDoc) {
    [history, future, activeId, beforeSelection] =
      [saved.history || [], saved.future || [], saved.activeId || null, saved.beforeSelection || null];
    // 栈底补基线：undo 到底时回到「文档打开那一刻」的文本，而不是空串或
    // 前一文档的文本（MEDIUM-1：切回 A 后连撤到栈底会清空正文）。
    history.unshift({ text: value, sel: { a: 0, f: 0 } });
    return saved.scrollTop || 0;
  }
  [history, future, activeId, beforeSelection] = [[], [], null, null];
  return 0;
}
let findMatches = [];
let findIndex = -1;
let findSignature = '';
let namingNew = false;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function text() { return serialize(blocks); }
function toast(message) {
  $('toast').textContent = message;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2500);
}
function readNodeSource(node) {
  const walk = (n) => {
    if (n.nodeType === Node.ELEMENT_NODE) {
      if (n.classList.contains('block-preview') || n.classList.contains('block-mark')) return '';
      // 行内原子（公式/图片/HTML/实体）显示的是渲染结果，源文本完整保存在 data-raw；
      // readBlock 必须回读源文本，不能让 KaTeX/占位文案污染 Markdown。
      if (n.classList.contains('inline-atom')) return n.dataset.raw ?? '';
      // 行内标记装饰壳：文本不属于可编辑流，但**属于源文本**——storeDOM 靠它重建 raw，
      // 缺了它一次原生合并/退格就会把 `**` 从模型里弄丢。
      if (n.classList.contains('syntax-mark')) return n.textContent;
      // An empty `.block-content` holds one filler BR; counting it as `\n` duplicates the line.
      if (n.classList.contains('block-content') && n.childNodes.length === 1 && n.firstChild.nodeName === 'BR') return '';
    }
    return n.nodeType === Node.TEXT_NODE ? n.data : n.nodeName === 'BR' ? (n.dataset?.filler ? '' : '\n') : [...n.childNodes].map(walk).join('');
  };
  return walk(node);
}
function readBlock(node) {
  // Generated nodes contain only text/spans. Native BRs are normalized for fallback input paths.
  // A full block's lone BR is a caret host, not a newline.
  if (node.childNodes.length === 1 && node.firstChild.nodeName === 'BR') return '';
  const block = blocks.find((b) => b.id === node.dataset.id);
  if (block?.type === 'code') {
    // 代码块正文在 contenteditable 高亮宿主里；围栏与语言串始终保存在模型 raw 中。
    const host = node.querySelector('.code-editor');
    if (host) {
      const parts = codeParts(block.raw);
      let suffix = parts.suffix;
      // 原先的空围栏（如 ```js\n```）闭合行前没有换行；一旦写入正文，必须补一个换行
      // 把闭合围栏放回独立行，否则重建出的 ```js\nabc``` 不再是合法围栏代码块。
      if (parts.fenced && host.textContent && suffix && !suffix.startsWith('\n') && !host.textContent.endsWith('\n')) {
        suffix = '\n' + suffix;
      }
      return parts.prefix + host.textContent + suffix;
    }
    return block.raw;
  }
  if (block?.type === 'math') {
    const host = node.querySelector('.math-editor');
    if (host) {
      const parts = mathParts(block.raw);
      return parts.prefix + readNodeSource(host) + parts.suffix;
    }
    return block.raw;
  }
  if (block?.type === 'html') {
    const host = node.querySelector('.html-editor');
    if (host) return readNodeSource(host);
    return block.raw;
  }
  if (block?.type === 'hr') return block.raw;
  if (block?.type === 'table') {
    // WYSIWYG 表格：编辑格只回读自己的 run，再用纯模型替换该格；非编辑格保持 markdown-it
    // 渲染结果，不能从 DOM 反推源（KaTeX/强调的渲染文本不等于 Markdown）。无编辑格时直接
    // 返回模型 raw；只有回退态的 `.block-source` 才从 DOM 读源。
    const run = node.querySelector('.cell-editor');
    if (run) {
      const ctx = cellContextFromNode(run);
      if (ctx) {
        const next = updateTableCell(ctx.block.raw, ctx.row, ctx.col, readNodeSource(run));
        if (next !== null) return next;
      }
    }
    if (node.querySelector('.block-source')) return readNodeSource(node);
    return block.raw;
  }
  return readNodeSource(node);
}
// 块 DOM（按 id 找）。#55 没有这个函数，#53 有；行内标记拦截需要它。
function blockElement(id) {
  return [...editor.children].find((node) => node.dataset.id === id) || null;
}
// 块内可编辑文本节点（`.block-content`，任务项是 `.task-body`）。富块走 `.block-source`，
// 不参与行内标记逻辑。
function editableRun(blockEl) {
  if (!blockEl) return null;
  const direct = blockEl.querySelector('.code-editor, .math-editor, .html-editor');
  if (direct) return direct;
  if (blockEl.classList.contains('rich-block')) return null;
  return blockEl.querySelector('.block-content') || blockEl.querySelector('.task-body') || blockEl;
}
// 行内标记装饰壳（`.syntax-mark`）在块内 raw 坐标里的区间。阶段 2 起标记是原子元素而不是
// 文本节点：区间直接读渲染期记录的 data-at/data-end（相对 decorate 传入的字符串），
// 再加块前缀基址换算到块 raw 坐标系。返回值与 point() 的 p.offset 同一坐标系。
function inlineMarkerRanges(blockEl) {
  if (!blockEl) return [];
  const block = blocks.find((b) => b.id === blockEl.dataset.id);
  if (!block) return [];
  const cellRun = block.type === 'table' ? blockEl.querySelector('.cell-editor') : null;
  if (cellRun) {
    // 单元格 run 的 data-at 相对格内容文本，偏移基址取该格在块 raw 中的起点。
    const offsetBase = Number(cellRun.dataset.start);
    const ranges = [];
    for (const span of cellRun.querySelectorAll('.syntax-mark')) {
      ranges.push({ span, at: offsetBase + Number(span.dataset.at), end: offsetBase + Number(span.dataset.end) });
    }
    return ranges;
  }
  const run = editableRun(blockEl);
  if (!run) return [];
  const offsetBase = contentNode(block).start;
  const ranges = [];
  for (const span of run.querySelectorAll('.syntax-mark')) {
    ranges.push({
      span,
      at: offsetBase + Number(span.dataset.at),
      end: offsetBase + Number(span.dataset.end),
    });
  }
  return ranges;
}
// 行内标记装饰壳（阶段 2）：与 model.js 的 syntax() 同构，供块级前缀（脚注/链接定义）
// 直接复用。data-at/data-end 相对 decorate 传给 renderInline 的字符串，这里恒为 0..前缀长。
function syntaxMark(marker, kind) {
  return `<span class="syntax-mark" data-mark="${kind}" data-at="0" data-end="${marker.length}" contenteditable="false" aria-hidden="true">${esc(marker)}</span>`;
}
// Marker text the editable content run does not own. It is put back around the DOM text so a
// native InputEvent (`storeDOM` re-reads the DOM) still yields the exact Markdown source.
const MARK_PREFIX_RE = { heading: /^ {0,3}#{1,6}(?:[ \t]+|$)/, list: /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/, quote: /^ {0,3}> ?/ };
function withMarkers(node, text) {
  const block = blocks.find((b) => b.id === node.dataset.id);
  if (!block) return text;
  // Rich blocks expose their full raw source in `.block-source`; do not add the block prefix a
  // second time. Decide from the DOM because `storeDOM` runs before `blocks` is rebuilt.
  if (node.querySelector('.block-source')) return text;
  if (block.style === 'setext') {
    // Content first, underline last: the underline is a trailing decoration, not a prefix.
    const underline = node.querySelector('.block-mark.setext-underline')?.textContent || '';
    const closing = node.querySelector('.block-mark[data-mark="heading"]:not(.setext-underline)')?.textContent || '';
    return text + closing + underline;
  }
  if (!isBlockMarker(block)) return text;
  // A task item renders a checkbox instead of the `- [ ] ` decoration, so the live DOM has no
  // marker to read; fall back to the source prefix rather than silently dropping it. The
  // `.task-body` run already excludes `[ ] `, so the whole source prefix is what is missing.
  const task = block.type === 'list' && node.querySelector('.task-box');
  const prefix = (task ? '' : node.querySelector('.block-mark[data-mark]')?.textContent)
    || block.raw.match(/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+\[[ xX]\][ \t]+/)?.[0]
    || block.raw.match(MARK_PREFIX_RE[block.type])?.[0] || '';
  return prefix + text;
}
// Live source length of a rendered block. A marker's text lives in its decoration, not the run,
// so `readBlock` alone under-counts; offsets are in source coordinates, so the marker counts.
function blockLength(node) {
  const block = blocks.find((b) => b.id === node.dataset.id);
  // 表格编辑态读 DOM 会走 updateTableCell → serializeTable 规范化整表，返回长度不再等于
  // 模型 raw.length，table 之后的块偏移会整体漂移。量长度只能看模型 raw。
  if (block?.type === 'table') return block.raw.length;
  // 任务项显示复选框代替 `- [ ] ` 前缀，DOM 里根本没有这段文本；必须在提前返回之前
  // 先判断，否则 point() 的 prior 会少算前缀，光标被定位到上一个块（复审 B-1）。
  if (block && node.querySelector('.task-box')) {
    const task = block.raw.match(/^([ \t]*(?:[-+*]|\d+[.)])[ \t]+\[[ xX]\][ \t]+)/);
    return (task ? task[1].length : 0) + readBlock(node).length;
  }
  const run = node.querySelector('.block-content');
  if (!run) return readBlock(node).length;
  const mark = node.querySelector('.block-mark[data-mark]')?.textContent.length || 0;
  const suffix = node.querySelector('.block-mark[data-mark="heading"]:last-child')?.textContent.length || 0;
  return mark + readBlock(node).length + suffix;
}
// 从 root 起点到 (node, offset) 之间的**可见**文本长度：跳过所有 `.syntax-mark`
// 装饰壳。Range.toString() 会把 contenteditable=false 元素的文本一并计入，直接用它
// 会让模型偏移多出标记长度（阶段 1 的 B1 同根因）。
function visibleBefore(root, node, offset) {
  const r = document.createRange();
  r.selectNodeContents(root);
  try { r.setEnd(node, offset); } catch { return null; }
  let length = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let tn;
  while ((tn = walker.nextNode())) {
    // 壳内文本不属于可见流（也不属于可编辑流）：跳过，否则点号测量多出标记长度。
    if (tn.parentElement?.closest('.syntax-mark')) continue;
    if (tn === node) length += Math.min(offset, tn.data.length);
    else if (r.intersectsNode(tn)) length += tn.data.length;
  }
  return length;
}
// 行内标记的偏移映射（阶段 3，2026-12-03）：可见文本 ↔ 源文本的唯一换算入口。
// 为什么要有它：行内标记改成「只在光标所在块显示」之后，非活动块的壳是 display:none，
// 壳在 DOM 里既不占宽度也拿不到光标；任何靠壳的几何/兄弟结构反推偏移的写法都会失真
// （实测：逐字符输入 `前**粗**后` 得到 `前**粗后**`）。这里只读渲染期记录的
// data-at/data-end，与壳是否可见无关。
function inlineMapForRun(run, base, raw) {
  const markers = [...run.querySelectorAll('.syntax-mark')]
    .map((span) => ({ span, at: base + Number(span.dataset.at), end: base + Number(span.dataset.end) }))
    .filter((m) => m.end > m.at)
    .sort((a, b) => a.at - b.at);
  // visible 是「跳过标记之后」的可见文本偏移（标记宽度恒为 0）。
  // bias 只影响「可见位置正好落在标记边界」时标记算在光标前还是后：
  // 默认 'before'（标记属于光标右侧），与阶段 2 comparePoint 的语义一致。
  const toSource = (visible, bias = 'before') => {
    let behind = 0;
    for (const m of markers) {
      const visAt = m.at - base - behind;
      if (visible < visAt) break;
      if (visible === visAt) {
        if (bias === 'after') { behind += m.end - m.at; continue; }
        break;
      }
      behind += m.end - m.at;
    }
    return Math.min(base + visible + behind, raw.length);
  };
  return { base, markers, toSource };
}
function blockInlineMap(blockEl) {
  const run = editableRun(blockEl);
  const block = blockEl ? blocks.find((b) => b.id === blockEl.dataset.id) : null;
  if (!run || !block) return null;
  return inlineMapForRun(run, contentNode(block).start, block.raw);
}
// 光标贴着壳的哪一侧。文本节点末尾且右边是壳 → 光标在标记之前；文本开头且左边是壳 →
// 光标在标记之后。向上爬到可编辑 run 里再找兄弟，因为壳常与 `strong`/`em` 同级。
function markerSide(node, offset, run) {
  const isShell = (n) => Boolean(n && n.nodeType === Node.ELEMENT_NODE && n.classList?.contains('syntax-mark'));
  const sibling = (n, dir) => {
    let current = n;
    while (current && current !== run) {
      const next = dir === 'next' ? current.nextSibling : current.previousSibling;
      if (next) return next;
      current = current.parentNode;
    }
    return null;
  };
  if (node.nodeType === Node.TEXT_NODE) {
    if (offset === node.data.length && isShell(sibling(node, 'next'))) return 'before';
    if (offset === 0 && isShell(sibling(node, 'prev'))) return 'after';
  } else if (node.nodeType === Node.ELEMENT_NODE) {
    const after = node.childNodes[offset];
    const before = node.childNodes[offset - 1];
    if (isShell(after)) return 'before';
    if (isShell(before)) return 'after';
  }
  return 'before';
}
// 表格结构化定位：把块内 raw 偏移钳到所属单元格。落在格外的管道/换行处时选最近的
// 前一个格（块首落在第一个格之前则选首格），绝不把光标放进只读的渲染单元格。
function tableCellAt(block, offset) {
  const table = parseTable(block.raw);
  if (!table) return null;
  let best = null;
  for (let row = 0; row < table.rows.length; row++) {
    for (let col = 0; col < table.rows[row].length; col++) {
      const cell = table.rows[row][col];
      if (offset >= cell.start && offset <= cell.end) return { row, col, cell, table };
      if (cell.end <= offset) best = { row, col, cell, table };
    }
  }
  if (best) return best;
  const cell = table.rows[0]?.[0];
  return cell ? { row: 0, col: 0, cell, table } : null;
}
function cellContextFromNode(node) {
  const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  const run = el?.closest?.('.cell-editor');
  if (!run) return null;
  const blockEl = run.closest('.block');
  const block = blocks.find((b) => b.id === blockEl?.dataset.id);
  if (!block) return null;
  const table = parseTable(block.raw);
  const row = Number(run.dataset.row);
  const col = Number(run.dataset.col);
  const cell = table?.rows?.[row]?.[col];
  if (!cell) return null;
  const index = blocks.indexOf(block);
  return {
    run, blockEl, block, table, row, col, cell, index,
    start: cell.start,
    end: cell.end,
    blockStart: blockSourceStart(index),
  };
}
function domRunPoint(root, remaining) {
  let left = Math.max(0, remaining);
  const indexIn = (parent, node) => [...parent.childNodes].indexOf(node);
  const walk = (parent) => {
    for (const child of parent.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (child.parentElement?.closest('.syntax-mark')) continue;
        if (left <= child.data.length) {
          if (left === child.data.length && child.nextSibling?.dataset?.filler) {
            return [parent, indexIn(parent, child.nextSibling)];
          }
          return [child, left];
        }
        left -= child.data.length;
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.classList.contains('syntax-mark')) {
          const span = Number(child.dataset.end) - Number(child.dataset.at);
          if (left <= span) return left * 2 <= span ? [parent, indexIn(parent, child)] : [parent, indexIn(parent, child) + 1];
          left -= span;
        } else if (child.nodeName === 'BR') {
          if (left === 0 && child.dataset?.filler) return [parent, indexIn(parent, child)];
        } else {
          const hit = walk(child);
          if (hit) return hit;
        }
      }
    }
    return null;
  };
  const hit = walk(root);
  if (hit) return hit;
  const tail = root.lastChild;
  if (tail?.nodeType === Node.TEXT_NODE && !tail.parentElement?.closest('.syntax-mark')) return [tail, tail.data.length];
  return [root, root.childNodes.length];
}

function point(node, offset) {
  if (!node || !editor.contains(node)) return null;
  let el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const block = el.closest('.block');
  if (!block) {
    if (node === editor) return offset === 0 ? 0 : text().length;
    return null;
  }
  if (el.closest('.block-preview') && !el.closest('.code-editor, .math-editor, .html-editor')) {
    // 只有活动单元格的 `.cell-editor` 是可编辑 run；其余预览内容仍不参与光标映射。
    const cellRun = el.closest('.cell-editor');
    if (!cellRun) return null;
    const ctx = cellContextFromNode(cellRun);
    if (!ctx) return null;
    const index = blocks.findIndex((b) => b.id === block.dataset.id);
    if (index < 0) return null;
    const prior = [...editor.children].slice(0, index).reduce((n, b) => n + blockLength(b) + 1, 0);
    const map = inlineMapForRun(cellRun, ctx.start, ctx.block.raw);
    // 与普通块同一套原子吸附：点击原子本体时按整颗文本/子节点位置判前后半区，
    // 不能让 inlineMap 的默认 bias 把它一律吸回原子起点。
    const host = node.nodeType === Node.ELEMENT_NODE
      ? node.closest('.syntax-mark')
      : node.parentElement?.closest('.syntax-mark');
    if (host && cellRun.contains(host) && host.classList.contains('inline-atom')) {
      const hit = map.markers.find((marker) => marker.span === host);
      if (hit) {
        let frac = 0.5;
        if (node.nodeType === Node.TEXT_NODE) {
          const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
          let total = 0, before = 0, tn, seen = 0;
          while ((tn = walker.nextNode())) {
            if (tn === node) before = seen + offset;
            seen += tn.data.length;
          }
          total = seen;
          frac = total ? before / total : 0.5;
        } else if (node === host) {
          frac = offset >= host.childNodes.length ? 1 : 0;
        }
        return prior + (frac <= 0.5 ? hit.at : hit.end);
      }
    }
    const visible = visibleBefore(cellRun, node, offset);
    if (visible === null) return null;
    return prior + map.toSource(visible, markerSide(node, offset, cellRun));
  }
  const index = blocks.findIndex((b) => b.id === block.dataset.id);
  if (index < 0) return null;
  // Markers are not text: a caret that lands on one (or in the padding before the content) is
  // clamped to the content edge, so offsets never count `## ` or `- ` as characters the user typed.
  const bounds = contentNode(blocks[index]);
  // 任务项的可编辑 run 是 `.task-body`（没有 `.block-content`），用统一入口取，避免整块
  // Range 把复选框等非文本内容算进偏移。
  const content = editableRun(block);
  const prior = [...editor.children].slice(0, index).reduce((n, b) => n + blockLength(b) + 1, 0);
  if (!content) {
    // 富块（code / table / math / html）把源文放在 `.block-source` 里，光标只可能落在那里。
    // 只在源文壳内部量长度，不再用「整块 Range 长度 + 钳到 bounds.end」：storeDOM 时 DOM
    // 已经比 blocks 多一个字符，钳到旧的 bounds.end 恰好把这个字符吞掉——输入 ```js 会变成
    // ```s，收尾围栏被并进正文（内容损坏，不是显示问题）。
    const sourceEl = block.querySelector('.block-source');
    if (sourceEl && sourceEl.contains(node)) {
      const range = document.createRange();
      range.selectNodeContents(sourceEl);
      try { range.setEnd(node, offset); } catch { return null; }
      return prior + range.toString().length;
    }
    // 非富块（脚注/链接定义）的 DOM 文本直接铺在块上；仍按 bounds 钳位，避免把装饰壳算进去。
    const range = document.createRange();
    range.selectNodeContents(block);
    try { range.setEnd(node, offset); } catch { return null; }
    return prior + Math.min(Math.max(range.toString().length, bounds.start), bounds.end);
  }
  if (!content.contains(node)) {
    // 光标落在块级容器上（End/Home 把 caret 停到块 div 的子边界）：按 content 的
    // 子序判定在内容之前还是之后，段落块没有 block-mark 可借，不能一律取 start。
    if (node === block || el === block) {
      const idx = [...block.children].indexOf(content);
      if (idx !== -1 && offset > idx) return prior + bounds.end;
      if (idx !== -1 && offset < idx) return prior + bounds.start;
    }
    return prior + (el.closest('.block-mark') ? bounds.end : bounds.start);
  }
  // 阶段 2：光标不可能真的落进 contenteditable=false 的壳（真实点击会吸附到壳外），
  // 但合成选区（测试的 setBaseAndExtent）与浏览器残留可能把端点放进壳文本——按
  // 阶段 1 的规则吸附到较近一端，模型偏移绝不越过标记。
  const host = node.nodeType === Node.ELEMENT_NODE
    ? node.closest('.syntax-mark')
    : node.parentElement?.closest('.syntax-mark');
  if (host && content.contains(host)) {
    const ranges = inlineMarkerRanges(block);
    const hit = ranges.find((range) => range.span === host);
    if (hit) {
      let frac = 0.5;
      if (host.classList.contains('inline-atom')) {
        // 行内原子内部可能是 KaTeX 的多层 span：按整颗原子内文本的相对位置吸附到前/后边界，
        // 行尾 End 落进最后一个文本节点时得到 end，不能在原子中间输入。
        if (node.nodeType === Node.TEXT_NODE) {
          const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
          let total = 0, before = 0, tn, seen = 0;
          while ((tn = walker.nextNode())) {
            if (tn === node) before = seen + offset;
            seen += tn.data.length;
          }
          total = seen;
          frac = total ? before / total : 0.5;
        } else if (node === host) {
          frac = offset >= host.childNodes.length ? 1 : 0;
        }
      } else {
        const tn = host.firstChild;
        frac = node.nodeType === Node.TEXT_NODE && tn === node && tn.data.length ? offset / tn.data.length : 0.5;
      }
      return prior + (frac <= 0.5 ? hit.at : hit.end);
    }
  }
  // 块前缀（标题 `## `、任务 `- [ ] `、列表、引用）不在可编辑 run 里，但属于源文本；
  // 偏移统一按 contentNode().start 加上，不与 DOM 长度混淆。富块不进入这里。
  // 阶段 3：标记长度不再靠 comparePoint 逐个累加（壳一旦 display:none，比较就不成立），
  // 改由渲染期区间驱动的 blockInlineMap 一次换算；bias 由光标贴壳的哪一侧决定。
  const visible = visibleBefore(content, node, offset);
  if (visible === null) return null;
  const map = blockInlineMap(block);
  if (!map) return prior + bounds.start + visible;
  return prior + map.toSource(visible, markerSide(node, offset, content));
}
function selection() {
  if (sourceMode) return { a: source.selectionStart, f: source.selectionEnd };
  const s = window.getSelection();
  const a = point(s?.anchorNode, s?.anchorOffset);
  const f = point(s?.focusNode, s?.focusOffset);
  return a === null || f === null ? null : { a, f };
}
function locate(position) {
  let n = Math.max(0, Math.min(position, text().length));
  for (let i = 0; i < blocks.length; i++) {
    if (n <= blocks[i].raw.length || i === blocks.length - 1) return { block: blocks[i], offset: Math.min(n, blocks[i].raw.length), index: i };
    n -= blocks[i].raw.length + 1;
  }
  return { block: blocks[0], offset: 0, index: 0 };
}
function domPoint(pos) {
  const { block, offset } = locate(pos);
  const el = [...editor.children].find((n) => n.dataset.id === block.id);
  // 表格编辑格：偏移先扣掉格内容起点，再走与普通 run 相同的文本/标记区间规则。
  if (block.type === 'table') {
    const run = el.querySelector('.cell-editor');
    if (run) {
      const ctx = cellContextFromNode(run);
      if (ctx && ctx.block.id === block.id) {
        const rel = Math.max(0, Math.min(offset - ctx.start, ctx.end - ctx.start));
        return domRunPoint(run, rel);
      }
    }
  }
  const bounds = contentNode(block);
  const run = editableRun(el);
  const root = run || el.querySelector('.block-content') || el.querySelector('.block-source') || el;
  // 目标偏移是**源**坐标（含标记字符）。root 内的源坐标要扣掉块前缀或代码/公式定界符。
  let remaining = Math.max(0, offset - (run ? bounds.start : 0));
  const indexIn = (parent, node) => [...parent.childNodes].indexOf(node);
  // 阶段 3：递归走 DOM。文本记源长、装饰壳记渲染期区间；壳可能 display:none（非活动块），
  // 所以只问「源偏移落在壳内哪一半」，不读宽度、不靠兄弟结构猜。
  const walk = (parent) => {
    for (const child of parent.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        // 壳内文本不算可编辑流长度（标记长度由壳的源区间单独计入）。
        if (child.parentElement?.closest('.syntax-mark')) continue;
        if (remaining <= child.data.length) {
          // 尾随换行后的空行只有占位 BR 可站：停到 BR 之前，否则 Chromium 会把下一次输入
          // 折回换行符之前（围栏语言串被污染）。BR 本身不占源长度，模型偏移不变。
          if (remaining === child.data.length && child.nextSibling?.dataset?.filler) {
            return [parent, indexIn(parent, child.nextSibling)];
          }
          return [child, remaining];
        }
        remaining -= child.data.length;
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.classList.contains('syntax-mark')) {
          const span = Number(child.dataset.end) - Number(child.dataset.at);
          if (remaining <= span) {
            // 落在标记内部：前半贴壳前、后半贴壳后。壳隐藏时两者视觉同点，源侧不同——
            // 只有壳前后的子边界能表达这两种位置。
            return remaining * 2 <= span ? [parent, indexIn(parent, child)] : [parent, indexIn(parent, child) + 1];
          }
          remaining -= span;
        } else if (child.nodeName === 'BR') {
          if (child.dataset?.filler && remaining === 0) return [parent, indexIn(parent, child)];
        } else {
          const hit = walk(child);
          if (hit) return hit;
        }
      }
    }
    return null;
  };
  const hit = walk(root);
  if (hit) return hit;
  // 走完 root：停在最后一个可见文本末尾；以壳收尾时停在壳之后（root 的子边界）。
  const tail = root.lastChild;
  if (tail?.nodeType === Node.TEXT_NODE && !tail.parentElement?.closest('.syntax-mark')) return [tail, tail.data.length];
  return [root, root.childNodes.length];
}
// 光标落点与原文态必须一致（2026-12-19 D1）：富块的 `.block-source` 在预览态是隐藏的，
// 光标停进去会被浏览器丢掉——所以任何把光标放进富块的路径（方向键、查找、撤销、渲染后恢复）
// 都要先打开原文态；光标离开富块则必须关掉原文态，否则预览回不来。
function syncSourceEdit(block) {
  const tableWysiwyg = block && block.type === 'table' && Boolean(blockElement(block.id)?.querySelector('.table-wysiwyg'));
  const next = block && block.type === 'table' && !tableWysiwyg ? block.id : null;
  if (next === sourceEditId) return;
  sourceEditId = next;
  if (next) ensureSourceFiller(blockElement(next), block);
}
// 尾随换行的原文没有文字宿主：不加占位 BR，Chromium 会把光标折回换行符之前（```js 回车后
// 输入 x 得到 ```jsx）。decorate 只在「装饰那一刻恰好是活动块」时补 BR，后开原文态的块要补一次。
function ensureSourceFiller(node, block) {
  const source = node?.querySelector('.block-source');
  if (!source || !block.raw.endsWith('\n') || source.querySelector('br[data-filler]')) return;
  const br = document.createElement('br');
  br.dataset.filler = '1';
  source.append(br);
}
// 显式进入原文态：先把原文显示出来（覆盖层，块高锁在预览态），再放光标。
function enterSourceEdit(id, offset = 0) {
  const index = blocks.findIndex((b) => b.id === id);
  const block = blocks[index];
  if (!block || !needsPreview(block)) return;
  sourceEditId = id;
  richSelect = null;
  activeId = id;
  ensureSourceFiller(blockElement(id), block);
  updateActive();
  const at = blockSourceStart(index) + Math.max(0, Math.min(offset, block.raw.length));
  restore({ a: at, f: at });
}
// 退出原文态：原文重新隐藏，光标不能留在里面——挪到最近的纯文本块边界（上一块末尾 / 下一块开头）。
function exitSourceEdit({ focus = true } = {}) {
  if (!sourceEditId) return;
  const leavingId = sourceEditId;
  const index = blocks.findIndex((b) => b.id === sourceEditId);
  sourceEditId = null;
  richSelect = null;
  activeId = null;
  updateActive();
  // 离开手打/原文态后，合法表格要切回 WYSIWYG 网格；畸形表则由 decorate 继续回退双态。
  if (blocks.find((b) => b.id === leavingId)?.type === 'table') refreshTableBlock(leavingId);
  if (index < 0) return;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (needsPreview(blocks[i])) continue;
    const at = blockSourceStart(i) + blocks[i].raw.length;
    restore({ a: at, f: at }, { focus });
    return;
  }
  for (let i = index + 1; i < blocks.length; i += 1) {
    if (needsPreview(blocks[i])) continue;
    restore({ a: blockSourceStart(i), f: blockSourceStart(i) }, { focus });
    return;
  }
  // 全文只有富块：没有可落脚的纯文本边界，只能放掉焦点（否则光标停在隐藏原文里）。
  if (focus) editor.blur();
}
// 切换/刷新表格块的编辑格 DOM（不重建整篇文档，不打断其他块）。
function refreshTableBlock(blockId) {
  const node = blockElement(blockId);
  const block = blocks.find((candidate) => candidate.id === blockId);
  if (!node || !block) return;
  suppressBlur += 1;
  try { node.innerHTML = block.raw ? decorate(block) : '<span class="block-content"><br></span>'; }
  finally { suppressBlur -= 1; }
  node._key = blockKey(block);
  node._stale = block.type === 'code' && block.id === activeId;
  enhanceImages(node);
}
// 编辑格由模型选区派生：光标进入合法表格块就同步到所在格，离开表格/进入其他块就退出。
// DOM 必须跟着 editingCell 刷新，否则会出现「光标在格 A、可编辑宿主在格 B」的双轨状态。
function syncTableEditingCell(position, request = null, auto = false) {
  let want = null;
  if (!sourceMode && position != null) {
    const loc = locate(position);
    const block = loc.block;
    const node = blockElement(block.id);
    if (block.type === 'table' && node && node.querySelector('.table-preview') && !node.querySelector('.block-source')) {
      const hit = tableCellAt(block, loc.offset);
      if (hit && request && request.blockId === block.id) {
        // 显式进入：点击单元格或 Enter/Tab 栅格导航。
        want = { blockId: block.id, row: request.row, col: request.col };
      } else if (hit && editingCell && editingCell.blockId === block.id) {
        // 已有编辑格跟随光标在其内容内移动。短行补齐出的多个空单元格共享行尾同一个
        // 源偏移，tableCellAt 只会命中第一个；光标仍在当前格时不能被它抢回。
        const current = parseTable(block.raw)?.rows?.[editingCell.row]?.[editingCell.col];
        const stays = current && loc.offset >= current.start && loc.offset <= current.end;
        want = stays ? editingCell : { blockId: block.id, row: hit.row, col: hit.col };
      } else if (hit && auto) {
        // restore 的非点击路径（查找跳转、源码视图往返、撤销/恢复）落到合法 WYSIWYG 表格时
        // 自动进最近单元格，不能把合法表退回源码双态。手打合并进表格的那一步由 restore
        // 传入 auto=false 挡住，保持源码双态继续输入。
        want = { blockId: block.id, row: hit.row, col: hit.col };
      }
    }
  }
  const same = (!want && !editingCell)
    || (want && editingCell && editingCell.blockId === want.blockId && editingCell.row === want.row && editingCell.col === want.col);
  if (same) return;
  const oldId = editingCell?.blockId;
  editingCell = want;
  const ids = new Set([oldId, want?.blockId].filter(Boolean));
  ids.forEach((id) => refreshTableBlock(id));
}
// `reveal` pins the block the caret was just placed in: its marker stays visible for that
// render only, so Backspace shows `## ` exactly as Typora does instead of deleting hidden text.
function restore(sel, { focus = true, cell = null } = {}) {
  if (!sel) return;
  if (sourceMode) {
    if (focus) source.focus();
    source.setSelectionRange(sel.a, sel.f);
    return;
  }
  const previousActive = activeId;
  const landed = locate(sel.f).block;
  activeId = landed.id;
  // 手打表格换行后把新行并回同一表格块时，旧的活动块已被 parseBlocks 合并/删除；这一步
  // 不能自动吸进单元格，否则管道会被当格内容转义。其余 restore 路径允许按落点自动进格。
  const prevAlive = !previousActive || previousActive === activeId || blocks.some((b) => b.id === previousActive);
  syncTableEditingCell(sel.f, cell, !cell && prevAlive);
  if (previousActive && previousActive !== activeId) {
    const prev = blocks.find((b) => b.id === previousActive);
    // 离开手打中的表格块时重建它，恢复普通 WYSIWYG 网格。
    if (prev?.type === 'table') refreshTableBlock(previousActive);
  }
  // 表格块被激活但没有显式编辑格（如刚手打成型或键盘落入）时，切到含 .block-source 的回退
  // 模板再进原文态，保证光标有可见宿主；点击单元格的编辑格不受影响。
  if (landed.type === 'table' && !editingCell && blockElement(activeId)?.querySelector('.table-wysiwyg')) refreshTableBlock(activeId);
  syncSourceEdit(landed);
  updateActive();
  if (focus) editor.focus({ preventScroll: true });
  // HTML 块非源码子编辑态没有可停靠的可编辑宿主：程序化跳转/撤销落点时保持安全预览，
  // 不把隐藏的 .block-source 打开成原文态；要编辑必须显式进入源码子模式。
  if (landed.type === 'html' && htmlEditId !== landed.id) {
    richSelect = { id: landed.id, a: sel.a, f: sel.f };
    const preview = blockElement(landed.id)?.querySelector('.html-preview');
    if (preview) {
      const r = document.createRange();
      r.setStart(preview, 0);
      r.collapse(true);
      const hs = window.getSelection();
      hs.removeAllRanges();
      hs.addRange(r);
    }
    return;
  }
  const s = window.getSelection();
  const [a, ao] = domPoint(sel.a);
  const [f, fo] = domPoint(sel.f);
  s.setBaseAndExtent(a, ao, f, fo);
  // Chromium normalizes a caret in empty content to a line *after* it, so a split at the end of
  // a block would land one character late. Give the empty block a BR and re-place the caret.
  const target = a === f && f.nodeType === Node.ELEMENT_NODE && f.classList.contains('block-content') && !f.firstChild ? f : null;
  if (target) {
    target.append(document.createElement('br'));
    const fresh = document.createRange();
    fresh.setStart(target, 0);
    fresh.collapse(true);
    s.removeAllRanges();
    s.addRange(fresh);
  }
}
function headingParts(block) {
  if (block.style === 'setext') {
    const lines = block.raw.split('\n');
    const underline = lines.pop() ?? '';
    return { content: lines.join('\n'), prefix: null, suffix: null, underline, lead: '' };
  }
  // 行首缩进与 ATX 标记一样不是正文：它只是原文的排版细节，不该被光标吃进去。
  const lead = block.raw.match(/^ {0,3}(?=#)/)?.[0] || '';
  const prefix = block.raw.match(/^ {0,3}#{1,6}(?:[ \t]+|$)/)?.[0] || '';
  const rest = block.raw.slice(lead.length + prefix.length);
  const suffix = rest.match(/[ \t]+#+[ \t]*$/)?.[0] || null;
  return { content: suffix ? rest.slice(0, -suffix.length) : rest, lead, prefix, suffix, underline: null };
}

function headingLabel(block) {
  const { content } = headingParts(block);
  return content.replace(/\n/g, ' ').replace(/[*_`~]/g, '').trim() || '未命名标题';
}

const FN_DEF_PREFIX_RE = /^( {0,3}\[\^[^\]\s]{1,64}\]:[ \t]*)([\s\S]*)$/;
const LINK_DEF_PREFIX_RE = /^( {0,3}\[[^\]\s]{1,64}\]:[ \t]*)(\S+)([\s\S]*)$/;
const TYPE_CLASS = { footnoteDef: 'footnote-def', linkDef: 'link-def' };
// Block-level Markdown prefixes (`## `, `- `, `> `, `1. `) render as an atomic decoration on the
// block itself, never as editable text (issue #52). Kept out of `contenteditable` and therefore
// out of `.textContent`, so the DOM text of a block is exactly its content and a caret that
// reaches a block's start is at source offset `lead + prefix`, not zero.
const BLOCK_PREFIX = {
  heading: (raw) => raw.match(/^ {0,3}#{1,6}(?:[ \t]+|$)/)?.[0] || '',
  list: (raw) => raw.match(/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/)?.[0] || '',
  quote: (raw) => raw.match(/^ {0,3}> ?/)?.[0] || '',
};
const TASK_PREFIX_RE = /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+\[[ xX]\][ \t]+/;
function blockPrefix(block) { return BLOCK_PREFIX[block.type]?.(block.raw) || ''; }
// A task item's `- [ ] ` is a single prefix even though the checkbox replaces it in the DOM.
function sourcePrefix(block) {
  if (block.type === 'list' && TASK_PREFIX_RE.test(block.raw)) return block.raw.match(TASK_PREFIX_RE)[0];
  return blockPrefix(block);
}
// Blocks whose leading marker becomes a decoration. A heading or list item that also holds a
// formula, image, raw HTML or escape keeps the rich source/preview pair: those depend on the
// markdown-it path, and the edit marks the raw text there anyway.
function isBlockMarker(block) { return Boolean(blockPrefix(block)) && !needsPreview(block); }
// The main text flow the caret can enter. A trailing `##` or Setext underline is still a
// decoration, but it sits *after* the flow, so `end` must include it: otherwise a caret at the
// end of a heading could never append source past the closing marker.
function contentNode(block) {
  const prefix = sourcePrefix(block).length;
  const raw = block.raw;
  // M5：代码块/公式块的可编辑流只覆盖正文，围栏、语言串与数学定界符都是装饰。
  if (block.type === 'code') { const p = codeParts(raw); return { start: p.start, end: p.end }; }
  if (block.type === 'math') { const p = mathParts(raw); return { start: p.start, end: p.end }; }
  // Rich blocks render their complete raw Markdown in `.block-source`; no marker is excluded.
  if (needsPreview(block)) return { start: 0, end: raw.length };
  if (block.type === 'heading') return { start: prefix, end: raw.length - (headingParts(block).suffix?.length || 0) };
  if (block.type === 'footnoteDef') return { start: FN_DEF_PREFIX_RE.exec(raw)?.[1].length || 0, end: raw.length };
  if (block.type === 'linkDef') return { start: LINK_DEF_PREFIX_RE.exec(raw)?.[1].length || 0, end: raw.length };
  return { start: prefix, end: raw.length };
}
// A read-only gutter that shows source markers without owning a caret position or an edit.
function marker(block) {
  const text = esc(blockPrefix(block));
  return {
    start: `<span class="block-mark" data-mark="${esc(block.type)}" contenteditable="false" aria-hidden="true">${text}</span>`,
    suffix: (block.type === 'heading' ? `<span class="block-mark" data-mark="heading" contenteditable="false" aria-hidden="true">${esc(headingParts(block).suffix || '')}</span>` : '') +
      (block.type === 'heading' && block.style === 'setext' ? `<span class="block-mark setext-underline" data-mark="heading" contenteditable="false" aria-hidden="true">\n${esc(headingParts(block).underline || '')}</span>` : ''),
    // An empty edited block (`#` while still typing) keeps a BR so the caret has somewhere to sit.
    empty: block.raw === blockPrefix(block),
  };
}
// Footnote numbering is document-wide, so a block whose own text did not change can still
// need a new number; the reference order is part of the render key. The marker flavour is too:
// a definition gains its number when some other block first references it.
function blockKey(block) {
  // 当前编辑格属于表格块的渲染状态：切换格必须重建该块，否则可编辑宿主会留在旧格。
  const cell = block.type === 'table' && editingCell && editingCell.blockId === block.id
    ? `:cell:${editingCell.row}:${editingCell.col}` : '';
  const htmlEdit = block.type === 'html' && htmlEditId === block.id ? ':html-source' : '';
  return block.type + ':' + block.raw + ':' + doc.order.join(' ') + ':' + (blockPrefix(block) || '') + cell + htmlEdit;
}
function renderedTableRows(tableEl) {
  const rows = [];
  for (const child of tableEl.children) {
    if (child.tagName === 'TR') rows.push(child);
    else if (child.tagName === 'THEAD' || child.tagName === 'TBODY' || child.tagName === 'TFOOT') {
      rows.push(...[...child.children].filter((node) => node.tagName === 'TR'));
    }
  }
  return rows;
}
// 合法表格的 WYSIWYG 渲染：整表仍走 markdown-it（保留非编辑格的 KaTeX、脚注、链接与
// 对齐），只把当前编辑格替换成一个 contenteditable 的行内 run。解析或渲染对不上时返回
// null，由 decorate 回退到旧的源码/预览双态——绝不展示一个无法映射光标的中间态。
function tablePreviewHTML(block) {
  const table = parseTable(block.raw);
  if (!table) return null;
  const preview = previewMarkdown(block.raw, 'table', { doc });
  if (!/<table[\s>]/i.test(preview || '')) return null;
  const template = document.createElement('template');
  template.innerHTML = preview;
  const tableEl = template.content.querySelector('table');
  if (!tableEl) return null;
  // 当前活动表格块但光标在结构位置（手打表格时的分隔行/块尾）：退回旧源码双态继续打原文。
  if (block.id === activeId && !(editingCell && editingCell.blockId === block.id)) return null;
  tableEl.classList.add('table-wysiwyg');
  if (editingCell && editingCell.blockId === block.id) {
    const { row, col } = editingCell;
    const cellData = table.rows[row]?.[col];
    const tr = renderedTableRows(tableEl)[row];
    const host = tr?.children[col];
    // 撤销/重做可能让旧编辑格（如追加的行）瞬间不存在：先渲染无编辑格的完整网格，
    // 随后 restore 的 syncTableEditingCell 会按恢复后的模型选区重新落格；绝不因此把
    // 合法表误判为失败而掉回源码双态。
    if (cellData && host) {
      const editor = document.createElement('span');
      editor.className = 'cell-editor is-editing';
      editor.setAttribute('contenteditable', 'true');
      editor.dataset.row = String(row);
      editor.dataset.col = String(col);
      editor.dataset.start = String(cellData.start);
      editor.innerHTML = renderInline(cellData.text, doc, renderInlineAtom) || '<br data-filler="1">';
      host.replaceChildren(editor);
    }
  }
  return template.innerHTML;
}

function footnoteDefParts(block) {
  const m = FN_DEF_PREFIX_RE.exec(block.raw) || ['', '', block.raw];
  return { prefix: m[1], body: m[2], number: doc?.defNumbers.get(block.id) || 0 };
}
function linkDefParts(block) {
  const m = LINK_DEF_PREFIX_RE.exec(block.raw) || ['', '', '', ''];
  return { prefix: m[1], url: m[2], suffix: m[3] };
}
// The number is CSS-generated content so the editable DOM keeps the exact source text.
function codeEditorHTML(block) {
  const parts = codeParts(block.raw);
  // 缩进代码没有围栏，raw 的每行前导空格本身就是正文结构；编辑宿主直接承载 raw，
  // 避免点/读回按已去缩进的展示文本改写模型，导致缩进代码一编辑就退化成普通段落。
  let preview = parts.fenced
    ? previewMarkdown(block.raw, 'code', { highlight: true, doc })
    : `<pre><code>${esc(parts.body)}</code></pre>`;
  if (!/<pre\b/.test(preview)) preview = `<pre><code>${esc(parts.body)}</code></pre>`;
  // markdown-it 的围栏渲染会在代码末尾补一个换行；编辑宿主只承载正文，必须去掉这个
  // 展示层换行，否则光标偏移比模型多 1，点代码块会落到下一个块。
  const template = document.createElement('template');
  template.innerHTML = preview;
  const codeEl = template.content.querySelector('pre code');
  if (codeEl && codeEl.textContent === `${parts.body}\n`) {
    const walker = document.createTreeWalker(codeEl, NodeFilter.SHOW_TEXT);
    let last = null, tn;
    while ((tn = walker.nextNode())) last = tn;
    if (last) last.data = last.data.slice(0, -1);
  }
  preview = template.innerHTML;
  preview = preview.replace(/<pre\b(?![^>]*class=)/, '<pre class="code-editor" contenteditable="true" spellcheck="false"');
  if (!/<pre[^>]*class="[^"]*code-editor/.test(preview)) {
    preview = preview.replace(/<pre\b/, '<pre class="code-editor" contenteditable="true" spellcheck="false"');
  }
  const needFiller = parts.body.length === 0 || (block.id === activeId && parts.body.endsWith('\n'));
  if (needFiller) preview = preview.replace(/<\/code>\s*<\/pre>\s*$/, '<br data-filler="1"></code></pre>');
  return `<span class="block-source">${esc(block.raw)}</span><div class="block-preview code-preview task-body" contenteditable="false">${preview}</div>`;
}
function mathEditorHTML(block) {
  const parts = mathParts(block.raw);
  const preview = previewMarkdown(block.raw, 'math', { doc });
  const filler = parts.body.length === 0 || parts.body.endsWith('\n') ? '<br data-filler="1">' : '';
  return `<span class="block-source">${esc(block.raw)}</span><div class="block-preview math-preview task-body" contenteditable="false">${preview}</div><pre class="math-editor" contenteditable="true" spellcheck="false">${esc(parts.body)}${filler}</pre>`;
}
function htmlEditorHTML(block) {
  const editing = htmlEditId === block.id;
  const preview = previewMarkdown(block.raw, 'html', { doc });
  const filler = editing && (block.raw.length === 0 || block.raw.endsWith('\n')) ? '<br data-filler="1">' : '';
  const source = editing ? `<pre class="html-editor" contenteditable="true" spellcheck="false">${esc(block.raw)}${filler}</pre>` : '';
  const editSource = `<button class="block-edit-source" type="button" contenteditable="false" tabindex="0" aria-label="${editing ? '完成 HTML 源码编辑' : '编辑 HTML 源码'}" data-edit-source="${block.id}"></button>`;
  return `<span class="block-source">${esc(block.raw)}</span><div class="block-preview html-preview task-body" contenteditable="false">${preview}</div>${source}${editSource}`;
}
function footnoteBack(number) {
  return number ? `<a class="fn-back" href="#ink-ref-${number}" data-fn="${number}." aria-label="回到引用 ${number}"></a>` : '';
}
function decorate(block) {
  const raw = block.raw;
  if (block.type === 'table') {
    // WYSIWYG 表格优先；解析或渲染校验失败才落到下面的双态回退。
    const preview = tablePreviewHTML(block);
    if (preview !== null) return `<div class="block-preview task-body table-preview" contenteditable="false">${preview}</div>`;
  }
  if (block.type === 'code') return codeEditorHTML(block);
  if (block.type === 'math') return mathEditorHTML(block);
  if (block.type === 'html') return htmlEditorHTML(block);
  // 水平线是纯原子块：只保留渲染，不提供块内原文入口；源码视图仍可编辑整篇 Markdown。
  if (block.type === 'hr') return `<div class="block-preview task-body" contenteditable="false">${previewMarkdown(raw, 'hr', { doc })}</div>`;
  if (needsPreview(block) && !isBlockMarker(block)) {
    let previewRaw = raw, checkbox = '', back = '', head = '';
    if (block.type === 'list') {
      const task = raw.match(/^(\s*(?:[-+*]|\d+[.)])\s+)\[([ xX])\]\s/);
      previewRaw = raw.replace(/^\s*(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/, '');
      if (task) checkbox = `<button class="task-box" contenteditable="false" tabindex="0" role="checkbox" aria-checked="${task[2].toLowerCase() === 'x'}" aria-label="切换任务完成状态" data-task="${block.id}"></button>`;
      else head = marker(block).start;
    }
    if (block.type === 'heading') {
      const parts = headingParts(block);
      previewRaw = parts.content;
      head = marker(block).start + marker(block).suffix;
    }
    if (block.type === 'footnoteDef') { const def = footnoteDefParts(block); previewRaw = def.body; back = footnoteBack(def.number); }
    if (block.type === 'quote') previewRaw = raw.replace(/^ {0,3}>[ \t]?/gm, '');
    // 2026-12-19 D1：预览不再因为「块是活动块」而丢掉代码高亮——活动态与预览态是同一张脸，
    // 原文态由 `.source-editing` 覆盖层单独呈现。
    const highlight = true;
    // 尾随换行没有文字宿主：不加占位 BR，Chromium 会把光标折回换行符之前，下一次输入就写进
    // 上一行（```js 回车后输入 x 得到 ```jsx，语言串被污染）。BR 只服务光标，readBlock 跳过它。
    const filler = block.id === activeId && raw.endsWith('\n') ? '<br data-filler="1">' : '';
    // 「编辑原文」是 D1 第 2 条要求的显式入口之一。放在 `.block-preview` **之外**（与复制按钮
    // 同级、挂在块上）：readBlock 只读 DOM 文本（按钮文案由 CSS ::after 生成，DOM 文本为空），
    // 预览的 innerText 也不受影响；默认 pointer-events:none，不会挡住块内任何点击。
    const editSource = `<button class="block-edit-source" type="button" contenteditable="false" tabindex="0" aria-label="编辑原文" data-edit-source="${block.id}"></button>`;
    return `${checkbox}<span class="block-source">${esc(raw)}${filler}</span><div class="block-preview task-body" contenteditable="false">${head}${back}${previewMarkdown(previewRaw, block.type, { highlight, doc })}</div>${editSource}`;
  }
  if (block.type === 'footnoteDef') {
    const { prefix, body, number } = footnoteDefParts(block);
    // 前缀 `[^label]:` 与块级标记同理：装饰壳，不进可编辑流（readBlock 靠壳文本重建 raw）。
    // 正文单独包成可编辑 run，行内原子才能沿用正常的可见文本/源区间映射。
    return syntaxMark(prefix, 'fn-def') + `${footnoteBack(number)}` + `<span class="block-content">${renderInline(body, doc, renderInlineAtom)}</span>`;
  }
  if (block.type === 'linkDef') {
    const { prefix, url, suffix } = linkDefParts(block);
    const safe = /^(?:https?:|mailto:)/i.test(url);
    return syntaxMark(prefix, 'link-def') + `<span class="block-content">${safe ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>` : esc(url)}${esc(suffix)}</span>`;
  }
  if (isBlockMarker(block) || block.style === 'setext') {
    // A Setext underline is the same kind of decoration as `## `: the heading text is the content
    // and the `===` line sits below it, out of `contenteditable` (issue #52).
    const mark = marker(block);
    const body = block.style === 'setext' ? headingParts(block).content
      : block.type === 'heading' ? headingParts(block).content
      : raw.slice(blockPrefix(block).length);
    if (block.type === 'list') {
      // A task checkbox replaces the `- [ ] ` decoration: three markers in one line read as noise,
      // and one clickable box says the same thing as the checkbox paragraph in Typora.
      const task = body.match(/^\[([ xX])\][ \t]+/);
      if (task) {
        const checked = task[1].toLowerCase() === 'x';
        return `<button class="task-box" contenteditable="false" tabindex="0" role="checkbox" aria-checked="${checked}" aria-label="切换任务完成状态" data-task="${block.id}"></button><span class="task-body">${renderInline(body.slice(task[0].length), doc, renderInlineAtom)}</span>`;
      }
    }
    const prefix = block.style === 'setext' ? '' : mark.start;
    const content = block.style !== 'setext' && mark.empty ? '<br>' : renderInline(body, doc, renderInlineAtom);
    return prefix + `<span class="block-content">${content}</span>` + mark.suffix;
  }
  return `<span class="block-content">${renderInline(raw, doc, renderInlineAtom)}</span>`;
}
// 渲染层订阅者（条目 18）：render 是文档视图的唯一重建点，文档变更经此广播；
// 声明必须在 render() 启动调用之前——const 有 TDZ，晚声明会在启动时抛 ReferenceError。
const renderListeners = new Set();
let lastPushedSelection = null;
let renderDirty = false;
const notifyRender = () => {
  const sel = selection();
  const selKey = sel ? `${sel.a}:${sel.f}` : 'none';
  // 文档变更（render 路径）总是推送；选区变更路径在选区与上次推送相同时去重，
  // 避免 restore() 引发的 selectionchange 与 render 末尾推送构成双份事件。
  if (selKey === lastPushedSelection && !renderDirty) return;
  lastPushedSelection = selKey;
  for (const listener of renderListeners) {
    // 单个订阅者抛错不得中断其余订阅者，更不得穿出 render/apply 打断 persist。
    try {
      listener({ selection: sel ? { ...sel } : null, blocks: blocks.map((b) => ({ ...b })) });
    } catch (error) {
      console.error('渲染层订阅者抛错（已隔离）', error);
    }
  }
};
function render(sel = null, options = {}) {
  renderDirty = true;
  doc = buildDocContext(blocks);
  // 原文态跟着文档走：块被撤销 / 重排掉之后原文态必须收掉，否则类名会挂在一个不存在的 id 上。
  if (sourceEditId && !blocks.some((b) => b.id === sourceEditId)) sourceEditId = null;
  if (htmlEditId && !blocks.some((b) => b.id === htmlEditId)) htmlEditId = null;
  if (richSelect && !blocks.some((b) => b.id === richSelect.id)) richSelect = null;
  const existing = new Map([...editor.children].map((n) => [n.dataset.id, n]));
  const kept = new Set();
  blocks.forEach((block, index) => {
    let node = existing.get(block.id);
    if (!node) { node = document.createElement('div'); node.dataset.id = block.id; }
    kept.add(node);
    const key = blockKey(block);
    if (node._key !== key) {
      suppressBlur += 1;
      try { node.innerHTML = block.raw ? decorate(block) : '<span class="block-content"><br></span>'; }
      finally { suppressBlur -= 1; }
      node._key = key;
    }
    node.className = `block ${TYPE_CLASS[block.type] || block.type}${needsPreview(block) ? ' rich-block' : ''}${block.id === activeId ? ' active' : ''}${block.id === sourceEditId ? ' source-editing' : ''}`;
    const indent = block.raw.match(/^[ \t]*/)[0].replaceAll('\t', '    ').length;
    node.style.setProperty('--indent', `${Math.min(indent / 2, 16) * 22}px`);
    const task = block.type === 'list' && /^\s*(?:[-+*]|\d+[.)])\s+\[[ xX]\]\s/.test(block.raw);
    node.classList.toggle('task', Boolean(task));
    node.classList.toggle('done', Boolean(task && /^\s*(?:[-+*]|\d+[.)])\s+[xX]/.test(block.raw)));
    node.dataset.level = block.level || '';
    const number = block.raw.match(/^\s*(\d+)[.)]\s/);
    node.dataset.ordered = String(Boolean(number));
    node.dataset.number = number?.[1] || '';
    if (editor.children[index] !== node) editor.insertBefore(node, editor.children[index] || null);
  });
  [...editor.children].forEach((n) => { if (!kept.has(n)) n.remove(); });
  enhanceImages();
  updateUI();
  if (sel) restore(sel, { cell: options.cell || null });
  syncProposalDecorations();
  // 渲染层订阅者（条目 18）：render 是文档视图的唯一重建点，文档变更经此广播；
  // 选区变更由 selectionchange 单独通知，避免每次渲染都重复推送同一选区。
  notifyRender();
}
// --- Image resolution -------------------------------------------------------
// The renderer only ever emits inert .ink-image placeholders. This layer decides whether a
// real <img> may exist: data URLs and user-confirmed https images, plus document-relative
// images read through the desktop bridge. Everything else stays a visible placeholder.
const REMOTE_IMAGE_RE = /^https:\/\//i;
const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|gif|webp|bmp|avif);base64,[A-Za-z0-9+/=]+$/;
const imageCache = new Map();

function classifyImage(src) {
  if (REMOTE_IMAGE_RE.test(src)) return 'remote';
  if (DATA_IMAGE_RE.test(src)) return 'data';
  return 'local';
}
function mountImage(box, url) {
  box.dataset.inkState = 'ready';
  box.classList.remove('ink-image-loading', 'ink-image-error');
  box.classList.add('ink-image-ready');
  const img = document.createElement('img');
  img.src = url;
  img.alt = box.dataset.inkAlt || '';
  img.draggable = false;
  img.decoding = 'async';
  if (box.dataset.inkTitle) img.title = box.dataset.inkTitle;
  box.replaceChildren(img);
  attachImageActions(box);
}
function failImage(box, message) {
  box.dataset.inkState = 'error';
  box.classList.remove('ink-image-loading');
  box.classList.add('ink-image-error');
  box.querySelectorAll('.ink-image-note').forEach((node) => node.remove());
  const note = document.createElement('span');
  note.className = 'ink-image-note';
  note.textContent = message;
  box.append(note);
}
function requestImage(box, src) {
  box.dataset.inkState = 'loading';
  box.classList.add('ink-image-loading');
  box.classList.remove('ink-image-error', 'ink-image-ready');
  const note = document.createElement('span');
  note.className = 'ink-image-note';
  note.textContent = '正在加载…';
  box.append(note);
  // 一次请求：旧路径先用独立 Image 探测、onload 后再挂真实 <img>，同一 URL 被拉两遍
  // （v06「点击后才加载」契约实测 hits=[1,1]）。这里直接挂真实 <img>，在它自己的
  // onload/onerror 上分流；加载失败仍由 retryImage 清缓存回到 pending，可再次点击重试。
  const img = document.createElement('img');
  img.alt = box.dataset.inkAlt || '';
  img.draggable = false;
  img.decoding = 'async';
  if (box.dataset.inkTitle) img.title = box.dataset.inkTitle;
  img.onload = () => {
    imageCache.set(src, { ok: true, url: src });
    if (!box.isConnected) return;
    box.dataset.inkState = 'ready';
    box.classList.remove('ink-image-loading', 'ink-image-error');
    box.classList.add('ink-image-ready');
    box.replaceChildren(img);
    attachImageActions(box);
  };
  img.onerror = () => {
    imageCache.set(src, { ok: false, message: '图片加载失败，点击重试' });
    if (box.isConnected) failImage(box, '图片加载失败，点击重试');
  };
  img.src = src;
}
async function resolveLocalImage(box, src) {
  box.dataset.inkState = 'loading';
  box.classList.add('ink-image-loading');
  try {
    const result = await desktop.readImage(src);
    if (!result.ok) throw new Error(result.message || '图片读取失败');
    imageCache.set(src, { ok: true, url: result.dataUrl });
    if (box.isConnected) mountImage(box, result.dataUrl);
  } catch (error) {
    imageCache.set(src, { ok: false, message: error.message });
    if (box.isConnected) failImage(box, error.message || '图片读取失败，点击重试');
  }
}
function armRemoteImage(box, src) {
  box.querySelectorAll('.ink-image-load, .ink-image-note, .ink-image-zoom').forEach((node) => node.remove());
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'ink-image-load';
  button.tabIndex = 0;
  button.setAttribute('aria-label', `加载网络图片 ${box.dataset.inkAlt || ''}`.trim());
  button.textContent = '加载网络图片';
  box.append(button);
}
function armLocalImage(box, src) {
  box.querySelectorAll('.ink-image-load, .ink-image-note, .ink-image-zoom').forEach((node) => node.remove());
  const note = document.createElement('span');
  note.className = 'ink-image-note';
  if (desktop) {
    if (desktopPath) { note.textContent = '正在读取本地图片…'; box.append(note); resolveLocalImage(box, src); return; }
    note.textContent = '保存文档后可显示本地图片';
  } else {
    note.textContent = '本地图片需在桌面版打开后显示';
  }
  box.append(note);
}
function enhanceImages(root = editor) {
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll('.ink-image[data-ink-state="pending"]').forEach((box) => {
    const src = box.dataset.inkSrc || '';
    const cached = imageCache.get(src);
    if (cached?.ok) return mountImage(box, cached.url);
    if (cached && cached.ok === false) return failImage(box, cached.message);
    const kind = classifyImage(src);
    if (kind === 'data') return requestImage(box, src);
    if (kind === 'remote') return armRemoteImage(box, src);
    return armLocalImage(box, src);
  });
}
function retryImage(box) {
  const src = box.dataset.inkSrc || '';
  imageCache.delete(src);
  box.dataset.inkState = 'pending';
  box.classList.remove('ink-image-error', 'ink-image-loading');
  box.querySelectorAll('.ink-image-note').forEach((node) => node.remove());
  enhanceImages(box.closest('.block-preview') || editor);
}

// --- 文档内图片查看器（灯箱）-----------------------------------------------
// 放大查看只复用编辑器里已经就绪的 <img>（data URL、已确认的 https 图、桌面端读回的本地图），
// 不新增桥接调用、不写盘、不联网。入口是图片右上角的按钮：点击图片本体仍然进入编辑——
// 那是输入模型的既有契约（「点击复杂块编辑原文」），不因查看器而改。
let imageViewer = null;
let imageViewerItems = [];

function attachImageActions(box) {
  if (box.querySelector('.ink-image-actions')) return;
  const bar = document.createElement('div');
  bar.className = 'ink-image-actions';
  const add = (className, label, title, ariaLabel) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.tabIndex = 0;
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', ariaLabel);
    bar.append(button);
  };
  const alt = (box.dataset.inkAlt || '').trim();
  add('ink-image-zoom', '放大查看', '放大查看图片', `放大查看图片 ${alt}`.trim());
  add('ink-image-replace', '替换', '从本地选择图片替换这张图', `替换图片 ${alt}`.trim());
  add('ink-image-remove', '删除', '删除这张图片的引用（不删除磁盘文件）', `删除图片引用 ${alt}`.trim());
  box.append(bar);
}

// 文档内图片编辑：由占位 DOM 反查块内第 n 张图片的 Markdown 源码区间。扫描结果与
// 渲染出的占位数不一致时（不支持的写法）一律返回 null，让调用方提示去原文修改。
function rangeMatchesBox(range, box) {
  const template = document.createElement('template');
  // 校验区间用的是**编辑态同一套行内渲染**（M4 原子路径），不能用 markdown-it 预览：
  // 两者对 alt 里的代码段/转义处理不同，会让本来合法的图片区间被误判为不支持。
  template.innerHTML = renderInline(range.raw, doc, renderInlineAtom);
  const items = template.content.querySelectorAll('.ink-image');
  if (items.length !== 1) return false;
  const rendered = items[0];
  return (rendered.dataset.inkSrc || '') === (box.dataset.inkSrc || '')
    && (rendered.dataset.inkAlt || '') === (box.dataset.inkAlt || '')
    && (rendered.dataset.inkTitle || '') === (box.dataset.inkTitle || '');
}
function locateImageEdit(box) {
  if (!box) return null;
  const blockEl = box.closest('[data-id]');
  const index = blocks.findIndex((b) => b.id === blockEl?.dataset.id);
  if (index < 0) return null;
  const placeholders = [...blockEl.querySelectorAll('.ink-image')];
  const nth = placeholders.indexOf(box);
  if (nth < 0) return null;
  const raw = blocks[index].raw;
  const ranges = scanImageRanges(raw, (label) => Boolean(doc?.links?.has(label)));
  if (ranges.length !== placeholders.length) return null;
  const range = ranges[nth];
  if (!rangeMatchesBox(range, box)) return null;
  const blockStart = blockSourceStart(index);
  return {
    start: blockStart + range.start,
    end: blockStart + range.end,
    raw: range.raw,
    blockStart,
    blockRaw: raw,
    index,
    alt: box.dataset.inkAlt || '',
    title: box.dataset.inkTitle || '',
  };
}

function markdownImage(alt, src, title = '') {
  const escapedAlt = String(alt ?? '').replace(/([\\\[\]])/g, '\\$1');
  const rawSrc = String(src ?? '');
  const dest = /[\s()<>]/.test(rawSrc) ? `<${rawSrc.replace(/>/g, '%3E')}>` : rawSrc;
  const suffix = title ? ` "${String(title).replace(/([\\"])/g, '\\$1')}"` : '';
  return `![${escapedAlt}](${dest}${suffix})`;
}

function replaceImageAt(info, src, alt = info.alt, title = info.title) {
  if (!info || text().slice(info.start, info.end) !== info.raw) {
    toast('图片所在位置已变化，请重试');
    return false;
  }
  replace(info.start, info.end, markdownImage(alt, src, title));
  return true;
}

function pickImageFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif';
    input.style.display = 'none';
    let settled = false;
    let focusTimer = 0;
    const finish = (file) => {
      if (settled) return;
      settled = true;
      clearTimeout(focusTimer);
      window.removeEventListener('focus', onFocus);
      input.remove();
      resolve(file || null);
    };
    // 部分旧 WebView / 内嵌浏览器取消选择时不会派发 cancel 事件；回到窗口后短暂兜底结算，
    // 避免 imageEditBusy 永远卡住。
    const onFocus = () => {
      clearTimeout(focusTimer);
      focusTimer = setTimeout(() => finish(input.files?.[0] || null), 300);
    };
    input.addEventListener('change', () => finish(input.files?.[0] || null));
    input.addEventListener('cancel', () => finish(null));
    window.addEventListener('focus', onFocus);
    document.body.append(input);
    input.click();
  });
}

let imageEditBusy = false;
async function replaceDocumentImage(box) {
  if (mobileBusy || desktopBusy || imageBusy || imageEditBusy) return;
  const info = locateImageEdit(box);
  if (!info) { toast('这张图片的写法暂不支持直接替换，请在原文中修改'); return; }
  if (desktop && !desktopPath) { toast('请先保存文档（Ctrl+S），再替换图片'); return; }
  imageEditBusy = true;
  try {
    if (desktop) {
      const result = await desktop.pickImages(false);
      if (result?.canceled) return;
      if (!result?.ok || !result.images?.length) { toast(result?.message || '图片替换失败'); return; }
      if (replaceImageAt(info, result.images[0].filename)) toast(`已替换为 ${result.images[0].filename}`);
      return;
    }
    const file = await pickImageFile();
    if (!file) return;
    if (!PASTE_IMAGE_MIME.has(file.type)) { toast('请选择 png / jpg / gif / webp / bmp / avif 图片'); return; }
    if (file.size > 2 * 1024 * 1024) { toast('图片超过 2 MB，仅桌面版可插入本地图片文件'); return; }
    const dataUrl = await readAsDataURL(file);
    if (replaceImageAt(info, dataUrl)) toast('已替换为内嵌图片');
  } catch (error) {
    toast(error?.message || '图片替换失败');
  } finally { imageEditBusy = false; }
}

function removeDocumentImage(box) {
  if (mobileBusy || desktopBusy || composing) return;
  const info = locateImageEdit(box);
  if (!info) { toast('这张图片的写法暂不支持直接删除，请在原文中修改'); return; }
  const before = info.blockRaw.slice(0, info.start - info.blockStart);
  const after = info.blockRaw.slice(info.end - info.blockStart);
  if (!before.trim() && !after.trim()) {
    // 图片独占一个块：连同相邻的一个空行块与一个分隔换行一起删掉，避免留下多余空段。
    const total = text().length;
    const blockEnd = info.blockStart + info.blockRaw.length;
    let start = info.blockStart;
    let end = blockEnd;
    if (info.index > 0 && blocks[info.index - 1].type === 'blank') {
      start = blockSourceStart(info.index - 1);
      if (blockEnd < total) end = blockEnd + 1;
    } else if (info.index + 1 < blocks.length && blocks[info.index + 1].type === 'blank') {
      end = info.index + 2 < blocks.length ? blockSourceStart(info.index + 2) : total;
    } else if (blockEnd < total) {
      end = blockEnd + 1;
    } else if (info.blockStart > 0) {
      start = info.blockStart - 1;
    }
    replace(start, end, '', start);
  } else {
    replace(info.start, info.end, '', info.start);
  }
  toast('已删除图片引用（磁盘文件保留）');
}

// 桌面菜单「插入图片…」：在打开对话框前记下光标，成功后一次性插入，一步撤销。
async function insertLocalImagesFromPicker() {
  if (!desktop || mobileBusy || desktopBusy || imageEditBusy) return;
  if (imageBusy) { toast('正在插入图片，请稍候'); return; }
  if (!desktopPath) { toast('请先保存文档（Ctrl+S），再插入图片'); return; }
  const at = range() || { start: text().length, end: text().length };
  imageEditBusy = true;
  try {
    const result = await desktop.pickImages(true);
    if (result?.canceled) return;
    if (!result?.ok || !result.images?.length) { toast(result?.message || '没有可插入的图片'); return; }
    const value = result.images.map((image) => markdownImage(image.alt || '图片', image.filename)).join('\n\n');
    const end = Math.min(at.end, text().length);
    const start = Math.min(at.start, end);
    replace(start, end, value);
    toast(result.images.length > 1 ? `已插入 ${result.images.length} 张图片` : `已插入图片 ${result.images[0].filename}`);
    if (result.warning) toast(`部分图片未插入：${result.warning}`);
  } catch (error) {
    toast(error?.message || '图片插入失败');
  } finally { imageEditBusy = false; }
}

// 灯箱「另存为…」（仅桌面版）：按当前旋转 / 翻转把已加载图片重绘到画布，导出 PNG 新文件。
// 不修改文档引用，也不覆盖原图；画布被跨域图片污染时如实提示无法另存。
let imageSaveBusy = false;
function renderTransformedImage(img, snapshot) {
  return new Promise((resolve, reject) => {
    const sw = img.naturalWidth || snapshot.naturalWidth;
    const sh = img.naturalHeight || snapshot.naturalHeight;
    if (!sw || !sh) { reject(new Error('图片尚未加载完成')); return; }
    const quarter = ((Math.round(snapshot.rotation / 90) % 4) + 4) % 4;
    const swapped = quarter % 2 !== 0;
    const canvas = document.createElement('canvas');
    canvas.width = swapped ? sh : sw;
    canvas.height = swapped ? sw : sh;
    const ctx = canvas.getContext('2d');
    if (!ctx) { reject(new Error('当前环境无法创建画布')); return; }
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((snapshot.rotation * Math.PI) / 180);
    ctx.scale(snapshot.flipX ? -1 : 1, snapshot.flipY ? -1 : 1);
    try { ctx.drawImage(img, -sw / 2, -sh / 2, sw, sh); }
    catch { reject(new Error('这张图片无法另存（网络图片可能不允许读取像素）')); return; }
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('这张图片无法另存（可能受跨域限制）'));
      }, 'image/png');
    } catch { reject(new Error('这张图片无法另存（可能受跨域限制）')); }
  });
}
async function saveTransformedImage(snapshot) {
  if (!desktop || imageSaveBusy || !snapshot) return;
  const img = imageViewerItems[snapshot.index];
  if (!img) { toast('图片已变化，请重新打开查看器'); return; }
  imageSaveBusy = true;
  try {
    const blob = await renderTransformedImage(img, snapshot);
    if (blob.size > 10 * 1024 * 1024) { toast('变换后的图片超过 10 MB 限制'); return; }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const result = await desktop.saveImage(bytes);
    if (result?.canceled) return;
    if (result?.ok) toast(`已另存为 ${result.filename}`);
    else toast(result?.message || '图片另存失败');
  } catch (error) {
    toast(error?.message || '图片另存失败');
  } finally { imageSaveBusy = false; }
}

function ensureImageViewer() {
  if (imageViewer) return imageViewer;
  imageViewer = createImageViewer(document.body, {
    count: () => imageViewerItems.length,
    describe: (index) => {
      const img = imageViewerItems[index];
      const alt = img?.alt || '';
      return { label: alt || `图片 ${index + 1}`, alt };
    },
    url: (index) => imageViewerItems[index].currentSrc || imageViewerItems[index].src,
    actions: desktop ? [{ id: 'saveTransform', label: '另存为…', title: '将旋转或翻转后的图片另存为 PNG（桌面版）', aria: '另存变换后的图片', needsTransform: true }] : [],
    onAction: (id, snapshot) => { if (id === 'saveTransform') saveTransformedImage(snapshot); },
  });
  return imageViewer;
}

function openImageViewer(box) {
  // 每次打开都重新取快照：文档在查看器关闭期间可能已经重渲染，旧引用不该继续用。
  const items = [...editor.querySelectorAll('.ink-image.ink-image-ready img')].filter((img) => img.src);
  const start = items.findIndex((img) => box.contains(img));
  if (start < 0) { toast('图片尚未加载完成'); return; }
  imageViewerItems = items;
  ensureImageViewer().open(start, { returnFocus: box.querySelector('.ink-image-zoom') || box });
}

function currentTableContext() {
  if (!editingCell) return null;
  const index = blocks.findIndex((b) => b.id === editingCell.blockId);
  if (index < 0) return null;
  const block = blocks[index];
  const table = parseTable(block.raw);
  const cell = table?.rows?.[editingCell.row]?.[editingCell.col];
  if (!cell) return null;
  return { block, index, table, row: editingCell.row, col: editingCell.col, cell };
}
function updateTableTools() {
  const group = $('table-tools');
  if (!group) return;
  const ctx = currentTableContext();
  group.hidden = !ctx;
  if (!ctx) return;
  const columns = ctx.table.rows[0].length;
  const button = (command) => group.querySelector(`[data-table-command="${command}"]`);
  button('row-above').disabled = ctx.row === 0;
  button('row-delete').disabled = ctx.row === 0;
  button('col-delete').disabled = columns <= 1;
  const align = ctx.table.aligns[ctx.col] || '';
  const labels = { '': '默认', left: '左对齐', center: '居中', right: '右对齐' };
  const alignButton = button('align-cycle');
  alignButton.dataset.alignment = align;
  alignButton.textContent = `对齐：${labels[align]}`;
  setTip(alignButton, `当前${labels[align]}，点击切换当前列对齐`, `当前${labels[align]}，切换当前列对齐`);
}
function applyTableCommand(command) {
  const ctx = currentTableContext();
  if (!ctx) return;
  const { block, index, table, row, col } = ctx;
  const blockStart = blockSourceStart(index);
  const columns = table.rows[0].length;
  let result = null;
  let targetRow = row;
  let targetCol = col;
  if (command === 'row-above') {
    if (row === 0) return;
    result = insertTableRow(block.raw, row - 1);
    targetRow = result?.row ?? row;
  } else if (command === 'row-below') {
    result = insertTableRow(block.raw, row === 0 ? -1 : row);
    targetRow = result?.row ?? row;
  } else if (command === 'row-delete') {
    result = deleteTableRow(block.raw, row);
    targetRow = result?.row ?? row;
    targetCol = Math.min(col, columns - 1);
  } else if (command === 'col-left') {
    result = insertTableColumn(block.raw, col - 1);
    targetCol = result?.col ?? col;
  } else if (command === 'col-right') {
    result = insertTableColumn(block.raw, col);
    targetCol = result?.col ?? col;
  } else if (command === 'col-delete') {
    result = deleteTableColumn(block.raw, col);
    targetCol = result?.col ?? col;
  } else if (command === 'align-cycle') {
    result = cycleTableAlign(block.raw, col);
  }
  if (!result) return;
  const nextCell = parseTable(result.raw)?.rows?.[targetRow]?.[targetCol];
  if (!nextCell) return;
  const cell = { blockId: block.id, row: targetRow, col: targetCol };
  replace(blockStart, blockStart + block.raw.length, result.raw, blockStart + nextCell.end, 'command', { cell });
  if (command === 'align-cycle') toast(`当前列已切换为${{left:'左对齐',center:'居中',right:'右对齐','':'默认对齐'}[result.align]}`);
}
function updateActive() {
  [...editor.children].forEach((el) => {
    el.classList.toggle('active', el.dataset.id === activeId);
    el.classList.toggle('source-editing', el.dataset.id === sourceEditId);
  });
  [...$('outline').children].forEach((el) => el.classList.toggle('active', el.dataset.id === activeId));
  updateTableTools();
}
function updateUI() {
  const value = text();
  // A DOM-observable mirror of the model for automation: the web app runs under a strict
  // CSP without 'unsafe-eval', so tests poll this marker instead of string-eval'd waits.
  document.body.dataset.inkMd = value.replace(/\n/g, '\u0001');
  $('filename').textContent = filename;
  $('dirty').textContent = value === savedText ? '' : '•';
  document.title = `${value === savedText ? '' : '● '}${filename} · 墨页`;
  if (desktop && desktopReady) desktop.syncState(desktopSnapshot());
  if (desktop) setTip($('rename'), desktopPath || '另存为新名称', null);
  $('undo').disabled = !history.length;
  $('redo').disabled = !future.length;
  $('readtime').textContent = `约 ${Math.max(1, Math.ceil(value.replace(/\s/g, '').length / 400))} 分钟`;
  refreshFind();
  $('wordcount').textContent = `${value.replace(/\s/g, '').length.toLocaleString()} 字符`;
  $('blockcount').textContent = `${blocks.filter((b) => b.type !== 'blank').length} 块`;
  const outline = $('outline');
  outline.replaceChildren();
  blocks.filter((b) => b.type === 'heading').forEach((b) => {
    const button = document.createElement('button');
    button.textContent = headingLabel(b);
    button.dataset.id = b.id;
    button.style.paddingLeft = `${11 + Math.min((b.level || 1) - 1, 3) * 11}px`;
    button.classList.toggle('active', b.id === activeId);
    button.addEventListener('click', () => {
      const position = blocks.slice(0, blocks.indexOf(b)).reduce((n, x) => n + x.raw.length + 1, 0);
      if (sourceMode) { source.focus(); source.setSelectionRange(position, position); }
      else { restore({ a: position, f: position }); [...editor.children].find((n) => n.dataset.id === b.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    });
    outline.append(button);
  });
  if (!outline.children.length) { const p = document.createElement('span'); p.className = 'empty'; p.textContent = '输入 # 标题，\n为想法建立脉络。'; outline.append(p); }
}
function remember(sel, kind = 'command') {
  const now = Date.now();
  if (kind !== 'typing' || lastKind !== kind || now - lastEdit > 750) {
    history.push({ text: currentText, sel: sel || { a: 0, f: 0 } });
    // 条目 21：每文档撤销栈上限 100 步（路线图风险条款），超出丢最旧。
    if (history.length > 100) history.shift();
  }
  lastKind = kind;
  lastEdit = now;
  future = [];
}
// 条目 21：Web 草稿按文档分键（文件名），切文档不互相覆盖；旧单键 inkstone.draft.v03
// 只在首次迁移时读取，之后不再写入。所有草稿写入路径（防抖 persist、后台 flush、
// 离开页面）必须经过这里：曾经 flush 仍写旧单键，而启动时分键存在就不读旧单键，
// 防抖窗口内的最后一次编辑会在切后台/关闭页面时丢失。
function writeWebDraft(value) {
  const key = `web:${filename || '(untitled)'}`;
  localStorage.setItem(`${STORAGE}.${key}`, JSON.stringify({ text: value, filename, savedText }));
  // 指针键：重启后 filename 是默认值，无法直接定位分键草稿——
  // 记「最后打开的文档」，启动时先读指针再恢复对应草稿。
  localStorage.setItem(`${STORAGE}.lastDoc`, key);
}
function persist() {
  if (desktop) {
    if (desktopReady) desktop.syncState(desktopSnapshot());
    $('status').textContent = text() === savedText ? (desktopPath ? '已保存到本地文件' : '本地草稿 · 尚未选择文件') : '修改未保存 · 请用 Ctrl+S 保存文件';
    return;
  }
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    try {
      writeWebDraft(text());
      $('status').textContent = isAndroid ? '草稿已保存在此设备' : '草稿已存于此浏览器';
    } catch { draftAvailable = false; $('status').textContent = '浏览器草稿不可用，请保存 .md'; }
  }, 250);
}
// 换文档才清空 AI 上下文；重复打开同一文档时保留对话。两处键统一用 docKey()，避免口径漂移进错桶。
function syncAIContext(kind) {
  const key = docKey();
  if (kind === 'new' || key !== aiContextKey) {
    aiContextKey = key;
    resetAIContext(key);
  }
}
// 改键但内容不变的路径（另存为 / 首次保存 / 重命名）不经 apply：提案桶跟着键搬而不是清空。
function rekeyAIContext() {
  const key = docKey();
  if (key === aiContextKey) return;
  aiContextKey = key;
  moveAIContext(key);
}
// 条目 17B：多条提案合成一次替换 → 一次 apply → 一个撤销项，整体可回退。
// 校验与合成在 proposals.js 的纯函数里（可单测）；失败返回 false 而不抛：调用方（ai.js）负责给用户可操作的提示。
function replaceRanges(edits) {
  const next = applyEditsToText(text(), edits);
  if (next === null) return false;
  const first = [...edits].sort((a, b) => a.start - b.start)[0];
  const caret = first.start + first.value.length;
  apply(next, { a: caret, f: caret }, 'command', true);
  return true;
}

// --- 正文侧变更块（条目 17B） ---------------------------------------------------------
// 块元素只加 data-proposal 属性（CSS 画底色与左缘）；复选框放在编辑器之上的覆盖层里，
// 绝不往 contenteditable 块内插 DOM——模型只读文本，块内多一个节点就会进文档。
// 标哪儿：按提案原文在当前文本中的位置取覆盖块；改哪儿仍由 ai.js 的 resolveProposalRange 决定。
let proposalLayer = null;
function ensureProposalLayer() {
  if (proposalLayer?.isConnected) return proposalLayer;
  proposalLayer = document.createElement('div');
  proposalLayer.id = 'proposal-layer';
  $('paper-scroll').appendChild(proposalLayer);
  return proposalLayer;
}
function syncProposalDecorations() {
  const marks = new Map();
  const anchors = [];
  const value = text();
  const ranges = blockRanges(blocks);
  const byId = new Map(blocks.map((b) => [b.id, b]));
  for (const proposal of getProposals(docKey())) {
    if (proposal.status !== 'pending' && proposal.status !== 'selected') continue;
    if (!proposal.original.text) continue;
    const at = value.indexOf(proposal.original.text);
    if (at < 0) continue;
    const covered = blocksIn(ranges, at, at + proposal.original.text.length).filter((id) => byId.get(id)?.type !== 'blank');
    if (!covered.length) continue;
    for (const id of covered) marks.set(id, proposal.status === 'selected' || marks.get(id) === 'selected' ? 'selected' : 'pending');
    anchors.push({ proposal, blockId: covered[0] });
  }
  for (const node of editor.children) {
    const status = marks.get(node.dataset.id);
    if (status) node.dataset.proposal = status;
    else delete node.dataset.proposal;
  }
  const layer = ensureProposalLayer();
  const hidden = sourceMode || document.body.classList.contains('toolbar-hidden') || !anchors.length;
  if (hidden) { layer.hidden = true; layer.replaceChildren(); return; }
  layer.hidden = false;
  const scroller = $('paper-scroll');
  const scrollerRect = scroller.getBoundingClientRect();
  const editorRect = editor.getBoundingClientRect();
  layer.replaceChildren();
  for (const { proposal, blockId } of anchors) {
    const node = [...editor.children].find((n) => n.dataset.id === blockId);
    if (!node) continue;
    const rect = node.getBoundingClientRect();
    const marker = document.createElement('div');
    marker.className = 'proposal-marker';
    marker.dataset.id = proposal.id;
    marker.dataset.status = proposal.status;
    marker.style.top = `${rect.top - scrollerRect.top + scroller.scrollTop}px`;
    // 复选框放在编辑器左外侧的栏距里；窄屏（≤640px 栏距 22px）放不下 30px 时按实际栏距收缩，
    // 否则左缘被 overflow 容器裁掉。
    const gutter = Math.max(0, editorRect.left - scrollerRect.left - scroller.clientLeft);
    marker.style.left = `${editorRect.left - scrollerRect.left + scroller.scrollLeft - Math.max(0, Math.min(30, gutter - 4))}px`;
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'proposal-select';
    box.dataset.id = proposal.id;
    box.setAttribute('aria-label', '选中此修改');
    box.checked = proposal.status === 'selected';
    box.onchange = () => toggleProposalSelection(proposal.id);
    marker.appendChild(box);
    // 控制台形态下点标记不开 AI 面板：面板是浮层，会盖住整个控制台。
    // 侧页里只需要一个位置指示，滚到这里的人已经看见上下文了。
    marker.onclick = (event) => {
      if (event.target === box) return;
      if (document.body.dataset.mode === 'console') { marker.classList.add('proposal-hit'); return; }
      focusProposal(proposal.id);
    };
    layer.appendChild(marker);
  }
}
function apply(value, sel, kind = 'command', addHistory = true, options = {}) {
  const switched = kind === 'open' || kind === 'native' || kind === 'new';
  let restoredScroll = 0;
  if (switched) {
    // 条目 21：切换文档时保存旧文档状态（撤销栈/光标/选区/滚动），新文档恢复。
    // 状态已由加载路径的 leaveDocState 在重置前保存；未经加载路径的切换在这里兜底。
    if (pendingSwitchKey === null) saveDocState();
    pendingSwitchKey = null;
    restoredScroll = restoreDocState(docKey(), value);
    syncAIContext(kind);
  }
  clearTimeout(renderTimer);
  if (switched && sel && sel.a === 0 && sel.f === 0 && beforeSelection) {
    // 条目 21 MEDIUM：打开路径硬编码 sel {0,0}；切换文档时用保存的选区定位
    // 光标（beforeSelection 在 restoreDocState 里已恢复）。真正落在 0 的文档
    // 无损——恢复到 0 与原位相同。
    sel = { ...beforeSelection };
  }
  if (addHistory && value !== currentText) remember(selection() || beforeSelection, kind);
  blocks = parseBlocks(value, blocks);
  currentText = text();
  // 内容变化后标记分析结果过期；切换文档时已在 resetAIContext 中清空。
  if (!switched) markAIDocumentChanged(currentText);
  if (sourceMode) { source.value = currentText; resizeSource(); updateUI(); if (sel) restore(sel, options); }
  else {
    render(sel, options);
    if (switched) requestAnimationFrame(() => {
      // 恢复滚动位置必须瞬时完成：桌面端 .paper-scroll 是 scroll-behavior:smooth，
      // 直接赋值会变成一段动画——新文档先停在顶部再滚下去，恢复到哪儿还取决于读取
      // 时刻（慢机器上明显偏小）。临时切回 auto 再赋值。
      const scroller = $('paper-scroll');
      const behavior = scroller.style.scrollBehavior;
      scroller.style.scrollBehavior = 'auto';
      scroller.scrollTop = restoredScroll;
      scroller.style.scrollBehavior = behavior;
    });
  }
  persist();
}
function replace(start, end, value, cursor = start + value.length, kind = 'command', options = {}) {
  const old = text();
  let suffixGuard = '';
  if (start === end && value && !value.endsWith('\n')) {
    // 空围栏（```js\n```）的闭合行前没有换行；首次写入正文时补回换行，保证模型仍是合法围栏块。
    // 光标保持在新增字符之后、补出的换行之前，下一次键入仍接在正文行尾。
    const p = locate(start);
    if (p.block.type === 'code') {
      const parts = codeParts(p.block.raw);
      if (parts.fenced && parts.suffix && !parts.suffix.startsWith('\n')
        && p.offset === parts.start && parts.start === parts.end) suffixGuard = '\n';
    } else if (p.block.type === 'math') {
      const parts = mathParts(p.block.raw);
      if (parts.prefix.endsWith('\n') && !parts.suffix.startsWith('\n')
        && p.offset === parts.start && parts.start === parts.end) suffixGuard = '\n';
    }
  }
  apply(old.slice(0, start) + value + suffixGuard + old.slice(end), { a: cursor, f: cursor }, kind, true, options);
}
function range() {
  const sel = selection() || beforeSelection || { a: text().length, f: text().length };
  const clamped = clampToInlineMarkers(sel);
  return { ...clamped, start: Math.min(clamped.a, clamped.f), end: Math.max(clamped.a, clamped.f) };
}
// 块 raw 在全文源坐标里的起点（前序块 raw.length + 分隔 \n）。与 locate() 同源：
// 模型偏移按「块 raw + 换行」累加，块内 raw 区间必须加回这个基址才能与 sel 同系比较。
function blockSourceStart(index) {
  let n = 0;
  for (let i = 0; i < index; i += 1) n += blocks[i].raw.length + 1;
  return n;
}
// 选区两端点在不同块时，两边的标记都要参与「整对扩展」：端点在块 A 贴着开标记、
// 另一端在块 B，若不扩，替换会留下孤立标记（`**粗`）。区间一律换算成全文坐标，
// 否则非首块的区间会把端点拽回前序块（复审 C2）。
function inlineMarkerRangesOf(sel) {
  const out = [];
  const seen = new Set();
  for (const point of [locate(sel.a), locate(sel.f)]) {
    const index = blocks.indexOf(point.block);
    if (seen.has(index)) continue;
    seen.add(index);
    const base = blockSourceStart(index);
    for (const r of inlineMarkerRanges(blockElement(point.block.id))) out.push({ span: r.span, at: base + r.at, end: base + r.end });
  }
  return out.sort((x, y) => x.at - y.at);
}
// [from, from+length) 是否被标记区间完全覆盖（区间有序不重叠）。用于 Delete 拦截：
// 光标之后只剩标记字符时按块末合并，而不是让原生删除啃掉原子标记。
function coversOnlyMarkers(ranges, from, length) {
  let cursor = from;
  for (const range of ranges) {
    if (range.end <= cursor) continue;
    if (range.at > cursor) return false;
    cursor = range.end;
  }
  return cursor >= from + length;
}
// I5 的「解包」：光标恰好贴着开标记终点（Backspace）或闭标记起点（Delete）时，
// 按一次删除键 = 删掉整对标记、正文保留。找不到配对就返回 null，退回普通删除。
// strong/emphasis/strike/code 的开、闭壳共用同一 data-mark，无法靠 kind 判定开/闭，
// 必须按文档顺序配对（与 extendToMarkPairs 同一算法）；link 两种各自队列配对；
// fn-ref/escape 是单件不配对。
function pairShells(ranges) {
  const opens = new Map();
  const pairs = [];
  for (const r of ranges) {
    const kind = r.span.dataset.mark;
    if (r.span.classList?.contains('inline-atom')) continue;
    if (kind === 'fn-ref' || kind === 'escape') continue;
    if (kind === 'link-open' || kind === 'link-ref-open') {
      if (!opens.has(kind)) opens.set(kind, []);
      opens.get(kind).push(r);
    } else if (kind === 'link-close' || kind === 'link-ref-close') {
      const queue = opens.get(kind === 'link-close' ? 'link-open' : 'link-ref-open') || [];
      const open = queue.shift();
      if (open) pairs.push([open, r]);
    } else {
      if (!opens.has(kind)) opens.set(kind, []);
      const queue = opens.get(kind);
      if (queue.length % 2 === 0) queue.push(r);
      else { const open = queue.shift(); pairs.push([open, r]); }
    }
  }
  return pairs;
}
function pairForBackward(ranges, at) {
  // Backspace 解包触点是开壳的起点或终点（光标在 `**` 之前或之后贴边）。
  for (const [open, close] of pairShells(ranges)) {
    if (open.end === at || open.at === at) return { open, close };
  }
  return null;
}
function pairForForward(ranges, at) {
  // Delete 解包触点是闭壳的起点或终点。
  for (const [open, close] of pairShells(ranges)) {
    if (close.at === at || close.end === at) return { open, close };
  }
  return null;
}
// 选区碰到一对标记的任何一半但没盖住整对时，把端点扩到整对。替换/格式化后标记要么整对进、
// 要么整对出，不会留下 `甲** 后` 这种失衡残句（I5）。区间已换算为全文坐标（见
// inlineMarkerRangesOf），与 sel.a/sel.f 同系比较。
function extendToMarkPairs(sel, ranges) {
  const low = Math.min(sel.a, sel.f), high = Math.max(sel.a, sel.f);
  let a = sel.a, f = sel.f;
  for (const [open, close] of pairShells(ranges)) {
    const pa = open.at, pe = close.end;
    const touchesMark = (high > open.at && low < open.end) || (high > close.at && low < close.end);
    if (low < pe && high > pa && !(low <= pa && high >= pe) && touchesMark) {
      a = Math.min(a, pa); f = Math.max(f, pe);
    }
  }
  return { a, f };
}
// 选区端点不落在行内标记内部，也不在「包含整个尾部标记」时把标记一并吞掉。拖选从可见
// 文字拖到行尾，DOM 终点常停在闭合标记之后（实测 `**粗体**` 拖选得到选区「粗体**」，
// 替换后留下 `**甲`）。端点按可见性收敛：终点碰到标记的任意一部分就收到标记起点，
// 起点碰到标记就推到标记终点。富块不参与。
function clampToInlineMarkers(sel) {
  // 源码视图是 textarea 的字面偏移，没有 DOM 标记可切，原样返回（m2）。
  if (sourceMode || !sel || sel.a === sel.f) return sel;
  // 整篇选区（Ctrl+A / 全选）必须能删掉包括标记在内的全部源文本，钳位会把它截短。
  const low0 = Math.min(sel.a, sel.f), high0 = Math.max(sel.a, sel.f);
  if (low0 === 0 && high0 >= text().length) return sel;
  const forward = sel.f >= sel.a;
  // 行内原子（公式/图片/HTML/实体）是完整的可见单位，不是可成对解包的语法标记：
  // 选区端点落在原子边界时不能把它当半截标记钳掉，交给普通选区删除/复制。
  const ranges = inlineMarkerRangesOf(sel).filter((r) => !r.span?.classList?.contains('inline-atom'));
  // 选区整段落在同一个标记壳里（典型来源：行尾 End 后 Shift+←，原生选中一个不可编辑的
  // 原子壳；或行首 Home 后 Shift+→）：选区里没有正文，只有标记字符。此时不能扩整对
  // （会把 `**粗**` 整对删掉、替换成输入字符），要收回锚点位置——用户本来只是在原地输入。
  for (const r of ranges) {
    if (low0 >= r.at && high0 <= r.end) {
      const at = sel.a <= r.at ? r.at : sel.a >= r.end ? r.end : (sel.a - r.at) * 2 <= r.end - r.at ? r.at : r.end;
      return { a: at, f: at };
    }
  }
  // 跨块选区的边界恰好落在壳内侧、整个壳都在选区里（合并段落时最常见）：把边界挪到壳外侧，
  // 让标记字符整个退出选区。否则扩整对会把没被选中的正文一起删掉（选「粗」之后到下一段，
  // 结果把「粗」也吃了）。只对跨块选区生效：同块整行拖选是「连标记一起换掉」的既有契约。
  let low = low0, high = high0;
  if (locate(low0).block.id !== locate(high0).block.id) {
    const lowBlock = locate(low0).block.id, highBlock = locate(high0).block.id;
    for (const r of ranges) {
      if (low >= r.at && low < r.end && high > r.end && locate(r.at).block.id === lowBlock && lowBlock !== highBlock) low = r.end;
      else if (high > r.at && high <= r.end && low < r.at && locate(r.at).block.id === highBlock && lowBlock !== highBlock) high = r.at;
    }
  }
  // 先扩整对再钳端点：扩完的端点已落在标记外，钳位不会把它们再推进标记里。
  const ordered = forward ? { a: low, f: high } : { a: high, f: low };
  const extended = extendToMarkPairs(ordered, ranges);
  const clampSide = (position, isEnd) => {
    const p = locate(position);
    const el = blockElement(p.block.id);
    if (!el || (el.classList.contains('rich-block') && !el.querySelector('.cell-editor'))) return position;
    const blockStart = position - p.offset;
    const selectionLowInBlock = low - blockStart;
    const ranges = inlineMarkerRanges(el).filter((r) => !r.span?.classList?.contains('inline-atom'));
    let at = p.offset;
    for (let i = 0; i < ranges.length; i += 1) {
      const range = ranges[i];
      if (at > range.at && at < range.end) { at = isEnd ? range.at : range.end; continue; }
      // 终点停在闭标记正后方（拖选到行尾）时收到标记起点，否则替换会删掉闭标记。
      // 选区起点在配对开标记之后才生效，避免误伤 Shift+← 选一个字符的场景。
      if (isEnd && at === range.end) {
        const prevOpen = ranges[i - 1];
        if (prevOpen && prevOpen.at < range.at && selectionLowInBlock > prevOpen.at) at = range.at;
      }
    }
    return position - p.offset + at;
  };
  return { a: clampSide(extended.a, !forward), f: clampSide(extended.f, forward) };
}
function undo(redo = false) {
  const from = redo ? future : history;
  const to = redo ? history : future;
  const previous = from.pop();
  if (!previous) return;
  const beforeText = text();
  to.push({ text: beforeText, sel: selection() || { a: 0, f: 0 } });
  lastKind = '';
  apply(previous.text, previous.sel, 'history', false);
  // D2 设计稿 8.3：撤销/重做刚才的变更集回退时，把 changesets.json 里的状态同步回去（文本已偏离则不动）。
  handleDocumentHistoryChange(redo ? 'redo' : 'undo', beforeText, text());
}
function format(command) {
  if (composing) return;
  if (command === 'indent' || command === 'outdent') return indentSelection(command === 'outdent');
  const s = range();
  const value = text();
  // H1/H2 inside a Setext heading replace only the underline. The caret and
  // selection stay in the heading content so typing cannot strand the markers.
  if (command === 'h1' || command === 'h2') {
    const from = locate(s.start);
    const to = locate(s.end);
    if (from.index === to.index && from.block.style === 'setext' && to.block.style === 'setext') {
      const blockStart = s.start - from.offset;
      const lines = from.block.raw.split('\n');
      const last = lines.length - 1;
      const mark = command === 'h1' ? '=' : '-';
      lines[last] = lines[last].replace(/^(\s*)(=+|-+)(\s*)$/, (_, lead, marks, trail) => lead + mark.repeat(marks.length) + trail);
      const raw = lines.join('\n');
      apply(value.slice(0, blockStart) + raw + value.slice(blockStart + from.block.raw.length), { a: s.start, f: s.end });
      return;
    }
  }
  if (['table','hr','math','html'].includes(command)) {
    const snippets = { table: '| 列一 | 列二 |\n| :--- | ---: |\n| 内容 | 内容 |', hr: '***', math: '$$\nE = mc^2\n$$', html: '<details>\n<summary>展开内容</summary>\n<p>在这里写内容</p>\n</details>' };
    const lead = s.start && value[s.start - 1] !== '\n' ? '\n\n' : '';
    const snippet = lead + snippets[command] + '\n\n';
    const cursor = s.start + lead.length + (command === 'math' ? 3 : 0);
    apply(value.slice(0, s.start) + snippet + value.slice(s.end), { a: cursor, f: cursor });
    toast(command === 'table' ? '已插入表格，点击单元格直接编辑，Tab 切换单元格' : '已插入' + ({hr:'分割线',math:'公式',html:'HTML'})[command] + '，离开当前块查看预览');
    return;
  }
  if (command === 'link') {
    const label = value.slice(s.start, s.end) || '链接文字';
    const snippet = `[${label}](https://example.com)`;
    apply(value.slice(0, s.start) + snippet + value.slice(s.end), { a: s.start + label.length + 3, f: s.start + snippet.length - 1 });
    toast('已插入链接，请替换选中的网址');
    return;
  }
  if (['bold', 'italic', 'strike'].includes(command)) {
    const marker = command === 'bold' ? '**' : command === 'strike' ? '~~' : '*';
    const selected = value.slice(s.start, s.end);
    if (selected.startsWith(marker) && selected.endsWith(marker) && selected.length > marker.length * 2) {
      const clean = selected.slice(marker.length, -marker.length);
      apply(value.slice(0, s.start) + clean + value.slice(s.end), { a: s.start, f: s.start + clean.length });
    } else if (value.slice(s.start - marker.length, s.start) === marker && value.slice(s.end, s.end + marker.length) === marker) {
      apply(value.slice(0, s.start - marker.length) + selected + value.slice(s.end + marker.length), { a: s.start - marker.length, f: s.end - marker.length });
    } else {
      const body = selected || (command === 'bold' ? '粗体文字' : command === 'strike' ? '删除文字' : '斜体文字');
      apply(value.slice(0, s.start) + marker + body + marker + value.slice(s.end), { a: s.start + marker.length, f: s.start + marker.length + body.length });
    }
    return;
  }
  if (command === 'code') {
    const body = value.slice(s.start, s.end) || '在这里写代码';
    const prefix = s.start && value[s.start - 1] !== '\n' ? '\n\n' : '';
    const snippet = prefix + '```\n' + body + '\n```\n';
    apply(value.slice(0, s.start) + snippet + value.slice(s.end), { a: s.start + prefix.length + 4, f: s.start + prefix.length + 4 + body.length });
    return;
  }
  const start = value.lastIndexOf('\n', s.start - 1) + 1;
  let end = value.indexOf('\n', s.end);
  if (end < 0) end = value.length;
  const prefixes = { h1: '# ', h2: '## ', list: '- ', ordered: '1. ', quote: '> ', task: '- [ ] ' };
  const prefix = prefixes[command];
  if (!prefix) return;
  const body = value.slice(start, end).split('\n').map((line) => prefix + line.replace(/^ {0,3}(?:#{1,6}\s+|> ?|[-+*]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')).join('\n');
  apply(value.slice(0, start) + body + value.slice(end), { a: start + body.length, f: start + body.length });
}
// 表格 Enter：不向格内写换行。已有下一行就进入同列下一格；已是末行则在下方补一个等列
// 空行并进入该格；表头且还没有数据行时补第一条数据行。全程一次模型 replace/历史步。
function enterTableAt(block, row, col, soft = false) {
  if (soft) return;
  const table = parseTable(block.raw);
  if (!table) return;
  const index = blocks.indexOf(block);
  if (index < 0) return;
  const blockStart = blockSourceStart(index);
  if (row + 1 < table.rows.length) {
    const target = table.rows[row + 1]?.[col];
    if (!target) return;
    const pos = blockStart + target.end;
    restore({ a: pos, f: pos }, { cell: { blockId: block.id, row: row + 1, col } });
    return;
  }
  const inserted = insertTableRow(block.raw, row);
  if (!inserted) return;
  const cell = parseTable(inserted.raw)?.rows?.[inserted.row]?.[col];
  if (!cell) return;
  replace(blockStart, blockStart + block.raw.length, inserted.raw, blockStart + cell.end, 'command', { cell: { blockId: block.id, row: inserted.row, col } });
}
// 表格 Tab/Shift+Tab：按「表头行 → 数据行」的栅格顺序移动，永远跳过分隔行；最后一格
// 再前进时补新行并落到新行第一格；首格后退无动作。源偏移全部来自 parseTable。
function moveTableCellAt(block, row, col, direction) {
  const table = parseTable(block.raw);
  if (!table) return;
  const index = blocks.indexOf(block);
  if (index < 0) return;
  const blockStart = blockSourceStart(index);
  const columns = table.rows[0]?.length || 0;
  if (!columns) return;
  const linear = row * columns + col + direction;
  if (linear < 0) return;
  if (linear >= table.rows.length * columns) {
    if (direction < 0) return;
    const inserted = insertTableRow(block.raw, table.rows.length - 1);
    if (!inserted) return;
    const cell = parseTable(inserted.raw)?.rows?.[inserted.row]?.[0];
    if (!cell) return;
    replace(blockStart, blockStart + block.raw.length, inserted.raw, blockStart + cell.end, 'command', { cell: { blockId: block.id, row: inserted.row, col: 0 } });
    return;
  }
  const targetRow = Math.floor(linear / columns);
  const targetCol = linear % columns;
  const target = table.rows[targetRow]?.[targetCol];
  if (!target) return;
  const pos = blockStart + target.end;
  restore({ a: pos, f: pos }, { cell: { blockId: block.id, row: targetRow, col: targetCol } });
}
function enter(soft = false) {
  const s = range();
  const { block, offset, index } = locate(s.start);
  const atEnd = !soft && s.start === s.end && offset === block.raw.length;
  if (atEnd && block.type === 'heading') {
    // The marker is a decoration, so the DOM has no `## ` for the native split to keep in
    // front of the new line. Keep the heading intact and start a paragraph after it.
    // 条目 6（2026-12-19）：下一块已经是空行时不能吞键。旧实现直接 return（`## 标题\n\n正文`
    // 这一最常见形态下回车凭空消失）。这里只补**一个**换行：光标落在一行全新的空行上，
    // 输入即成为独立新段落；若把光标直接交给已有的空行块，输入会把那一行填掉，
    // 新段落与下面的正文之间就没了空行，会被 parseBlocks 并成同一段。
    const next = blocks[index + 1];
    const gap = next && next.type === 'blank' ? '\n' : '\n\n';
    apply(text().slice(0, s.start) + gap + text().slice(s.start), { a: s.start + gap.length, f: s.start + gap.length });
    return;
  }
  if (!soft && s.start === s.end && block.style === 'setext') {
    const underline = block.raw.split('\n').pop() ?? '';
    const contentLength = block.raw.length - underline.length - 1;
    if (offset >= contentLength) {
      const after = s.start - offset + block.raw.length;
      const next = blocks[index + 1];
      // 同上：setext 标题末尾回车也不吞键，缺口口径与 ATX 一致。
      const gap = next && next.type === 'blank' ? '\n' : '\n\n';
      apply(text().slice(0, after) + gap + text().slice(after), { a: after + gap.length, f: after + gap.length });
      return;
    }
  }
  if (['code','math','html'].includes(block.type) || soft) { replace(s.start, s.end, '\n'); return; }
  const value = text();
  const lineStart = value.lastIndexOf('\n', s.start - 1) + 1;
  const line = value.slice(lineStart, s.start);
  // 手打表格：表头行（起止都是 |、至少两列）回车只换软行，分隔行才会落进同一个块。
  // 若照常插入空行，parseBlocks 永远看不到 header + separator 同块，表格就只能在工具栏
  // 点按钮插入——这是「手打三段表格变成管道符汤」的根因。
  const headerLike = /^\s*\|.*\|\s*$/.test(line) && (line.match(/(?<!\\)\|/g) || []).length >= 3;
  if (block.type === 'paragraph' && headerLike) { replace(s.start, s.end, '\n'); return; }
  if (block.type === 'table') {
    // 合法表在 WYSIWYG 视图里回车按行下移/末行补行，不向 raw 插 `\n`。
    const blockEl = blockElement(block.id);
    if (blockEl && blockEl.querySelector('.cell-editor')) {
      const table = parseTable(block.raw);
      const hit = table && tableCellAt(block, offset);
      if (hit) enterTableAt(block, hit.row, hit.col, soft);
      return;
    }
    // 回退源码双态：只有合法表在块尾才允许续行（手打表头+分隔行后继续写数据行），
    // 其余位置（畸形表、表头/分隔行中间）一律无动作，绝不插入畸形行或拆断表格。
    if (s.start === s.end && offset === block.raw.length && parseTable(block.raw)) {
      replace(s.start, s.end, '\n');
    }
    return;
  }
  const task = line.match(/^(\s*(?:[-+*]|\d+[.)])\s+)\[[ xX]\]\s(.*)$/);
  if (task && block.type === 'list') {
    if (!task[2].trim()) {
      const indent = task[1].match(/^\s*/)[0];
      // 顶层空项 = 退出列表。必须留下一个**空行**：只删前缀会留下单换行，下一段就被
      // 当成列表项的续行，整段正文继续被渲染成勾选框（任务清单单向门）。
      if (!indent.length) { replace(lineStart, s.end, '\n'); return; }
      replace(lineStart, s.end, indent.length ? line.slice(Math.min(2, indent.length)) : '');
    } else {
      const prefix = task[1].replace(/(\d+)([.)])/, (_, n, mark) => `${Number(n) + 1}${mark}`);
      replace(s.start, s.end, `\n${prefix}[ ] `);
    }
    return;
  }
  const match = line.match(/^(\s*)([-+*]|\d+[.)]|>)\s?(.*)$/);
  if (match && ['list', 'quote'].includes(block.type)) {
    // 同上：顶层空项退出时补一个空行，否则后续正文会成为列表/引用的续行。
    if (!match[3].trim()) { replace(lineStart, s.end, match[1].length ? line.slice(Math.min(2, match[1].length)) : '\n'); return; }
    let prefix = match[2];
    if (/^\d/.test(prefix)) prefix = `${parseInt(prefix, 10) + 1}${prefix.slice(-1)}`;
    replace(s.start, s.end, `\n${match[1]}${prefix} `);
  } else replace(s.start, s.end, '\n\n');
}
function resizeSource() { source.style.height = 'auto'; source.style.height = `${Math.max(source.scrollHeight, 350)}px`; }

// Line-start Backspace on a block whose marker is a decoration cannot delete a character that
// is not in the text flow, so it becomes the format operation it looks like: strip the marker
// and keep the caret in the content.
function stripBlockMark(block) {
  const s = range();
  const p = locate(s.start);
  if (s.start !== s.end || p.block.id !== block.id || p.offset !== contentNode(block).start) return;
  const prefix = sourcePrefix(block);
  const start = s.start - p.offset;
  replace(start, start + prefix.length, '', s.start - prefix.length, 'typing');
}

// 光标停在**块容器的子边界**（选区端点就是 `.block` 本身）时，Chromium 把回车判成
// insertLineBreak（软换行）而不是 insertParagraph。任务项的 `.task-body` 为空时没有文字宿主，
// domPoint 的兜底落点与真实点击都会停在这里，`- [ ] ` 空项回车于是退不出列表（typing 回归）。
// 容器边界上没有任何「行」可断，软换行在这里没有意义，按整段回车处理。
function caretOnBlockContainer() {
  const domSel = window.getSelection();
  if (!domSel || !domSel.isCollapsed) return false;
  const node = domSel.anchorNode;
  if (!node || node.nodeType !== Node.ELEMENT_NODE || !editor.contains(node)) return false;
  // 空任务项的选区端点会落在空的 `.task-body` 宿主本身（不是 `.block`）；它同样没有行可断，
  // 必须按整段回车处理，否则空任务项第二次回车只插入软换行、退不出列表。
  if (node.classList.contains('task-body') && !node.textContent) return true;
  return node.classList.contains('block');
}
// 单元格内删除：边界处无动作（不合并块、不删管道/分隔行）；普通退格/删除沿可见字符走，
// 并沿用行内标记的成对解包与完整码点宽度规则。
function deleteInCell(direction, s, ctx) {
  const { block, blockStart, start: cellStart, end: cellEnd } = ctx;
  if (s.start !== s.end) {
    const from = Math.max(s.start, blockStart + cellStart);
    const to = Math.min(s.end, blockStart + cellEnd);
    if (from < to) replace(from, to, '', undefined, 'typing');
    return;
  }
  const p = locate(s.start);
  const offset = Math.max(cellStart, Math.min(p.offset, cellEnd));
  const raw = block.raw;
  const ranges = inlineMarkerRanges(blockElement(block.id));
  const atoms = ranges.filter((range) => range.span.classList?.contains('inline-atom'));
  if (direction < 0) {
    if (offset <= cellStart) return;
    const atom = atoms.find((range) => range.end === offset && range.at >= cellStart && range.end <= cellEnd);
    if (atom) { replace(blockStart + atom.at, blockStart + atom.end, '', undefined, 'typing'); return; }
    const unwrap = pairForBackward(ranges, offset);
    if (unwrap && unwrap.open.at >= cellStart && unwrap.close.end <= cellEnd) {
      const body = raw.slice(unwrap.open.end, unwrap.close.at);
      const from = blockStart + unwrap.open.at;
      replace(from, blockStart + unwrap.close.end, body, from + body.length, 'typing');
      return;
    }
    let at = offset - 1;
    while (at >= cellStart && ranges.some((range) => at >= range.at && at < range.end)) at -= 1;
    if (at < cellStart) return;
    const prev = raw.codePointAt(at - 1);
    const width = prev !== undefined && prev > 0xffff ? 2 : 1;
    replace(blockStart + at - (width - 1), blockStart + at + 1, '', undefined, 'typing');
    return;
  }
  if (offset >= cellEnd) return;
  const atom = atoms.find((range) => range.at === offset && range.at >= cellStart && range.end <= cellEnd);
  if (atom) { replace(blockStart + atom.at, blockStart + atom.end, '', undefined, 'typing'); return; }
  const pair = pairForForward(ranges, offset);
  if (pair && pair.open.at >= cellStart && pair.close.end <= cellEnd) {
    const body = raw.slice(pair.open.end, pair.close.at);
    const from = blockStart + pair.open.at;
    replace(from, blockStart + pair.close.end, body, from + body.length, 'typing');
    return;
  }
  let at = offset;
  while (at < cellEnd && ranges.some((range) => at >= range.at && at < range.end)) at += 1;
  if (at >= cellEnd) return;
  const cp = raw.codePointAt(at);
  const width = cp > 0xffff ? 2 : 1;
  replace(blockStart + at, blockStart + at + width, '', undefined, 'typing');
}
editor.addEventListener('beforeinput', (event) => {
  cancelSelectAllRefill();
  // 组合态的 insertCompositionText 选区覆盖整段拼音，不能当成用户输入前的选区；
  // beforeSelection 保留 compositionstart 时记下的折叠光标，供撤销与 caret 恢复。
  if (composing || event.isComposing) return;
  beforeSelection = selection();
  let s = range();
  // Chromium 把点击原子壳后的光标留在壳的文本节点里（contenteditable=false 的文本），
  // 原生输入在那里会被丢弃或写进标记。统一接管：在吸附后的模型位置执行同一操作。
  const inShell = (n) => {
    if (!n) return false;
    const el = n.nodeType === Node.ELEMENT_NODE ? n : n.parentElement;
    return Boolean(el?.closest?.('.syntax-mark'));
  };
  const domSel = window.getSelection();
  const cellCtx = cellContextFromNode(domSel?.anchorNode) || cellContextFromNode(domSel?.focusNode);
  if (cellCtx) {
    // 活动单元格是唯一可编辑宿主：所有输入先走模型，边界/结构键单独守卫，绝不让浏览器
    // 在 contenteditable 里原生合并单元格、写换行或删除管道。
    const type = event.inputType;
    if (type === 'insertParagraph') { event.preventDefault(); enterTableAt(cellCtx.block, cellCtx.row, cellCtx.col, false); return; }
    if (type === 'insertLineBreak') { event.preventDefault(); return; }
    if (type === 'historyUndo' || type === 'historyRedo') { event.preventDefault(); undo(type === 'historyRedo'); return; }
    if (type === 'insertText' || type === 'insertReplacementText') {
      event.preventDefault();
      const rawData = event.data || event.dataTransfer?.getData?.('text/plain') || '';
      const data = escapeTableCellText(rawData);
      if (!data) return;
      if (cellCtx.cell.missing) {
        // 短行补齐出的格在源文里没有独立管道槽位：直接把行尾偏移当落点会把字符写进
        // 前一格（第三格甚至完全丢失）。先规范化该行补出 `|  |` 槽位，再把光标放到目标格。
        const nextRaw = updateTableCell(cellCtx.block.raw, cellCtx.row, cellCtx.col, rawData);
        const nextCell = nextRaw && parseTable(nextRaw)?.rows?.[cellCtx.row]?.[cellCtx.col];
        if (nextRaw && nextCell) {
          replace(cellCtx.blockStart, cellCtx.blockStart + cellCtx.block.raw.length, nextRaw, cellCtx.blockStart + nextCell.end, 'typing');
          return;
        }
      }
      const from = Math.max(s.start, cellCtx.blockStart + cellCtx.start);
      const to = Math.min(s.end, cellCtx.blockStart + cellCtx.end);
      if (from > to) return;
      replace(from, to, data, undefined, 'typing');
      return;
    }
    if (type === 'deleteContentBackward' || type.startsWith('delete') && type.endsWith('Backward')) {
      event.preventDefault(); deleteInCell(-1, s, cellCtx); return;
    }
    if (type === 'deleteContentForward' || type === 'deleteByCut' || type.startsWith('delete') && type.endsWith('Forward')) {
      event.preventDefault(); deleteInCell(1, s, cellCtx); return;
    }
    // 单元格内不接受浏览器原生变更（拖拽/粘贴/剪贴等由事件监听或模型接管），未列出的输入类型也拦住。
    event.preventDefault(); return;
  }
  const shellCaret = Boolean(domSel && s.start === s.end && (inShell(domSel.anchorNode) || inShell(domSel.focusNode)));
  // 点击壳内 + End/方向键/拖选会留下「一端（或两端）在壳内」的残余 DOM 选区，point() 把壳内端
  // 吸附后模型选区变成奇怪区间（整对标记、半个字符）。统一折叠到壳外端的吸附位置，走塌陷分支。
  const shellRemnant = Boolean(domSel && !domSel.isCollapsed && s.start !== s.end && (inShell(domSel.anchorNode) || inShell(domSel.focusNode)));
  if (shellRemnant) {
    // 折叠到壳外端的吸附位置；输入直接在模型位置替换（否则会落进「非整篇」的
    // 空分支，字符被丢掉）。start/end 必须保留：删除类输入（Backspace/Delete）
    // 后续分支靠它们做删除守卫，丢掉会让原生删除直接落在壳内文本上（复审 H1）。
    const folded = { a: inShell(domSel.anchorNode) ? s.f : s.a, f: inShell(domSel.anchorNode) ? s.f : s.a };
    s = { ...folded, start: Math.min(folded.a, folded.f), end: Math.max(folded.a, folded.f) };
    if (event.inputType === 'insertText') {
      event.preventDefault();
      replace(s.start, s.end, event.data || '', undefined, 'typing');
      return;
    }
  }
  if (shellCaret && event.inputType === 'insertText') {
    event.preventDefault();
    replace(s.start, s.end, event.data || '', undefined, 'typing');
    return;
  }
  if (shellCaret && (event.inputType === 'deleteContentBackward' || event.inputType === 'deleteContentForward')) {
    event.preventDefault();  // 端点已吸附，后续分支按模型位置删除可见字符
  }
  if (event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') {
    event.preventDefault();
    enter(event.inputType === 'insertLineBreak' && !caretOnBlockContainer());
  }
  else if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') { event.preventDefault(); undo(event.inputType === 'historyRedo'); }
  else if (s.start !== s.end && ['insertText', 'deleteContentBackward', 'deleteContentForward', 'deleteByCut'].includes(event.inputType)) {
    event.preventDefault(); replace(s.start, s.end, event.inputType === 'insertText' ? event.data || '' : '', undefined, 'typing');
  } else if (event.inputType === 'insertText' && event.data && s.start === s.end) {
    // 内核映射（阶段 3）：普通文本输入一律写模型，DOM 只负责显示。标记壳在非活动块里是
    // display:none，浏览器的插入点会落到壳的另一侧，靠 DOM 读回会把字符搬到错误位置
    // （实测：逐字符输入 `前**粗**后` 得到 `前**粗后**`）。整篇替换也走这里——模型区间
    // 就是全文，不需要再判 DOM 是否真覆盖整篇。
    event.preventDefault();
    replace(s.start, s.end, event.data, undefined, 'typing');
    return;
  } else if (event.inputType === 'deleteContentBackward' && s.start === s.end) {
    const p = locate(s.start);
    if (p.block.type === 'code' || p.block.type === 'math' || (p.block.type === 'html' && htmlEditId === p.block.id)) {
      if (p.offset <= contentNode(p.block).start) { event.preventDefault(); return; }
    }
    if (isBlockMarker(p.block) && p.offset === contentNode(p.block).start) { event.preventDefault(); stripBlockMark(p.block); return; }
    // 光标右侧贴着行内标记装饰壳时，Chromium 原生退格会把**整个原子标记**删掉（实测
    // `**粗体**` 行尾退格 → `**粗体`）。接管为删除前一个「可见」字符，标记原样保留。
    // 区间与 p.offset 同为块内 raw 坐标。
    const ranges = inlineMarkerRanges(blockElement(p.block.id));
    const atom = ranges.find((range) => range.span.classList?.contains('inline-atom') && range.end === p.offset);
    if (atom) {
      const blockStart = s.start - p.offset;
      event.preventDefault();
      replace(blockStart + atom.at, blockStart + atom.end, '', undefined, 'typing');
      return;
    }
    if (ranges.length) {
      const blockStart = s.start - p.offset;
      const unwrap = pairForBackward(ranges, p.offset);
      if (unwrap) {
        // 光标贴着开标记终点：解包这一层——只删两个标记，正文保留（I5），一次一层可撤销。
        event.preventDefault();
        const body = p.block.raw.slice(unwrap.open.end, unwrap.close.at);
        replace(blockStart + unwrap.open.at, blockStart + unwrap.close.end, body, blockStart + unwrap.open.at + body.length, 'typing');
        return;
      }
      const contentStart = contentNode(p.block).start;
      let at = p.offset - 1;
      while (at >= 0 && ranges.some((range) => at >= range.at && at < range.end)) at -= 1;
      // 跳完标记后若落到正文起点之前（块级前缀区），不能删前缀——交给块首合并/降级路径。
      if (at >= contentStart && at < p.offset) {
        // 前一个字符是非 BMP 码点（emoji、CJK 扩展 B）时占两个 UTF-16 单元，只删一个会留下
        // 孤立代理项、保存时变成 U+FFFD（复审 B-2）。按完整码点删除。
        const raw = p.block.raw;
        const prev = raw.codePointAt(at - 1);
        const width = prev !== undefined && prev > 0xffff ? 2 : 1;
        event.preventDefault();
        replace(blockStart + at - (width - 1), blockStart + at + 1, '', undefined, 'typing');
        return;
      }
    }
    // Only a block that has nothing left to strip can merge with the previous one.
    if (p.offset === 0 && s.start > 0) { event.preventDefault(); replace(s.start - 1, s.start, '', undefined, 'typing'); }
  } else if (event.inputType === 'deleteContentForward') {
    const p = locate(s.start);
    if (p.block.type === 'code' || p.block.type === 'math' || (p.block.type === 'html' && htmlEditId === p.block.id)) {
      if (p.offset >= contentNode(p.block).end) { event.preventDefault(); return; }
    }
    const atomRanges = inlineMarkerRanges(blockElement(p.block.id));
    const atom = atomRanges.find((range) => range.span.classList?.contains('inline-atom') && range.at === p.offset);
    if (atom) {
      const blockStart = s.start - p.offset;
      event.preventDefault();
      replace(blockStart + atom.at, blockStart + atom.end, '', undefined, 'typing');
      return;
    }
    if (p.offset === p.block.raw.length && s.start < text().length) { event.preventDefault(); replace(s.start, s.start + 1, '', undefined, 'typing'); }
    // 阶段 2：光标停在块内可见末尾、其后只剩行内标记时，原生 Delete 会先啃掉原子标记。
    // 按块末合并处理（删块后的换行），标记原样保留（C10：`**粗体**` 行尾 Delete 合并下一块）。
    else {
      const ranges = inlineMarkerRanges(blockElement(p.block.id));
      const rest = p.block.raw.slice(p.offset);
      const blockEnd = s.start - p.offset + p.block.raw.length;
      if (rest.length > 0 && ranges.length && coversOnlyMarkers(ranges, p.offset, rest.length) && blockEnd < text().length) {
        event.preventDefault(); replace(blockEnd, blockEnd + 1, '', undefined, 'typing');
      } else if (ranges.length) {
        // 后面没有可合并的块（或后面还有正文）：光标贴着闭标记 → 解包这一层。
        const pair = pairForForward(ranges, p.offset);
        if (pair) {
          event.preventDefault();
          const body = p.block.raw.slice(pair.open.end, pair.close.at);
          replace(s.start - p.offset + pair.open.at, s.start - p.offset + pair.close.end, body, s.start - p.offset + pair.open.at + body.length, 'typing');
        }
        // 壳内光标的前向删除：跳过标记删下一个可见字符（含非 BMP 码点宽度）。
        else if (shellCaret) {
          let at = p.offset;
          while (at < p.block.raw.length && ranges.some((range) => at >= range.at && at < range.end)) at += 1;
          if (at < p.block.raw.length) {
            const cp = p.block.raw.codePointAt(at);
            const width = cp > 0xffff ? 2 : 1;
            event.preventDefault();
            replace(s.start, s.start + width, '', undefined, 'typing');
          }
        }
      }
    }
  }
});
function blockListStart(list, index) {
  let n = 0;
  for (let i = 0; i < index; i += 1) n += list[i].raw.length + 1;
  return n;
}
// DOM 提交后块 raw 可能变长/变短（典型：非规范表格被 updateTableCell 规范化）。旧全局
// 坐标是相对旧 raw 算的，直接交给 render 会落进别的格甚至表头；端点若在编辑格内，按
// 格内相对偏移映射到新格，否则按所属块索引保留块内偏移。
function mapCommittedPoint(oldBlocks, nextBlocks, position, cellCtx) {
  if (!Number.isFinite(position)) return position;
  if (cellCtx && oldBlocks[cellCtx.index]?.type === 'table' && nextBlocks[cellCtx.index]?.type === 'table') {
    const table = parseTable(nextBlocks[cellCtx.index].raw);
    const cell = table?.rows?.[cellCtx.row]?.[cellCtx.col];
    if (cell) {
      const rel = Math.max(0, position - (cellCtx.blockStart + cellCtx.start));
      return blockListStart(nextBlocks, cellCtx.index) + cell.start + Math.min(rel, cell.text.length);
    }
  }
  let n = Math.max(0, position);
  let idx = 0;
  for (; idx < oldBlocks.length; idx += 1) {
    if (n <= oldBlocks[idx].raw.length || idx === oldBlocks.length - 1) break;
    n -= oldBlocks[idx].raw.length + 1;
  }
  const next = nextBlocks[idx];
  if (!next) {
    const total = nextBlocks.reduce((sum, b, i) => sum + b.raw.length + (i ? 1 : 0), 0);
    return Math.min(position, total);
  }
  return blockListStart(nextBlocks, idx) + Math.min(n, next.raw.length);
}
function storeDOM() {
  const domSel = window.getSelection();
  const anchorCell = cellContextFromNode(domSel?.anchorNode);
  const focusCell = cellContextFromNode(domSel?.focusNode);
  const oldBlocks = blocks;
  let sel = selection();
  const raw = [...editor.children].map((node) => withMarkers(node, readBlock(node))).join('\n');
  if (raw !== currentText) {
    remember(beforeSelection || sel, 'typing');
    blocks = parseBlocks(raw, blocks);
    currentText = text();
    if (sel) {
      sel = {
        a: mapCommittedPoint(oldBlocks, blocks, sel.a, anchorCell),
        f: mapCommittedPoint(oldBlocks, blocks, sel.f, focusCell),
      };
    }
    markAIDocumentChanged(currentText);
  }
  if (sel) activeId = locate(sel.f).block.id;
  render(sel);
  persist();
}
editor.addEventListener('input', (event) => {
  if (composing || event.isComposing) return;
  // Commit model synchronously; patch only changed keyed blocks and restore logical offsets.
  storeDOM();
});
editor.addEventListener('compositionstart', () => {
  clearTimeout(compositionTimer);
  composing = true;
  preserveCollapsedSelection = null;
  beforeSelection = selection();
  clearTimeout(renderTimer);
});
editor.addEventListener('compositionend', () => {
  // Android IMEs may emit a final input *after* compositionend. Keep their
  // native DOM intact through that event, then commit once in the next task.
  clearTimeout(compositionTimer);
  compositionTimer = setTimeout(() => { composing = false; storeDOM(); }, 0);
});
editor.addEventListener('paste', (event) => {
  if (composing) return;
  event.preventDefault();
  const images = pickClipboardImages(event.clipboardData);
  if (images.length) { insertImages(images); return; }
  const s = range();
  const domSel = window.getSelection();
  const cellCtx = cellContextFromNode(domSel?.anchorNode) || cellContextFromNode(domSel?.focusNode);
  const rawText = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
  const value = cellCtx ? escapeTableCellText(rawText) : rawText;
  const from = cellCtx ? Math.max(s.start, cellCtx.blockStart + cellCtx.start) : s.start;
  const to = cellCtx ? Math.min(s.end, cellCtx.blockStart + cellCtx.end) : s.end;
  if (cellCtx && from > to) return;
  replace(from, to, value);
});
editor.addEventListener('cut', (event) => {
  const s = range();
  if (s.start === s.end || composing) return;
  event.preventDefault(); event.clipboardData.setData('text/plain', text().slice(s.start, s.end)); replace(s.start, s.end, '');
});
editor.addEventListener('copy', (event) => {
  const s = range();
  if (s.start !== s.end) { event.preventDefault(); event.clipboardData.setData('text/plain', text().slice(s.start, s.end)); }
});
editor.addEventListener('dragover', (event) => {
  // Only claim file drags; in-editor text drag-and-drop keeps the browser default.
  if ([...(event.dataTransfer?.types || [])].includes('Files')) event.preventDefault();
});
editor.addEventListener('drop', (event) => {
  if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
  event.preventDefault();
  const files = [...(event.dataTransfer?.files || [])].filter((f) => PASTE_IMAGE_MIME.has(f.type));
  if (files.length) { insertImages(files); return; }
  toast('请用「打开」导入 Markdown，或粘贴纯文本。');
});
window.addEventListener('dragover', (event) => {
  // Claim file drags outside the editor too, or the browser opens the file and replaces the page.
  if ([...(event.dataTransfer?.types || [])].includes('Files')) event.preventDefault();
});
window.addEventListener('drop', (event) => {
  if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
  if (event.defaultPrevented) return; // the editor handler already claimed this drop
  event.preventDefault();
  toast('请把图片拖到编辑器内插入，或用「打开」导入 Markdown。');
});
const PASTE_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'image/avif']);
function pickClipboardImages(data) {
  const files = [];
  for (const item of data?.items || []) {
    if (item.kind === 'file' && PASTE_IMAGE_MIME.has(item.type)) { const file = item.getAsFile(); if (file) files.push(file); }
  }
  return files;
}
function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取剪贴板图片失败'));
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
}
// Desktop writes the bytes beside the saved document and inserts a relative path; the
// web (and Android WebView) has no file-write access, so screenshots embed as data URLs.
// Every image in a batch is inserted at the pre-insertion cursor; failures are skipped.
let imageBusy = false;
async function insertImages(files) {
  if (mobileBusy || desktopBusy) return;
  if (imageBusy) { toast('正在插入图片，请稍候'); return; }
  if (!files.length) return;
  const at = range();
  if (!at) { toast('请先把光标放进编辑器，再插入图片'); return; }
  // 在进入异步落盘/读文件前捕获表格单元格上下文：期间选区可能被 contentEditable=false 收起。
  const domSel = window.getSelection();
  const imageCellCtx = cellContextFromNode(domSel?.anchorNode) || cellContextFromNode(domSel?.focusNode);
  imageBusy = true;
  const previousEditable = editor.contentEditable;
  const previousReadonly = source.readOnly;
  try {
    editor.contentEditable = 'false';
    source.readOnly = true;
    const refs = [];
    const failures = [];
    let singleName = null;
    if (desktop) {
      if (!desktopPath) { toast('请先保存文档（Ctrl+S），再插入图片'); return; }
      for (const file of files) {
        try {
          const bytes = await file.arrayBuffer();
          const result = await desktop.writeImage(file.type, bytes);
          if (result?.ok) { refs.push(`![粘贴图片](${result.filename})`); singleName = result.filename; }
          else failures.push(result?.message || '图片插入失败');
        } catch (error) { failures.push(error?.message || '图片插入失败'); }
      }
    } else {
      for (const file of files) {
        if (file.size > 2 * 1024 * 1024) { failures.push('图片超过 2 MB，仅桌面版可插入本地图片文件'); continue; }
        try { refs.push(`![粘贴图片](${await readAsDataURL(file)})`); }
        catch (error) { failures.push(error?.message || '图片插入失败'); }
      }
    }
    if (refs.length) {
      // 先恢复可编辑状态再改模型：replace() → render(sel) → restore() 会
      // editor.focus()。若此时仍是 contentEditable=false，焦点会静默丢失，
      // 当前段落也会一直停在源码视图（.block-preview 被 display:none）。
      editor.contentEditable = previousEditable;
      source.readOnly = previousReadonly;
      // 图片落进表格单元格时不能插入 \n\n（会撑断表格行），引用之间用空格。
      if (imageCellCtx) {
        const from = Math.max(at.start, imageCellCtx.blockStart + imageCellCtx.start);
        const to = Math.min(at.end, imageCellCtx.blockStart + imageCellCtx.end);
        if (from <= to) replace(from, to, refs.join(' '));
      } else {
        replace(at.start, at.end, refs.join('\n\n'));
      }
      toast(refs.length > 1 ? `已插入 ${refs.length} 张图片` : desktop ? `已插入图片 ${singleName}` : '已插入内嵌图片');
    }
    if (failures.length) toast(failures[0] + (failures.length > 1 ? `（另有 ${failures.length - 1} 项失败）` : ''));
  } finally { editor.contentEditable = previousEditable; source.readOnly = previousReadonly; imageBusy = false; }
}
function indentSelection(outdent = false) {
    const s = range(), value = text(), p = locate(s.start);
    if (p.block.type === 'table') {
      // 只走结构化栅格导航；回退源码的畸形表不做任何移动，绝不扫裸 `|` 落到分隔行。
      const table = parseTable(p.block.raw);
      const blockEl = blockElement(p.block.id);
      if (table && blockEl && blockEl.querySelector('.cell-editor')) {
        const hit = tableCellAt(p.block, p.offset);
        if (hit) moveTableCellAt(p.block, hit.row, hit.col, outdent ? -1 : 1);
      }
      return;
    }
    const start = value.lastIndexOf('\n', s.start - 1) + 1;
    let end = value.indexOf('\n', Math.max(s.start, s.end - 1)); if (end < 0) end = value.length;
    if (p.block.type === 'list' || s.start !== s.end) {
      const lines = value.slice(start, end).split('\n');
      const deltas = lines.map(line => outdent ? -(line.match(/^(?: {1,2}|\t)/)?.[0].length || 0) : 2);
      const body = lines.map((line, i) => deltas[i] < 0 ? line.slice(-deltas[i]) : ' '.repeat(deltas[i]) + line).join('\n');
      const shiftA = deltas[0], shiftF = deltas.reduce((a,b) => a+b,0);
      apply(value.slice(0, start) + body + value.slice(end), { a: Math.max(start, s.start + shiftA), f: Math.max(start, s.end + shiftF) });
    } else if (!outdent) replace(s.start, s.end, '  ');
}
// Ctrl+A 的整篇选区交由 rAF 补选，防止 Chromium 在嵌套可编辑区把选区收起。
// 若下一次按键已到达，必须在处理该按键前同步兑现/取消补选，不能让陈旧 rAF 在首字落盘后
// 再次全选（会吞掉首字：键入「替换」只剩「换」）。
let selectAllRefillFrame = 0;
function cancelSelectAllRefill() {
  if (selectAllRefillFrame) cancelAnimationFrame(selectAllRefillFrame);
  selectAllRefillFrame = 0;
}
function selectEditorAll() {
  const range = document.createRange();
  range.selectNodeContents(editor);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}
function refillSelectAllIfCollapsed() {
  const sel = window.getSelection();
  if (editor.contains(document.activeElement) && (!sel || sel.isCollapsed)) selectEditorAll();
}
function flushSelectAllRefill() {
  if (!selectAllRefillFrame) return;
  cancelSelectAllRefill();
  refillSelectAllIfCollapsed();
}
function scheduleSelectAllRefill() {
  cancelSelectAllRefill();
  selectAllRefillFrame = requestAnimationFrame(() => {
    selectAllRefillFrame = 0;
    refillSelectAllIfCollapsed();
  });
}
editor.addEventListener('keydown', (event) => {
  if (composing || event.isComposing || event.keyCode === 229) return;
  if (!((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')) flushSelectAllRefill();
  // Home / End（不带修饰键）：先看光标是不是已经停在可见首（末）字符边界——是就直接吸附到
  // 模型边界（此时浏览器不会移动光标、也不会有 selectionchange）；否则记下来，等浏览器把光标
  // 移到行首（行尾）后由 syncEditorSelection 再判断一次。
  if (!sourceMode && (event.key === 'Home' || event.key === 'End') && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const edge = event.key === 'Home' ? 'home' : 'end';
    if (snapLineEdge(edge)) { event.preventDefault(); pendingLineEdge = null; }
    else pendingLineEdge = edge;
  } else {
    pendingLineEdge = null;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
    event.preventDefault();
    // Select the whole source, markers included: `restore` clamps to the content edge, so a
    // marker block would keep its `# ` and survive a typed replacement.
    const first = editor.firstElementChild;
    const last = editor.lastElementChild;
    if (first && last) {
      selectEditorAll();
      // 活动单元格是嵌套 contenteditable：Chromium 会在真实 Ctrl+A 的默认动作末尾（含修饰键
      // 抬起时）把跨只读表格网格的整篇选区重新收成空选区。只跟着本次 Ctrl+A 的按键抬起补选，
      // 修饰键松开即撤听，避免后续键入的 keyup 再把选区拉回整篇。
      scheduleSelectAllRefill();
      const onKeyUp = (event) => {
        if (event.key.toLowerCase() === 'a' || event.key === 'Control' || event.key === 'Meta') scheduleSelectAllRefill();
        if (event.key !== 'a' && event.key !== 'A') {
          window.removeEventListener('keyup', onKeyUp, true);
          clearTimeout(timer);
        }
      };
      const timer = setTimeout(() => window.removeEventListener('keyup', onKeyUp, true), 500);
      window.addEventListener('keyup', onKeyUp, true);
    }
    return;
  }
  if (event.key === 'Tab') {
    event.preventDefault();
    indentSelection(event.shiftKey);
  }
  if (event.key === 'Escape' && sourceEditId) { event.preventDefault(); exitSourceEdit(); return; }
  if (event.key === 'Escape' && htmlEditId) { event.preventDefault(); toggleHtmlEdit(htmlEditId, false); return; }
  if (event.key === 'F2' && activeId && !sourceEditId) {
    const block = blocks.find((b) => b.id === activeId);
    if (block?.type === 'html') { event.preventDefault(); toggleHtmlEdit(block.id); return; }
    if (block?.type === 'table' && !blockElement(block.id)?.querySelector('.table-wysiwyg')) { event.preventDefault(); enterSourceEdit(block.id); return; }
  }
  // WYSIWYG 表格的只读网格是 contenteditable=false：跨它全选（Ctrl+A）后浏览器不会派发
  // beforeinput，退格/直接键入会被静默吞掉。选区端点只要落在不可编辑的预览节点上，就在
  // 这里按模型区间直接删除/替换，不让整个文档清空失效。
  if (event.key === 'Backspace' || event.key === 'Delete' || (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey)) {
    const domSel = window.getSelection();
    const editableEndpoint = (node) => {
      if (!node) return false;
      const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      if (!el || !editor.contains(el)) return false;
      if (el.closest('.cell-editor, .block-source, .block-content')) return true;
      const body = el.closest('.task-body');
      return Boolean(body && !body.classList.contains('block-preview'));
    };
    let fallback = null;
    const isDeleteKey = event.key === 'Backspace' || event.key === 'Delete';
    const isPrintable = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
    // 光标还停在行内原子内部的渲染文本里时（End、点击刚落下、selectionchange 尚未吸附），
    // Chromium 会吞掉按键、不发 beforeinput。先在 keydown 里按模型边界落点补上输入/删除。
    if (domSel && domSel.isCollapsed && editor.contains(document.activeElement) && (isDeleteKey || isPrintable)) {
      const node = domSel.anchorNode;
      const el = node ? (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement) : null;
      if (el && el.closest('.syntax-mark.inline-atom')) {
        const s = range();
        event.preventDefault();
        if (isPrintable) { replace(s.start, s.end, event.key, undefined, 'typing'); return; }
        editor.dispatchEvent(new InputEvent('beforeinput', { inputType: event.key === 'Backspace' ? 'deleteContentBackward' : 'deleteContentForward', bubbles: true, cancelable: true }));
        return;
      }
    }
    const priorWide = preserveCollapsedSelection || beforeSelection;
    if (!(isDeleteKey || event.key.length === 1)) preserveCollapsedSelection = null;
    if (domSel && domSel.rangeCount && !domSel.isCollapsed && (!editableEndpoint(domSel.anchorNode) || !editableEndpoint(domSel.focusNode))) {
      const s = range();
      if (s.start !== s.end) fallback = { start: s.start, end: s.end };
    } else if ((!domSel || !domSel.rangeCount || domSel.isCollapsed) && editor.contains(document.activeElement)
      && priorWide && priorWide.a !== priorWide.f) {
      // Chromium 在真实按键的 keydown 之前就把跨不可编辑网格的选区收成空选区；用最近一次
      // 仍有效的模型选区（preserveCollapsedSelection / beforeSelection）恢复这次删除/替换的区间。
      fallback = { start: Math.min(priorWide.a, priorWide.f), end: Math.max(priorWide.a, priorWide.f) };
    }
    if (fallback) {
      const value = event.key === 'Backspace' || event.key === 'Delete' ? ''
        : event.key === 'Enter' ? '\n'
        : event.key.length === 1 ? event.key : null;
      if (value !== null) {
        event.preventDefault();
        preserveCollapsedSelection = null;
        replace(fallback.start, fallback.end, value, undefined, 'typing');
        return;
      }
    }
    preserveCollapsedSelection = null;
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const s = range(); const p = locate(s.f);
    const down = event.key === 'ArrowDown';
    const neighbor = down ? blocks[p.index + 1] : blocks[p.index - 1];
    const content = contentNode(p.block);
    const atContentEnd = (p.block.type === 'code' || p.block.type === 'math') && p.offset >= content.end;
    const atEdge = down ? (atContentEnd || p.offset === p.block.raw.length) : p.offset === 0;
    // 键盘越过块边界进入富块 = 显式进原文（D1 第 2 条的「键盘动作」）：预览态下原文是隐藏的，
    // 光标无处可停，必须先开原文态再放光标。
    if (s.start === s.end && neighbor && needsPreview(neighbor) && !needsPreview(p.block) && atEdge && sourceEditId !== neighbor.id) {
      if (neighbor.type === 'code' || neighbor.type === 'math') {
        event.preventDefault();
        const bounds = contentNode(neighbor);
        const startIndex = blocks.indexOf(neighbor);
        const pos = blockSourceStart(startIndex) + (down ? bounds.start : bounds.end);
        restore({ a: pos, f: pos });
        return;
      }
      if (neighbor.type === 'html') {
        event.preventDefault();
        activeId = neighbor.id; richSelect = null; updateActive();
        editor.focus({ preventScroll: true });
        return;
      }
      event.preventDefault();
      enterSourceEdit(neighbor.id, down ? 0 : neighbor.raw.length);
      return;
    }
    if (down && (p.block.type === 'code' || p.block.type === 'math') && atContentEnd) {
      const next = blocks[p.index + 1];
      if (!next) { event.preventDefault(); replace(text().length, text().length, '\n\n'); }
      else if (needsPreview(next)) {
        event.preventDefault();
        const pos = blockSourceStart(p.index + 1) + contentNode(next).start;
        restore({ a: pos, f: pos });
      }
    }
  }
});
// 指针拖选期间不点亮块、也不搬动 DOM。
// 非活动块的语法壳是 `display:none`，拖选一开始就切 activeId 会让壳凭空长出宽度，光标下的
// 文字整体右移，浏览器仍按同一个屏幕坐标落点，选区就停在壳之前——CI 上 D14 只选中 "xx "，
// 输入 Q 得到 "Q**bold** yy"，本地因为打开文档时该块恰好已是活动块而不复现。
// 拖选中的 selectionchange 只记录选区；松手后再统一同步一次（点亮块、吸附壳内端点）。
let pointerSelecting = false;
// Home / End 的「模型边界吸附」待办：标记恒隐后「行首 / 行尾」与「格式内部的首尾」在屏幕上重合，
// Chromium 会把光标落在可见文本的边界（也就是格式内部）。行首退格降级标题、行尾续写这些既有
// 契约要的是**模型**边界，所以记下这次按键，等 selectionchange 落地后再判断要不要吸附。
let pendingLineEdge = null;
// 光标已经停在「可见首（末）字符的边界」时，直接吸附到 contentNode 的模型边界并返回 true。
// 只有落在这两个边界上才吸附——软换行的中间行首 / 行尾保持浏览器原生行为。
function snapLineEdge(edge) {
  if (sourceMode) return false;
  const dom = window.getSelection();
  if (!dom || !dom.isCollapsed) return false;
  const s = selection();
  if (!s) return false;
  const here = locate(s.f);
  if (needsPreview(here.block)) return false;
  const host = blockElement(here.block.id);
  const run = host?.querySelector('.block-content') || host;
  if (!run) return false;
  const walker = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);
  let first = null, last = null, text;
  while ((text = walker.nextNode())) {
    if (!text.data.length || text.parentElement?.closest('.syntax-mark, .block-mark')) continue;
    if (!first) first = text;
    last = text;
  }
  const node = dom.anchorNode, off = dom.anchorOffset;
  const atEdge = edge === 'home'
    ? (node === first && off === 0) || (node === run && off === 0)
    : Boolean(last && node === last && off === last.data.length) || (node === run && off === run.childNodes.length);
  const bounds = contentNode(here.block);
  const wanted = edge === 'home' ? bounds.start : bounds.end;
  if (!atEdge || here.offset === wanted) return false;
  const at = blockSourceStart(here.index) + wanted;
  restore({ a: at, f: at }, { focus: false });
  return true;
}
function syncEditorSelection() {
  // 源码视图：富文本高亮逻辑不适用，但选区变更仍要广播给订阅者（H2 契约覆盖两种视图）。
  if (sourceMode) {
    if (composing) return;
    const s = selection();
    if (!s) return;
    notifyRender();
    return;
  }
  // 失焦后 Chromium 仍会把选区留在已失焦的 contenteditable 里，并再次派发
  // selectionchange。不拦住的话，blur 刚清掉的高亮会立刻长回来，段落会一直停在
  // 源码视图（.block-preview 被 display:none），图片、表格等渲染结果都看不到。
  // 表格单元格是 #editor 内的嵌套编辑宿主，activeElement 可以是 .cell-editor，因此按
  // 「焦点是否仍在编辑器子树内」判断，而不是只认 #editor 本身。
  if (composing || !editor.contains(document.activeElement)) return;
  // Chromium 把点击/方向键后的光标留在原子壳的文本节点里，在那里输入会被浏览器直接
  // 吞掉（实测不发 beforeinput/input，任何拦截都来不及）。塌陷光标一落进壳内就立刻
  // 吸附到最近的可见边界——拖选（非塌陷）不在此列，交给 shellRemnant 在输入时收敛。
  const dom0 = window.getSelection();
  const inShell0 = (n) => {
    if (!n) return false;
    const el = n.nodeType === Node.ELEMENT_NODE ? n : n.parentElement;
    return Boolean(el?.closest?.('.syntax-mark'));
  };
  if (dom0 && ((dom0.isCollapsed && inShell0(dom0.anchorNode)) || (!dom0.isCollapsed && (inShell0(dom0.anchorNode) || inShell0(dom0.focusNode))))) {
    // Chromium 把点击/拖过壳后的光标或选区端点留在壳文本里，在那里输入会被浏览器直接
    // 吞掉（不发 beforeinput）。塌陷光标吸附到最近可见边界；非塌陷选区把壳内端迁移到
    // 相邻可见边界——「选不进标记」是原子装饰的语义，迁移后拖选/输入都落在可见流里。
    const s = selection();
    if (s) restore({ a: s.a, f: s.f }, { focus: false });
    return;
  }
  // 任何路径（脚本 setBaseAndExtent、restore、浏览器自己）把光标放进富块的 `.block-source`：
  // 原文在预览态是隐藏的，必须先把原文态打开（覆盖层），再往下算模型选区。
  const anchor0 = dom0 ? dom0.anchorNode : null;
  const sourceHost = anchor0 ? (anchor0.nodeType === Node.ELEMENT_NODE ? anchor0 : anchor0.parentElement) : null;
  const hostEl = sourceHost && sourceHost.closest ? sourceHost.closest('.block-source') : null;
  if (hostEl && !sourceEditId) {
    const host = hostEl.closest('.block');
    const block = blocks.find((b) => b.id === (host ? host.dataset.id : null));
    if (block && block.type === 'table' && !blockElement(block.id)?.querySelector('.table-wysiwyg')) {
      sourceEditId = block.id; ensureSourceFiller(host, block); updateActive();
    }
  }
  const s = selection();
  if (!s) { pendingLineEdge = null; return; }
  if (pendingLineEdge) {
    const edge = pendingLineEdge;
    pendingLineEdge = null;
    if (snapLineEdge(edge)) return;
  }
  if (s.a !== s.f) preserveCollapsedSelection = null;
  else if (beforeSelection && beforeSelection.a !== beforeSelection.f && !pointerSelecting) {
    const node = window.getSelection()?.anchorNode;
    const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    if (el?.closest('.cell-editor')) preserveCollapsedSelection = beforeSelection;
  }
  beforeSelection = s;
  const target = locate(s.f).block;
  syncHtmlEdit(target);
  if (richSelect) {
    // 单击选中的富块仍然没有光标：只要光标没动，就不许光标块夺走高亮（松手时的那次同步）。
    // 原文态仍按光标实际位置同步——点别的块必须退出原文态。
    const host = blockElement(richSelect.id);
    const anchor = window.getSelection()?.anchorNode;
    if (host && anchor && !host.contains(anchor) && s.a === richSelect.a && s.f === richSelect.f) {
      syncSourceEdit(target);
      updateActive();
      notifyRender();
      return;
    }
    richSelect = null;
  }
  activeId = target.id;
  // 非塌陷选区（如 Ctrl+A / 拖选跨格）不是一个格内光标，不能据此切换/清掉编辑格：
  // refreshTableBlock 会重建 DOM 把选区打散。等真正落到某个塌陷位置再同步。
  if (s.a === s.f) syncTableEditingCell(s.f);
  // 光标进富块必须先开原文态（否则光标停在隐藏的 `.block-source` 里会被浏览器丢掉）；
  // 光标离开富块则关掉原文态，预览回来（D1）。有效表格的 WYSIWYG 网格由编辑格承载光标。
  syncSourceEdit(target);
  updateActive();
  // 渲染层订阅者：选区变更单独广播（条目 18），与文档变更（render 内）分开推送。
  notifyRender();
}
document.addEventListener('selectionchange', () => {
  if (pointerSelecting && !sourceMode) {
    // 拖选中：只记录选区，别点亮块、别 restore——两者都会在指针还按着时改布局或换节点。
    const s = selection();
    if (s) beforeSelection = s;
    if (document.activeElement === editor) notifyRender();
    return;
  }
  syncEditorSelection();
});
editor.addEventListener('pointerdown', (event) => {
  cancelSelectAllRefill();
  if (event.button === 0 && !composing) { pointerSelecting = true; preserveCollapsedSelection = null; pendingLineEdge = null; }
});
// 松手（含拖出窗口、被系统取消）后再同步一次，块点亮与壳内端点吸附都放到这一刻。
const endPointerSelection = () => {
  if (!pointerSelecting) return;
  pointerSelecting = false;
  syncEditorSelection();
};
window.addEventListener('pointerup', endPointerSelection, true);
window.addEventListener('pointercancel', endPointerSelection, true);
editor.addEventListener('blur', (event) => {
  cancelSelectAllRefill();
  if (suppressBlur > 0) return;
  // 焦点在编辑器内部从 #editor 转移到嵌套的 .cell-editor 不是离开编辑器。
  if (event.relatedTarget && editor.contains(event.relatedTarget)) return;
  // 组合输入中失焦不会再等 compositionend：必须就地收掉组合态与编辑格，否则残留
  // .cell-editor + composing=true 会把后续输入全部挡掉（未提交的候选随 DOM 重建丢弃）。
  if (composing) { clearTimeout(compositionTimer); composing = false; }
  const oldActive = activeId;
  const oldCell = editingCell?.blockId;
  const oldSource = sourceEditId;
  const oldHtml = htmlEditId;
  // 失焦即退出原文态：光标不在编辑器里，不能把选区留在已隐藏的原文里。
  if (sourceEditId) exitSourceEdit({ focus: false });
  richSelect = null;
  preserveCollapsedSelection = null;
  activeId = null;
  editingCell = null;
  htmlEditId = null;
  const ids = new Set([oldCell, oldActive, oldSource].filter(Boolean));
  ids.forEach((id) => {
    if (blocks.find((b) => b.id === id)?.type === 'table') refreshTableBlock(id);
  });
  if (oldHtml) refreshTableBlock(oldHtml);
  updateActive();
}, true); // 捕获阶段：焦点在嵌套 .cell-editor 上时 blur 不冒泡到 #editor
document.querySelectorAll('[data-command]').forEach((button) => {
  button.addEventListener('pointerdown', (event) => { beforeSelection = selection() || beforeSelection; event.preventDefault(); });
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', () => format(button.dataset.command));
});
document.querySelectorAll('[data-table-command]').forEach((button) => {
  button.addEventListener('pointerdown', (event) => { beforeSelection = selection() || beforeSelection; event.preventDefault(); });
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', () => { if (!composing) applyTableCommand(button.dataset.tableCommand); });
});
$('sidebar-toggle').onclick = () => {
  if (matchMedia(compactViewport).matches) {
    document.body.classList.remove('no-sidebar');
    const open = document.body.classList.toggle('mobile-outline');
    $('sidebar-toggle').setAttribute('aria-expanded', String(open));
  } else if (matchMedia(narrowViewport).matches) {
    // 窄桌面：大纲是浮层抽屉，默认收起；展开时盖在正文上、带 scrim，点空白 / Esc 关闭。
    const open = document.body.classList.toggle('outline-drawer');
    $('sidebar-toggle').setAttribute('aria-expanded', String(open));
  } else {
    const hidden = document.body.classList.toggle('no-sidebar');
    $('sidebar-toggle').setAttribute('aria-expanded', String(!hidden));
  }
};
// 2026-12-19（D5）：使用说明改为独立小窗（非模态），不再内嵌把正文下推。
function closeHelp() {
  if ($('help').hidden) return;
  const hadFocus = $('help').contains(document.activeElement);
  $('help').hidden = true;
  $('help-toggle').setAttribute('aria-expanded', 'false');
  if (hadFocus) moreToggle.focus({ preventScroll: true });
}
$('help-toggle').onclick = () => {
  const open = $('help').hidden;
  $('help').hidden = !open;
  $('help-toggle').setAttribute('aria-expanded', String(open));
  if (open) $('help-close').focus({ preventScroll: true });
};
$('help-close').onclick = closeHelp;
// 安卓返回键：说明窗打开时先关它（Esc 同序）。放在 installMobileUI 之前注册，先于返回键分发器执行，
// 关窗后截断事件，避免同一次返回又去退出沉浸写作。
window.addEventListener('inkleaf-back', (event) => {
  if ($('help').hidden) return;
  event.preventDefault();
  closeHelp();
  event.stopImmediatePropagation();
});
$('source-toggle').onclick = () => {
  if (composing) return;
  const sel = selection() || beforeSelection || { a: 0, f: 0 };
  sourceMode = !sourceMode;
  source.hidden = !sourceMode; editor.hidden = sourceMode;
  const sourceLabel = $('source-toggle').querySelector('.btn-label');
  if (sourceLabel) sourceLabel.textContent = sourceMode ? '返回编辑' : '源文';
  setTip($('source-toggle'), sourceMode ? '返回编辑视图' : '切换源码视图', sourceMode ? '返回编辑视图' : '切换源码视图');
  $('source-toggle').setAttribute('aria-pressed', String(sourceMode));
  if (sourceMode) { source.value = text(); resizeSource(); restore(sel); }
  else { activeId = null; sourceEditId = null; htmlEditId = null; richSelect = null; render(sel); }
};
source.addEventListener('input', () => {
  if (composing) return;
  remember(beforeSelection, 'typing');
  blocks = parseBlocks(source.value, blocks); currentText = text(); doc = buildDocContext(blocks); resizeSource(); updateUI(); persist();
  markAIDocumentChanged(currentText);
  // 源码视图不重建富文本 DOM（render 不走），订阅者收不到 render 广播——
  // 这里显式补一次文档变更通知（H2：subscribe 契约覆盖两种视图）。
  renderDirty = true;
  notifyRender();
});
source.addEventListener('beforeinput', () => { beforeSelection = selection(); });
source.addEventListener('compositionstart', () => { clearTimeout(compositionTimer); beforeSelection = selection(); composing = true; });
source.addEventListener('compositionend', () => {
  clearTimeout(compositionTimer);
  compositionTimer = setTimeout(() => { composing = false; source.dispatchEvent(new Event('input')); }, 0);
});
$('open').onclick = () => desktop ? runDesktop('open') : isAndroid ? runMobileFile('open') : openWebFile();
// Chrome/Edge open and overwrite files in place through the File System Access API;
// other browsers keep the classic file input and download flow.
const supportsFSA = typeof window.showOpenFilePicker === 'function';
const FSA_TYPES = [{ description: 'Markdown/文本', accept: { 'text/markdown': ['.md', '.markdown'], 'text/plain': ['.txt'] } }];
function decodeUtf8(buffer) { return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'); }
async function writeWebFile(writable, value) { try { await writable.write(new Blob([value], { type: 'text/markdown;charset=utf-8' })); await writable.close(); } catch (error) { try { await writable.abort?.(); } catch {} throw error; } }
let webHandle = null;
function mdFilename(name) { return /\.(md|markdown)$/i.test(name) ? name : name.replace(/\.[^.]+$/, '') + '.md'; }
function forgetWebHandle() { webHandle = null; }
async function openWebFile() {
  if (composing) { toast('请先完成输入法选词，再导入。'); return; }
  if (!supportsFSA) { $('file-input').click(); return; }
  if (text() !== savedText && !window.confirm('当前文档有未导出修改。打开文件会替换浏览器草稿，是否继续？')) return;
  try {
    const [handle] = await window.showOpenFilePicker({ types: FSA_TYPES, multiple: false });
    const file = await handle.getFile();
    if (file.size > 2 * 1024 * 1024) { toast('暂只支持 2 MB 以内的文本文件。'); return; }
    const value = decodeUtf8(await file.arrayBuffer());
    leaveDocState();
    filename = file.name; savedText = value; webHandle = handle;
    history = []; future = []; lastKind = ''; activeId = null; sourceEditId = null; htmlEditId = null; richSelect = null;
    imageCache.clear();
    apply(value, { a: 0, f: 0 }, 'open', false);
    toast(`已打开 ${filename}`);
  } catch (error) {
    if (error?.name === 'AbortError') return;
    toast('打开失败，请尝试 UTF-8 编码的 Markdown 文件。');
  }
}
$('file-input').onchange = async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) { toast('原型暂只支持 2 MB 以内的文本文件。'); return; }
  if (text() !== savedText && !window.confirm('当前文档有未导出修改。打开文件会替换浏览器草稿，是否继续？')) return;
  try {
    const value = decodeUtf8(await file.arrayBuffer());
    leaveDocState();
    filename = file.name; savedText = value; forgetWebHandle();
    history = []; future = []; lastKind = ''; imageCache.clear();
    apply(value, { a: 0, f: 0 }, 'open', false);
    toast(`已打开 ${filename}`);
  } catch { toast('读取失败，请尝试 UTF-8 编码的 Markdown 文件。'); }
};
async function save() {
  if (desktop) return runDesktop('save');
  if (isAndroid) return runMobileFile('export');
  if (composing) { toast('请先完成输入法选词，再保存。'); return; }
  const value = text();
  if (supportsFSA) {
    try {
      if (!webHandle) {
        webHandle = await window.showSaveFilePicker({ suggestedName: mdFilename(filename), types: FSA_TYPES });
      } else if (await webHandle.queryPermission({ mode: 'readwrite' }) !== 'granted') {
        if (await webHandle.requestPermission({ mode: 'readwrite' }) !== 'granted') throw Object.assign(new Error('未授予写入权限'), { name: 'PermissionDenied' });
      }
      const writable = await webHandle.createWritable();
      await writeWebFile(writable, value);
      const file = await webHandle.getFile();
      if (file.name) filename = file.name;
      rekeyAIContext(); // 首次保存 / 另存改名：键变了但文档没变，提案桶跟着搬
      savedText = value; updateUI(); persist(); toast('已保存到本地文件');
      return;
    } catch (error) {
      if (error?.name === 'AbortError') return;
      if (error?.name === 'PermissionDenied') { toast('未授予文件写入权限，内容仍保留在编辑器中'); return; }
      // 写入失败要让用户看到原因：这里自己完成兜底下载并最后再提示，
      // 否则会被下面那句“已发起 .md 下载”当场覆盖，用户以为原文件已保存。
      forgetWebHandle();
      downloadBlob(mdFilename(filename), new Blob([value], { type: 'text/markdown;charset=utf-8' }));
      savedText = value; updateUI(); persist(); toast('写入失败，已改为下载 .md');
      return;
    }
  }
  const blob = new Blob([value], { type: 'text/markdown;charset=utf-8' });
  downloadBlob(mdFilename(filename), blob);
  savedText = value; updateUI(); persist(); toast('已发起 .md 下载，请在浏览器下载中查看');
}
async function saveAsWeb() {
  if (composing) { toast('请先完成输入法选词，再保存。'); return; }
  if (!supportsFSA) { openName(false); return; }
  try {
    const handle = await window.showSaveFilePicker({ suggestedName: mdFilename(filename), types: FSA_TYPES });
    const writable = await handle.createWritable();
    await writeWebFile(writable, text());
    webHandle = handle;
    const file = await handle.getFile();
    if (file.name) filename = file.name;
    imageCache.clear();
    [...editor.children].forEach((node) => { node._key = null; });
    render();
    savedText = text(); updateUI(); persist(); toast(`已另存为 ${filename}`);
  } catch (error) {
    if (error?.name === 'AbortError') return;
    toast('另存为失败，内容仍保留在编辑器中');
  }
}
function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}
async function runMobileFile(action, exportName = null, exportText = null) {
  if (mobileBusy) return;
  if (composing) { toast('请先完成输入法选词，再进行文件操作'); return; }
  if (action === 'open' && text() !== savedText && !window.confirm('当前文档有未导出修改。导入会替换本地草稿，是否继续？')) return;
  // exportName marks an HTML export: the payload is rendered HTML, and finishing
  // one must not mark the Markdown document itself as saved.
  const exportHtml = action === 'export' && exportName !== null;
  const snapshot = exportHtml ? exportText : text();
  if (action === 'export' && new TextEncoder().encode(snapshot).length > 2 * 1024 * 1024) { toast('导出暂只支持 2 MB 以内的 UTF-8 文本。'); return; }
  mobileBusy = true;
  const freeze = action === 'open';
  if (freeze) { editor.contentEditable = 'false'; source.readOnly = true; }
  try {
    const result = await nativeFile(action, { filename: exportName ?? mdFilename(filename), text: snapshot });
    if (result.canceled) return;
    if (action === 'export') {
      if (!exportHtml) { savedText = snapshot; updateUI(); persist(); }
      toast('已导出到所选位置');
    } else if (typeof result.text === 'string') {
      const value = result.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      leaveDocState();
      filename = result.filename || '导入文档.md'; savedText = value;
      history = []; future = []; lastKind = ''; activeId = null; sourceEditId = null; htmlEditId = null; richSelect = null;
      imageCache.clear();
      beforeSelection = { a: 0, f: 0 };
      // Import should not summon the keyboard behind the system file picker.
      apply(value, null, 'open', false);
      if (sourceMode) source.value = value;
      toast(`已导入 ${filename}`);
    }
  } catch (error) { toast(error.message || '文件操作失败，内容仍保留在编辑器中'); }
  finally {
    mobileBusy = false;
    if (freeze) { editor.contentEditable = 'true'; source.readOnly = false; }
  }
}

// --- HTML export ------------------------------------------------------------
// One offline file: full-document render (MathML-only formulas, anchored
// footnotes) plus a small embedded stylesheet. Images follow the editor's
// privacy stance — data URLs embed as-is and remote images embed only if they
// were actually loaded during this session. On the desktop, local images are
// read through the bridge at export time and embedded automatically; anything
// still unresolved becomes a visible placeholder note instead of a silent
// network or file request.
const EXPORT_CSS = `
:root{color-scheme:light dark}
*{box-sizing:border-box}
body{margin:0 auto;padding:56px 22px 90px;max-width:46em;font-family:Georgia,"Noto Serif CJK SC","Songti SC",SimSun,serif;font-size:17px;line-height:1.9;color:#30332f;background:#fffefa;overflow-wrap:anywhere}
h1,h2,h3,h4,h5,h6{font-family:Inter,"PingFang SC","Microsoft YaHei",sans-serif;line-height:1.4;margin:1.7em 0 .6em;letter-spacing:-.3px}
h1{font-size:1.9em}h2{font-size:1.4em}h3{font-size:1.15em}h4,h5,h6{font-size:1em}
p{margin:.7em 0}a{color:#526b52}
blockquote{margin:1em 0;padding:.2em 1.1em;border-left:3px solid #acb59b;color:#5d675a;background:#f5f6ef}
code{font-family:Consolas,"Liberation Mono",monospace;font-size:.85em;background:#edf0e7;border-radius:3px;padding:2px 5px;color:#63734f}
pre{background:#f1f3ec;border:1px solid #e3e8da;border-radius:6px;padding:14px 18px;overflow-x:auto;font-size:13.5px;line-height:1.75}
pre code{background:none;padding:0;color:inherit;font-size:inherit}
table{border-collapse:collapse;margin:1em 0;font-family:Inter,"PingFang SC","Microsoft YaHei",sans-serif;font-size:14.5px;line-height:1.7;width:100%}
th,td{border:1px solid #e5e6de;padding:9px 14px;text-align:left}
th[align=center],td[align=center]{text-align:center}th[align=right],td[align=right]{text-align:right}
th{background:#edf1e9;color:#526b52;font-weight:600}tbody tr:nth-child(even) td{background:#f4f6ee}
hr{border:0;border-top:1px solid #adb99f;margin:2.2em 0}
mark{background:#e6e8ba;color:#434932;padding:1px 4px;border-radius:2px}
kbd{font:12px Consolas,monospace;border:1px solid #e5e6de;background:#f6f5f1;padding:2px 5px;border-radius:3px;color:#30332f;margin:0}
details{padding:12px 18px;border:1px solid #e5e6de;border-radius:5px;background:#f5f6ef;margin:1em 0}
summary{cursor:pointer;font-family:Inter,"PingFang SC","Microsoft YaHei",sans-serif;color:#526b52;font-weight:600}
img{max-width:100%;height:auto;border-radius:4px}
sup a{text-decoration:none;color:#526b52;font-weight:600}
.ink-fn{font-size:.9em;color:#75806c;border-left:2px solid #e5e6de;padding-left:10px;margin:.35em 0}
.ink-fn-num{color:#526b52;font-weight:600}
.math-error{display:inline-block;color:#a34c3e;background:#a34c3e0c;border-bottom:1px dashed #a34c3e;font:14px/1.8 Consolas,monospace;white-space:pre-wrap}
.ink-export-missing{display:inline-block;font-size:12.5px;color:#8b8e86;background:#f1f2ea;border:1px dashed #c9cdbd;border-radius:4px;padding:2px 8px}
.hljs-keyword,.hljs-built_in{color:#7a5d8f}.hljs-string,.hljs-literal{color:#5f7a45}
.hljs-comment{color:#9aa08f;font-style:italic}.hljs-number{color:#a05f3c}
.hljs-title,.hljs-function{color:#4a6b7a}.hljs-attr,.hljs-variable{color:#8a6b3f}
@media (prefers-color-scheme:dark){
body{color:#d7ddcf;background:#232823}a{color:#afc69f}
blockquote{background:#2b3328;border-left-color:#748969;color:#b4c2a7}
code{background:#35412c;color:#c8d9ba}pre{background:#1f251e;border-color:#3b4933}
table,th,td{border-color:#3a4336}th{background:#333f2c;color:#afc69f}tbody tr:nth-child(even) td{background:#2b332a}
hr{border-top-color:#5a6650}mark{background:#4d5032;color:#e2e6c8}
kbd{background:#2b3328;border-color:#3a4336;color:#d7ddcf}
details{background:#2b3328;border-color:#3a4336}summary{color:#afc69f}
.ink-fn{color:#a9b79e;border-left-color:#3a4336}.ink-fn-num{color:#afc69f}
.ink-export-missing{color:#9ba792;background:#2b332a;border-color:#4a5442}
.hljs-keyword,.hljs-built_in{color:#c7a9dd}.hljs-string,.hljs-literal{color:#a9c98a}
.hljs-comment{color:#7c8974}.hljs-number{color:#d9a07a}
.hljs-title,.hljs-function{color:#9cc4d4}.hljs-attr,.hljs-variable{color:#d6bd8a}
}`;

// PDF-only additions on top of EXPORT_CSS: pagination guards so code blocks, quotes and
// table rows are not sliced across printed pages. Tables protect rows instead of the whole
// element — a table taller than one page must split, with the header repeating and no row
// cut mid-line. Page size and margins are NOT set here: the main process passes them to
// printToPDF from the export options, so there is exactly one source of truth.
const PRINT_CSS = `body{padding-bottom:0}
pre,blockquote,details,tr,.footnote-def,.ink-image,.ink-image-ready{break-inside:avoid;page-break-inside:avoid}
thead{display:table-header-group}
h1,h2,h3,h4,h5,h6{break-after:avoid;page-break-after:avoid}`;

function exportImage(url, box) {
  const img = document.createElement('img');
  img.src = url;
  img.alt = box.dataset.inkAlt || '';
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  img.decoding = 'async';
  if (box.dataset.inkTitle) img.title = box.dataset.inkTitle;
  return img;
}

async function exportBodyHTML() {
  const host = document.createElement('template');
  doc = buildDocContext(blocks);
  host.innerHTML = renderDocumentHTML(text(), { doc });
  for (const box of [...host.content.querySelectorAll('.ink-image')]) {
    const src = box.dataset.inkSrc || '';
    const kind = classifyImage(src);
    const cached = imageCache.get(src);
    let url = null;
    // 网络图片即使已在编辑器里加载过也不写入导出物：HTML/PDF 导出是离线单文件，
    // PDF 打印窗口不应借远程 URL 联网，Word 导出同样把远程图降级为文字说明。
    if (kind === 'data') url = src;
    else if (kind !== 'remote' && cached?.ok) url = cached.url;
    else if (kind === 'local' && desktop) {
      // Export-only embed: read through the bridge without touching imageCache,
      // so exporting never changes the editor's own image card states.
      try {
        const result = await desktop.readImage(src);
        if (result?.ok && result.dataUrl) url = result.dataUrl;
      } catch { /* 文件丢失等，保持占位 */ }
    }
    let node;
    if (url) node = exportImage(url, box);
    else {
      node = document.createElement('span');
      node.className = 'ink-export-missing';
      node.textContent = kind === 'remote' ? `网络图片未嵌入（离线导出不联网抓取）：${src}` : `本地图片未嵌入：${src}`;
    }
    box.replaceWith(node);
  }
  return host.innerHTML;
}

function exportDocumentHTML(title, body) {
  return '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>' + esc(title) + '</title>\n<style>' + EXPORT_CSS + '</style>\n</head>\n<body>\n<main>\n' + body + '\n</main>\n</body>\n</html>\n';
}

function exportBaseName() {
  const first = blocks.find((b) => b.type === 'heading');
  return ((first ? headingLabel(first) : '') || filename.replace(/\.[^.]+$/, '') || '文档').trim().slice(0, 80).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-') || '文档';
}

let exportBusy = false;

async function exportHTML() {
  if (composing) { toast('请先完成输入法选词，再导出。'); return; }
  if (exportBusy || mobileBusy || desktopBusy) return;
  exportBusy = true;
  $('status').textContent = '正在导出…';
  try {
    const base = exportBaseName();
    const html = exportDocumentHTML(base, await exportBodyHTML());
    if (desktop) {
      try {
        const result = await desktop.exportHtml(html);
        if (result?.exported) toast(`已导出 ${result.filepath || result.filename}`);
        else if (result?.error) toast(result.error);
      } catch (error) { toast(error?.message || '导出失败，内容仍保留在编辑器中'); }
      return;
    }
    if (isAndroid) return runMobileFile('export', base + '.html', html);
    downloadBlob(base + '.html', new Blob([html], { type: 'text/html;charset=utf-8' }));
    toast('已发起 HTML 下载，请在浏览器下载中查看');
  } finally {
    exportBusy = false;
    persist();
  }
}

// PDF 导出选项：默认值与本功能上线前的导出行为等价；主进程仍会独立校验，这里只是界面口径。
const PDF_OPTIONS_KEY = 'inkstone.pdf.export.v1';
const PDF_OPTION_DEFAULTS = { paper: 'A4', orientation: 'portrait', margin: 'normal', header: false, pageNumbers: false, outline: false, avoidBreaks: true };
const PDF_OPTION_ENUMS = { paper: ['A4', 'Letter', 'A3', 'B5'], orientation: ['portrait', 'landscape'], margin: ['narrow', 'normal', 'wide'] };
const PDF_OPTION_FLAGS = ['header', 'pageNumbers', 'outline', 'avoidBreaks'];
function readPdfOptions() {
  const options = { ...PDF_OPTION_DEFAULTS };
  try {
    const raw = JSON.parse(localStorage.getItem(PDF_OPTIONS_KEY) || 'null');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return options;
    for (const key of Object.keys(PDF_OPTION_ENUMS)) {
      if (PDF_OPTION_ENUMS[key].includes(raw[key])) options[key] = raw[key];
    }
    for (const key of PDF_OPTION_FLAGS) {
      if (typeof raw[key] === 'boolean') options[key] = raw[key];
    }
  } catch { /* 存储不可用或坏数据：回落默认值 */ }
  return options;
}
function savePdfOptions(options) {
  try { localStorage.setItem(PDF_OPTIONS_KEY, JSON.stringify(options)); } catch { /* 不持久化不影响本次导出 */ }
}

// 不带参数时按上次设置直接导出（「文件 → 导出 PDF」的行为不变）；设置对话框确认后传入新选项。
async function exportPDF(options = readPdfOptions()) {
  if (composing) { toast('请先完成输入法选词，再导出。'); return; }
  if (exportBusy || mobileBusy || desktopBusy) return;
  if (!desktop) { toast('PDF 导出目前仅在桌面版提供'); return; }
  exportBusy = true;
  $('status').textContent = '正在导出…';
  try {
    const html = exportDocumentHTML(exportBaseName(), await exportBodyHTML());
    const printable = options.avoidBreaks ? html.replace('</style>', PRINT_CSS + '</style>') : html;
    const result = await desktop.exportPdf(printable, options);
    if (result?.exported) {
      const parts = [`已导出 ${result.filepath || result.filename}`];
      if (result.warnings?.length) parts.push(result.warnings.join('；'));
      toast(parts.join('；'));
    } else if (result?.error) toast(result.error);
  } catch (error) { toast(error?.message || '导出失败，内容仍保留在编辑器中'); }
  finally { exportBusy = false; persist(); }
}

// 设置对话框只负责收集选项；真正的导出仍走 exportPDF，选项落盘后「导出 PDF」直接沿用。
function openPdfExportDialog() {
  if (!desktop) { toast('PDF 导出设置目前仅在桌面版提供'); return; }
  if (composing) { toast('请先完成输入法选词'); return; }
  if (exportBusy || mobileBusy || desktopBusy) return;
  const options = readPdfOptions();
  $('pdf-paper').value = options.paper;
  $('pdf-orientation').value = options.orientation;
  $('pdf-margin').value = options.margin;
  $('pdf-header').checked = options.header;
  $('pdf-page-numbers').checked = options.pageNumbers;
  $('pdf-outline').checked = options.outline;
  $('pdf-avoid-breaks').checked = options.avoidBreaks;
  const dialog = $('pdf-export-dialog');
  dialog.returnValue = '';
  dialog.showModal();
}
$('pdf-export-dialog').addEventListener('close', () => {
  if ($('pdf-export-dialog').returnValue !== 'confirm') return;
  const options = {
    paper: $('pdf-paper').value,
    orientation: $('pdf-orientation').value,
    margin: $('pdf-margin').value,
    header: $('pdf-header').checked,
    pageNumbers: $('pdf-page-numbers').checked,
    outline: $('pdf-outline').checked,
    avoidBreaks: $('pdf-avoid-breaks').checked,
  };
  savePdfOptions(options);
  exportPDF(options);
});

// 内置 PDF 预览：路径由主进程对话框产生，渲染层不发路径；预览窗口只读，不影响当前文档。
async function previewPdf() {
  if (!desktop) { toast('PDF 预览目前仅在桌面版提供'); return; }
  if (composing) { toast('请先完成输入法选词'); return; }
  if (desktopBusy) return;
  desktopBusy = true;
  try {
    const result = await desktop.previewPdf();
    if (result?.error) toast(result.error);
    else if (result?.opened) toast(`已打开预览：${result.filename}`);
  } catch (error) {
    toast(friendlyError(error, '无法预览 PDF'));
  } finally {
    desktopBusy = false;
  }
}

// 内置图片查看器：路径由主进程对话框产生，渲染层不发路径；查看器窗口只读，不影响当前文档。
async function previewImage() {
  if (!desktop) { toast('图片查看器目前仅在桌面版提供'); return; }
  if (composing) { toast('请先完成输入法选词'); return; }
  if (desktopBusy) return;
  desktopBusy = true;
  try {
    const result = await desktop.previewImage();
    if (result?.error) toast(result.error);
    else if (result?.opened) toast(`已打开图片：${result.filename}`);
  } catch (error) {
    toast(friendlyError(error, '无法打开图片'));
  } finally {
    desktopBusy = false;
  }
}

// Word (.docx) 导出：复用同一离线 HTML 管线（不带 PDF 专用的打印版式 CSS），仅桌面可达。
async function exportDocx() {
  if (composing) { toast('请先完成输入法选词，再导出。'); return; }
  if (exportBusy || mobileBusy || desktopBusy) return;
  if (!desktop) { toast('导出 Word 目前仅在桌面版提供'); return; }
  exportBusy = true;
  $('status').textContent = '正在导出…';
  try {
    const html = exportDocumentHTML(exportBaseName(), await exportBodyHTML());
    const result = await desktop.exportDocx(html);
    if (result?.exported) {
      const parts = [`已导出 ${result.filepath || result.filename}`];
      if (result.warnings?.length) parts.push(result.warnings.join('；'));
      toast(parts.join('；'));
    } else if (result?.error) toast(result.error);
  } catch (error) { toast(error?.message || '导出失败，内容仍保留在编辑器中'); }
  finally { exportBusy = false; persist(); }
}

// Word (.docx) 导入：非桌面直接提示；busy 保护并与 runDesktop 一致冻结输入。
// 打开被用户在「未保存修改」确认里取消时，.md 已生成但未打开，据实提示，不假称已打开。
async function importDocx() {
  if (!desktop) { toast('导入 Word 目前仅在桌面版提供'); return; }
  if (composing) { toast('请先完成输入法选词'); return; }
  if (desktopBusy) return;
  desktopBusy = true;
  editor.contentEditable = 'false';
  source.readOnly = true;
  try {
    const result = await desktop.importDocx();
    if (result?.error) { toast(result.error); return; }
    if (result?.canceled) { toast(`已生成 ${result.importedPath}，但未打开`); return; }
    installNativeDocument(result, 'open');
    if (result?.session) applySession(result.session);
    const parts = [`已导入 ${result.importedPath || result.filepath || result.filename}`];
    if (result.warnings?.length) parts.push(result.warnings.join('；'));
    toast(parts.join('；'));
    return result;
  } catch (error) {
    toast(friendlyError(error, '导入失败，请重试'));
  } finally {
    desktopBusy = false;
    editor.contentEditable = 'true';
    source.readOnly = false;
  }
}

// 内置 Word 编辑器：路径由主进程对话框产生，渲染层不发路径；独立窗口不改当前 Markdown 文档。
async function editDocxInWindow() {
  if (!desktop) { toast('编辑 Word 目前仅在桌面版提供'); return; }
  if (composing) { toast('请先完成输入法选词'); return; }
  if (desktopBusy) return;
  desktopBusy = true;
  try {
    const result = await desktop.editDocx();
    if (result?.error) toast(result.error);
    else if (result?.opened) toast(`已打开 Word 编辑窗口：${result.filename}`);
  } catch (error) {
    toast(friendlyError(error, '无法打开 Word 编辑器'));
  } finally {
    desktopBusy = false;
  }
}

// Android may stop the WebView without beforeunload. Flush synchronously when
// backgrounded, including the visible IME DOM, without disrupting composition.
function flushDraft() {
  if (desktop) return;
  clearTimeout(persistTimer);
  const value = composing ? (sourceMode ? source.value : [...editor.children].map((node) => withMarkers(node, readBlock(node))).join('\n')) : text();
  try { writeWebDraft(value); }
  catch { $('status').textContent = '草稿保存失败，请导出 .md'; }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushDraft(); });
window.addEventListener('pagehide', flushDraft);
$('save').onclick = save;
$('export-html').onclick = exportHTML;
document.addEventListener('keydown', (event) => {
  if (composing || event.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey) return;
  const key = event.key.toLowerCase();
  if (desktop) {
    // Menu accelerators normally consume native keys; this fallback also
    // handles accessibility-injected keys that reach the renderer first.
    if (event.target.closest('dialog')) return;
    if (event.target instanceof HTMLInputElement && ['z', 'y', 'b', 'i', 'k'].includes(key)) return;
    const action = {n:'new',o:'open',s:event.shiftKey?'saveAs':'save',z:event.shiftKey?'redo':'undo',y:'redo',b:'bold',i:'italic',k:'link',f:'find',h:'replace','/':'source'}[key];
    if (action) { event.preventDefault(); nativeCommand(action); }
    return;
  }
  if (event.target.closest('dialog')) return;
  if (event.target instanceof HTMLInputElement && ['z', 'y', 'b', 'i', 'k'].includes(key)) return;
  if (key === 'f' || key === 'h') { event.preventDefault(); openFind(); if (key === 'h') $('replace-input').focus(); return; }
  if (key === 'k') { event.preventDefault(); format('link'); return; }
  if (['s', 'o', 'b', 'i', 'z', 'y'].includes(key)) {
    event.preventDefault();
    if (key === 's') (event.shiftKey ? saveAsWeb() : save());
    else if (key === 'o') $('open').click();
    else if (key === 'b') format('bold');
    else if (key === 'i') format('italic');
    else undo(key === 'y' || event.shiftKey);
  }
});
window.addEventListener('beforeunload', (event) => {
  if (desktop) return; // Main process owns Save / Discard / Cancel.
  if (text() !== savedText) {
    try { writeWebDraft(text()); } catch { /* beforeunload warns below */ }
    event.preventDefault(); event.returnValue = '';
  }
});

// Local preferences and document controls.
// 2026-12-22 液态玻璃交互层（P0–P3）的 UI 侧助手：
// 短退场必须保留 hidden 的最终语义（动画结束再隐藏），不另造一套开合状态；
// 所有动画只写 transform / opacity，时长与缓动取自 skins.css 的 --lg-dur-* / --lg-ease-*。
const glassActive = () => document.documentElement.dataset.skin === 'liquid-glass';
const glassMotion = () => glassActive() && !matchMedia('(prefers-reduced-motion: reduce)').matches;

function cancelOverlayClose(el) {
  if (!el) return;
  clearTimeout(el._lgCloseTimer);
  el.removeAttribute('data-lg-closing');
  el.style.removeProperty('pointer-events');
}

function closeOverlayAnimated(el, duration, done) {
  if (!el || el.hidden) { done?.(); return; }
  if (!glassMotion()) { el.hidden = true; done?.(); return; }
  el.setAttribute('data-lg-closing', '');
  el.style.pointerEvents = 'none';
  clearTimeout(el._lgCloseTimer);
  el._lgCloseTimer = setTimeout(() => {
    el.hidden = true;
    el.removeAttribute('data-lg-closing');
    el.style.removeProperty('pointer-events');
    done?.();
  }, duration);
}

// 菜单从触发按钮中心生长：原点相对菜单左上角，夹到距边 ≥12px。
function setMenuOrigin(menu, trigger, fallback = '100% 0') {
  if (!menu) return;
  const rect = menu.getBoundingClientRect();
  const anchor = trigger?.getBoundingClientRect?.();
  if (!anchor || !rect.width || !rect.height) {
    menu.style.setProperty('--lg-origin', fallback);
    return;
  }
  const x = Math.min(Math.max(anchor.left + anchor.width / 2 - rect.left, 12), rect.width - 12);
  const y = Math.min(Math.max(anchor.top + anchor.height / 2 - rect.top, 12), rect.height - 12);
  menu.style.setProperty('--lg-origin', `${Math.round(x)}px ${Math.round(y)}px`);
}

// 对话框退场：Esc 的 cancel 在捕获阶段拦下，动画结束再真正 close；
// 非玻璃 / 减少动态效果时保持原生即时关闭。
function closeDialogAnimated(dialog, value) {
  if (!dialog || !dialog.open || dialog.hasAttribute('data-lg-closing')) return;
  const finish = () => {
    dialog.removeAttribute('data-lg-closing');
    if (!dialog.open) return;
    if (value === undefined) dialog.close();
    else dialog.close(value);
  };
  if (!glassMotion()) { finish(); return; }
  dialog.setAttribute('data-lg-closing', '');
  clearTimeout(dialog._lgCloseTimer);
  dialog._lgCloseTimer = setTimeout(finish, 140);
}
document.addEventListener('cancel', (event) => {
  const dialog = event.target;
  if (!(dialog instanceof HTMLDialogElement) || !dialog.open || !glassMotion()) return;
  event.preventDefault();
  closeDialogAnimated(dialog);
}, true);
// form method="dialog" 的「取消/确定」走原生提交、会瞬时移除 open；
// 玻璃下在提交阶段拦一次，按 submitter 的 value 关，语义与原生一致，只是晚 140ms。
document.addEventListener('submit', (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || form.method !== 'dialog') return;
  const dialog = form.closest('dialog');
  if (!dialog || !dialog.open || !glassMotion()) return;
  event.preventDefault();
  closeDialogAnimated(dialog, event.submitter?.value ?? '');
}, true);

// 主题/皮肤交叉淡入：只走 View Transitions，不自定义位移、不缩放整页。
// 首屏 applyStyle 早于 ink-app-ready，直接切换，避免启动时闪一次全页快照。
function prefersReducedTransparency() {
  return matchMedia('(prefers-reduced-transparency: reduce)').matches;
}

// 不支持 View Transitions 时的一次性遮罩：120ms 内 opacity 0→.32→0，
// 属性在新旧中点切换；遮罩颜色在中点更新为目标皮肤的 --bg。
function runThemeVeil(update) {
  const veil = document.createElement('div');
  veil.className = 'lg-theme-veil';
  veil.setAttribute('aria-hidden', 'true');
  const readBg = () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  veil.style.setProperty('--lg-veil-bg', readBg() || 'transparent');
  document.body.append(veil);
  let updated = false;
  let finished = false;
  const apply = () => {
    if (updated) return;
    updated = true;
    update();
    const bg = readBg();
    if (bg) veil.style.setProperty('--lg-veil-bg', bg);
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    apply();
    veil.remove();
  };
  const mid = setTimeout(apply, 60);
  veil.addEventListener('animationend', () => {
    clearTimeout(mid);
    finish();
  }, { once: true });
  // animationend 在后台标签页可能不派发；180ms 后兜底收尾。
  setTimeout(() => {
    clearTimeout(mid);
    finish();
  }, 180);
}

function runViewTransition(update, duration) {
  const ready = document.body.classList.contains('ink-app-ready');
  if (!ready || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  if (!document.startViewTransition) {
    // 减少透明度下不再叠半透明遮罩，直接切换。
    if (prefersReducedTransparency()) update();
    else runThemeVeil(update);
    return;
  }
  document.documentElement.style.setProperty('--lg-vt-dur', duration);
  try {
    const transition = document.startViewTransition(() => update());
    // 连续切换主题/皮肤时，后一次过渡会让前一次以 AbortError 结束；这是正常的中断，
    // 不消费 ready/finished 会变成未处理拒绝，桌面回归会把它记成脚本异常。
    if (transition && transition.ready) transition.ready.catch(() => {});
    if (transition && transition.finished) transition.finished.catch(() => {});
  } catch { update(); }
}

// 指示条 FLIP：一次性设好目标宽度，再用 translateX + scaleX(旧宽/新宽) 过渡到 1。
// 起点读当前视觉矩形而不是上一次的目标值——快速连点时从半路继续滑，不瞬移。
function moveIndicator(indicator, parent, x, width, animate, duration) {
  if (!indicator || !parent) return;
  const parentRect = parent.getBoundingClientRect();
  const current = indicator.getBoundingClientRect();
  const currentX = current.left - parentRect.left;
  const currentW = current.width;
  const canAnimate = animate && glassMotion() && currentW > 0 && width > 0;
  indicator.style.transition = 'none';
  indicator.style.width = `${width}px`;
  indicator.style.transformOrigin = 'left center';
  if (canAnimate) {
    indicator.style.transform = `translateX(${currentX}px) scaleX(${currentW / width})`;
    void indicator.offsetWidth;
    indicator.style.transition = `transform ${duration}ms var(--lg-ease-glide)`;
    indicator.style.transform = `translateX(${x}px) scaleX(1)`;
  } else {
    indicator.style.transform = `translateX(${x}px)`;
  }
}

function ensureIndicator(parent, className) {
  if (!parent) return null;
  let indicator = parent.querySelector(`:scope > .${className}`);
  if (!indicator) {
    indicator = document.createElement('span');
    indicator.className = className;
    indicator.setAttribute('aria-hidden', 'true');
    parent.append(indicator);
  }
  return indicator;
}

function syncTabIndicator(animate = true) {
  const tabs = $('panel-tabs');
  if (!tabs) return;
  const indicator = ensureIndicator(tabs, 'panel-tab-indicator');
  const active = tabs.querySelector('.panel-tab[aria-pressed="true"]');
  if (!active || !active.getClientRects().length) {
    indicator?.setAttribute('data-visible', 'false');
    return;
  }
  indicator.setAttribute('data-visible', 'true');
  moveIndicator(indicator, tabs, active.offsetLeft + 8, Math.max(8, active.offsetWidth - 16), animate, 240);
}

function syncModeIndicator(animate = true) {
  const group = $('mode-switch');
  if (!group) return;
  const indicator = ensureIndicator(group, 'seg-indicator');
  const active = group.querySelector('[aria-pressed="true"]');
  if (!active || !active.getClientRects().length) return;
  moveIndicator(indicator, group, active.offsetLeft, active.offsetWidth, animate, 200);
}
window.addEventListener('resize', () => { syncTabIndicator(false); syncModeIndicator(false); });

function syncThemeColor() {
  const meta = document.querySelector('meta[name="theme-color"]');
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  if (meta && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(bg)) meta.content = bg;
}
function setTheme(dark) {
  const update = () => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    $('theme-toggle').setAttribute('aria-pressed', String(dark));
    syncThemeColor();
    try { localStorage.setItem('inkstone.theme', dark ? 'dark' : 'light'); } catch {}
  };
  // 主题交叉淡入只在液态玻璃下发生；其他皮肤保持原有即时切换。
  if (glassActive()) runViewTransition(update, '180ms');
  else update();
}
$('theme-toggle').onclick = () => setTheme(document.documentElement.dataset.theme !== 'dark');
try { const theme = localStorage.getItem('inkstone.theme'); setTheme(theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches); } catch {}
// 样式皮肤：默认 / 磨砂玻璃（全端）/ 宣纸 / 暮蓝 / 墨绿 / 极简高对比，桌面端另有液态玻璃。
// 选择记在本地 inkstone.style；旧版本只存过 inkstone.liquidGlass（on/off），读不到新键时按它迁移。
// 此前桌面端默认就开着液态玻璃，所以没有旧键或旧键为 on 时保持 liquid-glass，只有显式 off 才回默认。
// 液态玻璃的折射由 liquid-glass.js 挂载/拆除，其余样式只写 <html data-skin>，配色与材质在 skins.css。
const STYLE_NAMES = {
  default: '默认', frost: '磨砂玻璃', 'liquid-glass': '液态玻璃',
  xuan: '宣纸', dusk: '暮蓝', forest: '墨绿', mono: '极简高对比',
};
let currentStyle = 'default';
let styleBeforeGlass = 'default';
function syncStyleMenu() {
  $('style-toggle').textContent = `样式：${STYLE_NAMES[currentStyle] || STYLE_NAMES.default}`;
  for (const button of $('style-list').querySelectorAll('[role="menuitemradio"]')) {
    if (button.dataset.style === 'liquid-glass') button.hidden = !liquidGlassAvailable();
    button.setAttribute('aria-checked', String(button.dataset.style === currentStyle));
  }
}
function applyStyle(style, persist = false) {
  if (!STYLE_NAMES[style]) style = 'default';
  if (style === 'liquid-glass' && !liquidGlassAvailable()) style = 'default';
  const involvesGlass = style === 'liquid-glass' || currentStyle === 'liquid-glass';
  const update = () => {
    if (style === 'liquid-glass' && currentStyle !== 'liquid-glass') styleBeforeGlass = currentStyle;
    // 先拆液态玻璃（拆除时会摘掉 html 的 data-skin），再写新皮肤的属性，避免两个皮肤互相覆盖。
    setLiquidGlass(false);
    if (style === 'liquid-glass') setLiquidGlass(true);
    else if (style === 'default') document.documentElement.removeAttribute('data-skin');
    else document.documentElement.dataset.skin = style;
    currentStyle = style;
    if (persist) { try { localStorage.setItem('inkstone.style', style); } catch {} }
    syncStyleMenu();
    syncThemeColor();
    // 皮肤切换会重建指示块所在文档，切换后重新对齐一次（不播放滑动）。
    requestAnimationFrame(() => { syncTabIndicator(false); syncModeIndicator(false); });
  };
  // 皮肤交叉淡入 220ms；进入/离开液态玻璃都算，其余皮肤之间保持即时切换。
  if (involvesGlass) runViewTransition(update, '220ms');
  else update();
}
function setStyle(style) { applyStyle(style, true); }
// 原生菜单「视图 → 液态玻璃」走 desktop:command 的 'glass'：在液态玻璃与上一个非玻璃样式之间切换。
function toggleLiquidGlass() {
  if (!liquidGlassAvailable()) return;
  setStyle(currentStyle === 'liquid-glass' ? (styleBeforeGlass || 'default') : 'liquid-glass');
}
syncStyleMenu();
let savedStyle = '';
try {
  savedStyle = localStorage.getItem('inkstone.style') || '';
  if (!savedStyle) savedStyle = localStorage.getItem('inkstone.liquidGlass') === 'off' ? 'default' : 'liquid-glass';
} catch { savedStyle = 'liquid-glass'; }
// 迁移结果一次性落盘：旧键只在升级后首次启动读一次，之后一律以 inkstone.style 为准，
// 避免网页端（没有液态玻璃、applyStyle 会退到默认）每次加载都重放迁移。
applyStyle(savedStyle, true);
let outlinePinned = false;
const sidebarEl = document.querySelector('.sidebar');
const outlinePeek = $('outline-peek');
// 2026-12-19（D5）：focusMode 与 immersive 合并为单一「沉浸写作」。
// 进入后保留工具栏与查找/说明小窗；工具栏末尾有「隐藏工具栏」按钮，收起后只剩正文与「展开」按钮。
// toolbar-hidden 是 focus-mode 的子态；Esc 逐级退出：工具栏隐藏 → 展开工具栏 → 退出沉浸写作。
function syncFocusControls() {
  const focus = document.body.classList.contains('focus-mode');
  const toolbarHidden = focus && document.body.classList.contains('toolbar-hidden');
  $('focus-toggle').setAttribute('aria-pressed', String(focus));
  $('hide-toolbar').hidden = !focus || toolbarHidden;
  $('exit-focus').hidden = !toolbarHidden;
  if (focus) {
    $('sidebar-toggle').setAttribute('aria-expanded', 'false');
  } else {
    $('sidebar-toggle').setAttribute('aria-expanded', String(!matchMedia(compactViewport).matches && !document.body.classList.contains('no-sidebar')));
  }
}
function focusMode(on) {
  document.body.classList.toggle('focus-mode', on);
  if (!on) document.body.classList.remove('toolbar-hidden');
  outlinePinned = false;
  document.body.classList.remove('outline-peek', 'outline-pinned');
  outlinePeek.setAttribute('aria-pressed', 'false');
  if (on) {
    document.body.classList.remove('mobile-outline');
    closeFind();
    closeHelp();
  }
  syncFocusControls();
  // Keyboard activation must not leave focus on a now-hidden control.
  // Pointer activation retains the live editing selection and IME untouched.
  const active = document.activeElement;
  if (active === $('focus-toggle') || active === $('exit-focus') || active === $('hide-toolbar')) {
    (sourceMode ? source : editor).focus({ preventScroll: true });
  }
}
// 沉浸写作的子态：隐藏工具栏（只剩正文）。
function hideToolbar(on) {
  if (on && !document.body.classList.contains('focus-mode')) focusMode(true);
  // 先记下当前焦点：一旦加上 toolbar-hidden，被隐藏的 #hide-toolbar 会立即失焦，
  // 之后再读 activeElement 已经掉到 body，焦点就还不回编辑区了。
  const active = document.activeElement;
  document.body.classList.toggle('toolbar-hidden', on);
  if (on) { closeFind(); closeHelp(); }
  syncFocusControls();
  if (active === $('hide-toolbar') || active === $('exit-focus')) (sourceMode ? source : editor).focus({ preventScroll: true });
}
$('focus-toggle').onclick = () => focusMode(!document.body.classList.contains('focus-mode'));
$('hide-toolbar').onclick = () => hideToolbar(true);
// 安卓返回键在 focus-mode 里会点 #exit-focus（mobile.js）：按 Esc 同序逐级退——
// 工具栏隐藏时先展开工具栏，工具栏已展开时才退出沉浸写作。
$('exit-focus').onclick = () => {
  if (document.body.classList.contains('toolbar-hidden')) hideToolbar(false);
  else focusMode(false);
};
$('syntax-toggle').onclick = () => { if (!composing) $('syntax-dialog').showModal(); };
// 工具栏「⋯」：视图 / 导出 / 帮助 / Agent 收进菜单。规则是「工具栏只放改文字的动作，
// 改视图和改环境的动作进菜单」（评审 2026-12-03）——否则 19 个格式按钮之外还要再挂
// 11 个控件，内容宽 1150 以下必然折行。
const moreToggle = $('more-toggle'), moreMenu = $('more-menu');
const styleToggle = $('style-toggle'), styleList = $('style-list');
// 「样式」二级列表：默认收起；点样式项展开单选列表，选完与菜单一起收起。
const closeStyleList = (refocus = false) => {
  if (styleList.hidden || styleList.hasAttribute('data-lg-closing')) return;
  styleToggle.setAttribute('aria-expanded', 'false');
  closeOverlayAnimated(styleList, 120);
  if (refocus) styleToggle.focus();
};
// 菜单项可能按平台隐藏（如网页端没有「液态玻璃」），二级列表收起时其中的选项也不算在内：
// 键盘导航与首焦点只数可见项。
const moreMenuItems = () => [...moreMenu.querySelectorAll('[role="menuitem"],[role="menuitemradio"]')]
  .filter((item) => !item.hidden && !item.closest('[hidden]'));
const closeMore = (refocus = false) => {
  if (moreMenu.hidden || moreMenu.hasAttribute('data-lg-closing')) return;
  closeStyleList();
  closeOverlayAnimated(moreMenu, 110);
  moreToggle.setAttribute('aria-expanded', 'false');
  if (refocus) moreToggle.focus();
};
moreToggle.onclick = () => {
  // 关闭动画期间再点触发按钮：先取消退场，再按当前状态重新打开，避免变成「又关一次」。
  if (moreMenu.hasAttribute('data-lg-closing')) {
    cancelOverlayClose(moreMenu);
    moreMenu.hidden = true;
  }
  const open = moreMenu.hidden;
  if (open) {
    // 工具栏自己会裁纵向溢出（横向滚动条 + overflow-y:hidden），绝对定位的菜单会被切掉，
    // 所以菜单用 fixed 贴着按钮下沿，按视口坐标算位置。
    const rect = moreToggle.getBoundingClientRect();
    moreMenu.style.top = `${Math.round(rect.bottom + 6)}px`;
    moreMenu.style.right = `${Math.max(8, Math.round(innerWidth - rect.right))}px`;
    moreMenu.hidden = false;
    setMenuOrigin(moreMenu, moreToggle);
    moreToggle.setAttribute('aria-expanded', 'true');
    moreMenuItems()[0]?.focus();
  } else {
    closeMore();
  }
};
// 「样式」项只展开二级列表、不收起菜单；展开后焦点落到当前选中的样式上。
styleToggle.onclick = () => {
  if (styleList.hasAttribute('data-lg-closing')) {
    cancelOverlayClose(styleList);
    styleList.hidden = true;
  }
  const open = styleList.hidden;
  if (open) {
    styleList.hidden = false;
    styleList.style.setProperty('--lg-origin', '0 0');
    styleToggle.setAttribute('aria-expanded', 'true');
    const checked = styleList.querySelector('[role="menuitemradio"][aria-checked="true"]:not([hidden])')
      || styleList.querySelector('[role="menuitemradio"]:not([hidden])');
    checked?.focus();
  } else {
    closeStyleList();
  }
};
styleList.addEventListener('click', (event) => {
  const button = event.target.closest('[role="menuitemradio"]');
  if (!button) return;
  setStyle(button.dataset.style);
  closeMore();
  const active = document.activeElement;
  if (!active || active === document.body || moreMenu.contains(active)) moreToggle.focus();
});
// 选完即收；焦点还给 ⋯（否则点完菜单项，焦点落在被隐藏的按钮上，实际掉到 body，
// 键盘用户再按 Tab 会从文档头重走）。严格沉浸会把工具栏一起收起，此时 focus() 落空，
// 与「不还焦点」等价，不必额外分支。
moreMenu.addEventListener('click', (event) => {
  const item = event.target.closest('[role="menuitem"]');
  if (!item || item === styleToggle) return; // 样式项由上面的 onclick 展开二级列表
  closeMore();
  const active = document.activeElement;
  if (!active || active === document.body || moreMenu.contains(active)) moreToggle.focus();
});
moreMenu.addEventListener('keydown', (event) => {
  const inStyleList = Boolean(document.activeElement?.closest('#style-list'));
  if (event.key === 'Escape') {
    event.preventDefault();
    // 二级列表展开时 Esc 先收子层，再按一次才关整个「⋯」菜单。
    if (inStyleList) closeStyleList(true);
    else closeMore(true);
    return;
  }
  // Tab 会离开菜单：先收起，别留下一个「看不见但仍展开」的菜单挡住后续焦点。
  if (event.key === 'Tab') { closeMore(); return; }
  if (event.key === 'ArrowRight' && document.activeElement === styleToggle) { event.preventDefault(); styleToggle.click(); return; }
  if (event.key === 'ArrowLeft' && inStyleList) { event.preventDefault(); closeStyleList(true); return; }
  const items = moreMenuItems();
  const at = items.indexOf(document.activeElement);
  if (!items.length) return;
  if (event.key === 'ArrowDown') { event.preventDefault(); items[(at + 1) % items.length].focus(); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); items[(at - 1 + items.length) % items.length].focus(); }
  else if (event.key === 'Home') { event.preventDefault(); items[0].focus(); }
  else if (event.key === 'End') { event.preventDefault(); items[items.length - 1].focus(); }
});
document.addEventListener('pointerdown', (event) => {
  if (!moreMenu.hidden && !event.target.closest('.toolbar-menu-wrap') && !event.target.closest('#more-menu')) closeMore();
});
$('ai-panel-toggle').onclick = () => toggleAIPanel();
// 菜单按视口定位：窗口一变就收起，避免跟着旧坐标漂。
window.addEventListener('resize', () => closeMore());
// 条目 19（2026-12-03）：并排 / 窄栏下的紧凑工具栏。
// media query 只看视口——AI 面板并排时视口 1440，正文栏只剩 604，桌面规则照旧折行，
// 手机上则是 894px 的横向滚动格式行。改成按容器宽度分档：装不下就把低频格式动作移进
// 「格式 ⋯」。移动的是原节点而不是副本：按钮的事件在初始化时逐个绑在元素上，移动不丢
// 处理器，复制则必然撞 id。
const toolbarEl = document.querySelector('.toolbar');
const formatToggle = $('format-toggle'), formatMenu = $('format-menu');
// 菜单里的分组顺序（与栏内顺序无关），组间画分隔线。
const FORMAT_MENU_GROUPS = [
  ['h1', 'h2', 'bold', 'italic', 'strike'],
  ['list', 'ordered', 'task', 'quote', 'code', 'link'],
  ['outdent', 'indent'],
  ['table', 'hr', 'math', 'html'],
];
// 1 档留在栏内的动作；2 档把它们也收走，只剩撤销 / 重做 + 「格式 ⋯」。
const FORMAT_BAR_KEEP = new Set(['bold', 'italic', 'list', 'task']);
const formatCommandButton = (command) => toolbarEl.querySelector(`[data-command="${command}"]`);
const formatGroups = [...toolbarEl.querySelectorAll('.format-tools > .toolbar-group')]
  .map((group) => ({ group, buttons: [...group.querySelectorAll('button')] }));
const formatTools = () => toolbarEl.querySelector('.format-tools');
// 缩进按钮只在触屏 / 窄屏由 CSS 放出（.touch-indent）；栏里本就不显示的，菜单里也不该冒出来。
const indentShown = () => getComputedStyle(toolbarEl.querySelector('.touch-indent')).display !== 'none';
// 栏内是 B / ☷ / — 这类符号，进菜单后补一个人能读的标签（title 里是长说明，不适合当菜单项）。
const FORMAT_LABELS = {
  h1: '一级标题', h2: '二级标题', bold: '粗体', italic: '斜体', strike: '删除线',
  list: '无序列表', ordered: '有序列表', task: '任务清单', quote: '引用', code: '代码块',
  link: '链接', outdent: '减少缩进', indent: '增加缩进',
  table: '表格', hr: '分割线', math: '公式', html: 'HTML',
};
const closeFormatMenu = (refocus = false) => {
  if (formatMenu.hidden || formatMenu.hasAttribute('data-lg-closing')) return;
  formatToggle.setAttribute('aria-expanded', 'false');
  closeOverlayAnimated(formatMenu, 110);
  if (refocus) formatToggle.focus();
};
formatToggle.onclick = () => {
  if (formatMenu.hasAttribute('data-lg-closing')) {
    cancelOverlayClose(formatMenu);
    formatMenu.hidden = true;
  }
  if (!formatMenu.hidden) { closeFormatMenu(); return; }
  formatMenu.hidden = false;
  // 与「⋯」同理：工具栏会裁纵向溢出，菜单必须按视口坐标贴按钮下沿；靠右对齐后再夹进视口。
  const rect = formatToggle.getBoundingClientRect();
  const right = Math.max(8, Math.min(Math.round(innerWidth - rect.right), Math.round(innerWidth - formatMenu.offsetWidth - 8)));
  formatMenu.style.top = `${Math.round(rect.bottom + 6)}px`;
  formatMenu.style.right = `${right}px`;
  setMenuOrigin(formatMenu, formatToggle);
  formatToggle.setAttribute('aria-expanded', 'true');
  formatMenu.querySelector('[role="menuitem"]')?.focus();
};
formatMenu.addEventListener('click', (event) => {
  if (!event.target.closest('[role="menuitem"]')) return;
  closeFormatMenu();
  // 选完焦点还给「格式 ⋯」：否则焦点落在已隐藏的菜单项上，键盘用户再按 Tab 会从头重走。
  const active = document.activeElement;
  if (!active || active === document.body || formatMenu.contains(active)) formatToggle.focus();
});
formatMenu.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { event.preventDefault(); closeFormatMenu(true); return; }
  if (event.key === 'Tab') { closeFormatMenu(); return; }
  const items = [...formatMenu.querySelectorAll('[role="menuitem"]')];
  const at = items.indexOf(document.activeElement);
  if (event.key === 'ArrowDown') { event.preventDefault(); items[(at + 1) % items.length].focus(); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); items[(at - 1 + items.length) % items.length].focus(); }
  else if (event.key === 'ArrowRight') { event.preventDefault(); items[Math.min(items.length - 1, at + 1)].focus(); }
  else if (event.key === 'ArrowLeft') { event.preventDefault(); items[Math.max(0, at - 1)].focus(); }
  else if (event.key === 'Home') { event.preventDefault(); items[0].focus(); }
  else if (event.key === 'End') { event.preventDefault(); items[items.length - 1].focus(); }
});
document.addEventListener('pointerdown', (event) => {
  if (!formatMenu.hidden && !formatToggle.contains(event.target) && !formatMenu.contains(event.target)) closeFormatMenu();
});
window.addEventListener('resize', () => closeFormatMenu());
// 把按钮全部按初始顺序放回原组；顺序靠「逐组按记录顺序 append」复原，不依赖索引。
const restoreFormatBar = () => {
  for (const { group, buttons } of formatGroups) {
    for (const button of buttons) {
      button.removeAttribute('role');
      button.querySelector('.format-menu-label')?.remove();
      group.append(button);
    }
  }
};
// 键盘用户正停在某个格式按钮上、分档把它收进（已隐藏的）菜单时，别把焦点丢给 body：
// 落到「格式 ⋯」，Tab 一次就能到同一类动作。重建在「还原 + 再收进菜单」之后才判，
// 否则按钮在还原的瞬间还有盒子，判断会漏掉。
const restoreFormatFocus = (focused) => {
  if (!focused || focused === formatToggle || !toolbarEl.contains(focused)) return;
  if (focused.getClientRects().length) {
    // 重建会先 append 到组里/菜单里，焦点在中间态掉给 body；按钮还在栏内就还给它。
    if (document.activeElement !== focused) focused.focus({ preventScroll: true });
    return;
  }
  if (!formatToggle.hidden) { formatToggle.focus({ preventScroll: true }); return; }
  toolbarEl.querySelector('.format-tools > .toolbar-group > button')?.focus({ preventScroll: true });
};
let formatTier = -1;
const applyFormatTier = (tier) => {
  formatTier = tier;
  closeFormatMenu();
  restoreFormatBar();
  formatMenu.textContent = '';
  // 缩进按钮可不可见必须在「按钮回到组里」之后量：1 档把它们收进菜单会让组变空，
  // `:empty{display:none}` 一隐藏，量到的就是「不可见」，2 档便漏掉这两个按钮。
  const indent = indentShown();
  toolbarEl.classList.toggle('toolbar-compact', tier > 0);
  formatToggle.hidden = tier === 0;
  if (tier === 0) return;
  const inMenu = new Set();
  for (const group of FORMAT_MENU_GROUPS) {
    for (const command of group) {
      if (tier === 1 && FORMAT_BAR_KEEP.has(command)) continue;
      if (!indent && (command === 'indent' || command === 'outdent')) continue;
      inMenu.add(command);
    }
  }
  formatMenu.textContent = '';
  let first = true;
  for (const group of FORMAT_MENU_GROUPS) {
    const buttons = group.filter((command) => inMenu.has(command)).map(formatCommandButton).filter(Boolean);
    if (!buttons.length) continue;
    if (!first) {
      const separator = document.createElement('div');
      separator.className = 'toolbar-menu-sep';
      separator.setAttribute('role', 'separator');
      formatMenu.append(separator);
    }
    first = false;
    for (const button of buttons) {
      button.setAttribute('role', 'menuitem');
      const label = document.createElement('span');
      label.className = 'format-menu-label';
      // 2026-12-19（D7）：图标按钮自带 .btn-label（与 FORMAT_LABELS 同文案），进菜单后由 CSS 显示文字标签；
      // 这里只在缺少同名标签时补一个 .format-menu-label，避免菜单里出现「图标无字」。
      label.textContent = FORMAT_LABELS[button.dataset.command] || button.dataset.tip || button.dataset.command;
      if (button.textContent.trim() !== label.textContent) button.append(label);
      formatMenu.append(button);
    }
  }
};
// 装不装得下用「量」而不是写死阈值：桌面宽松态没有 format-tools 盒子（display:contents），
// 于是看栏内按钮是不是落在同一行；紧凑态 / 移动端它是有盒子的，看 scrollWidth。
// 注意别拿工具栏高度当信号——触屏笔电的 `(pointer:coarse)` 规则会把单行高度抬到 104px，
// 写死阈值会让这类设备永远停在紧凑态（复审 2026-12-03 实锤）。
const toolbarFits = () => {
  const tools = formatTools();
  if (getComputedStyle(tools).display !== 'contents') return tools.scrollWidth <= tools.clientWidth + 1;
  const tops = new Set(
    [...toolbarEl.querySelectorAll('button')]
      .filter((button) => button.getClientRects().length)
      .map((button) => Math.round(button.getBoundingClientRect().top)),
  );
  return tops.size <= 1;
};
let toolbarFitFrame = 0;
let lastToolbarWidth = -1;
const fitToolbar = (force = false) => {
  toolbarFitFrame = 0;
  const width = toolbarEl.clientWidth;
  if (!force && width === lastToolbarWidth) return;
  lastToolbarWidth = width;
  // 焦点在一次 fit 里要跨中间档保存：0 → 1 的试探会把按钮搬回栏内再收走，
  // 逐档判断会看到「它还有盒子」而漏掉，所以整轮结束后统一收拾。
  const focused = document.activeElement;
  let settled = false;
  for (const tier of [0, 1]) {
    applyFormatTier(tier);
    if (toolbarFits()) { settled = true; break; }
  }
  if (!settled) applyFormatTier(2);
  restoreFormatFocus(focused);
};
const scheduleToolbarFit = () => {
  if (toolbarFitFrame) return;
  toolbarFitFrame = requestAnimationFrame(() => fitToolbar());
};
// 只认宽度变化：分档本身会改工具栏高度，若把高度也算成信号就会自己触发自己、每帧抖一次。
if (typeof ResizeObserver === 'function') new ResizeObserver(scheduleToolbarFit).observe(toolbarEl);
fitToolbar(true);
document.fonts?.ready.then(() => fitToolbar(true));
// Focus-mode outline handle: hover reveals, leaving hides, click pins.
outlinePeek.onmouseenter = () => { if (!outlinePinned) document.body.classList.add('outline-peek'); };
outlinePeek.onclick = () => {
  outlinePinned = !outlinePinned;
  outlinePeek.setAttribute('aria-pressed', String(outlinePinned));
  document.body.classList.toggle('outline-pinned', outlinePinned);
  if (!outlinePinned && outlinePeek.matches(':hover')) document.body.classList.add('outline-peek');
};
const leaveOutline = (event) => {
  if (outlinePinned) return;
  const to = event.relatedTarget;
  if (to && (to === outlinePeek || sidebarEl.contains(to))) return;
  document.body.classList.remove('outline-peek');
};
outlinePeek.addEventListener('mouseleave', leaveOutline);
sidebarEl.addEventListener('mouseleave', leaveOutline);
for (const id of ['focus-toggle', 'exit-focus', 'outline-peek']) {
  $(id).addEventListener('pointerdown', event => event.preventDefault());
}
for (const id of ['undo', 'redo']) {
  $(id).onpointerdown = (e) => { beforeSelection = selection() || beforeSelection; e.preventDefault(); };
  $(id).onmousedown = (e) => e.preventDefault();
  $(id).onclick = () => { if (!composing) undo(id === 'redo'); };
}
function openName(isNew) {
  if (mobileBusy) { toast('请先完成系统文件操作'); return; }
  if (composing) { toast('请先完成输入法选词'); return; }
  if (isNew && text() !== savedText && !confirm('当前修改尚未导出。新建会替换本地草稿，建议先保存 .md。仍要继续吗？')) return;
  namingNew = isNew;
  $('name-title').textContent = isNew ? '新建文档' : '重命名文档';
  $('name-input').value = isNew ? '未命名.md' : filename;
  $('name-dialog').returnValue = '';
  $('name-dialog').showModal();
  $('name-input').select();
}
$('rename').onclick = () => desktop ? runDesktop('saveAs') : openName(false);
$('new').onclick = () => desktop ? runDesktop('new') : openName(true);
$('name-dialog').addEventListener('close', () => {
  if ($('name-dialog').returnValue !== 'confirm') return;
  let name = $('name-input').value.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-');
  if (!name) return;
  leaveDocState();
  filename = /\.(md|markdown)$/i.test(name) ? name : name + '.md';
  if (namingNew) {
    savedText = ''; history = []; future = []; lastKind = ''; beforeSelection = { a: 0, f: 0 };
    forgetWebHandle(); imageCache.clear();
    apply('', { a: 0, f: 0 }, 'new', false);
    toast('新的一页，开始落笔吧');
  } else { forgetWebHandle(); rekeyAIContext(); updateUI(); persist(); toast('已更新下载文件名'); }
});
function flashAnchor(node) {
  node.classList.add('flash');
  clearTimeout(node._flash);
  node._flash = setTimeout(() => node.classList.remove('flash'), 900);
}
// 富块上的可交互件：点它们不算「点块体」，各自保留原生 / 既有行为。
function interactiveInBlock(target) {
  return Boolean(target.closest('summary') || target.closest('a[href^="#ink-"]')
    || target.closest('.ink-image button, .ink-image[data-ink-state="error"]')
    || target.closest('.task-box') || target.closest('.block-edit-source'));
}
// 选中一个富块但**不放光标**：原文在预览态是隐藏的，光标停进去会被浏览器丢掉。选中只点亮
// 块（大纲高亮 + 「编辑原文」入口出现），原文态由双击 / 按钮 / 键盘这些显式动作进入。
function selectBlock(id) {
  activeId = id;
  // 2026-12-19 D1：不能清空选区。removeAllRanges 之后 Chromium 会在编辑器里重新落一个光标
  // （实测落在上一块段首）并触发 selectionchange，syncEditorSelection 随即把 activeId 改回
  // 那个块——被点击的富块立刻失去高亮与「编辑原文」入口，随后键入的字符还会写进上一块
  // （复审 F1）。保留原光标：它一定在纯文本块里（原本在富块原文的话 exitSourceEdit 已先挪走）；
  // 有范围选区则收成光标，免得下一次按键把选中的正文替换掉。
  const s = window.getSelection();
  if (s && s.rangeCount && editor.contains(s.anchorNode) && !s.isCollapsed) s.collapseToEnd();
  const model = selection();
  richSelect = { id, a: model ? model.a : null, f: model ? model.f : null };
  updateActive();
}
function syncHtmlEdit(block) {
  if (!htmlEditId || block?.id === htmlEditId) return;
  const leaving = htmlEditId;
  htmlEditId = null;
  refreshTableBlock(leaving);
}
function toggleHtmlEdit(id, force = null) {
  const block = blocks.find((b) => b.id === id);
  if (!block || block.type !== 'html') return;
  const index = blocks.indexOf(block);
  const next = force === null ? htmlEditId !== id : Boolean(force);
  if (next) {
    htmlEditId = id;
    activeId = id;
    richSelect = null;
    refreshTableBlock(id);
    const at = blockSourceStart(index) + block.raw.length;
    restore({ a: at, f: at });
  } else {
    htmlEditId = null;
    activeId = null;
    refreshTableBlock(id);
    updateActive();
    editor.focus({ preventScroll: true });
  }
}
function enterMathEditor(blockEl) {
  const block = blocks.find((b) => b && b.id === blockEl?.dataset.id);
  if (!block || block.type !== 'math') return;
  const index = blocks.indexOf(block);
  activeId = block.id;
  richSelect = null;
  updateActive();
  const at = blockSourceStart(index) + mathParts(block.raw).end;
  restore({ a: at, f: at });
}
editor.addEventListener('mousedown', (event) => {
  if (composing) return;
  if (event.target.closest('.task-box')) event.preventDefault();
  if (event.target.closest('.ink-image button, .ink-image[data-ink-state="error"]')) event.preventDefault();
  // 行内原子是 contenteditable=false：Chromium 点击它只会聚焦编辑器，不会移动选区，
  // 用户看起来“点了没反应”。按点击左右半区把光标落到原子的前/后模型边界。必须先于
  // 可编辑宿主提前返回处理——活动单元格里的原子也走同一条映射。
  const inlineAtom = event.target.closest('.syntax-mark.inline-atom');
  if (inlineAtom && !event.target.closest('a[href], .ink-image button') && !(event.shiftKey || event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    const rect = inlineAtom.getBoundingClientRect();
    const after = event.clientX >= rect.left + rect.width / 2;
    const pos = point(inlineAtom, after ? inlineAtom.childNodes.length : 0);
    if (pos !== null) restore({ a: pos, f: pos });
    return;
  }
  // 活动单元格/直接编辑宿主内部交给浏览器原生定位光标，point()/domPoint() 负责映射回模型。
  if (event.target.closest('.cell-editor, .code-editor, .math-editor, .html-editor')) return;
  const mathPreview = event.target.closest('.math-preview');
  if (mathPreview && !(event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    enterMathEditor(mathPreview.closest('.block'));
    return;
  }
  const tableCell = event.target.closest('.table-wysiwyg th, .table-wysiwyg td');
  if (tableCell && !(event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    const blockEl = tableCell.closest('.block');
    const block = blocks.find((b) => b.id === blockEl?.dataset.id);
    const table = block && parseTable(block.raw);
    const tableEl = tableCell.closest('.table-wysiwyg');
    const tr = tableCell.closest('tr');
    if (!block || !table || !tableEl || !tr) return;
    const row = renderedTableRows(tableEl).indexOf(tr);
    const col = tableCell.cellIndex;
    const cell = table?.rows?.[row]?.[col];
    if (!cell) return;
    const start = blockSourceStart(blocks.indexOf(block)) + cell.end;
    restore({ a: start, f: start }, { cell: { blockId: block.id, row, col } });
    return;
  }
  const rich = event.target.closest('.rich-block');
  // 2026-12-19 D1：富块单击保持预览——不再「点一下就切原文」。
  if (!rich || rich.dataset.id === sourceEditId || event.target.closest('.block-source')) return;
  if (event.ctrlKey || event.metaKey || interactiveInBlock(event.target)) return;
  event.preventDefault();
  if (sourceEditId) exitSourceEdit({ focus: false });
  selectBlock(rich.dataset.id);
});
// 双击块体 = 显式进原文（D1 第 2 条）。
editor.addEventListener('dblclick', (event) => {
  if (composing) return;
  // 有效表格的双击留在单元格编辑/选词，不进入整块原文态。
  if (event.target.closest('.table-wysiwyg')) return;
  const rich = event.target.closest('.rich-block');
  if (!rich || event.target.closest('.block-source') || interactiveInBlock(event.target)) return;
  const richBlock = blocks.find((b) => b.id === rich.dataset.id);
  if (richBlock?.type === 'html') {
    event.preventDefault();
    toggleHtmlEdit(richBlock.id, true);
    return;
  }
  if (richBlock && richBlock.type !== 'table') return;
  event.preventDefault();
  enterSourceEdit(rich.dataset.id);
});
// 点块外（任何位置，含工具栏 / 面板 / 其他块）退出原文态，回到预览；HTML 源码子编辑同理。
document.addEventListener('mousedown', (event) => {
  if (htmlEditId) {
    const owner = event.target.closest?.('.block');
    if (!owner || owner.dataset.id !== htmlEditId) {
      const leaving = htmlEditId;
      htmlEditId = null;
      refreshTableBlock(leaving);
      updateActive();
    }
  }
  if (!sourceEditId) return;
  const block = event.target.closest?.('.block');
  if (!block || block.dataset.id !== sourceEditId) exitSourceEdit({ focus: false });
});
editor.addEventListener('click', (event) => {
  const editSource = event.target.closest('.block-edit-source');
  if (editSource && !composing) {
    event.preventDefault();
    const id = editSource.dataset.editSource;
    const block = blocks.find((b) => b.id === id);
    if (block?.type === 'html') toggleHtmlEdit(id);
    else enterSourceEdit(id);
    return;
  }
  const task = event.target.closest('.task-box');
  if (task && !composing) {
    event.preventDefault();
    const block = blocks.find((b) => b.id === task.dataset.task);
    if (!block) return;
    const start = blocks.slice(0, blocks.indexOf(block)).reduce((n, b) => n + b.raw.length + 1, 0);
    const at = start + block.raw.indexOf('[') + 1;
    replace(at, at + 1, /[xX]/.test(text()[at]) ? ' ' : 'x');
    activeId = null; editor.blur(); updateActive();
    return;
  }
  const zoomButton = event.target.closest('.ink-image-zoom');
  if (zoomButton && !composing) {
    event.preventDefault();
    const box = zoomButton.closest('.ink-image');
    if (box) openImageViewer(box);
    return;
  }
  const replaceButton = event.target.closest('.ink-image-replace');
  if (replaceButton && !composing) {
    event.preventDefault();
    const box = replaceButton.closest('.ink-image');
    if (box) replaceDocumentImage(box);
    return;
  }
  const removeButton = event.target.closest('.ink-image-remove');
  if (removeButton && !composing) {
    event.preventDefault();
    const box = removeButton.closest('.ink-image');
    if (box) removeDocumentImage(box);
    return;
  }
  const loadButton = event.target.closest('.ink-image-load');
  if (loadButton && !composing) {
    event.preventDefault();
    const box = loadButton.closest('.ink-image');
    const src = box?.dataset.inkSrc || '';
    if (box && src && !imageCache.has(src)) requestImage(box, src);
    return;
  }
  const errorBox = event.target.closest('.ink-image[data-ink-state="error"]');
  if (errorBox && !composing) { event.preventDefault(); retryImage(errorBox); return; }
  const link = event.target.closest('a');
  if (link) {
    event.preventDefault();
    const internal = /^#ink-(fn|ref)-(\d+)$/.exec(link.getAttribute('href') || '');
    if (internal) {
      const pair = doc?.byNumber.get(Number(internal[2]));
      const targetId = internal[1] === 'fn' ? pair?.defBlockId : pair?.refBlockId;
      const target = targetId ? editor.querySelector(`[data-id="${targetId}"]`) : null;
      if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); flashAnchor(target); }
      return;
    }
    if (shouldOpenExternalLink(event)) window.open(link.href, '_blank', 'noopener,noreferrer');
  }
});
editor.addEventListener('keydown', (event) => {
  if (event.target.closest('.task-box') && [' ', 'Enter'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); event.target.click(); }
  if (event.target.closest('.ink-image-load, .ink-image-zoom, .ink-image-replace, .ink-image-remove') && [' ', 'Enter'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); event.target.click(); }
  if (event.target.closest('.block-edit-source') && [' ', 'Enter'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); event.target.click(); }
});

// Literal, Unicode-aware search in Markdown source. Replacements form one undo step.
function refreshFind(reset = false) {
  if (!$('find-input')) return;
  const query = $('find-input').value;
  const signature = text() + '\u0000' + query + $('find-case').checked;
  if (!reset && signature === findSignature) return;
  findSignature = signature;
  findMatches = [];
  if (query) {
    const pattern = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(pattern, $('find-case').checked ? 'gu' : 'giu');
    findMatches = [...text().matchAll(re)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  }
  findIndex = findMatches.length ? Math.min(Math.max(reset ? 0 : findIndex, 0), findMatches.length - 1) : -1;
  updateFindCount();
}
function updateFindCount() {
  $('find-count').textContent = `${findIndex + 1} / ${findMatches.length}`;
  for (const id of ['find-prev', 'find-next', 'replace-one', 'replace-all']) $(id).disabled = !findMatches.length;
}
function showMatch() {
  const match = findMatches[findIndex];
  if (!match) return;
  restore({ a: match.start, f: match.end });
  if (!sourceMode) {
    const el = [...editor.children].find((e) => e.dataset.id === locate(match.start).block.id);
    el?.scrollIntoView({ block: 'center', behavior: 'instant' });
  } else {
    const line = text().slice(0, match.start).split('\n').length;
    $('paper-scroll').scrollTop = Math.max(0, line * 26 - 100);
  }
  updateFindCount();
}
function openFind() {
  if (composing) return;
  const s = selection();
  if (s && s.a !== s.f) {
    const selected = text().slice(Math.min(s.a, s.f), Math.max(s.a, s.f));
    if (selected.length <= 200 && !selected.includes('\n')) $('find-input').value = selected;
  }
  $('find-panel').hidden = false;
  $('find-toggle').setAttribute('aria-expanded', 'true');
  refreshFind(true);
  $('find-input').focus(); $('find-input').select();
}
function closeFind() {
  if ($('find-panel').hidden) return;
  const hadFocus = $('find-panel').contains(document.activeElement);
  $('find-panel').hidden = true;
  $('find-toggle').setAttribute('aria-expanded', 'false');
  if (hadFocus) (sourceMode ? source : editor).focus({ preventScroll: true });
}
$('find-toggle').onclick = () => $('find-panel').hidden ? openFind() : closeFind();
$('find-close').onclick = closeFind;
$('find-input').oninput = () => refreshFind(true);
$('find-case').onchange = () => refreshFind(true);
function moveFind(delta) {
  refreshFind();
  if (!findMatches.length) return;
  findIndex = (findIndex + delta + findMatches.length) % findMatches.length;
  showMatch();
}
$('find-next').onclick = () => moveFind(1);
$('find-prev').onclick = () => moveFind(-1);
$('find-panel').addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  if (event.key === 'Enter') { event.preventDefault(); moveFind(event.shiftKey ? -1 : 1); }
});
$('replace-one').onclick = () => {
  if (composing) return;
  refreshFind();
  const match = findMatches[findIndex];
  if (!match) return;
  replace(match.start, match.end, $('replace-input').value);
  findIndex = findMatches.findIndex((m) => m.start >= match.start + $('replace-input').value.length);
  if (findIndex < 0 && findMatches.length) findIndex = 0;
  updateFindCount(); if (findMatches.length) showMatch();
};
$('replace-all').onclick = () => {
  if (composing) return;
  refreshFind();
  if (!findMatches.length) return;
  const count = findMatches.length; let value = text();
  const replacement = $('replace-input').value;
  for (const m of [...findMatches].reverse()) value = value.slice(0, m.start) + replacement + value.slice(m.end);
  apply(value, null, 'replace');
  toast(`已替换 ${count} 处，可撤销`);
};
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing) return;
  if (document.querySelector('dialog[open]')) return; // the dialog closes itself
  if (!$('find-panel').hidden) { closeFind(); event.preventDefault(); return; }
  if (!$('help').hidden) { closeHelp(); event.preventDefault(); return; }
  // 抽屉全屏面板：Esc 走面板自己的关闭键返回文档（与安卓返回键同一条路径，不另写开关）。
  const agentPanel = document.getElementById('ai-panel');
  const agentDrawerOpen = !!agentPanel && !agentPanel.hidden && agentPanel.getClientRects().length > 0 && document.body.dataset.dock === 'drawer';
  if (agentDrawerOpen) { document.querySelector('#ai-panel .ai-panel-close')?.click(); event.preventDefault(); return; }
  // 沉浸写作 Esc 逐级退出（2026-12-19 D5）：工具栏隐藏 → 先展开工具栏；工具栏展开 → 退出沉浸写作。
  if (document.body.classList.contains('toolbar-hidden')) { hideToolbar(false); event.preventDefault(); return; }
  if (document.body.classList.contains('focus-mode')) { focusMode(false); event.preventDefault(); return; }
  document.body.classList.remove('mobile-outline');
  // 窄桌面大纲抽屉：Esc 先关抽屉，再退到父态。
  if (document.body.classList.contains('outline-drawer')) {
    document.body.classList.remove('outline-drawer');
    $('sidebar-toggle').setAttribute('aria-expanded', 'false');
    event.preventDefault();
  }
});

try {
  // 条目 21：Web 草稿按文档分键（`${STORAGE}.web:<文件名>`）；启动时优先读分键，
  // 旧单键（STORAGE）兜底——首次迁移读一次，不静默丢弃旧草稿。
  let draft = null;
  let draftKey = null;
  if (!desktop) {
    try {
      // 条目 21：重启后 filename 是默认值，先读「最后打开的文档」指针定位分键草稿；
      // 无指针时退回按当前 filename 查找，再退回旧单键兜底（首次迁移不丢草稿）。
      draftKey = localStorage.getItem(`${STORAGE}.lastDoc`) || `web:${filename}`;
      const perDoc = localStorage.getItem(`${STORAGE}.${draftKey}`);
      if (perDoc) draft = JSON.parse(perDoc);
      else {
        const legacy = localStorage.getItem(STORAGE);
        if (legacy) draft = JSON.parse(legacy);
      }
    } catch { draft = null; }
  }
  if (draft && typeof draft.text === 'string') {
    currentText = draft.text; filename = draft.filename || '未命名.md'; savedText = draft.savedText ?? '';
    $('status').textContent = '已恢复此浏览器的草稿';
  }
} catch { draftAvailable = false; }
blocks = parseBlocks(currentText);
render();
if (!draftAvailable) $('status').textContent = '浏览器草稿不可用，请保存 .md';
// Public, read-only diagnostics for regression tests; no document content leaves this origin.
// 图片查看器的只读诊断与上面的诊断同一口径：只读状态，不含图片内容，也不提供任何写入口。
window.inkstone = { getMarkdown: text, getBlocks: () => blocks.map((b) => ({ ...b })), get isComposing() { return composing; }, getImageViewer: () => (imageViewer ? imageViewer.state() : null) };
// 渲染层公开入口（条目 18，供双视图等外部视图消费，不新建第二份编辑器实例）。
// 独立命名空间 window.inkstoneView：window.inkstone 保持纯只读诊断（M2），
// 读写入口不污染诊断契约。
//   whenReady(cb)          文档视图已挂载、块模型就绪后回调一次（仅一个回调槽）
//   subscribe(listener)    选区与文档变更订阅；listener({ selection, blocks })，
//                          返回取消订阅函数；blocks 是浅只读快照（块字段均为基元）
//   applyPatch(patch)      应用外部 patch：{ start, end, value } 走既有 replace 流水
//                          （快照 + undo + 渲染），越界/非法入参报错，不静默失败
window.inkstoneView = { ready: false };
window.inkstoneView.whenReady = (cb) => {
  if (typeof cb !== 'function') throw new Error('whenReady 需要一个函数回调');
  if (window.inkstoneView.ready) cb();
  else window.inkstoneView.readyCallback = cb;
};
window.inkstoneView.subscribe = (listener) => {
  if (typeof listener !== 'function') throw new Error('subscribe 需要一个监听函数');
  renderListeners.add(listener);
  notifyRender();
  return () => renderListeners.delete(listener);
};
window.inkstoneView.applyPatch = (patch) => {
  if (!patch || typeof patch !== 'object') throw new Error('applyPatch 需要 { start, end, value }');
  const { start, end, value } = patch;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) throw new Error('applyPatch 区间非法');
  if (typeof value !== 'string') throw new Error('applyPatch 的 value 必须是字符串');
  const total = text().length;
  if (end > total) throw new Error(`applyPatch 区间越界（文档长度 ${total}）`);
  replace(start, end, value, start + value.length, 'command');
};
// CSP-free readiness marker for automated tests: the app never needs unsafe-eval to wait for it.
document.body.classList.add('ink-app-ready');
// 指示块首帧只定位置、不播放滑动（此时皮肤已按本地偏好就绪）。
syncTabIndicator(false);
syncModeIndicator(false);
// whenReady 挂载点：文档视图已渲染、块模型就绪后触发一次（外部视图挂载的钩子）。
window.inkstoneView.ready = true;
if (window.inkstoneView.readyCallback) { const cb = window.inkstoneView.readyCallback; window.inkstoneView.readyCallback = null; cb(); }


// Minimal, allowlisted native bridge. No filesystem API is exposed to document HTML.
function desktopSnapshot() {
  return { text: text(), filename, dirty: text() !== savedText, savedText, composing };
}
function installNativeDocument(result, action) {
  if (!result || result.canceled) return;
  // 条目 21：桌面路径/文件名在下面被改写前捕获旧键（saveDocState 用旧键）。
  if (result.filename || ('filepath' in result)) leaveDocState();
  if (result.filename) filename = result.filename;
  if ('filepath' in result) {
    const pathChanged = desktopPath !== result.filepath;
    desktopPath = result.filepath;
    if (pathChanged && action === 'saveAs') {
      imageCache.clear();
      [...editor.children].forEach((node) => { node._key = null; });
      render();
    }
  }
  // 另存为 / 首次保存改了路径键但不经 apply，提案桶要跟着搬。open/new 走 apply → syncAIContext 清空，不搬。
  if (['save', 'saveAs'].includes(action)) {
    rekeyAIContext();
    // User may continue typing while the OS dialog is open. Only mark the
    // exact snapshot actually written as saved, never edits typed afterward.
    savedText = result.savedText;
    // 条目 21 HIGH 修复：saveAs/重命名改键后 apply() 不触发，旧文档（旧键）的
    // 撤销栈/光标/滚动必须在此保存，否则切回旧路径文档时状态全丢。
    if (action === 'saveAs' || result.filename) saveDocState();
    updateUI(); persist();
    // D2（R5）：保存成功即重置「未保存前」起点，批量回退只覆盖此后产生的 AI 变更集。
    document.dispatchEvent(new CustomEvent('inkleaf:document-saved'));
    document.dispatchEvent(new CustomEvent('inkleaf:document-changed'));
    toast('已保存到本地文件');
    return;
  }
  if (typeof result.text === 'string') {
    savedText = typeof result.savedText === 'string' ? result.savedText : result.text;
    history = []; future = []; lastKind = ''; activeId = null; sourceEditId = null; htmlEditId = null; richSelect = null;
    imageCache.clear();
    beforeSelection = { a: 0, f: 0 };
    apply(result.text, { a: 0, f: 0 }, 'native', false);
    toast(action === 'restore' ? '本地文档已就绪' : action === 'new' ? '新的一页，开始落笔吧' : '已打开 ' + filename);
    document.dispatchEvent(new CustomEvent('inkleaf:document-changed'));
  }
}
function friendlyError(error, fallback) {
  const message = String(error?.message || error || '');
  return message.replace(/^Error invoking remote method '[^']+':\s*Error:\s*/i, '').replace(/^Error:\s*/i, '') || fallback;
}
async function runDesktop(action, params) {
  if (!desktop || desktopBusy) return;
  if (composing) { toast('请先完成输入法选词，再进行文件操作'); return; }
  desktopBusy = true;
  // Freeze edits during a file replacement to avoid losing text typed behind
  // native dialogs; save / saveAs may safely preserve edits made meanwhile.
  const freeze = ['new', 'open', 'openPending', 'close', 'restore', 'folderOpen', 'folderCreate'].includes(action);
  if (freeze) { editor.contentEditable = 'false'; source.readOnly = true; }
  try {
    const result = await desktop.perform(action, desktopSnapshot(), params);
    installNativeDocument(result, action);
    if (result && result.session) applySession(result.session);
    return result;
  } catch (error) {
    toast(friendlyError(error, '文件操作失败，请重试'));
    $('status').textContent = '文件操作失败 · 你的内容仍保留在编辑器中';
  } finally {
    desktopBusy = false;
    if (freeze) { editor.contentEditable = 'true'; source.readOnly = false; }
  }
}
// --- 更新：检查 GitHub Releases、下载安装包并安装，不再需要跳浏览器手动下载。 ---
const updateState = { asset: null, filePath: null, releaseUrl: '', version: '', downloading: false, installing: false };
const isUpdateAvailable = () => Boolean(desktop && desktop.update);
function megabytes(bytes) { return (bytes / 1024 / 1024).toFixed(1); }
function resetUpdateDialog() {
  const dialog = $('update-dialog');
  dialog.returnValue = '';
  $('update-title').textContent = '检查更新';
  $('update-message').textContent = '正在查询最新版本…';
  $('update-progress').hidden = true;
  $('update-bar').value = 0;
  $('update-progress-text').textContent = '';
  const confirm = $('update-confirm');
  confirm.value = 'ok';
  confirm.textContent = '好';
  confirm.disabled = false;
  $('update-reveal').hidden = true;
  $('update-release').hidden = true;
}
function renderUpdateResult(result) {
  const dialog = $('update-dialog');
  if (!dialog.open) return;
  if (result.status === 'update-available') {
    updateState.asset = result.asset || null;
    updateState.releaseUrl = result.releaseUrl || '';
    updateState.version = result.version || '';
    updateState.filePath = null;
    const size = result.asset && result.asset.size ? ` · ${megabytes(result.asset.size)} MB` : '';
    $('update-title').textContent = '发现新版本';
    $('update-message').textContent = `墨页 ${result.version} 已发布（当前 v${result.currentVersion}）${size}。可以直接下载并安装，无需打开浏览器。`;
    $('update-confirm').value = 'download';
    $('update-confirm').textContent = '下载并安装';
    $('update-release').hidden = false;
  } else if (result.status === 'up-to-date') {
    $('update-title').textContent = '检查更新';
    $('update-message').textContent = `当前已是最新版本（v${result.currentVersion}）。`;
    $('update-confirm').value = 'ok';
    $('update-confirm').textContent = '好';
  } else if (result.status === 'no-asset') {
    updateState.releaseUrl = result.releaseUrl || '';
    updateState.asset = null;
    updateState.filePath = null;
    $('update-title').textContent = '发现新版本';
    $('update-message').textContent = `墨页 ${result.version} 已发布（当前 v${result.currentVersion}），但发布中没有适用于当前平台的安装包。`;
    $('update-confirm').value = 'ok';
    $('update-confirm').textContent = '好';
    $('update-release').hidden = false;
  } else {
    $('update-title').textContent = '检查更新失败';
    $('update-message').textContent = result.message || '无法获取最新版本信息，请稍后重试。';
    $('update-confirm').value = 'ok';
    $('update-confirm').textContent = '好';
  }
}
async function checkForUpdatesFlow() {
  if (!isUpdateAvailable() || !desktopReady) return;
  resetUpdateDialog();
  $('update-dialog').showModal();
  try {
    const result = await desktop.update.check();
    renderUpdateResult(result || { status: 'failed', message: '检查更新失败' });
  } catch (error) {
    renderUpdateResult({ status: 'failed', message: friendlyError(error, '检查更新失败') });
  }
}
function updateProgressText(received, total) {
  if (!total) return `已下载 ${megabytes(received)} MB`;
  return `已下载 ${megabytes(received)} / ${megabytes(total)} MB（${Math.min(100, Math.round((received / total) * 100))}%）`;
}
async function startUpdateDownload() {
  if (!updateState.asset || updateState.downloading) return;
  updateState.downloading = true;
  $('update-progress').hidden = false;
  $('update-message').textContent = `正在下载 ${updateState.asset.name}…`;
  $('update-confirm').disabled = true;
  $('update-confirm').textContent = '下载中…';
  try {
    const result = await desktop.update.download(updateState.asset);
    updateState.filePath = result.filePath;
    $('update-progress').hidden = true;
    $('update-confirm').disabled = false;
    $('update-confirm').value = 'install';
    $('update-confirm').textContent = '立即安装';
    $('update-reveal').hidden = false;
    const dirtyNote = text() !== savedText ? '当前有未保存的修改，安装会丢弃它们。' : '';
    $('update-message').textContent = `已下载 ${megabytes(result.bytes)} MB（${result.verified ? '校验通过' : '未校验'}）。点击「立即安装」将退出应用并安装新版本。${dirtyNote}`;
  } catch (error) {
    updateState.filePath = null;
    $('update-progress').hidden = true;
    $('update-confirm').disabled = false;
    $('update-confirm').value = 'download';
    $('update-confirm').textContent = '重新下载';
    $('update-message').textContent = friendlyError(error, '下载失败，请重试');
  } finally {
    updateState.downloading = false;
  }
}
async function startUpdateInstall() {
  if (!updateState.filePath || updateState.installing) return;
  updateState.installing = true;
  $('update-confirm').disabled = true;
  $('update-confirm').textContent = '正在安装…';
  try {
    const result = await desktop.update.install(updateState.filePath);
    if (!result.ok) throw new Error(result.message || '安装失败');
    // 成功时应用会立即退出，无需再更新界面。
  } catch (error) {
    updateState.installing = false;
    $('update-confirm').disabled = false;
    $('update-confirm').textContent = '立即安装';
    $('update-message').textContent = friendlyError(error, '安装失败，可点击「打开所在文件夹」手动运行安装包');
  }
}
function initUpdateUI() {
  const dialog = $('update-dialog');
  if (!dialog || !isUpdateAvailable()) return;
  dialog.addEventListener('close', () => { dialog.returnValue = ''; });
  // 确认按钮是 type="button"，不会因 method="dialog" 提交而关闭对话框——
  // 否则点「下载并安装」后对话框立即消失，下载进度与「立即安装」就永远看不到。
  $('update-confirm').onclick = () => {
    const action = $('update-confirm').value;
    if (action === 'download') startUpdateDownload();
    else if (action === 'install') startUpdateInstall();
    else closeDialogAnimated(dialog, 'ok');  };
  $('update-reveal').onclick = async () => {
    if (!updateState.filePath) return;
    try { await desktop.update.reveal(updateState.filePath); }
    catch (error) { toast(friendlyError(error, '无法定位安装包')); }
  };
  $('update-release').onclick = () => {
    if (updateState.releaseUrl) window.open(updateState.releaseUrl, '_blank', 'noopener');
  };
  desktop.update.onProgress((progress) => {
    if ($('update-progress').hidden) return;
    $('update-bar').value = progress.total ? Math.min(100, Math.round((progress.received / progress.total) * 100)) : 0;
    $('update-progress-text').textContent = updateProgressText(progress.received, progress.total);
  });
}
function nativeCommand(action, payload) {
  // 更新检查不依赖文件操作状态，单独先行处理。
  if (action === 'checkUpdates') { checkForUpdatesFlow(); return; }
  if (desktopBusy || composing) {
    if (composing) toast('请先完成输入法选词');
    else if (action === 'close') toast('正在处理文件操作，完成后可关闭窗口');
    return;
  }
  if (action === 'openRecent' && payload) { runDesktop('open', payload); return; }
  if (['open', 'new', 'save', 'saveAs', 'close', 'openPending'].includes(action)) return runDesktop(action);
  if (action === 'folderAdd') { switchPanel('folders'); $('folder-add').click(); return; }
  if (['aiPanel', 'aiSettings', 'aiRewrite', 'aiCondense', 'aiExpand', 'aiExplain', 'aiLogic'].includes(action)) { handleAICommand(action); return; }
  if (action === 'search') { toggleSearchPanel(); return; }
  const field = document.activeElement;
  const inField = field instanceof HTMLInputElement || field?.closest('dialog');
  if (inField && ['undo', 'redo', 'bold', 'italic', 'link'].includes(action)) {
    if (action === 'undo' || action === 'redo') document.execCommand(action);
    return;
  }
  if (action === 'undo' || action === 'redo') return undo(action === 'redo');
  if (['bold', 'italic', 'link'].includes(action)) return format(action);
  if (action === 'exportHtml') return exportHTML();
  if (action === 'exportPdf') return exportPDF();
  if (action === 'exportPdfSettings') return openPdfExportDialog();
  if (action === 'previewPdf') return previewPdf();
  if (action === 'previewImage') return previewImage();
  if (action === 'insertImage') return insertLocalImagesFromPicker();
  if (action === 'exportDocx') return exportDocx();
  if (action === 'importDocx') return importDocx();
  if (action === 'editDocx') return editDocxInWindow();
  if (action === 'find' || action === 'replace') { openFind(); if (action === 'replace') $('replace-input').focus(); return; }
  if (action === 'glass') return toggleLiquidGlass();
  const ids = {source:'source-toggle',focus:'focus-toggle',theme:'theme-toggle',outline:'sidebar-toggle',help:'help-toggle'};
  if (ids[action]) $(ids[action]).click();
}
// Declared before the desktop init block: applySession runs during restore above.
let folderState = { folders: [], activeFolder: null, lastScan: null };
let folderNameAction = null;
// 回归测试用的只读诊断：树高亮依赖“当前文件路径”与“活动文件夹根”的对比，
// 失败时把两边原始值打出来才能判断是不是路径形式不一致。
window.inkstone.getPath = () => desktopPath || '';
window.inkstone.getFolderRoot = () => folderState.activeFolder || '';
// 版本号只读 APP_VERSION（package.json 的镜像，tests/version.test.cjs 锁住一致性）。
// 界面文案里不再各处写死 v0.10——评审时同一屏出现过四个互相矛盾的版本号。
document.querySelector('.mvp').textContent = desktop ? `Windows v${APP_VERSION}` : `预览 v${APP_VERSION}`;
// 按平台渲染快捷键键帽与按钮提示：mac 用 ⌘，其余用 Ctrl；Android 无键盘，去掉键帽与提示里的修饰键。
// D7 后提示走 data-tip（aria-label 同源），原生 title 仅剩编辑器内等非壳层控件，两者一并替换。
const swapAccel = (text) => (accelKey
  ? text.replace(/Ctrl\/⌘/g, accelKey)
  : text.replace(/（Ctrl\/⌘[^）]*）/g, '').replace(/Ctrl\/⌘\s*/g, ''));
if (accelKey) {
  document.querySelectorAll('kbd').forEach((k) => {
    const m = /^(?:⌘|Ctrl)\s+(.+)$/.exec(k.textContent.trim());
    if (m) k.textContent = `${accelKey} ${m[1]}`;
  });
} else {
  document.querySelectorAll('kbd').forEach((k) => k.remove());
}
document.querySelectorAll('[title]').forEach((el) => { el.title = swapAccel(el.title).trim(); });
document.querySelectorAll('[data-tip]').forEach((el) => {
  el.dataset.tip = swapAccel(el.dataset.tip);
  if (el.hasAttribute('aria-label')) el.setAttribute('aria-label', swapAccel(el.getAttribute('aria-label')));
});
// 文件夹 / 工作区页签只在桌面版有桥接能力；Web 与 Android 不展示只剩 toast 的空入口（评审 P2-3）。
if (!desktop) {
  $('panel-folders').hidden = true;
  $('panel-workspace').hidden = true;
}
if (desktop) {
  // 形态入口只在桌面版出现：控制台在 Web / Android 是空态壳（AI 仅桌面端），
  // 给一个点进去只能看空态的入口不如不给。
  $('mode-switch').hidden = false;
  // 头部去重：新建 / 打开 / 保存在原生「文件」菜单已有一份，顶栏不再重复摆放（评审 P1-3）。
  // 仍可达：文件菜单 新建 / 打开 / 保存 / 另存为，快捷键 Ctrl+N / Ctrl+O / Ctrl+S / Ctrl+Shift+S。
  document.querySelector('.file-actions').hidden = true;
  setTip($('save'), '保存到原文件（Ctrl+S）；另存为（Ctrl+Shift+S）');
  setTip($('rename'), '另存为新名称', null);
  $('dirty').setAttribute('aria-label', '尚未保存的修改');
  $('help-body').innerHTML = '<p>Ctrl+N 新建，Ctrl+O 打开，Ctrl+S 保存到原文件，Ctrl+Shift+S 另存为；Ctrl+F 定位查找，Ctrl+H 定位替换，Ctrl+B / I 设置格式，Ctrl+K 插入链接，Ctrl+Z 撤销，Ctrl+Y / Ctrl+Shift+Z 重做；Ctrl+/ 源码视图，F8 进入或退出沉浸写作，F11 全屏，Esc 逐级退出工具栏隐藏与沉浸写作。</p><p>表格与对齐、分割线、多级列表、任务清单、安全 HTML、转义字符与本地 KaTeX 数学排版；代码块支持离线语法高亮，Setext 标题、缩进代码块与裸 URL 可用。脚注 [^标签] 与链接引用 [文字][标签] 可用，定义写在顶层行；点击角标跳到定义。表格点击任意单元格直接编辑，Tab / Shift+Tab 在单元格间移动，Enter 进入下一行同列，活动表格的工具栏可插入/删除行列并循环切换对齐；代码块点击正文就地编辑并保持高亮，Enter 换行、Tab 两空格；公式块点击进入 TeX 编辑并实时预览，失焦恢复渲染；HTML 默认保持安全预览并支持 details/summary 展开，点「编辑 HTML 源码」进入显式源码子模式实时预览，Esc 或点击块外返回预览；水平线为原子渲染块。普通段落、标题与列表中的行内公式、行内图片与安全 HTML 按原子就地编辑。列表用 Tab / Shift+Tab 缩进与退级；畸形表格回退原文编辑。Ctrl+点击链接在系统浏览器打开。</p><p class="help-small"><small>截图可直接粘贴或拖入编辑器，一次可粘贴多张，自动保存为文档目录内的图片文件并插入相对路径（png / jpg / gif / webp 等常见格式，单张不超过 5 MB）。「文件 → 插入图片…」可从本地多选图片插入；图片加载完成后右上角可放大查看、替换或删除引用：替换与删除只改 Markdown，不覆盖或删除磁盘文件，删除可一步撤销。灯箱里旋转或翻转后可用「另存为…」导出新的 PNG，不改文档引用。图片 ![说明](相对路径) 显示为占位卡片，保存文档后可读取同目录图片；网络图片（仅 https）点击后加载。「文件」菜单的「导出 HTML」生成离线单文件，内嵌公式与图片（未加载的本地图片在导出时自动读取嵌入）；「导出 PDF」用同一离线管线生成打印版式 PDF，导出中状态栏提示进度，完成后提示完整保存路径。纯离线，无云端上传；恢复草稿不代替保存文件。打开 UTF-8 / UTF-8 BOM 的 .md / .markdown / .txt（不超过 10 MB）；保留原换行方式。GBK 等编码请先转为 UTF-8。支持 Windows 10/11 64 位；真实中文输入法仍需设备验证。非完整 CommonMark。开源组件许可见安装目录 THIRD-PARTY-NOTICES.txt。</small></p>';
  desktop.onCommand(nativeCommand);
  await runDesktop('restore');
  desktopReady = true;
  updateUI(); persist();
  // Initialize AI after restore so the panel knows the provider status.
  // 内部已做容错；这里再兜底，避免未捕获的 Promise 拒绝影响主流程。
  if (isAIAvailable()) {
    initAI().catch((error) => console.error('AI 初始化失败', error));
    setupSelectionToolbar();
  }
  // Initialize search panel (desktop only).
  if (isSearchAvailable()) {
    initSearch();
  }
  // Initialize the in-app update dialog (desktop only).
  initUpdateUI();
}

// Expose helpers for the AI and search modules (renderer-side globals).
window.inkstoneGetText = text;
window.inkstoneGetFilename = () => filename;
// D2 变更集条目记录命中的块 id（块内纯函数，不新增桥接通道）。
window.inkstoneBlockIdsForRange = (start, end) => {
  try { return blocksIn(blockRanges(blocks), start, end); } catch { return []; }
};
window.inkstoneUpdateUI = () => { updateUI(); };
window.inkstoneToast = toast;
window.inkstoneSnapshot = desktopSnapshot;
window.inkstoneInstallNativeDocument = installNativeDocument;
// 选区偏移（序列化文本下标）与模型层替换，供 AI 提案接受/重新生成使用。
window.inkstoneGetSelection = () => { const s = selection(); return s ? { ...s } : null; };
window.inkstoneReplaceRange = (start, end, value) => replace(start, end, value);
// 条目 17B：AI 面板「应用所选」用；多条合成一次替换、一个撤销项。
window.inkstoneReplaceRanges = (edits) => replaceRanges(edits);
// 控制台「打开任务文档」用：只暴露 runDesktop 这一个入口，动作与参数仍由主进程白名单与
// resolveSafeInFolder 复核（folderOpen 强制文件位于已导入文件夹内），渲染层不新增写通道。
window.inkstoneRunDesktop = (action, params) => runDesktop(action, params);
// WP5.3（D3）右栏工作区文档：只暴露既有 folderAdd/folderScan/folderOpen 的受控包装。
// folder 必须来自已导入白名单，path 必须是工作区内相对路径；绝对路径/穿越一律在渲染层先挡，
// 主进程仍有 resolveSafeInFolder 复核，不新增任何写盘通道。
window.inkstoneConsoleFolders = {
  list: () => ({
    folders: folderState.folders.map((folder) => folder.path).filter(Boolean),
    activeFolder: folderState.activeFolder || null,
  }),
  scan: async (folder) => {
    if (typeof folder !== 'string' || !folderState.folders.some((item) => item.path === folder)) throw new Error('该文件夹尚未导入');
    return runDesktop('folderScan', { folder });
  },
  open: async (folder, relPath) => {
    if (typeof folder !== 'string' || !folderState.folders.some((item) => item.path === folder)) throw new Error('该文件夹尚未导入');
    if (typeof relPath !== 'string' || !relPath || relPath.includes('..') || relPath.startsWith('/') || relPath.startsWith('\\') || /^[a-zA-Z]:/.test(relPath)) {
      throw new Error('无效的工作区文档');
    }
    return runDesktop('folderOpen', { folder, path: relPath });
  },
  add: () => addFolderFromDesktop(),
};

// 基础功能模块（k2）：代码块复制 / 设置面板 / 阅读模式 / 拼写检查 / Ctrl+P 快速切换。
initEditorExtras();
// D7：editor-extras.js 动态挂到顶栏的「设置 / 阅读」仍带原生 title。该模块不在本 WP 文件面内，
// 这里就地迁移成 data-tip + aria-label，纳入同一套悬停/聚焦提示，不再依赖原生 title。
document.querySelectorAll('.topbar [title]').forEach((el) => {
  const tip = el.title;
  el.removeAttribute('title');
  setTip(el, tip, el.getAttribute('aria-label') || el.textContent.trim() || tip);
});

// --- Folder panel: read-only import of a local folder (desktop only). ---
// Every filesystem operation goes through desktop.perform's allowlist; the renderer
// only ever sees root-relative paths, names and reason strings.
function folderLabel(p) { const parts = String(p).split(/[\\/]/).filter(Boolean); return parts.length > 1 ? parts[parts.length - 1] : String(p); }
function activeFolderRel() {
  if (!desktopPath || !folderState.activeFolder) return null;
  // 比较前统一形式：主进程注册的是 realpath 规范路径，兜底处理长路径前缀
  // 与大小写差异，避免任何一边形式不同就判成“不属于任何文件夹”。
  const normalize = (value) => String(value).replace(/\\/g, '/').replace(/^\/\/\?\//, '').replace(/\/+$/, '');
  const root = normalize(folderState.activeFolder);
  const doc = normalize(desktopPath);
  // 返回值保留原始大小写：树里的 childRel 是逐字匹配的，变小写会一个都高亮不上。
  return doc.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? doc.slice(root.length + 1) : null;
}
function switchPanel(mode) {
  const showFolders = mode === 'folders';
  const showWorkspace = mode === 'workspace';
  $('outline').hidden = showFolders || showWorkspace;
  $('folder-panel').hidden = !showFolders;
  $('workspace-panel').hidden = !showWorkspace;
  $('panel-outline').setAttribute('aria-pressed', String(!showFolders && !showWorkspace));
  $('panel-folders').setAttribute('aria-pressed', String(showFolders));
  $('panel-workspace').setAttribute('aria-pressed', String(showWorkspace));
  syncTabIndicator();
  if (showFolders && folderState.activeFolder && !folderState.lastScan) rescanFolder();
  // 工作区索引是懒建的：只有真正打开面板时才扫描，避免导入文件夹时多做一次全盘读取。
  if (showWorkspace) refreshWorkspacePanel();
}
$('panel-outline').onclick = () => switchPanel('outline');
$('panel-folders').onclick = () => { if (!desktop) { toast('文件夹导入仅在 Windows 桌面版提供'); return; } switchPanel('folders'); };
$('panel-workspace').onclick = () => {
  if (!desktop?.ai?.workspace) { toast('工作区仅在 Windows 桌面版提供'); return; }
  switchPanel('workspace');
};

// 工作区面板：展示当前文档的反向链接、死链与文档清单。
// 索引在主进程里建（只在内存），这里只负责渲染，不接触文件系统。
let workspaceBusy = false;
// 渲染代际：异步回调返回时若代际已变，说明用户已经切走或重新刷新，
// 迟到的结果必须丢弃，否则会用旧数据覆盖新结果（复审 F14）。
let workspaceRenderToken = 0;
async function refreshWorkspacePanel(force = false) {
  if (!desktop?.ai?.workspace || workspaceBusy) return;
  workspaceBusy = true;
  const token = ++workspaceRenderToken;
  const summary = $('workspace-summary');
  if (summary) summary.textContent = force ? '正在重建索引…' : '正在读取工作区…';
  try {
    const result = force
      ? await desktop.ai.refreshWorkspace()
      : await desktop.ai.workspace();
    if (token !== workspaceRenderToken) return;
    if (!result?.ok) throw new Error(result?.message || '工作区索引失败');
    renderWorkspace(result.workspace, token);
  } catch (error) {
    if (token === workspaceRenderToken && summary) summary.textContent = friendlyError(error, '工作区索引失败');
  } finally {
    if (token === workspaceRenderToken) workspaceBusy = false;
  }
}

function renderWorkspace(workspace, token = workspaceRenderToken) {
  const empty = $('workspace-empty');
  const summary = $('workspace-summary');
  const linksBox = $('workspace-links');
  if (!workspace || !workspace.totalDocs) {
    if (empty) empty.hidden = false;
    if (summary) summary.textContent = '尚未建立索引';
    if (linksBox) linksBox.innerHTML = '';
    const brokenDetails = $('workspace-broken');
    const docsDetails = $('workspace-docs');
    if (brokenDetails) brokenDetails.hidden = true;
    if (docsDetails) docsDetails.hidden = true;
    return;
  }
  if (empty) empty.hidden = true;
  // 明确说明索引只在本机内存里，让用户知道文档内容没有被上传。
  if (summary) {
    summary.textContent = `${workspace.totalDocs} 篇文档 · ${workspace.linkCount} 条链接 · ${workspace.brokenCount} 条死链`;
    summary.dataset.tip = `索引只在内存中，不写入磁盘。文件夹：${(workspace.roots || []).join('、')}`;
  }

  // 当前文档的反向链接：异步取，不阻塞面板其它部分。
  if (linksBox) {
    const filename = window.inkstoneGetFilename?.() || '';
    linksBox.innerHTML = '<p class="workspace-hint">正在查询当前文档的反向链接…</p>';
    desktop.ai.links({ filename }).then((result) => {
      if (token !== workspaceRenderToken) return; // 已切走或已刷新，丢弃迟到结果
      if (!result?.ok) {
        // 失败要如实说，不能静默清空让用户以为「没有反向链接」。
        linksBox.innerHTML = `<p class="workspace-hint workspace-error">无法读取反向链接：${esc(result?.message || '未知原因')}</p>`;
        return;
      }
      renderBacklinks(linksBox, result.links);
    }).catch((error) => {
      if (token !== workspaceRenderToken) return;
      linksBox.innerHTML = `<p class="workspace-hint workspace-error">无法读取反向链接：${esc(String(error?.message || error))}</p>`;
    });
  }

  // 死链
  desktop.ai.links({ broken: true }).then((result) => {
    if (token !== workspaceRenderToken) return;
    const details = $('workspace-broken');
    const list = $('workspace-broken-list');
    if (!details || !list) return;
    if (!result?.ok) {
      details.hidden = false;
      details.open = true;
      $('workspace-broken-count').textContent = '';
      list.innerHTML = `<li class="workspace-error">无法读取死链清单：${esc(result?.message || '未知原因')}</li>`;
      return;
    }
    const broken = result.links.broken || [];
    details.hidden = broken.length === 0;
    $('workspace-broken-count').textContent = broken.length ? `(${broken.length})` : '';
    list.innerHTML = broken.map((item) =>
      `<li><code>${esc(item.title)}</code> → ${esc(item.target)}</li>`
    ).join('');
  }).catch((error) => {
    if (token !== workspaceRenderToken) return;
    const details = $('workspace-broken');
    const list = $('workspace-broken-list');
    if (!details || !list) return;
    details.hidden = false;
    list.innerHTML = `<li class="workspace-error">无法读取死链清单：${esc(String(error?.message || error))}</li>`;
  });

  // 文档清单
  const details = $('workspace-docs');
  const list = $('workspace-docs-list');
  if (details && list) {
    details.hidden = false;
    $('workspace-docs-count').textContent = `(${workspace.totalDocs})`;
    list.innerHTML = (workspace.documents || []).map((doc) =>
      `<li><span class="workspace-doc-title">${esc(doc.title)}</span><span class="workspace-doc-path">${esc(doc.path)}</span>${doc.truncated ? '<span class="workspace-doc-truncated">已截断</span>' : ''}</li>`
    ).join('');
  }
}

function renderBacklinks(container, links) {
  const items = links?.backlinks || [];
  if (!items.length) {
    container.innerHTML = '<p class="workspace-hint">没有其他文档用 [[标题]] 指向当前文档。</p>';
    return;
  }
  container.innerHTML = `<p class="workspace-hint">指向当前文档的链接（${items.length}）</p><ul class="workspace-backlinks">${
    items.map((item) => `<li><span class="workspace-doc-title">${esc(item.from.title)}</span><span class="workspace-doc-path">${esc(item.from.path)}</span></li>`).join('')
  }</ul>`;
}
$('workspace-refresh').onclick = () => refreshWorkspacePanel(true);
function renderChips() {
  const wrap = $('folder-chips');
  wrap.replaceChildren();
  wrap.hidden = !folderState.folders.length;
  for (const folder of folderState.folders) {
    const chip = document.createElement('div');
    chip.className = 'folder-chip';
    const name = document.createElement('button');
    name.type = 'button';
    name.className = `chip-name${folder.path === folderState.activeFolder ? ' active' : ''}`;
    name.textContent = folderLabel(folder.path);
    setTip(name, folder.path, null);
    name.onclick = () => setActiveFolder(folder.path);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'chip-remove';
    // 破坏性操作保留文字（D7）：图标不足以区分「移除这个视图」与「删掉这个文件夹」。
    remove.textContent = '移除';
    setTip(remove, '移除文件夹视图（不删除磁盘内容）');
    remove.onclick = () => removeFolder(folder.path);
    chip.append(name, remove);
    wrap.append(chip);
  }
  const has = !!folderState.activeFolder;
  $('folder-refresh').disabled = !has;
  $('folder-new').disabled = !has;
  $('folder-filter').hidden = !has;
  $('folder-empty').hidden = !!folderState.folders.length;
}
// 2026-12-19（D5）：文件夹面板改为可折叠树。折叠状态记在本机 localStorage（界面偏好，
// 不是持久化 schema）：按「文件夹绝对路径 → 已折叠的相对目录路径」存；过滤搜索时临时强制展开命中路径。
const FOLDER_COLLAPSED_KEY = 'inkstone.folderCollapsed';
function loadFolderCollapsed() {
  try {
    const parsed = JSON.parse(localStorage.getItem(FOLDER_COLLAPSED_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}
const folderCollapsed = loadFolderCollapsed();
const isDirCollapsed = (folder, relPath) => Array.isArray(folderCollapsed[folder]) && folderCollapsed[folder].includes(relPath);
function setDirCollapsed(folder, relPath, collapsed) {
  const next = new Set(Array.isArray(folderCollapsed[folder]) ? folderCollapsed[folder] : []);
  if (collapsed) next.add(relPath); else next.delete(relPath);
  folderCollapsed[folder] = [...next];
  try { localStorage.setItem(FOLDER_COLLAPSED_KEY, JSON.stringify(folderCollapsed)); } catch { /* 隐私模式写不进就只在本次会话内记住 */ }
}
function treeHint(message) { const p = document.createElement('p'); p.className = 'folder-hint'; p.textContent = message; return p; }
function renderTree() {
  const treeEl = $('folder-tree');
  treeEl.replaceChildren();
  const excludedWrap = $('folder-excluded');
  const excludedList = $('folder-excluded-list');
  excludedList.replaceChildren();
  excludedWrap.hidden = true;
  if (!folderState.activeFolder) { treeEl.append(treeHint('尚未选择文件夹。')); return; }
  const scan = folderState.lastScan;
  if (!scan) { treeEl.append(treeHint('正在扫描…')); return; }
  const query = $('folder-filter').value.trim().toLowerCase();
  const activeRel = activeFolderRel();
  const matches = (doc) => !query || doc.name.toLowerCase().includes(query);
  const subtreeHasMatch = (node) => node.docs.some(matches) || node.dirs.some(subtreeHasMatch);
  const renderDoc = (d, depth, parent) => {
    const row = document.createElement('div');
    row.className = 'folder-doc';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `doc-name${d.path === activeRel ? ' active' : ''}`;
    btn.textContent = d.name;
    setTip(btn, d.path, null);
    btn.style.paddingLeft = `${8 + depth * 12}px`;
    btn.onclick = () => runDesktop('folderOpen', { folder: folderState.activeFolder, path: d.path });
    const ren = document.createElement('button');
    ren.type = 'button';
    ren.className = 'doc-rename';
    ren.innerHTML = iconSvg('pencil');
    setTip(ren, '重命名', `重命名 ${d.name}`);
    ren.onclick = () => promptFolderName('rename', d.path, d.name);
    row.append(btn, ren);
    parent.append(row);
  };
  const renderDir = (node, depth, parent) => {
    const docs = node.docs.filter(matches);
    const isRoot = !node.path;
    const childDirs = node.dirs.filter((child) => !query || subtreeHasMatch(child));
    // 空目录不占行（与旧行为一致）；过滤时只保留命中路径上的目录。
    if (!isRoot && !docs.length && !childDirs.length) return;
    if (!isRoot) {
      const collapsed = !query && isDirCollapsed(folderState.activeFolder, node.path);
      const group = document.createElement('div');
      group.className = 'folder-dir-group';
      const dir = document.createElement('div');
      dir.className = 'folder-dir';
      dir.dataset.path = node.path;
      dir.style.paddingLeft = `${4 + depth * 12}px`;
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'folder-dir-toggle';
      toggle.innerHTML = iconSvg(collapsed ? 'chevron-right' : 'chevron-down');
      toggle.setAttribute('aria-expanded', String(!collapsed));
      setTip(toggle, `${collapsed ? '展开' : '折叠'}目录 ${node.name}`);
      const label = document.createElement('span');
      label.className = 'folder-dir-name';
      label.textContent = node.name;
      toggle.onclick = () => {
        setDirCollapsed(folderState.activeFolder, node.path, !isDirCollapsed(folderState.activeFolder, node.path));
        renderTree();
        // 重绘后把焦点还给同一目录的折叠按钮，键盘可以连续展开/折叠。
        const again = [...treeEl.querySelectorAll('.folder-dir')]
          .find((row) => row.dataset.path === node.path)
          ?.querySelector('.folder-dir-toggle');
        again?.focus({ preventScroll: true });
      };
      dir.append(toggle, label);
      // 子项始终在 DOM 里（折叠只隐藏容器）：aria-expanded 与可见性一致，读屏/测试按结构可查。
      const children = document.createElement('div');
      children.className = 'folder-children';
      children.hidden = collapsed;
      group.append(dir, children);
      parent.append(group);
      for (const d of docs) renderDoc(d, depth + 1, children);
      for (const child of childDirs) renderDir(child, depth + 1, children);
      return;
    }
    for (const d of docs) renderDoc(d, 0, parent);
    for (const child of childDirs) renderDir(child, 0, parent);
  };
  renderDir(scan.tree, 0, treeEl);
  if (!treeEl.children.length) treeEl.append(treeHint(query ? '没有匹配的文档。' : '文件夹里没有可查看的 Markdown 文档。'));
  if (scan.excluded.length) {
    excludedWrap.hidden = false;
    const shown = scan.excluded.slice(0, 200);
    for (const item of shown) {
      const li = document.createElement('li');
      const em = document.createElement('em');
      em.textContent = ` ${item.reason}`;
      li.textContent = item.path;
      li.append(em);
      excludedList.append(li);
    }
    if (scan.excluded.length > shown.length) { const li = document.createElement('li'); li.textContent = `其余 ${scan.excluded.length - shown.length} 项省略`; excludedList.append(li); }
  }
  if (scan.truncated) { const li = document.createElement('li'); li.textContent = '扫描条目过多，结果已截断（最多 6 层、2000 项、300 个文档）。'; excludedList.append(li); excludedWrap.hidden = false; }
}
async function setActiveFolder(folderPath) {
  if (!beginFolderScan(folderState, folderPath, desktopBusy || composing)) {
    toast(composing ? '请先完成输入法选词' : '请等待当前文件操作完成');
    return;
  }
  renderChips();
  renderTree();
  const result = await runDesktop('folderScan', { folder: folderPath });
  if (result && result.tree && folderState.activeFolder === folderPath) { folderState.lastScan = result; renderTree(); }
}
function rescanFolder() { if (folderState.activeFolder) setActiveFolder(folderState.activeFolder); }
async function removeFolder(folderPath) {
  const result = await runDesktop('folderRemove', { folder: folderPath });
  if (result && result.folders) {
    folderState.folders = result.folders;
    folderState.activeFolder = result.activeFolder || null;
    folderState.lastScan = null;
    renderChips();
    renderTree();
    document.dispatchEvent(new CustomEvent('inkleaf:folders-changed'));
    if (folderState.activeFolder) rescanFolder();
    toast('已移除文件夹视图，磁盘内容未改动');
  }
}
function applySession(session) {
  if (!desktop || !session) return;
  folderState.folders = Array.isArray(session.folders) ? session.folders : [];
  const active = session.activeFolder;
  folderState.activeFolder = folderState.folders.some((f) => f.path === active) ? active : folderState.folders[0]?.path || null;
  folderState.lastScan = null;
  renderChips();
  renderTree();
  document.dispatchEvent(new CustomEvent('inkleaf:folders-changed'));
  // Deferred so the initial restore's desktopBusy window has closed.
  if (folderState.activeFolder) setTimeout(rescanFolder, 0);
}
function promptFolderName(mode, relPath, current) {
  if (!folderState.activeFolder || desktopBusy) return;
  folderNameAction = { mode, relPath };
  $('folder-name-title').textContent = mode === 'create' ? '新建文档' : '重命名文档';
  $('folder-name-input').value = current;
  $('folder-name-dialog').returnValue = '';
  $('folder-name-dialog').showModal();
  $('folder-name-input').select();
}
$('folder-name-dialog').addEventListener('close', async () => {
  if ($('folder-name-dialog').returnValue !== 'confirm' || !folderNameAction) return;
  let name = $('folder-name-input').value.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-');
  const { mode, relPath } = folderNameAction;
  folderNameAction = null;
  if (!name) return;
  if (!name.includes('.')) name += '.md';
  if (mode === 'create') {
    const result = await runDesktop('folderCreate', { folder: folderState.activeFolder, name });
    if (result && !result.canceled) rescanFolder();
  } else {
    const result = await runDesktop('folderRename', { folder: folderState.activeFolder, path: relPath, name });
    if (result && result.tree && result.folder === folderState.activeFolder) { folderState.lastScan = result; renderTree(); toast('已重命名'); }
  }
});
async function addFolderFromDesktop() {
  const result = await runDesktop('folderAdd');
  if (result && result.folders) {
    folderState.folders = result.folders;
    folderState.activeFolder = result.activeFolder || null;
    folderState.lastScan = result.tree ? result : null;
    renderChips();
    renderTree();
    document.dispatchEvent(new CustomEvent('inkleaf:folders-changed'));
  }
  return result;
}
$('folder-add').onclick = addFolderFromDesktop;
$('folder-refresh').onclick = () => rescanFolder();
$('folder-new').onclick = () => promptFolderName('create', null, '未命名.md');
$('folder-filter').oninput = () => renderTree();

installMobileUI();
// Agent 面板：视图态先于面板 DOM 就位，createAIPanel / 空态壳建好后再对齐可见性。
restoreAgentPanel();
// 形态先于停靠判定恢复：控制台会隐藏侧栏，而侧栏宽度是停靠判定的输入（条目 20）。
restoreViewMode();
syncAgentDock({ onDrawer: () => toast('窗口较窄，Agent 已切换为抽屉') });
// Web / Android 没有 desktop.ai，initAI 不运行；补一个只含空态的壳，三态入口三端一致。
if (!isAIAvailable()) ensureAgentPanelShell();
// 抽屉态全屏滑入时，窄视口临时撤掉 backdrop-filter（廉价模式），动画结束恢复；
// 停靠/浮动面板不启用，避免常驻结构面材质跳变。
let lgCheapTimer;
{
  const panel = document.getElementById('ai-panel');
  if (panel && typeof MutationObserver === 'function') {
    const syncCheap = () => {
      if (panel.hidden || !glassActive() || document.body.dataset.dock !== 'drawer' || innerWidth >= 900) return;
      document.documentElement.dataset.lgMotion = 'cheap';
      clearTimeout(lgCheapTimer);
      lgCheapTimer = setTimeout(() => { delete document.documentElement.dataset.lgMotion; }, 300);
    };
    new MutationObserver(syncCheap).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    document.addEventListener('inkleaf:dock', syncCheap);
  }
}
// 三态控件只在面板头挂一次（工具栏那份已收进「⋯」，工具栏只显示一个「AI 面板」入口）。
// 文案必须与实际形态一致：抽屉态下右 / 左都是全屏抽屉，标「抽屉」而不是「并排」；
// left 位标「靠左」（two-modes spec §10.6），不写有误导的「仅 Agent」。
const agentSwitchLabels = (dock) => ({ hidden: '仅文档', right: dock === 'drawer' ? '抽屉' : '并排', left: '靠左' });
const syncAgentSwitch = (value) => {
  const labels = agentSwitchLabels(document.body.dataset.dock);
  for (const button of document.querySelectorAll('.agent-switch [data-agent-value]')) {
    button.setAttribute('aria-pressed', String(button.dataset.agentValue === value));
    button.textContent = labels[button.dataset.agentValue];
  }
};
// 头部附加入口的可见性：返回文档只在抽屉全屏态出现；收起 / 展开只在悬浮窄条档出现。
const refreshAgentChrome = () => {
  // 可见性按 body[data-agent] 判，不读 panel.hidden：agent-panel 事件先于 syncPanelVisibility 翻转 hidden 触发，
  // 读 panel.hidden 会拿到上一帧的值（抽屉态返回文档按钮因此一直藏着）。
  const visible = getAgentPanel() !== 'hidden';
  const dock = document.body.dataset.dock;
  const collapsed = getAgentCollapsed();
  for (const button of document.querySelectorAll('.agent-return-doc')) button.hidden = !(visible && dock === 'drawer');
  for (const button of document.querySelectorAll('.agent-collapse')) button.hidden = !(visible && dock === 'floating' && !collapsed);
  for (const button of document.querySelectorAll('.agent-expand')) button.hidden = !(visible && collapsed);
};
document.addEventListener('inkleaf:agent-panel', ({ detail }) => { syncAgentSwitch(detail.value); refreshAgentChrome(); });
document.addEventListener('inkleaf:dock', () => { syncAgentSwitch(getAgentPanel()); refreshAgentChrome(); });
document.addEventListener('inkleaf:agent-collapsed', refreshAgentChrome);
syncAgentSwitch(getAgentPanel());
refreshAgentChrome();
// 正文侧变更块：仓库一变就重画；编辑器尺寸一变（折行 / 面板并排让位）复选框要跟着块走。
subscribeProposals(() => syncProposalDecorations());
// 拖文档侧页时编辑器每帧都在变尺寸，而全量重算提案标记要用 getBoundingClientRect（强制同步布局），
// 逐帧跑下来拖拽会变成幻灯片。拖拽中跳过，收手后由 ai.js 派发的 doc-drawer-resized 补一次。
const scheduleProposalDecorations = () => {
  if (document.body.classList.contains('doc-drawer-resizing')) return;
  requestAnimationFrame(syncProposalDecorations);
};
new ResizeObserver(scheduleProposalDecorations).observe(editor);
window.addEventListener('resize', scheduleProposalDecorations);
document.addEventListener('inkleaf:doc-drawer-resized', () => requestAnimationFrame(syncProposalDecorations));
// 委托到 document：两处控件（工具栏 / 面板头部）走同一个处理，不各自绑定。
document.addEventListener('click', (event) => {
  const button = event.target.closest('.agent-switch [data-agent-value]');
  if (!button) return;
  setAgentPanel(button.dataset.agentValue);
  syncPanelVisibility(true);
});
// 形态控件只有工具栏一处，但 aria-pressed 仍统一由事件对齐：形态也可能被 Esc 之外的路径改写。
const syncModeSwitch = (value) => {
  for (const button of document.querySelectorAll('.mode-switch [data-mode-value]')) {
    button.setAttribute('aria-pressed', String(button.dataset.modeValue === value));
  }
  syncModeIndicator();
};
document.addEventListener('inkleaf:view-mode', ({ detail }) => {
  syncModeSwitch(detail.value);
  // 焦点随形态走：进控制台落到列表首项（空态落侧栏容器），回文档还给编辑器；
  // 否则焦点留在被隐藏的按钮上，键盘用户下一步找不到落点。
  if (detail.value === 'console') {
    const target = document.querySelector('#console-rail [data-console-task]')
      || document.querySelector('#console-rail .console-group-head')
      || $('console-rail');
    target?.focus?.({ preventScroll: true });
  } else {
    editor.focus({ preventScroll: true });
  }
});
document.addEventListener('click', (event) => {
  const button = event.target.closest('.mode-switch [data-mode-value]');
  if (!button) return;
  setViewMode(button.dataset.modeValue);
});
syncModeSwitch(getViewMode());
if (isAndroid) {
  document.querySelector('#name-dialog p').textContent = '名称用于导出新文件，不会覆盖导入的原文件。';
  $('help-body').innerHTML = '<p>点按左上角「墨」打开大纲；工具栏里可切换源码、查找替换与导出。导入 UTF-8 的 .md / .markdown / .txt（不超过 2 MB）；导出通过系统文件选择器保存新文件，不覆盖导入原件；「⋯ → 导出 HTML」生成离线单文件。</p><p class="help-small"><small>草稿自动保存在应用内，切到后台时立即保留；清除应用数据或卸载会删除草稿，请定期导出。中文输入法选词期间不重排编辑区，完成选词后可格式化、导入导出。真实设备的不同输入法仍需验证。截图粘贴会以 data URL 内嵌进文档（单张不超过 2 MB）；网络图片（仅 https）点击后加载。内容不上传云端。<a href="vendor/licenses.txt" target="_blank" rel="noopener">开源组件许可</a></small></p>';
  // mobile.js 把顶栏按钮换成 Android 文案（textContent 会替换掉图标与标签），提示同步成同一说法。
  setTip($('save'), '导出 .md', '导出 .md');
  setTip($('open'), '导入 Markdown 文件', '导入 Markdown 文件');
}

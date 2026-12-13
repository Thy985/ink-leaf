// 基础功能（k2）：代码块复制按钮、设置面板（字体/字号/主题）、阅读模式、拼写检查、
// Ctrl+P 快速切换。
//
// 设计约束（见 docs/superpowers/specs/2026-12-08-kernel-basics-design.md）：
// - 复用既有编辑器实例、块模型与渲染管线，不新建第二份解析器 / 编辑器。
// - 受控 DOM 节点在 DOMPurify 之后由 JS 挂载；复制按钮是代码块下的空兄弟节点，
//   不含文本节点（文案走 CSS ::after），readBlock 递归读到空串，不会被
//   storeDOM() 读进 Markdown 源码，也不污染 `.block-preview` 的 inner_text。
// - 不新增桥接通道：快速切换只走既有 `perform('open'|'folderOpen')` 与既有
//   `session.recentDocs` 通道；偏好只写 localStorage。

const PREF_KEYS = {
  font: 'inkstone.pref.font',
  fontSize: 'inkstone.pref.fontSize',
  spellcheck: 'inkstone.pref.spellcheck',
};

// 字体栈全部取系统字体，不随包带字体；serif 即升级前的默认观感。
export const FONT_STACKS = {
  serif: 'Georgia,"Noto Serif CJK SC","Songti SC",SimSun,serif',
  system: 'Inter,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif',
  sans: 'Inter,"PingFang SC","Microsoft YaHei",sans-serif',
  mono: '"SFMono-Regular",Consolas,"Liberation Mono",monospace',
};
export const FONT_SIZES = {
  small: '14px',
  medium: '16px',
  large: '18px',
  xlarge: '20px',
};
export const DEFAULTS = { font: 'serif', fontSize: 'medium', spellcheck: false };

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

// 从代码块 raw 取源码正文：围栏行（含语言标记）与收尾围栏都不含；缩进代码去一级缩进。
// 纯函数，不读渲染后 DOM（高亮 span / 换行差异都会污染源码）。
export function extractCodeSource(block) {
  if (!block || block.type !== 'code') return '';
  const raw = String(block.raw ?? '').replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  if (block.style === 'indented') {
    return raw.split('\n').map((line) => line.replace(/^( {4}|\t)/, '')).join('\n');
  }
  const lines = raw.split('\n');
  if (!FENCE_OPEN_RE.test(lines[0] || '')) return raw;
  let end = lines.length;
  if (end > 1 && FENCE_CLOSE_RE.test(lines[end - 1])) end -= 1;
  return lines.slice(1, end).join('\n');
}

// 文件名 / 路径模糊过滤：大小写不敏感子串匹配；空查询原样返回。
export function filterSwitchItems(items, query) {
  const list = Array.isArray(items) ? items : [];
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return list.slice();
  return list.filter((item) => `${item?.name ?? ''} ${item?.path ?? ''}`.toLowerCase().includes(q));
}

function readStorage(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeStorage(key, value) {
  try { localStorage.setItem(key, value); } catch { /* 隐私模式等场景下落盘失败不影响主流程 */ }
}

// 偏好读取：非法枚举值 / 损坏存储一律回落默认，保证老用户升级后观感不变。
export function readPrefs() {
  let font = DEFAULTS.font;
  let fontSize = DEFAULTS.fontSize;
  let spellcheck = DEFAULTS.spellcheck;
  const f = readStorage(PREF_KEYS.font);
  if (FONT_STACKS[f]) font = f;
  const s = readStorage(PREF_KEYS.fontSize);
  if (FONT_SIZES[s]) fontSize = s;
  const sp = readStorage(PREF_KEYS.spellcheck);
  if (sp === 'on') spellcheck = true;
  else if (sp === 'off') spellcheck = false;
  return { font, fontSize, spellcheck };
}

function persistPrefs(patch) {
  if (patch.font !== undefined) writeStorage(PREF_KEYS.font, patch.font);
  if (patch.fontSize !== undefined) writeStorage(PREF_KEYS.fontSize, patch.fontSize);
  if (patch.spellcheck !== undefined) writeStorage(PREF_KEYS.spellcheck, patch.spellcheck ? 'on' : 'off');
}

function basename(path) {
  const parts = String(path ?? '').split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(path ?? '');
}

function toast(message) { window.inkstoneToast?.(message); }

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      toast('代码已复制');
      return true;
    }
  } catch { /* 权限拒绝 / 非安全上下文：走回落路径 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (ok) { toast('代码已复制'); return true; }
  } catch { /* 回落也失败：如实提示 */ }
  toast('复制失败：浏览器未授权剪贴板，请手动选择代码复制');
  return false;
}

// --- DOM 装配 ---------------------------------------------------------------

let editor = null;
let source = null;
let recentDocs = [];
let reading = false;
let savedEditable = null;
let settingsDialog = null;
let switchPanel = null;
let switchInput = null;
let switchList = null;
let switchItems = [];
let switchActive = 0;
let exitBtn = null;

function applyPrefsToDocument(prefs) {
  const root = document.documentElement;
  root.style.setProperty('--extras-font', FONT_STACKS[prefs.font]);
  root.style.setProperty('--extras-font-size', FONT_SIZES[prefs.fontSize]);
  if (editor) editor.spellcheck = prefs.spellcheck;
  if (source) source.spellcheck = prefs.spellcheck;
}

function mountCopyButtons() {
  if (!editor) return;
  editor.querySelectorAll('.block.code').forEach((blockEl) => {
    if (blockEl.querySelector('.ink-copy-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ink-copy-btn';
    btn.dataset.blockId = blockEl.dataset.id;
    btn.contentEditable = 'false';
    btn.setAttribute('aria-hidden', 'true');
    btn.setAttribute('aria-label', '复制代码');
    // 按钮是块级空节点（文案由 CSS ::after 生成）：不作为预览子树，避免污染
    // `.block-preview` 的 inner_text；DOM 文本为空，readBlock 递归读到空串。
    blockEl.append(btn);
  });
}

function handleCopyClick(event) {
  const btn = event.target.closest('.ink-copy-btn');
  if (!btn) return;
  event.preventDefault();
  event.stopPropagation();
  const blocks = window.inkstone?.getBlocks?.() || [];
  const block = blocks.find((b) => b.id === btn.dataset.blockId);
  if (!block) return;
  copyText(extractCodeSource(block));
}

// 复制按钮在代码块节点上：编辑器的 mousedown 预览收敛逻辑会按 `.block-preview`
// 命中，这里在 capture 阶段先拦掉按钮点击，避免焦点/选区被改写。
function handleCopyMouseDown(event) {
  const btn = event.target.closest('.ink-copy-btn');
  if (!btn) return;
  event.preventDefault();
  event.stopPropagation();
}

function buildSettingsDialog() {
  settingsDialog = document.createElement('dialog');
  settingsDialog.id = 'extras-settings-dialog';
  settingsDialog.innerHTML = `
    <form method="dialog">
      <h2>设置</h2>
      <div class="extras-row"><label for="extras-font">字体</label>
        <select id="extras-font">
          <option value="serif">衬线（默认）</option>
          <option value="system">系统默认</option>
          <option value="sans">无衬线</option>
          <option value="mono">等宽</option>
        </select>
      </div>
      <div class="extras-row"><label for="extras-font-size">字号</label>
        <select id="extras-font-size">
          <option value="small">小</option>
          <option value="medium">中（默认）</option>
          <option value="large">大</option>
          <option value="xlarge">特大</option>
        </select>
      </div>
      <div class="extras-row"><label for="extras-theme">主题</label>
        <select id="extras-theme">
          <option value="light">浅色</option>
          <option value="dark">深色</option>
        </select>
      </div>
      <div class="extras-row"><label class="extras-check"><input type="checkbox" id="extras-spellcheck"> 拼写检查</label>
        <small>默认关闭：开启后浏览器可能把正文交给系统拼写服务。</small>
      </div>
      <div class="dialog-actions"><button type="button" class="primary" value="close">关闭</button></div>
    </form>`;
  document.body.append(settingsDialog);

  const prefs = readPrefs();
  const fontSel = settingsDialog.querySelector('#extras-font');
  const sizeSel = settingsDialog.querySelector('#extras-font-size');
  const themeSel = settingsDialog.querySelector('#extras-theme');
  const spellEl = settingsDialog.querySelector('#extras-spellcheck');
  fontSel.value = prefs.font;
  sizeSel.value = prefs.fontSize;
  spellEl.checked = prefs.spellcheck;

  const syncTheme = () => {
    themeSel.value = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  };
  settingsDialog.addEventListener('open', syncTheme);

  fontSel.addEventListener('change', () => {
    const next = readPrefs();
    next.font = fontSel.value;
    persistPrefs(next);
    applyPrefsToDocument(next);
  });
  sizeSel.addEventListener('change', () => {
    const next = readPrefs();
    next.fontSize = sizeSel.value;
    persistPrefs(next);
    applyPrefsToDocument(next);
  });
  spellEl.addEventListener('change', () => {
    const next = readPrefs();
    next.spellcheck = spellEl.checked;
    persistPrefs(next);
    applyPrefsToDocument(next);
  });
  // 主题复用既有实现（#theme-toggle 走 app.js 的 setTheme 与 inkstone.theme 存储），
  // 面板不另写主题持久化；只在所选与当前不一致时点一次既有开关。
  themeSel.addEventListener('change', () => {
    const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    if (themeSel.value !== current) document.getElementById('theme-toggle')?.click();
  });
  return { open: () => { syncTheme(); settingsDialog.showModal(); } };
}

function setReading(on) {
  if (on === reading) return;
  reading = on;
  if (on) {
    savedEditable = { editable: editor.contentEditable, readonly: source.readOnly };
    editor.contentEditable = 'false';
    source.readOnly = true;
    document.body.classList.add('reading-mode');
    exitBtn.hidden = false;
  } else {
    document.body.classList.remove('reading-mode');
    exitBtn.hidden = true;
    if (savedEditable) {
      editor.contentEditable = savedEditable.editable;
      source.readOnly = savedEditable.readonly;
    }
    savedEditable = null;
  }
}

function collectSwitchItems() {
  const items = [];
  const filename = window.inkstoneGetFilename?.() || '未命名.md';
  items.push({ kind: 'draft', name: filename, path: '', current: true });
  for (const doc of recentDocs) {
    if (doc?.path) items.push({ kind: 'recent', name: basename(doc.path), path: doc.path });
  }
  // 已导入文件夹文档：读既有文件夹树 DOM（#folder-tree 由 app.js 渲染）。
  document.querySelectorAll('#folder-tree .folder-doc .doc-name').forEach((btn) => {
    const path = btn.title || '';
    if (path) items.push({ kind: 'folder', name: btn.textContent || basename(path), path });
  });
  // Web 端无目录模型：退化为本地草稿枚举（按文档分键的 localStorage 草稿）。
  if (!window.desktop) {
    try {
      for (const key of Object.keys(localStorage)) {
        const match = /\.web:(.+)$/.exec(key);
        if (match && !items.some((item) => item.path === key)) {
          items.push({ kind: 'draft', name: match[1], path: key });
        }
      }
    } catch { /* 枚举失败不阻塞面板 */ }
  }
  return items;
}

function renderSwitchList() {
  switchList.replaceChildren();
  const filtered = filterSwitchItems(switchItems, switchInput.value);
  if (!filtered.length) {
    const empty = document.createElement('li');
    empty.className = 'extras-switch-empty';
    empty.textContent = window.desktop ? '没有匹配的文档' : '只有当前草稿（网页版无目录模型）';
    switchList.append(empty);
    return;
  }
  switchActive = Math.min(switchActive, filtered.length - 1);
  filtered.forEach((item, index) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'extras-switch-item' + (index === switchActive ? ' active' : '');
    btn.dataset.index = String(index);
    const name = document.createElement('span');
    name.className = 'extras-switch-name';
    name.textContent = item.name;
    const path = document.createElement('span');
    path.className = 'extras-switch-path';
    path.textContent = item.current ? '当前草稿' : item.path;
    btn.append(name, path);
    btn.addEventListener('click', () => { switchActive = index; openSwitchItem(item); });
    li.append(btn);
    switchList.append(li);
  });
}

function openSwitchItem(item) {
  closeSwitch();
  if (item.current) return;
  if (item.kind === 'recent') {
    window.inkstoneRunDesktop?.('open', { path: item.path });
  } else if (item.kind === 'folder') {
    const folder = window.inkstone.getFolderRoot?.() || null;
    window.inkstoneRunDesktop?.('folderOpen', { folder, path: item.path });
  } else if (item.kind === 'draft' && item.path) {
    loadWebDraft(item);
  }
}

function loadWebDraft(item) {
  let data;
  try { data = JSON.parse(localStorage.getItem(item.path)); } catch { toast('草稿读取失败'); return; }
  if (typeof data?.text !== 'string') { toast('草稿内容不可用'); return; }
  const total = window.inkstone.getMarkdown().length;
  // 既有 applyPatch 通道走 replace 流水（快照 + 撤销 + 渲染）；只恢复正文，文件名保持当前值。
  window.inkstoneView?.applyPatch({ start: 0, end: total, value: data.text });
  toast('已恢复草稿（文件名保持当前值）');
}

function openSwitch() {
  switchItems = collectSwitchItems();
  switchActive = 0;
  switchInput.value = '';
  renderSwitchList();
  switchPanel.hidden = false;
  switchInput.focus();
}
function closeSwitch() { switchPanel.hidden = true; }
function toggleSwitch() { switchPanel.hidden ? openSwitch() : closeSwitch(); }

function buildSwitchPanel() {
  switchPanel = document.createElement('div');
  switchPanel.id = 'extras-switch-panel';
  switchPanel.className = 'extras-switch-panel';
  switchPanel.hidden = true;
  switchPanel.innerHTML = `
    <input type="search" id="extras-switch-input" placeholder="按文件名或路径过滤…" aria-label="过滤要切换的文档" autocomplete="off">
    <ul id="extras-switch-list" class="extras-switch-list"></ul>`;
  document.body.append(switchPanel);
  switchInput = switchPanel.querySelector('#extras-switch-input');
  switchList = switchPanel.querySelector('#extras-switch-list');

  switchInput.addEventListener('input', () => { switchActive = 0; renderSwitchList(); });
  switchInput.addEventListener('keydown', (event) => {
    const items = switchList.querySelectorAll('.extras-switch-item');
    if (event.key === 'ArrowDown') { event.preventDefault(); switchActive = Math.min(switchActive + 1, items.length - 1); paintActive(items); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); switchActive = Math.max(switchActive - 1, 0); paintActive(items); }
    else if (event.key === 'Enter') { event.preventDefault(); const btn = items[switchActive]; if (btn) btn.click(); }
    else if (event.key === 'Escape') { event.preventDefault(); closeSwitch(); }
  });
}

function paintActive(items) {
  items.forEach((btn, index) => btn.classList.toggle('active', index === switchActive));
}

function buildEntries() {
  const actions = document.querySelector('.file-actions');
  if (!actions) return;
  const settingsBtn = document.createElement('button');
  settingsBtn.type = 'button';
  settingsBtn.id = 'extras-settings-btn';
  settingsBtn.title = '字体、字号、主题与拼写检查';
  settingsBtn.textContent = '设置';
  actions.append(settingsBtn);

  const readBtn = document.createElement('button');
  readBtn.type = 'button';
  readBtn.id = 'extras-read-btn';
  readBtn.title = '阅读模式：只读渲染，隐藏编辑动作（Esc 退出）';
  readBtn.setAttribute('aria-pressed', 'false');
  readBtn.textContent = '阅读';
  actions.append(readBtn);

  exitBtn = document.createElement('button');
  exitBtn.type = 'button';
  exitBtn.id = 'extras-read-exit';
  exitBtn.hidden = true;
  exitBtn.title = '退出阅读模式（Esc）';
  exitBtn.textContent = '退出阅读';
  document.body.append(exitBtn);

  const settings = buildSettingsDialog();
  settingsBtn.addEventListener('click', () => settings.open());
  readBtn.addEventListener('click', () => { setReading(!reading); readBtn.setAttribute('aria-pressed', String(reading)); });
  exitBtn.addEventListener('click', () => { setReading(false); readBtn.setAttribute('aria-pressed', 'false'); });
}

function boot() {
  editor = document.getElementById('editor');
  source = document.getElementById('source');
  if (!editor || !source) return;

  // 截留既有 perform 结果里的 session.recentDocs（既有通道，不新增读取接口）。
  const origInstall = window.inkstoneInstallNativeDocument;
  window.inkstoneInstallNativeDocument = (result, action) => {
    if (result?.session?.recentDocs) recentDocs = result.session.recentDocs;
    return origInstall?.(result, action);
  };

  const prefs = readPrefs();
  applyPrefsToDocument(prefs);

  buildEntries();
  buildSwitchPanel();

  if (window.inkstoneView?.subscribe) {
    window.inkstoneView.subscribe(() => mountCopyButtons());
  }
  mountCopyButtons();

  document.addEventListener('mousedown', handleCopyMouseDown, true);
  document.addEventListener('click', handleCopyClick);

  document.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'p') {
      event.preventDefault();
      toggleSwitch();
    }
  });

  // 阅读态 / 切换面板的 Esc 用 capture 阶段先于 app.js 的 Esc 链路处理。
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return;
    if (!switchPanel.hidden) { closeSwitch(); event.preventDefault(); event.stopPropagation(); return; }
    if (reading) { setReading(false); const btn = document.getElementById('extras-read-btn'); btn?.setAttribute('aria-pressed', 'false'); event.preventDefault(); event.stopPropagation(); }
  }, true);
}

export function initEditorExtras() {
  if (typeof document === 'undefined') return;
  try { boot(); } catch (error) { console.error('基础功能模块初始化失败（已隔离）', error); }
}

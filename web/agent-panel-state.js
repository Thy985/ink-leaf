// Agent 面板的视图态（hidden / right / left）与停靠形态（docked / floating / drawer）。
// 独立于 app.js 与 ai.js：两边都只经这里读写，面板开关不再有第二处写入。
// PR #61 的 F1（草稿写入分叉）是同一类问题——同一状态的写入点必须唯一。

export const AGENT_PANEL_VALUES = Object.freeze(['hidden', 'right', 'left']);
// 抽屉仍按视口宽度判定；停靠不再有视口阈值——见 DOCK_MIN_MAIN。
export const DOCK_BREAKPOINTS = Object.freeze({ drawer: 900 });
// 停靠后 main 的最小宽度。条目 20 实测（docs/measurements/2026-12-05-dock-threshold.md）：
// 文档栏 = min(main − 60, 780)，main ≥ 598 ⇔ 文档栏 ≥ 538px ≈ 每行 31 个中文字（中文舒适区下沿）。
// 侧栏 242px 时等价于视口 ≥ 1180（与 17A 初值一致，也满足桌面 e2e 默认窗宽 1200 的硬约束）；
// 侧栏收起时等价于 ≥ 938——同一个视口宽度，侧栏开合会得到不同结论，所以不能写死视口阈值。
export const DOCK_MIN_MAIN = 598;
// 面板宽度以 CSS 的 --agent-w 为唯一来源；读不到时退回 340（样式未加载完的启动瞬间）。
const FALLBACK_PANEL_WIDTH = 340;
const panelWidth = () => {
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--agent-w'));
  return Number.isFinite(value) && value > 0 ? value : FALLBACK_PANEL_WIDTH;
};
// 侧栏收起（body.no-sidebar）或窄屏隐藏时 display:none，记 0。
const sidebarWidth = () => {
  const el = document.querySelector('.sidebar');
  if (!el || getComputedStyle(el).display === 'none') return 0;
  return el.getBoundingClientRect().width;
};

const PANEL_KEY = 'inkstone.agentPanel';
const HINT_KEY = 'inkstone.drawerHint';
const MODE_KEY = 'inkstone.viewMode';

// 条目 25：悬浮态面板从正文滚动区顶边开始——顶栏、工具栏、查找条、帮助条一律不盖。
// 实测（1100 悬浮、侧栏 206）：面板 top:74 与工具栏 74–142 完全重叠，「⋯」「查找」「源文」
// 「沉浸写作」与查找条关闭按钮的命中测试全为 false（Playwright 真实点击被面板拦截）。
// 工具栏高度按档位变（57 / 68 / 72 / 112，触屏两行），写死常量必然错，所以运行时实测
// .paper-scroll 的顶边写进 CSS 变量，CSS 只读变量——与面板宽读 --agent-w 同一个道理。
const FALLBACK_FLOAT_TOP = 74;
const floatTop = () => {
  const paper = document.querySelector('.paper-scroll');
  if (!paper) return FALLBACK_FLOAT_TOP;
  const rect = paper.getBoundingClientRect();
  // 正文区被隐藏或样式未就绪时 rect 全 0：退回顶栏高度，宁可少让一点也不能盖住顶栏按钮。
  return rect.width > 0 && rect.height > 0 ? Math.round(rect.top) : FALLBACK_FLOAT_TOP;
};

function syncAgentFloatTop() {
  document.documentElement.style.setProperty('--agent-float-top', `${floatTop()}px`);
}

// 隐私模式或禁用存储时 sessionStorage 会抛错；面板仍可切换，只是不记忆。
// 导出给 ai.js 用：控制台的组折叠状态也走这里，sessionStorage 的包装只保留一份。
export function readSession(key) { try { return sessionStorage.getItem(key); } catch { return null; } }
export function writeSession(key, value) {
  try { if (value === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, value); } catch { /* 不记忆 */ }
}

export function getAgentPanel() {
  const value = document.body.dataset.agent;
  return AGENT_PANEL_VALUES.includes(value) ? value : 'hidden';
}

export function rememberedAgentPanel() {
  const value = readSession(PANEL_KEY);
  return value !== 'hidden' && AGENT_PANEL_VALUES.includes(value) ? value : null;
}

export function setAgentPanel(value) {
  // 非法值直接抛：静默当成 hidden 会让「按了没反应」查不出原因。
  if (!AGENT_PANEL_VALUES.includes(value)) throw new Error(`未知的面板位置：${value}`);
  document.body.dataset.agent = value;
  // 收起态窄条只在悬浮档成立：面板关掉、或退到停靠 / 抽屉时一并展开复位，
  // 避免窄条状态挂在不适用的形态上（条目 25 方案 ③）。
  if (value === 'hidden' || getAgentDock() !== 'floating') setAgentCollapsed(false);
  // hidden 不覆盖记忆：再次打开回到上次的位置。
  if (value !== 'hidden') writeSession(PANEL_KEY, value);
  // 入口控件的 aria-pressed 只在这一个事件里对齐，不管是按钮、菜单还是返回键改的。
  document.dispatchEvent(new CustomEvent('inkleaf:agent-panel', { detail: { value } }));
  maybeHintDrawer();
}

export function toggleAgentPanel() {
  setAgentPanel(getAgentPanel() === 'hidden' ? (rememberedAgentPanel() || 'right') : 'hidden');
}

export function restoreAgentPanel() {
  setAgentPanel(rememberedAgentPanel() || 'hidden');
}

export function getAgentDock() {
  const width = window.innerWidth;
  if (width < DOCK_BREAKPOINTS.drawer) return 'drawer';
  // 按文档栏可用宽度判定，而不是视口宽度：面板与侧栏都从视口里扣掉，剩下多少才决定可读性
  // （与条目 19「按容器宽度而非视口宽度」同一教训）。
  return width - panelWidth() - sidebarWidth() >= DOCK_MIN_MAIN ? 'docked' : 'floating';
}

let dockWatched = false;
let drawerHint = null;

export function syncAgentDock({ onDrawer } = {}) {
  if (onDrawer) drawerHint = onDrawer;
  const apply = () => {
    const dock = getAgentDock();
    const changed = document.body.dataset.dock !== dock;
    document.body.dataset.dock = dock;
    // 窄条只在悬浮档成立：退到停靠 / 抽屉时复位展开。
    if (dock !== 'floating') setAgentCollapsed(false);
    // 悬浮态的顶边与停靠形态无关，但两者的成因（视口、侧栏开合）高度重合，放在一起判省一次监听。
    syncAgentFloatTop();
    // 形态名（并排 / 抽屉 / 靠左）要跟着 dock 走：抽屉态不能再标「并排」。
    document.dispatchEvent(new CustomEvent('inkleaf:dock', { detail: { dock } }));
    if (changed) maybeHintDrawer();
  };
  // 判定依赖视口、面板宽度与侧栏宽度三者，两条 matchMedia 断点覆盖不了侧栏开合：
  // 视口变化（含侧栏三档宽度切换）与 body 的 class 变化都要重新判定。
  // 阈值仍只在 JS 这一处定义：CSS 全部按 data-dock 写属性选择器，不写数值断点，否则阈值就有两份。
  if (!dockWatched) {
    dockWatched = true;
    window.addEventListener('resize', apply);
    // 侧栏开合由 app.js / mobile.js 写 body 的 class（no-sidebar / mobile-outline），这里只观察不写入。
    // 只盯 class：apply 自己写的是 data-dock，不会自触发。
    new MutationObserver(apply).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    // 工具栏分档换行、查找条与帮助条开关都会移动正文顶边，而这三者既不触发 resize 也不改 body 的 class。
    // 正文区是 flex:1，前面的兄弟一变高它就变矮，所以盯它的尺寸变化即可覆盖全部成因；
    // ResizeObserver 本身按帧合批，不会像逐属性监听那样每帧强制同步布局。
    const paper = document.querySelector('.paper-scroll');
    if (paper && typeof ResizeObserver === 'function') new ResizeObserver(syncAgentFloatTop).observe(paper);
  }
  apply();
}

// 抽屉提示每会话一次：只在面板确实可见、且当前就是抽屉时才出，隐藏状态下变窄不打扰。
function maybeHintDrawer() {
  if (document.body.dataset.dock !== 'drawer' || getAgentPanel() === 'hidden' || readSession(HINT_KEY)) return;
  writeSession(HINT_KEY, '1');
  drawerHint?.();
}

// 工作形态（阶段 1 切片 1）：ide = 以文档为主，console = 以任务为主。
// 与面板位置（data-agent）、停靠形态（data-dock）正交：这里只写 data-mode，不碰另两个值。
// 缺省即 ide，且**不写** data-mode="ide"——既有 CSS 与契约用例都在无属性下跑，
// 默认值落成属性会让「未切形态」与「显式切回 ide」在 DOM 上不可区分，回归面也白白变大。
export const VIEW_MODES = Object.freeze(['ide', 'console']);

export function getViewMode() {
  return document.body.dataset.mode === 'console' ? 'console' : 'ide';
}

export function rememberedViewMode() {
  return readSession(MODE_KEY) === 'console' ? 'console' : 'ide';
}

export function setViewMode(value) {
  if (!VIEW_MODES.includes(value)) throw new Error(`未知的形态：${value}`);
  if (value === 'console') document.body.dataset.mode = 'console';
  else delete document.body.dataset.mode;
  writeSession(MODE_KEY, value);
  // 控制台会隐藏侧栏，侧栏宽度是停靠判定的输入之一（条目 20），所以形态一变就要重算。
  // 走同一个 syncAgentDock 而不是自己写 data-dock：写入点仍然只有一处。
  syncAgentDock();
  document.dispatchEvent(new CustomEvent('inkleaf:view-mode', { detail: { value } }));
}

export function toggleViewMode() {
  setViewMode(getViewMode() === 'console' ? 'ide' : 'console');
}

export function restoreViewMode() {
  setViewMode(rememberedViewMode());
}

// 条目 25 方案 ③：悬浮态可收成一条窄轨，展开时才遮正文。折叠只是渲染层的 body class，
// 不写桥接、不持久化（重启回到展开，避免窄条一直收着把面板藏没了）。
let agentCollapsed = false;

export function getAgentCollapsed() {
  return agentCollapsed;
}

export function setAgentCollapsed(value) {
  agentCollapsed = Boolean(value);
  document.body.classList.toggle('agent-collapsed', agentCollapsed);
  document.dispatchEvent(new CustomEvent('inkleaf:agent-collapsed', { detail: { collapsed: agentCollapsed } }));
}

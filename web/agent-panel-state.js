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

// 隐私模式或禁用存储时 sessionStorage 会抛错；面板仍可切换，只是不记忆。
function read(key) { try { return sessionStorage.getItem(key); } catch { return null; } }
function write(key, value) {
  try { if (value === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, value); } catch { /* 不记忆 */ }
}

export function getAgentPanel() {
  const value = document.body.dataset.agent;
  return AGENT_PANEL_VALUES.includes(value) ? value : 'hidden';
}

export function rememberedAgentPanel() {
  const value = read(PANEL_KEY);
  return value !== 'hidden' && AGENT_PANEL_VALUES.includes(value) ? value : null;
}

export function setAgentPanel(value) {
  // 非法值直接抛：静默当成 hidden 会让「按了没反应」查不出原因。
  if (!AGENT_PANEL_VALUES.includes(value)) throw new Error(`未知的面板位置：${value}`);
  document.body.dataset.agent = value;
  // hidden 不覆盖记忆：再次打开回到上次的位置。
  if (value !== 'hidden') write(PANEL_KEY, value);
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
  }
  apply();
}

// 抽屉提示每会话一次：只在面板确实可见、且当前就是抽屉时才出，隐藏状态下变窄不打扰。
function maybeHintDrawer() {
  if (document.body.dataset.dock !== 'drawer' || getAgentPanel() === 'hidden' || read(HINT_KEY)) return;
  write(HINT_KEY, '1');
  drawerHint?.();
}

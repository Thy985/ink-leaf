// Agent 面板的视图态（hidden / right / left）与停靠形态（docked / floating / drawer）。
// 独立于 app.js 与 ai.js：两边都只经这里读写，面板开关不再有第二处写入。
// PR #61 的 F1（草稿写入分叉）是同一类问题——同一状态的写入点必须唯一。

export const AGENT_PANEL_VALUES = Object.freeze(['hidden', 'right', 'left']);
// 停靠阈值是初值，条目 20 测量后校准，只改这里。
// docked 不得高于桌面 e2e 的默认窗宽 1200：悬浮形态会盖住编辑区，
// 「面板打开时为内容区让位」的 e2e 断言在悬浮下不成立。
export const DOCK_BREAKPOINTS = Object.freeze({ docked: 1180, drawer: 900 });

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
  return width >= DOCK_BREAKPOINTS.docked ? 'docked' : width >= DOCK_BREAKPOINTS.drawer ? 'floating' : 'drawer';
}

let dockQueries = null;
let drawerHint = null;

export function syncAgentDock({ onDrawer } = {}) {
  if (onDrawer) drawerHint = onDrawer;
  const apply = () => {
    const dock = getAgentDock();
    const changed = document.body.dataset.dock !== dock;
    document.body.dataset.dock = dock;
    if (changed) maybeHintDrawer();
  };
  // 阈值只在 JS 这一处定义：CSS 全部按 data-dock 写属性选择器，不写数值断点，否则阈值就有两份。
  if (!dockQueries) {
    const { docked, drawer } = DOCK_BREAKPOINTS;
    dockQueries = [matchMedia(`(min-width: ${docked}px)`), matchMedia(`(min-width: ${drawer}px)`)];
    dockQueries.forEach((query) => query.addEventListener('change', apply));
  }
  apply();
}

// 抽屉提示每会话一次：只在面板确实可见、且当前就是抽屉时才出，隐藏状态下变窄不打扰。
function maybeHintDrawer() {
  if (document.body.dataset.dock !== 'drawer' || getAgentPanel() === 'hidden' || read(HINT_KEY)) return;
  write(HINT_KEY, '1');
  drawerHint?.();
}

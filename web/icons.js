'use strict';
// 2026-12-19（D7）：界面图标集。全部内联 SVG（16×16，stroke=currentColor），不引外部图标库：
// 离线优先、CSP 无外链，颜色/明暗主题靠 currentColor 自动跟随。新增图标只往这里加一条。
const ICON_BODIES = {
  undo: '<path d="M4 6.5h6a3.5 3.5 0 0 1 0 7H6.5"/><path d="M6.8 3.5 3.8 6.5l3 3"/>',
  redo: '<path d="M12 6.5H6a3.5 3.5 0 0 0 0 7h3.5"/><path d="M9.2 3.5l3 3-3 3"/>',
  h1: '<path d="M2.5 4v8M7.5 4v8M2.5 8h5"/><path d="M10.6 6.2 12.4 4.6V12"/>',
  h2: '<path d="M2.5 4v8M7.5 4v8M2.5 8h5"/><path d="M10.4 6.4c.2-.9.9-1.5 1.8-1.5 1.1 0 1.9.7 1.9 1.7 0 .7-.4 1.3-1.1 1.9l-2.5 2.2h3.8"/>',
  bold: '<path d="M4.5 3.5h4a2.2 2.2 0 0 1 0 4.5h-4zM4.5 8h4.6a2.25 2.25 0 0 1 0 4.5H4.5z"/>',
  italic: '<path d="M6.5 3.5h4M5.5 12.5h4M9.3 3.5 7 12.5"/>',
  strike: '<path d="M3.5 8h9"/><path d="M11 5.3c-.5-1-1.6-1.6-2.9-1.6-1.6 0-2.8.9-2.8 2.1 0 .6.3 1.1.8 1.4M5 10.5c.5 1 1.6 1.7 3 1.7 1.6 0 2.8-.9 2.8-2.1 0-.5-.2-.9-.5-1.3"/>',
  list: '<path d="M6 4h7M6 8h7M6 12h7"/><circle cx="3" cy="4" r="1" fill="currentColor" stroke="none"/><circle cx="3" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="3" cy="12" r="1" fill="currentColor" stroke="none"/>',
  ordered: '<path d="M2.6 5.6 3.8 4.6v3M2.2 10.1c.2-.5.7-.8 1.2-.8.6 0 1.1.4 1.1.9 0 .4-.2.7-.7 1.1l-1.3.9h2.1"/><path d="M6.5 4h7M6.5 8h7M6.5 12h7"/>',
  task: '<rect x="2.5" y="3" width="11" height="10" rx="2"/><path d="M5.6 8.2 7.3 9.9 10.5 6.4"/>',
  quote: '<path d="M6.5 5.2c-2 .5-3 1.9-3 3.9V11h3V8.2H4.9c.1-1 .6-1.7 1.6-2.1zM12.5 5.2c-2 .5-3 1.9-3 3.9V11h3V8.2h-1.6c.1-1 .6-1.7 1.6-2.1z"/>',
  code: '<path d="M5.5 4 2.5 8l3 4M10.5 4l3 4-3 4"/>',
  link: '<path d="M6.6 9.4 9.4 6.6"/><path d="M5.3 8.2 3.9 9.6a2.05 2.05 0 0 0 2.9 2.9l1.4-1.4M10.7 7.8l1.4-1.4a2.05 2.05 0 0 0-2.9-2.9L7.8 4.9"/>',
  outdent: '<path d="M8 4h5.5M8 8h5.5M8 12h5.5"/><path d="M6 8H2.5M4.5 6 2.5 8l2 2"/>',
  indent: '<path d="M8 4h5.5M8 8h5.5M8 12h5.5"/><path d="M2.5 8H6M4 6l2 2-2 2"/>',
  table: '<rect x="2.5" y="3.5" width="11" height="9" rx="1"/><path d="M2.5 6.5h11M2.5 9.5h11M6.5 3.5v9M10 3.5v9"/>',
  hr: '<path d="M3 8h10"/><path d="M3 6v4M13 6v4"/>',
  math: '<path d="M12 4.5H4.5l3.8 3.5-3.8 3.5H12"/>',
  html: '<path d="M5.5 5 2.5 8l3 3M10.5 5l3 3-3 3M9 3.5 7 12.5"/>',
  more: '<circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none"/>',
  focus: '<path d="M2.5 6V3.5c0-.6.4-1 1-1H6M10 2.5h2.5c.6 0 1 .4 1 1V6M13.5 10v2.5c0 .6-.4 1-1 1H10M6 13.5H3.5c-.6 0-1-.4-1-1V10"/>',
  find: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2 13.5 13.5"/>',
  source: '<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3M6 8h4M6 10.5h4"/>',
  'chevron-up': '<path d="M4 10l4-4 4 4"/>',
  'chevron-down': '<path d="M4 6l4 4 4-4"/>',
  'chevron-right': '<path d="M6 4l4 4-4 4"/>',
  pencil: '<path d="M3 13l.8-3 6.8-6.8 2.2 2.2L6 12.2z"/><path d="M9.4 4.4l2.2 2.2"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.6-3.7"/><path d="M13 3.2v2.7h-2.7"/>',
  'file-plus': '<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3M8 8v3.4M6.3 9.7h3.4"/>',
  'folder-open': '<path d="M2.5 12.5v-8c0-.6.4-1 1-1h2.6l1.5 1.5h4.4c.6 0 1 .4 1 1v1"/><path d="M2.5 12.5 4.2 7h10l-1.7 5.5z"/>',
  save: '<path d="M3 2.5h8.2L13 4.3V13.5H3z"/><path d="M5.3 2.5v4h5v-4M5.3 13.5v-4h5.4v4"/>',
  folder: '<path d="M2.5 4.2c0-.7.5-1.2 1.2-1.2h2.6l1.5 1.6h4.5c.7 0 1.2.5 1.2 1.2v5.8c0 .7-.5 1.2-1.2 1.2H3.7c-.7 0-1.2-.5-1.2-1.2z"/>',
  'folder-plus': '<path d="M2.5 4.2c0-.7.5-1.2 1.2-1.2h2.6l1.5 1.6h4.5c.7 0 1.2.5 1.2 1.2v5.8c0 .7-.5 1.2-1.2 1.2H3.7c-.7 0-1.2-.5-1.2-1.2z"/><path d="M8 7v3.2M6.4 8.6h3.2"/>',
  outline: '<path d="M3 4.5h10M3 8h10M3 11.5h6.5"/>',
  workspace: '<circle cx="3.5" cy="4" r="1.4"/><circle cx="3.5" cy="12" r="1.4"/><circle cx="12.5" cy="8" r="1.4"/><path d="M4.7 4.7 11.2 7.3M4.7 11.3 11.2 8.7"/>',
  'panel-left': '<rect x="2.5" y="3" width="11" height="10" rx="1.5"/><path d="M6 3v10"/>',
  // 2026-12-19（WP4/D7）：AI 面板与选区输入。仍是内联 SVG，无外部依赖。
  'chevron-left': '<path d="M10 4 6 8l4 4"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
  send: '<path d="M2.5 8 13.5 2.8 10.4 13.2 7.9 9.2 2.5 8z"/><path d="M7.9 9.2 13.5 2.8"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1.2" fill="currentColor" stroke="none"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  // 2026-12-20（WP4.1）：面板头部（历史 / 权限 / 布局）与菜单。
  history: '<path d="M2.8 8a5.2 5.2 0 1 0 1.5-3.7"/><path d="M2.4 4.2v2.6h2.6"/><path d="M8 5v3.2l2.1 1.2"/>',
  shield: '<path d="M8 2.2 13 4v3.7c0 3-2 5.2-5 6.1-3-.9-5-3.1-5-6.1V4z"/><path d="M5.9 8.1 7.4 9.6 10.3 6.5"/>',
  zap: '<path d="M8.8 2.2 3.8 8.8h3.7L7.2 13.8l5-6.6H8.5z"/>',
  message: '<path d="M2.8 3.2h10.4v7.6H7.2l-2.8 2.2v-2.2H2.8z"/>',
};

export const ICON_NAMES = Object.freeze(Object.keys(ICON_BODIES));

// aria-hidden：图标是可见文字/aria-label 的装饰副本，读屏名称由按钮本身承担。
export function iconSvg(name) {
  const body = ICON_BODIES[name];
  if (!body) return '';
  return `<svg class="btn-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}
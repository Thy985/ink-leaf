// Shared editor stays platform-independent; only this adapter knows the Android bridge.
export const isAndroid = typeof window.InkLeafAndroid?.postMessage === 'function';
export const compactViewport = '(max-width: 640px), (max-width: 960px) and (max-height: 480px)';
// 窄桌面（641–899px）：还没进触屏两行布局，但侧栏放不下并排——大纲退成可开关的浮层抽屉，
// 复用同一个 scrim / Esc / 点空白关闭路径。上界对齐停靠抽屉阈值 900（agent-panel-state.js）。
export const narrowViewport = '(min-width: 641px) and (max-width: 899px)';
const pending = new Map();
let sequence = 0;
window.addEventListener('inkleaf-native-result', ({ detail }) => {
  if (!detail || typeof detail.id !== 'string') return;
  const request = pending.get(detail.id);
  if (!request) return;
  pending.delete(detail.id);
  if (detail.error) request.reject(new Error(detail.error));
  else request.resolve(detail);
});
export function nativeFile(action, payload = {}) {
  if (!isAndroid || !['open', 'export'].includes(action)) return Promise.reject(new Error('系统文件接口不可用'));
  if (pending.size) return Promise.reject(new Error('请先完成当前文件操作'));
  const id = `file-${++sequence}`;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try { window.InkLeafAndroid.postMessage(JSON.stringify({ ...payload, id, action })); }
    catch (error) { pending.delete(id); reject(error); }
  });
}

export function installMobileUI() {
  const root = document.documentElement;
  const toggle = document.getElementById('sidebar-toggle');
  const scrim = document.getElementById('outline-scrim');
  const mobile = matchMedia(compactViewport);
  const narrow = matchMedia(narrowViewport);
  const closeOutline = () => {
    document.body.classList.remove('mobile-outline', 'outline-drawer');
    toggle.setAttribute('aria-expanded', String(!mobile.matches && !narrow.matches && !document.body.classList.contains('no-sidebar')));
  };
  scrim.addEventListener('click', closeOutline);
  document.getElementById('outline').addEventListener('click', event => {
    if ((mobile.matches || narrow.matches) && event.target.closest('button')) closeOutline();
  });
  mobile.addEventListener('change', closeOutline);
  narrow.addEventListener('change', closeOutline);
  closeOutline();
  let frame;
  const resize = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const viewport = window.visualViewport;
      // Do not relayout during pinch zoom; keep magnification accessible.
      if (viewport && viewport.scale !== 1) return;
      root.style.setProperty('--app-height', `${viewport?.height || window.innerHeight}px`);
      root.style.setProperty('--viewport-top', `${viewport?.offsetTop || 0}px`);
    });
  };
  window.visualViewport?.addEventListener('resize', resize);
  window.visualViewport?.addEventListener('scroll', resize);
  window.addEventListener('resize', resize);
  new ResizeObserver(resize).observe(document.querySelector('.topbar'));
  resize();
  window.addEventListener('inkleaf-back', event => {
    // 抽屉态的 Agent 面板盖住整个视口，返回键第一件事是关它；复用面板自己的关闭按钮，不另写一条开关路径。
    // 按实际可见性判断而不是 data-agent：严格沉浸下面板被 CSS 隐藏但状态位不变，否则返回键会被看不见的面板吃掉。
    const agentPanel = document.getElementById('ai-panel');
    const agentDrawerOpen = !!agentPanel && !agentPanel.hidden && agentPanel.getClientRects().length > 0 && document.body.dataset.dock === 'drawer';
    const outlineOpen = document.body.classList.contains('mobile-outline') || document.body.classList.contains('outline-drawer');
    const handled = agentDrawerOpen || outlineOpen || document.querySelector('dialog[open]') || !document.getElementById('find-panel').hidden || document.body.classList.contains('focus-mode');
    if (handled) event.preventDefault();
    if (agentDrawerOpen) document.querySelector('#ai-panel .ai-panel-close')?.click();
    else if (outlineOpen) closeOutline();
    else if (document.querySelector('dialog[open]')) document.querySelector('dialog[open]').close('cancel');
    else if (!document.getElementById('find-panel').hidden) document.getElementById('find-close').click();
    else if (document.body.classList.contains('focus-mode')) document.getElementById('exit-focus').click();
    else document.activeElement?.blur();
  });
  if (isAndroid) {
    document.body.classList.add('android');
    document.getElementById('save').textContent = '导出 .md';
    document.getElementById('open').textContent = '导入';
    document.querySelector('.edition').textContent = 'ANDROID · 本地离线';
    document.querySelector('.mvp').textContent = 'Android 适配预览';
  }
}

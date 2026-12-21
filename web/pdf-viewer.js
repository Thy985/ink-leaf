// 内置 PDF 预览：只读查看。翻页、缩放、文本选中复制；不写盘、不联网、不激活 PDF 内的链接与脚本。
import { getDocument, GlobalWorkerOptions, TextLayer } from './vendor/pdf/pdf.min.mjs';

const asset = (relative) => new URL(relative, import.meta.url).href;
GlobalWorkerOptions.workerSrc = asset('./vendor/pdf/pdf.worker.min.mjs');

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const MAX_CANVAS_SIDE = 8192;
// 视口外保留渲染的页数：留一点余量，滚动时不至于每翻一页都重画。
const KEEP_PAGES = 2;

const $ = (id) => document.getElementById(id);
const scroller = $('scroller');
const pagesHost = $('pages');
const state = { doc: null, filename: '', zoom: 1, pages: [], visible: new Set(), current: 1, error: '' };
let observer = null;
// 保存加载任务，窗口关闭 / 整页卸载时显式释放 worker 与字体缓存，而不是等进程回收。
let loadingTask = null;
window.addEventListener('pagehide', () => { try { loadingTask?.destroy(); } catch { /* 已释放 */ } });

function setStatus(text) { $('viewer-status').textContent = text; }
function showMessage(text) {
  state.error = text;
  const node = $('message');
  node.textContent = text;
  node.hidden = !text;
  if (text) setStatus('');
}

function friendly(error) {
  const name = error?.name || '';
  if (name === 'PasswordException') return '此 PDF 受密码保护，暂不支持预览。';
  if (name === 'InvalidPDFException') return '无法解析此 PDF，文件可能已损坏。';
  if (name === 'MissingPDFException') return '找不到 PDF 内容。';
  return `无法预览此 PDF：${error?.message || '未知错误'}`;
}

async function load() {
  if (!window.pdfViewer) { showMessage('预览桥不可用：此页面只能在墨页桌面版内打开。'); return; }
  let result;
  try { result = await window.pdfViewer.document(); }
  catch (error) { showMessage(friendly(error)); return; }
  if (!result || result.error) { showMessage(result?.error || '没有已打开的 PDF'); return; }
  state.filename = result.filename || '';
  document.title = `预览 · ${state.filename}`;
  $('doc-name').textContent = state.filename;
  const bytes = result.bytes instanceof Uint8Array ? result.bytes : new Uint8Array(result.bytes || []);
  if (!bytes.length) { showMessage('没有已打开的 PDF'); return; }
  try {
    loadingTask = getDocument({
      data: bytes,
      cMapUrl: asset('./vendor/pdf/cmaps/'),
      cMapPacked: true,
      standardFontDataUrl: asset('./vendor/pdf/standard_fonts/'),
      wasmUrl: asset('./vendor/pdf/wasm/'),
      iccUrl: asset('./vendor/pdf/iccs/'),
      // PDF 是不可信输入：不求值任何内嵌脚本，不处理 XFA 表单。
      isEvalSupported: false,
      enableXfa: false,
    });
    state.doc = await loadingTask.promise;
  } catch (error) {
    showMessage(friendly(error));
    return;
  }
  await buildPages();
}

async function buildPages() {
  const total = state.doc.numPages;
  $('page-total').textContent = String(total);
  pagesHost.textContent = '';
  state.pages = [];
  for (let index = 1; index <= total; index += 1) {
    let page;
    try { page = await state.doc.getPage(index); }
    catch (error) { showMessage(friendly(error)); return; }
    const container = document.createElement('div');
    container.className = 'page';
    container.dataset.page = String(index);
    pagesHost.appendChild(container);
    state.pages.push({ index, page, base: page.getViewport({ scale: 1 }), container, rendered: false, renderTask: null, textLayer: null });
  }
  applyZoom();
  observe();
  fitWidth();
  refresh();
  updateCurrent();
}

function applyZoom() {
  for (const entry of state.pages) {
    const viewport = entry.page.getViewport({ scale: state.zoom });
    entry.container.style.width = `${Math.floor(viewport.width)}px`;
    entry.container.style.height = `${Math.floor(viewport.height)}px`;
  }
  $('zoom-label').textContent = `${Math.round(state.zoom * 100)}%`;
}

function setZoom(next) {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(next * 100) / 100));
  if (zoom === state.zoom) return;
  state.zoom = zoom;
  // 缩放后尺寸全变：全部卸载，再由 refresh 重画视口内的页。
  for (const entry of state.pages) unrender(entry);
  applyZoom();
  refresh();
}

function fitWidth() {
  const entry = state.pages[state.current - 1] || state.pages[0];
  if (!entry) return;
  const available = scroller.clientWidth - 32;
  if (available > 0) setZoom(available / entry.base.width);
}

async function render(entry) {
  const viewport = entry.page.getViewport({ scale: state.zoom });
  const longest = Math.max(viewport.width, viewport.height);
  // 高分屏按设备像素比放大，但单边不超过上限，避免超大页把显存吃穿。
  const ratio = Math.min(Math.min(window.devicePixelRatio || 1, 2), MAX_CANVAS_SIDE / longest);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
  canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;
  const layer = document.createElement('div');
  layer.className = 'textLayer';
  layer.style.setProperty('--scale-factor', String(viewport.scale));
  entry.container.append(canvas, layer);
  const renderTask = entry.page.render({
    canvasContext: canvas.getContext('2d'),
    viewport,
    transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
  });
  entry.renderTask = renderTask;
  try { await renderTask.promise; }
  catch (error) { if (error?.name !== 'RenderingCancelledException') console.error('页面渲染失败', error); }
  finally { if (entry.renderTask === renderTask) entry.renderTask = null; }
  if (!entry.rendered) return;
  try {
    const textLayer = new TextLayer({ textContentSource: entry.page.streamTextContent(), container: layer, viewport });
    entry.textLayer = textLayer;
    await textLayer.render();
  } catch (error) {
    console.error('文字层渲染失败', error);
  }
}

function unrender(entry) {
  entry.rendered = false;
  try { entry.renderTask?.cancel(); } catch { /* 已结束 */ }
  entry.renderTask = null;
  try { entry.textLayer?.cancel(); } catch { /* 已结束 */ }
  entry.textLayer = null;
  entry.container.textContent = '';
}

function observe() {
  observer?.disconnect();
  observer = new IntersectionObserver((entries) => {
    for (const item of entries) {
      const index = Number(item.target.dataset.page);
      if (item.isIntersecting) state.visible.add(index);
      else state.visible.delete(index);
    }
    refresh();
  }, { root: scroller, rootMargin: '600px 0px' });
  for (const entry of state.pages) observer.observe(entry.container);
}

// 懒渲染：只画视口附近的页，离开一段距离的页销毁 canvas，长文档内存才有界。
function refresh() {
  if (!state.pages.length) return;
  const visible = [...state.visible].sort((a, b) => a - b);
  if (!visible.length) return;
  const first = visible[0] - KEEP_PAGES;
  const last = visible[visible.length - 1] + KEEP_PAGES;
  for (const entry of state.pages) {
    const keep = entry.index >= first && entry.index <= last;
    if (keep && !entry.rendered) { entry.rendered = true; render(entry); }
    else if (!keep && entry.rendered) unrender(entry);
  }
}

function updateCurrent() {
  if (!state.pages.length) return;
  const edge = scroller.getBoundingClientRect().top + 24;
  let current = state.pages[0].index;
  for (const entry of state.pages) {
    if (entry.container.getBoundingClientRect().top <= edge) current = entry.index;
    else break;
  }
  state.current = current;
  const input = $('page-input');
  if (document.activeElement !== input) input.value = String(current);
  $('prev').disabled = current <= 1;
  $('next').disabled = current >= state.pages.length;
  setStatus(`第 ${current} / ${state.pages.length} 页`);
}

function goTo(index) {
  const target = Math.min(Math.max(1, Math.trunc(index) || 1), state.pages.length);
  const entry = state.pages[target - 1];
  if (!entry) return;
  entry.container.scrollIntoView({ block: 'start' });
  state.current = target;
  updateCurrent();
}

let scrollFrame = 0;
scroller.addEventListener('scroll', () => {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; updateCurrent(); });
});
$('prev').addEventListener('click', () => goTo(state.current - 1));
$('next').addEventListener('click', () => goTo(state.current + 1));
$('page-input').addEventListener('change', (event) => {
  const value = Number.parseInt(event.target.value, 10);
  if (Number.isFinite(value)) goTo(value);
  else event.target.value = String(state.current);
});
$('zoom-in').addEventListener('click', () => setZoom(state.zoom + 0.1));
$('zoom-out').addEventListener('click', () => setZoom(state.zoom - 0.1));
$('zoom-reset').addEventListener('click', () => setZoom(1));
$('zoom-fit').addEventListener('click', fitWidth);
document.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLInputElement) return;
  if (event.ctrlKey || event.metaKey) {
    const key = event.key.toLowerCase();
    if (key === '=' || key === '+') { event.preventDefault(); setZoom(state.zoom + 0.1); }
    else if (key === '-') { event.preventDefault(); setZoom(state.zoom - 0.1); }
    else if (key === '0') { event.preventDefault(); setZoom(1); }
    return;
  }
  if (event.key === 'PageDown') { event.preventDefault(); goTo(state.current + 1); }
  else if (event.key === 'PageUp') { event.preventDefault(); goTo(state.current - 1); }
  else if (event.key === 'ArrowLeft') { event.preventDefault(); goTo(state.current - 1); }
  else if (event.key === 'ArrowRight') { event.preventDefault(); goTo(state.current + 1); }
  else if (event.key === 'Home') { event.preventDefault(); goTo(1); }
  else if (event.key === 'End') { event.preventDefault(); goTo(state.pages.length); }
});
scroller.addEventListener('wheel', (event) => {
  if (!event.ctrlKey) return;
  event.preventDefault();
  setZoom(state.zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1));
}, { passive: false });

// 只读诊断，供回归测试读取状态；不含任何文档内容以外的敏感信息。
window.inkstonePdf = Object.freeze({
  state: () => ({
    filename: state.filename,
    pageCount: state.pages.length,
    currentPage: state.current,
    zoom: state.zoom,
    renderedPages: state.pages.filter((entry) => entry.rendered).length,
    textSpans: document.querySelectorAll('.textLayer span').length,
    error: state.error,
  }),
});

load();

// 桌面独立图片查看器：只读查看同目录图片。
// 图片字节只经进程间通道取回，路径由主进程按序号拼出——这个页面给不出路径，也拿不到别的目录。
import { createImageViewer } from './image-viewer.js';

const bridge = window.imageViewer;
const host = document.body;
let names = [];
let truncated = false;
let current = null; // { index, filename, mime, bytes }

function fail(message) {
  const note = document.createElement('p');
  note.className = 'iv-page-error';
  note.textContent = message;
  host.append(note);
}

function toBlobUrl(result) {
  const bytes = result.bytes instanceof Uint8Array ? result.bytes : new Uint8Array(result.bytes || []);
  if (!bytes.length) throw new Error('图片内容为空');
  return URL.createObjectURL(new Blob([bytes], { type: result.mime || 'application/octet-stream' }));
}

const source = {
  count: () => names.length,
  describe: (index) => ({ label: names[index] || '', alt: names[index] || '' }),
  async url(index) {
    // 首次打开的那张已经由主进程读好（document()）；换图一律按序号重新取。
    const result = current && current.index === index ? current : await bridge.open(index);
    if (!result || result.error) throw new Error(result?.error || '无法读取图片');
    current = { index, filename: result.filename, mime: result.mime, bytes: result.bytes };
    document.title = `图片 · ${result.filename}`;
    return toBlobUrl(result);
  },
  release(url) { URL.revokeObjectURL(url); },
  note: () => {
    if (!truncated) return '';
    // 选中的那张不在前 500 张列表里时只拿到它自己，不能误报成「仅列出前 1 张」。
    return names.length === 1 ? '目录内图片较多，仅显示当前这张' : `目录内图片较多，仅列出前 ${names.length} 张`;
  },
};

async function start() {
  if (!bridge) { fail('预览桥不可用：此页面只能在墨页桌面版内打开。'); return; }
  let list;
  let doc;
  try {
    list = await bridge.list();
    if (list && !list.error) doc = await bridge.document();
  } catch (error) {
    fail(`无法读取图片：${error?.message || '未知错误'}`);
    return;
  }
  if (!list || list.error) { fail(list?.error || '没有已打开的图片'); return; }
  names = Array.isArray(list.names) ? list.names : [];
  truncated = Boolean(list.truncated);
  if (!names.length) { fail('没有已打开的图片'); return; }
  if (!doc || doc.error) { fail(doc?.error || '没有已打开的图片'); return; }
  const index = Number.isInteger(list.index) ? Math.min(Math.max(0, list.index), names.length - 1) : 0;
  current = { index, filename: doc.filename, mime: doc.mime, bytes: doc.bytes };
  document.title = `图片 · ${doc.filename}`;
  const viewer = createImageViewer(host, source);
  // 只读诊断，供回归测试读取状态；不含图片内容。
  window.inkstoneImageViewer = Object.freeze({ state: () => viewer.state() });
  viewer.open(index);
}

start();

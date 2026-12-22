'use strict';
// Word 编辑器窗口的桥：只暴露「取当前文档 / 保存 / 另存为 / 更新脏状态 / 接收保存命令」。
// 渲染层给不出路径，也拿不到别的文件；字节只通过 IPC 与主进程交换。
const { contextBridge, ipcRenderer } = require('electron');

// 与 desktop/docx-editor.cjs 的 validateDocxBytes 同一口径（沙箱 require 不到本地模块）；
// 两处结论由 tests/docx-editor-bridge.test.cjs 锁定，改一处必须改另一处。
const MAX_BYTES = 50 * 1024 * 1024;
function toBytes(value) {
  const view = value instanceof ArrayBuffer ? new Uint8Array(value) : (ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : null);
  if (!view || !view.byteLength) throw new Error('无效的 Word 文档数据');
  if (view.byteLength > MAX_BYTES) throw new Error('Word 文档超过 50 MB 限制');
  if (view.byteLength < 4 || view[0] !== 0x50 || view[1] !== 0x4b || view[2] !== 0x03 || view[3] !== 0x04) throw new Error('文件不是有效的 .docx 文档');
  return view;
}
function validDirty(value) {
  if (typeof value !== 'boolean') throw new Error('无效的文档状态');
  return value;
}
function validRevision(value) {
  if (!Number.isInteger(value) || value < 0) throw new Error('无效的编辑版本');
  return value;
}

contextBridge.exposeInMainWorld('docxEditor', Object.freeze({
  document() { return ipcRenderer.invoke('desktop:docxDocument'); },
  save(bytes, revision) { return ipcRenderer.invoke('desktop:docxSave', toBytes(bytes), validRevision(revision)); },
  saveAs(bytes, revision) { return ipcRenderer.invoke('desktop:docxSaveAs', toBytes(bytes), validRevision(revision)); },
  setDirty(dirty, revision) { ipcRenderer.send('desktop:docxDirty', validDirty(dirty), validRevision(revision)); },
  saveFailed() { ipcRenderer.send('desktop:docxSaveFailed'); },
  onCommand(callback) {
    if (typeof callback !== 'function') throw new TypeError('callback 必须是函数');
    const listener = (_event, action) => callback(action);
    ipcRenderer.on('docx:command', listener);
    return () => ipcRenderer.removeListener('docx:command', listener);
  },
}));

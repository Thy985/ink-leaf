'use strict';
// 预览窗口的桥：只暴露一个无参方法，取回主进程里「当前这份 PDF」。
// 预览页给不出路径，也拿不到别的文件；没有任何写盘或导出通道。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pdfViewer', Object.freeze({
  document() { return ipcRenderer.invoke('desktop:pdfDocument'); },
}));

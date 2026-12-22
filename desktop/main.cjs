'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, shell, net, protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const files = require('./files.cjs');
const folders = require('./folders.cjs');
const updates = require('./update.cjs');
const { validBareName, safeDocumentName } = require('./names.cjs');
const { sameDesktopState } = require('./state.cjs');
const { readJsonFile } = require('./json-store.cjs');
const ai = require('./ai.cjs');
const { sanitizeTasks } = require('./ai/task-store.cjs');
const { validTaskFolder } = require('./ai/task-runtime.cjs');
// D2 变更集（WP5.1）：入参校验与读盘 sanitize 都以 changeset-store.cjs 为唯一口径，
// preload 里有一份同口径副本（沙箱 require 不到本地模块），一致性由 tests/changeset-store.test.cjs 锁定。
const { sanitizeChangesets, validChangeset, validChangesetId, validChangesetPatch, validChangesetDocKey } = require('./ai/changeset-store.cjs');
const { validateMultidocQuestion, validateMultidocScope, validateDraftPrompt, validateOrganizeMode, validateAiDocument, resolveScopeFolders } = require('./ai/scope.cjs');
const docxExport = require('./docx-export.cjs');
const docxImport = require('./docx-import.cjs');
const { rasterizeFormulas } = require('./docx-formula-raster.cjs');
const pdfExport = require('./pdf-export.cjs');
const pdfOutline = require('./pdf-outline.cjs');
const pdfPreview = require('./pdf-preview.cjs');
const imagePreview = require('./image-preview.cjs');
const docxEditor = require('./docx-editor.cjs');

const MAX_TEXT = files.MAX_BYTES;
const ENTRY = path.resolve(__dirname, '../web/index.html');
const WEB_ROOT = path.resolve(__dirname, '../web');
const DOCX_ASSETS_ROOT = path.resolve(__dirname, 'docx-editor-assets');
const allowedUrl = pathToFileURL(ENTRY).href;
// 预览窗口走自定义协议：pdf.js 的 CMap / 标准字体 / wasm 必须 fetch，file:// 下取不到本地资源；
// 图片查看器同理——预览页用模块脚本加载共享内核，file:// 下模块与 Worker 都不稳。
// 必须在 app ready 之前声明；处理器只服务各自模块里的固定白名单（见 whenReady）。
protocol.registerSchemesAsPrivileged([
  { scheme: pdfPreview.SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: imagePreview.SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: docxEditor.SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);
let win;
let pendingPath = null;
let pendingAfterRestore = false;
let draftTimer;
let draftVersion = 0;
let recoveryQueue = Promise.resolve();
let closing = false;
let installingUpdate = false;
let closeFallbackTimer = null;
let recoveryWritable = false;
let state = { text: '', filename: '未命名.md', dirty: false, savedText: '', composing: false, filepath: null };
let opened = null; // { filepath, fingerprint, eol, bom }
// 内置 PDF 预览：同一时刻只有一个预览窗口，文档字节只留在主进程，路径由对话框产生。
let pdfViewerWin = null;
let pdfViewerDoc = null; // { filename, filepath, buffer }
// 内置图片查看器：同一时刻只有一个窗口。列表只存同目录的文件名，当前图片字节只留在主进程；
// 渲染层只能按序号换图，给不出路径。
let imageViewerWin = null;
let imageViewerState = null; // { dir, files: [name], truncated, index, doc }
// 内置 Word 编辑器：同一时刻只保留一个窗口；文档字节与路径只留在主进程。
let docxEditorWin = null;
let docxEditorState = null; // { filename, filepath, fingerprint, buffer, dirty, saving, saveAfterClose, closingPrompt, allowClose }
let docxSaveLock = Promise.resolve();
let sessionState = null; // { version, folders: [{ path, lastDoc, addedAt }], activeFolder, lastDoc }
// 更新下载状态：只在主进程内维护，渲染层拿到的是绝对路径的校验结果。
let updateFilePath = null;
let updateDownloading = false;
const gotSingleInstanceLock = app.requestSingleInstanceLock();

function commandLinePath(commandLine) {
  return commandLine.find((x) => path.isAbsolute(x) && files.ALLOWED_EXTENSIONS.has(path.extname(x).toLowerCase())) || null;
}
if (gotSingleInstanceLock) pendingPath = commandLinePath(process.argv.slice(1));

function userDataDir() { return process.env.INKSTONE_USER_DATA || app.getPath('userData'); }
function recoveryPath() { return path.join(userDataDir(), 'recovery.json'); }
function assertSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || typeof snapshot.text !== 'string' || typeof snapshot.filename !== 'string' || typeof snapshot.dirty !== 'boolean' || typeof snapshot.savedText !== 'string') throw new Error('桌面请求数据格式无效');
  if (Buffer.byteLength(snapshot.text, 'utf8') > MAX_TEXT || Buffer.byteLength(snapshot.savedText, 'utf8') > MAX_TEXT) throw new Error('文档超过 10 MB 限制');
  return { text: files.normalize(snapshot.text), filename: snapshot.filename.slice(0, 120), dirty: snapshot.dirty, savedText: files.normalize(snapshot.savedText), composing: !!snapshot.composing };
}
// Windows 盘符大小写不参与路径含义（file:///D:/… 与 file:///d:/… 是同一个文件），
// 但字符串比较区分大小写：用 `electron d:/path` 启动时页面 URL 会被规范成大写的盘符，
// 而 allowedUrl 来自 __dirname，仍保留启动参数里的小写，全等比较会让所有 IPC 被判定为不受信任。
function sameEntryUrl(url) {
  if (typeof url !== 'string') return false;
  if (url === allowedUrl) return true;
  return process.platform === 'win32' && url.toLowerCase() === allowedUrl.toLowerCase();
}
function isTrusted(event) {
  try { return !!event.senderFrame && sameEntryUrl(event.senderFrame.url); } catch { return false; }
}
async function ensureDataDir() { await fsp.mkdir(userDataDir(), { recursive: true }); }
function enqueueRecovery(task) { const run = recoveryQueue.then(task, task); recoveryQueue = run.catch(() => {}); return run; }
function scheduleRecovery() { clearTimeout(draftTimer); const token = ++draftVersion; draftTimer = setTimeout(() => { draftTimer = null; if (token === draftVersion) saveRecovery(token).catch(() => {}); }, 350); }
async function saveRecovery(token = draftVersion) {
  if (!recoveryWritable || token !== draftVersion || !state.dirty || state.composing || closing) return;
  const body = JSON.stringify({ version: 2, text: state.text, filename: state.filename, filepath: opened?.filepath || null, fingerprint: opened?.fingerprint || null, eol: opened?.eol || 'lf', bom: !!opened?.bom, savedText: state.savedText || '', updatedAt: new Date().toISOString() });
  return enqueueRecovery(async () => { if (!recoveryWritable || token !== draftVersion || !state.dirty || state.composing || closing) return; await ensureDataDir(); const tmp = `${recoveryPath()}.${process.pid}.${Date.now()}.tmp`; try { await fsp.writeFile(tmp, body, { encoding: 'utf8', flag: 'wx', mode: 0o600 }); await fsp.rename(tmp, recoveryPath()); } catch (error) { try { await fsp.unlink(tmp); } catch {} throw error; } });
}
async function clearRecovery() { clearTimeout(draftTimer); draftTimer = null; ++draftVersion; return enqueueRecovery(async () => { if (!recoveryWritable) return; try { await fsp.unlink(recoveryPath()); } catch (e) { if (e.code !== 'ENOENT') throw e; } }); }
async function readRecovery() {
  recoveryWritable = false;
  try {
    const result = await readJsonFile(recoveryPath(), fsp);
    if (!result.exists) { recoveryWritable = true; return null; }
    const data = result.value;
    if (!data || typeof data.text !== 'string' || Buffer.byteLength(data.text, 'utf8') > MAX_TEXT) throw new Error('恢复稿格式无效');
    let filepath = null;
    if (data.filepath != null) { files.assertSupportedPath(data.filepath); filepath = data.filepath; }
    recoveryWritable = true;
    return { text: files.normalize(data.text), filename: typeof data.filename === 'string' ? data.filename : '未命名.md', filepath, fingerprint: data.fingerprint || null, eol: data.eol === 'crlf' ? 'crlf' : 'lf', bom: !!data.bom, savedText: typeof data.savedText === 'string' ? files.normalize(data.savedText) : '', dirty: true };
  } catch (error) { throw new Error(`恢复草稿无法读取，原文件已保留且不会覆盖：${error.message}`); }
}
function resultFor(text, filename, filepath, savedText, dirty) { return { text, filename, filepath: filepath || null, savedText: savedText ?? text, ...(dirty === undefined ? {} : { dirty }) }; }

// 与 preload.cjs 的 validExportDocxHtml 同一口径（非空字符串、UTF-8 ≤ 10 MB）；
// 两处副本由 tests/docx-bridge.test.cjs 的一致性用例锁住，改一处必须改另一处。
function validExportDocxHtml(html) {
  if (typeof html !== 'string' || !html || Buffer.byteLength(html, 'utf8') > files.MAX_BYTES) throw new Error('导出内容超过 10 MB 限制');
  return html;
}

// 与 preload.cjs 的 validPdfExportOptions 同一口径（枚举 / 布尔 / 未知键拒绝）；
// preload 在沙箱里 require 不到本地模块，所以那边有一份逐字副本，结论由 tests/pdf-bridge.test.cjs 锁住。
function validPdfExportOptions(options) { return pdfExport.normalizePdfOptions(options); }

// 预览窗口的请求只认自定义协议 + 固定 host，与主窗口的 isTrusted 互不相通。
function isViewerTrusted(event) {
  try { return !!event.senderFrame && pdfPreview.isViewerUrl(event.senderFrame.url); } catch { return false; }
}
// 图片查看器窗口只认自己的协议，与 PDF 预览窗口、主窗口三者互不相通。
function isImageViewerTrusted(event) {
  try { return !!event.senderFrame && imagePreview.isViewerUrl(event.senderFrame.url); } catch { return false; }
}
// 与 desktop/image-viewer-preload.cjs 的 validIndex 同一口径；结论由 tests/image-viewer-bridge.test.cjs 锁住。
function validImageIndex(value) { return imagePreview.validIndex(value); }

// Session memory (打开状态记忆) remembers the last document and imported folders so the
// next launch restores the previous view. It never stores document text — that stays in
// recovery.json — and both files live in the same user-data directory.
function sessionPath() { return path.join(userDataDir(), 'session.json'); }
// 条目 22：任务历史。独立文件，只存元数据（描述 / 路径 / 状态 / 步骤 / 成果计数），
// 不存文档正文，也不与 session.json、ai-provider.json 混存。
function tasksPath() { return path.join(userDataDir(), 'tasks.json'); }
async function readTasks() {
  let result;
  try {
    result = await readJsonFile(tasksPath(), fsp);
  } catch (error) {
    // 只有解析失败才是「文件损坏」：备份后以空列表继续，原内容留给用户自己捞。
    // IO 失败（被占用 / 权限 / 磁盘错误）必须原样抛出去，让 store 进入只读降级——
    // 否则下一次写盘会把还在的原文件整体替换成「只有新任务」的列表。
    if (!(error instanceof SyntaxError)) throw error;
    try { await fsp.rename(tasksPath(), `${tasksPath()}.corrupt-${Date.now()}`); } catch {}
    console.warn(`任务历史无法解析，已备份并以空列表继续：${error.message}`);
    return sanitizeTasks(null);
  }
  if (!result.exists) return sanitizeTasks(null);
  return sanitizeTasks(result.value);
}
function writeTasks(next) {
  const body = sanitizeTasks(next);
  return enqueueRecovery(async () => {
    await ensureDataDir();
    const tmp = `${tasksPath()}.${process.pid}.${Date.now()}.tmp`;
    try { await fsp.writeFile(tmp, JSON.stringify(body), { encoding: 'utf8', flag: 'wx', mode: 0o600 }); await fsp.rename(tmp, tasksPath()); }
    catch (error) { try { await fsp.unlink(tmp); } catch {} throw error; }
    return body;
  });
}
// D2 变更集（WP5.1）：与 tasks.json 并列的独立文件，只存已落入文档的 AI 批次回执。
// 不存凭据（R13）、不写进 Markdown 正文、不写 session.json；写入语义与任务历史完全一致。
function changesetsPath() { return path.join(userDataDir(), 'changesets.json'); }
async function readChangesets() {
  let result;
  try {
    result = await readJsonFile(changesetsPath(), fsp);
  } catch (error) {
    // 解析失败 → 备份 .corrupt-<ts> 后以空列表继续；IO 失败原样抛出，让 store 进只读降级。
    if (!(error instanceof SyntaxError)) throw error;
    try { await fsp.rename(changesetsPath(), `${changesetsPath()}.corrupt-${Date.now()}`); } catch {}
    console.warn(`变更集历史无法解析，已备份并以空列表继续：${error.message}`);
    return sanitizeChangesets(null);
  }
  if (!result.exists) return sanitizeChangesets(null);
  return sanitizeChangesets(result.value);
}
function writeChangesets(next) {
  const body = sanitizeChangesets(next);
  return enqueueRecovery(async () => {
    await ensureDataDir();
    const tmp = `${changesetsPath()}.${process.pid}.${Date.now()}.tmp`;
    try { await fsp.writeFile(tmp, JSON.stringify(body), { encoding: 'utf8', flag: 'wx', mode: 0o600 }); await fsp.rename(tmp, changesetsPath()); }
    catch (error) { try { await fsp.unlink(tmp); } catch {} throw error; }
    return body;
  });
}
const MAX_RECENT_DOCS = 10;
function sanitizeSession(data) {
  const empty = { version: 1, folders: [], activeFolder: null, lastDoc: null, recentDocs: [] };
  if (!data || typeof data !== 'object') return empty;
  const seen = new Set();
  const folderList = [];
  for (const entry of Array.isArray(data.folders) ? data.folders : []) {
    const p = entry && typeof entry.path === 'string' ? entry.path : null;
    if (!p || !path.isAbsolute(p) || seen.has(p)) continue;
    seen.add(p);
    folderList.push({
      path: p,
      lastDoc: typeof entry.lastDoc === 'string' && files.ALLOWED_EXTENSIONS.has(path.extname(entry.lastDoc).toLowerCase()) ? entry.lastDoc : null,
      addedAt: typeof entry.addedAt === 'string' ? entry.addedAt : new Date().toISOString(),
    });
  }
  const recentDocs = [];
  const recentSeen = new Set();
  for (const entry of Array.isArray(data.recentDocs) ? data.recentDocs : []) {
    const p = entry && typeof entry.path === 'string' ? entry.path : null;
    if (!p || !path.isAbsolute(p) || recentSeen.has(p)) continue;
    recentSeen.add(p);
    recentDocs.push({
      path: p,
      openedAt: typeof entry.openedAt === 'string' ? entry.openedAt : new Date().toISOString(),
    });
    if (recentDocs.length >= MAX_RECENT_DOCS) break;
  }
  // Sort by openedAt descending (newest first)
  recentDocs.sort((a, b) => new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime());
  return {
    version: 1,
    folders: folderList,
    activeFolder: typeof data.activeFolder === 'string' && seen.has(data.activeFolder) ? data.activeFolder : folderList[0]?.path || null,
    lastDoc: typeof data.lastDoc === 'string' && files.ALLOWED_EXTENSIONS.has(path.extname(data.lastDoc).toLowerCase()) ? data.lastDoc : null,
    recentDocs,
  };
}
async function readSession() {
  try {
    const result = await readJsonFile(sessionPath(), fsp);
    if (!result.exists) return sanitizeSession(null);
    const data = result.value;
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.folders) || data.folders.some((entry) => !entry || typeof entry.path !== 'string' || !path.isAbsolute(entry.path))) throw new Error('会话文件格式无效');
    return await canonicalizeFolders(sanitizeSession(data));
  } catch (error) { throw new Error(`文件夹会话无法读取，原文件已保留且不会覆盖：${error.message}`); }
}
// 文件夹根统一成 realpath 规范形式。目录对话框返回的路径可能是 8.3 短名
// （Windows 上常见 RUNNER~1 对 runneradmin）或大小写不同的形式，而文档路径
// 走 realpath。两边形式不一致时，主进程的 withinFolder 与渲染层的树高亮都会
// 判断失败，因此读取时统一，并顺带把旧会话里的字面路径迁移掉。
async function canonicalizeFolders(session) {
  const remap = new Map();
  for (const folder of session.folders) {
    let canonical = folder.path;
    try { canonical = await fsp.realpath(folder.path); } catch {}
    if (canonical !== folder.path) remap.set(folder.path, canonical);
  }
  if (!remap.size) return session;
  return {
    ...session,
    folders: session.folders.map((folder) => remap.has(folder.path) ? { ...folder, path: remap.get(folder.path) } : folder),
    activeFolder: session.activeFolder && remap.has(session.activeFolder) ? remap.get(session.activeFolder) : session.activeFolder,
  };
}
// Writes are serialized through the recovery queue; every caller awaits the result, so
// read-modify-write cycles never interleave.
function updateSession(patch) {
  // 文件夹集合变化会让工作区索引整体过期（用户可能已移除并重新导入了同一路径，
  // 期间磁盘内容可能全变了）。在这里单点失效，覆盖导入/移除两条路径。
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'folders')) ai.invalidateWorkspace();
  return enqueueRecovery(async () => {
    const next = sanitizeSession({ ...(await readSession()), ...patch });
    await ensureDataDir();
    const tmp = `${sessionPath()}.${process.pid}.${Date.now()}.tmp`;
    try { await fsp.writeFile(tmp, JSON.stringify(next), { encoding: 'utf8', flag: 'wx', mode: 0o600 }); await fsp.rename(tmp, sessionPath()); }
    catch (error) { try { await fsp.unlink(tmp); } catch {} throw error; }
    return next;
  });
}
function withinFolder(folderPath, filePath) {
  const rel = path.relative(folderPath, filePath);
  return !!rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}
function publicFolders() { return sessionState.folders.map(({ path: p, lastDoc }) => ({ path: p, lastDoc })); }
function publicRecentDocs() { return sessionState.recentDocs.map(({ path: p, openedAt }) => ({ path: p, openedAt })); }
async function recordSessionDoc(filePath) {
  if (!sessionState) sessionState = await readSession();
  const patch = { lastDoc: filePath };
  const folder = sessionState.folders.find((f) => withinFolder(f.path, filePath));
  if (folder) { patch.activeFolder = folder.path; if (folder.lastDoc !== filePath) patch.folders = sessionState.folders.map((f) => f.path === folder.path ? { ...f, lastDoc: filePath } : f); }
  // Update recent docs: move to front, dedupe, cap at 10
  const now = new Date().toISOString();
  const recentDocs = [{ path: filePath, openedAt: now }, ...sessionState.recentDocs.filter((d) => d.path !== filePath)].slice(0, MAX_RECENT_DOCS);
  patch.recentDocs = recentDocs;
  if (patch.lastDoc === sessionState.lastDoc && patch.activeFolder === sessionState.activeFolder && !patch.folders && JSON.stringify(recentDocs) === JSON.stringify(sessionState.recentDocs)) return;
  sessionState = await updateSession(patch);
}
async function chooseDirty(snapshot, operation) {
  if (!snapshot.dirty) return 'discard';
  const answer = await dialog.showMessageBox(win, { type: 'warning', buttons: ['保存', '不保存', '取消'], defaultId: 0, cancelId: 2, noLink: true, title: '未保存的修改', message: operation === 'close' ? '文档有未保存的修改。' : '切换文档前要如何处理未保存的修改？' });
  if (answer.response === 0) { const saved = await perform('save', snapshot); return saved.canceled ? 'cancel' : 'save'; }
  if (answer.response === 1) return 'discard';
  return 'cancel';
}
async function chooseConflict() {
  const answer = await dialog.showMessageBox(win, { type: 'warning', buttons: ['覆盖', '另存为', '取消'], defaultId: 2, cancelId: 2, noLink: true, title: '文件已被修改', message: '磁盘上的文件在打开后发生了变化。' });
  return ['overwrite', 'saveAs', 'cancel'][answer.response] || 'cancel';
}
async function openPath(filePath) {
  const doc = await files.readDocument(filePath);
  opened = { filepath: filePath, fingerprint: doc.fingerprint, eol: doc.eol, bom: doc.bom };
  await recordSessionDoc(filePath).catch(() => {});
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate()));
  return { ...resultFor(doc.text, doc.filename, filePath, doc.text, false), session: { folders: publicFolders(), activeFolder: sessionState.activeFolder, lastDoc: sessionState.lastDoc, recentDocs: publicRecentDocs() } };
}
// Shared by Ctrl+O and folder-panel opens: read first so a bad file never discards the
// draft, then ask about unsaved changes, then commit.
async function openCandidate(filePath, snapshot, readOptions = {}) {
  const candidate = await files.readDocument(filePath, fsp, readOptions);
  const decision = await chooseDirty(snapshot, 'open');
  if (decision === 'cancel') return { canceled: true };
  opened = { filepath: candidate.filepath, fingerprint: candidate.fingerprint, eol: candidate.eol, bom: candidate.bom };
  await clearRecovery();
  await recordSessionDoc(candidate.filepath).catch(() => {});
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate()));
  return adopt({ ...resultFor(candidate.text, candidate.filename, candidate.filepath, candidate.text, false), session: { folders: publicFolders(), activeFolder: sessionState.activeFolder, lastDoc: sessionState.lastDoc, recentDocs: publicRecentDocs() } });
}
function adopt(r) { if (r && !r.canceled) state = { ...state, text: r.text, filename: r.filename, savedText: r.savedText ?? r.text, dirty: !!r.dirty, filepath: r.filepath || null }; return r; }
async function savePath(snapshot, filePath, saveAs = false) {
  if (!saveAs && opened?.filepath === filePath && opened.fingerprint) {
    const current = await files.currentFingerprint(filePath);
    if (!files.sameFingerprint(current, opened.fingerprint)) {
      const choice = await chooseConflict();
      if (choice === 'cancel') return { canceled: true };
      if (choice === 'saveAs') return saveAsPath(snapshot);
    }
  }
  const written = await files.writeDocumentAtomic(filePath, snapshot.text, { eol: opened?.eol || 'lf', bom: opened?.bom || false });
  opened = { filepath: filePath, fingerprint: written.fingerprint, eol: opened?.eol || 'lf', bom: opened?.bom || false };
  await clearRecovery();
  await recordSessionDoc(filePath).catch(() => {});
  state = { ...state, ...snapshot, savedText: snapshot.text, dirty: false, filepath: filePath };
  return resultFor(snapshot.text, path.basename(filePath), filePath, snapshot.text, false);
}
async function saveAsPath(snapshot) {
  const defaultPath = path.join(app.getPath('documents'), safeDocumentName(snapshot.filename));
  const picked = await dialog.showSaveDialog(win, { title: '另存为', defaultPath, filters: [{ name: 'Markdown/文本', extensions: ['md', 'markdown', 'txt'] }] });
  if (picked.canceled || !picked.filePath) return { canceled: true };
  files.assertSupportedPath(picked.filePath);
  return savePath(snapshot, picked.filePath, true);
}
async function perform(action, rawSnapshot = state, params = null) {
  const snapshot = assertSnapshot(rawSnapshot);
  state = { ...state, ...snapshot };
  const actions = new Set(['restore','openPending','open','new','save','saveAs','close','folderAdd','folderScan','folderOpen','folderRename','folderCreate','folderRemove']);
  if (!actions.has(action)) throw new Error('未知桌面操作');
  if (snapshot.composing && action !== 'restore') throw new Error('正在输入，暂不能执行文件操作');
  if (action === 'restore') {
    if (!sessionState) sessionState = await readSession();
    const sessionInfo = () => ({ folders: publicFolders(), activeFolder: sessionState.activeFolder, lastDoc: sessionState.lastDoc, recentDocs: publicRecentDocs() });
    const recovery = await readRecovery();
    if (recovery) { pendingAfterRestore = !!pendingPath; opened = recovery.filepath ? { filepath: recovery.filepath, fingerprint: recovery.fingerprint, eol: recovery.eol, bom: recovery.bom } : null; return adopt({ ...resultFor(recovery.text, recovery.filename, recovery.filepath, recovery.savedText, true), session: sessionInfo() }); }
    if (pendingPath) { const candidate = pendingPath; pendingPath = null; return adopt({ ...(await openPath(candidate)), session: sessionInfo() }); }
    if (sessionState.lastDoc) {
      try { return { ...(await openPath(sessionState.lastDoc)), session: sessionInfo() }; }
      catch { sessionState = await updateSession({ lastDoc: null }).catch(() => sessionState); }
    }
    return { session: sessionInfo() };
  }
  if (action === 'openPending') { if (!pendingPath) return { canceled: true }; const p = pendingPath; const candidate = await files.readDocument(p); const decision = await chooseDirty(snapshot, 'open'); if (decision === 'cancel') { pendingPath = p; return { canceled: true }; } pendingPath = null; await clearRecovery(); opened = { filepath: p, fingerprint: candidate.fingerprint, eol: candidate.eol, bom: candidate.bom }; await recordSessionDoc(p).catch(() => {}); return adopt(resultFor(candidate.text, candidate.filename, p, candidate.text, false)); }
  if (action === 'open') {
    const directPath = params?.path;
    if (directPath) {
      files.assertSupportedPath(directPath);
      return openCandidate(directPath, snapshot);
    }
    const picked = await dialog.showOpenDialog(win, { title: '打开 Markdown', properties: ['openFile'], filters: [{ name: 'Markdown/文本', extensions: ['md', 'markdown', 'txt'] }] });
    if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
    return openCandidate(picked.filePaths[0], snapshot);
  }
  if (action === 'new') {
    const decision = await chooseDirty(snapshot, 'new'); if (decision === 'cancel') return { canceled: true };
    opened = null; await clearRecovery(); return adopt(resultFor('', '未命名.md', null, '', false));
  }
  if (action === 'save' || action === 'saveAs') {
    // 保存会改变磁盘内容，工作区索引里该文档的链接与正文摘要都可能过期。
    ai.invalidateWorkspace();
    if (action === 'save') return opened?.filepath ? savePath(snapshot, opened.filepath) : saveAsPath(snapshot);
    return saveAsPath(snapshot);
  }
  if (action === 'close') {
    const decision = await chooseDirty(snapshot, 'close'); if (decision === 'cancel') return { canceled: true };
    if (decision === 'discard' || decision === 'save') await clearRecovery();
    clearTimeout(draftTimer); draftTimer = null; ++draftVersion; state = { ...state, dirty: false }; closing = true;
    if (closeFallbackTimer) { clearTimeout(closeFallbackTimer); closeFallbackTimer = null; }
    if (win && !win.isDestroyed()) win.destroy();
    return { closed: true };
  }
  if (action === 'folderAdd') {
    if (!sessionState) sessionState = await readSession();
    const directPath = params?.path;
    let folderPath;
    if (directPath) {
      folderPath = directPath;
    } else {
      const picked = await dialog.showOpenDialog(win, { title: '导入文件夹', properties: ['openDirectory'] });
      if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
      folderPath = picked.filePaths[0];
    }
    // 注册规范形式：对话框返回的路径可能是 8.3 短名或大小写不同的形式，
    // 而文档路径走 realpath。这里统一，树高亮与重复导入判断才不会出现两套路径。
    try { folderPath = await fsp.realpath(folderPath); } catch {}
    const scan = await scanRegistered(folderPath);
    if (!sessionState.folders.some((f) => f.path === folderPath)) sessionState = await updateSession({ folders: [...sessionState.folders, { path: folderPath, lastDoc: null, addedAt: new Date().toISOString() }], activeFolder: folderPath });
    else sessionState = await updateSession({ activeFolder: folderPath });
    return { folders: publicFolders(), activeFolder: sessionState.activeFolder, ...scan };
  }
  if (action === 'folderScan') return scanRegistered(requireFolder(params?.folder));
  if (action === 'folderOpen') {
    const folderPath = requireFolder(params?.folder);
    const safeTarget = await folders.resolveSafeInFolder(folderPath, params?.path, fsp);
    if (!safeTarget) throw new Error('文件必须位于已导入文件夹内');
    return openCandidate(safeTarget, snapshot, { noFollow: true });
  }
  if (action === 'folderRename') {
    if (!sessionState) sessionState = await readSession();
    const folderPath = requireFolder(params?.folder);
    const target = await folders.resolveSafeInFolder(folderPath, params?.path, fsp);
    if (!target) throw new Error('文件必须位于已导入文件夹内');
    const updated = path.join(path.dirname(target), validBareName(params?.name));
    if (updated === target) return scanRegistered(folderPath);
    let exists = null;
    try { exists = await fsp.stat(updated); } catch (error) { if (error.code !== 'ENOENT') throw new Error(`重命名失败：${error.message}`); }
    if (exists && (process.platform !== 'win32' || target.toLowerCase() !== updated.toLowerCase())) throw new Error('同名文件已存在');
    try { await fsp.rename(target, updated); } catch (error) { throw new Error(`重命名失败：${error.message}`); }
    // opened.filepath 可能来自 folderCreate 或旧会话，未必是 realpath 规范形式
    // （Windows 上 D:\Temp 与 D:\temp 不相等）。两边都规范化后再判断，否则重命名后
    // opened 仍指向旧文件名，保存会把内容写回已经不存在的路径。
    const openedPath = opened?.filepath ? await fsp.realpath(opened.filepath).catch(() => opened.filepath) : null;
    const renamedOpenDocument = openedPath === target;
    if (renamedOpenDocument) {
      opened = { ...opened, filepath: updated };
      state = { ...state, filepath: updated, filename: path.basename(updated) };
    }
    const patch = { folders: sessionState.folders.map((f) => f.lastDoc === target ? { ...f, lastDoc: updated } : f) };
    if (sessionState.lastDoc === target) patch.lastDoc = updated;
    sessionState = await updateSession(patch);
    const scan = await scanRegistered(folderPath);
    return { ...scan, ...(renamedOpenDocument ? { filepath: updated, filename: path.basename(updated) } : {}) };
  }
  if (action === 'folderCreate') {
    const folderPath = requireFolder(params?.folder);
    const target = path.join(folderPath, validBareName(params?.name));
    let exists = null;
    try { exists = await fsp.stat(target); } catch (error) { if (error.code !== 'ENOENT') throw new Error(`创建失败：${error.message}`); }
    if (exists) throw new Error('同名文件已存在');
    await files.writeDocumentAtomic(target, '', { eol: 'lf', bom: false });
    // 用 realpath 后的规范路径打开，让 opened.filepath 与 folderRename 解析出的
    // 目标保持同一种形式（Windows 上 folderPath 的大小写可能不规范）。
    const canonical = await fsp.realpath(target).catch(() => target);
    return openCandidate(canonical, snapshot);
  }
  if (action === 'folderRemove') {
    if (!sessionState) sessionState = await readSession();
    const folderPath = requireFolder(params?.folder);
    const remaining = sessionState.folders.filter((f) => f.path !== folderPath);
    sessionState = await updateSession({ folders: remaining, activeFolder: sessionState.activeFolder === folderPath ? remaining[0]?.path || null : sessionState.activeFolder });
    return { folders: publicFolders(), activeFolder: sessionState.activeFolder };
  }
  throw new Error('未知桌面操作');
}
// Folder-panel helpers. params come from the renderer, so every path is re-resolved
// against a registered folder root before it ever touches the filesystem.
function requireFolder(folderPath) {
  if (!sessionState || !sessionState.folders.some((f) => f.path === folderPath)) throw new Error('文件夹未导入或已被移除');
  return folderPath;
}
function folderRelTarget(folderPath, rel) {
  if (typeof rel !== 'string') throw new Error('无效的文件路径');
  const target = folders.resolveInFolder(folderPath, rel);
  if (!target) throw new Error('文件必须位于已导入文件夹内');
  return target;
}


async function scanRegistered(folderPath) {
  const scan = await folders.scanFolder(folderPath, fsp, files.ALLOWED_EXTENSIONS, files.MAX_BYTES);
  return { folder: folderPath, ...scan };
}
function sendCommand(action, payload) { if (win && !win.isDestroyed() && win.webContents) win.webContents.send('desktop:command', { action, payload }); }
// 预览窗口：独立窗口、无 Node、禁弹窗与导航，只加载自定义协议下的预览页。
// 复用同一个窗口换文档时重新载入页面即可——不新增「换文档」通道，字节仍只从主进程取。
function openPdfViewer(doc) {
  pdfViewerDoc = doc;
  const title = `预览 · ${doc.filename}`;
  if (pdfViewerWin && !pdfViewerWin.isDestroyed()) {
    pdfViewerWin.setTitle(title);
    pdfViewerWin.loadURL(pdfPreview.VIEWER_URL);
    pdfViewerWin.show();
    pdfViewerWin.focus();
    return;
  }
  const viewer = new BrowserWindow({ width: 1020, height: 820, minWidth: 520, minHeight: 400, show: false, title, webPreferences: { preload: path.join(__dirname, 'pdf-viewer-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, nodeIntegrationInSubFrames: false, webviewTag: false } });
  pdfViewerWin = viewer;
  viewer.once('ready-to-show', () => viewer.show());
  viewer.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  viewer.webContents.on('will-navigate', (event) => event.preventDefault());
  viewer.webContents.on('will-redirect', (event) => event.preventDefault());
  viewer.webContents.on('will-attach-webview', (event) => event.preventDefault());
  viewer.on('closed', () => { if (pdfViewerWin === viewer) { pdfViewerWin = null; pdfViewerDoc = null; } });
  viewer.loadURL(pdfPreview.VIEWER_URL);
}
// 图片查看器窗口：独立窗口、无 Node、禁弹窗与导航，只加载自定义协议下的预览页。
// 复用同一个窗口换目录时重新载入页面即可——不新增「换目录」通道，字节仍只从主进程按序号取。
function openImageViewer(viewerState) {
  imageViewerState = viewerState;
  const title = `图片 · ${viewerState.doc.filename}`;
  if (imageViewerWin && !imageViewerWin.isDestroyed()) {
    imageViewerWin.setTitle(title);
    imageViewerWin.loadURL(imagePreview.VIEWER_URL);
    imageViewerWin.show();
    imageViewerWin.focus();
    return;
  }
  const viewer = new BrowserWindow({ width: 1020, height: 820, minWidth: 520, minHeight: 400, show: false, title, backgroundColor: '#1b1f1a', webPreferences: { preload: path.join(__dirname, 'image-viewer-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, nodeIntegrationInSubFrames: false, webviewTag: false } });
  imageViewerWin = viewer;
  viewer.once('ready-to-show', () => viewer.show());
  viewer.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  viewer.webContents.on('will-navigate', (event) => event.preventDefault());
  viewer.webContents.on('will-redirect', (event) => event.preventDefault());
  viewer.webContents.on('will-attach-webview', (event) => event.preventDefault());
  viewer.on('closed', () => { if (imageViewerWin === viewer) { imageViewerWin = null; imageViewerState = null; } });
  viewer.loadURL(imagePreview.VIEWER_URL);
}
function isDocxEditorTrusted(event) {
  try {
    return !!(docxEditorWin && !docxEditorWin.isDestroyed()
      && event.sender === docxEditorWin.webContents
      && event.senderFrame && docxEditor.isViewerUrl(event.senderFrame.url));
  } catch { return false; }
}
function docxWindowTitle() {
  const name = docxEditorState?.filename || '未命名.docx';
  return `${docxEditorState?.dirty ? '● ' : ''}${name} · Word 编辑`;
}
function updateDocxEditorTitle() {
  if (docxEditorWin && !docxEditorWin.isDestroyed()) docxEditorWin.setTitle(docxWindowTitle());
}
function sendDocxCommand(action) {
  if (docxEditorWin && !docxEditorWin.isDestroyed() && docxEditorWin.webContents) docxEditorWin.webContents.send('docx:command', action);
}
function dirtyDocxEditorOpen() {
  return !!(docxEditorWin && !docxEditorWin.isDestroyed() && docxEditorState?.dirty);
}
function focusDocxEditor() {
  if (docxEditorWin && !docxEditorWin.isDestroyed()) {
    if (docxEditorWin.isMinimized()) docxEditorWin.restore();
    docxEditorWin.show();
    docxEditorWin.focus();
  }
}
function blockDirtyDocxOpen() {
  focusDocxEditor();
  return { error: '当前 Word 文档有未保存的修改，请先在编辑窗口中保存或关闭，再打开其他文档。' };
}
function docxMenuTemplate() {
  return [
    { label: '文件', submenu: [
      { label: '保存', accelerator: 'CommandOrControl+S', click: () => sendDocxCommand('save') },
      { label: '另存为', accelerator: 'CommandOrControl+Shift+S', click: () => sendDocxCommand('saveAs') },
      { type: 'separator' },
      { label: '关闭', accelerator: 'CommandOrControl+W', click: () => { if (docxEditorWin && !docxEditorWin.isDestroyed()) docxEditorWin.close(); } },
    ] },
    { label: '编辑', submenu: [
      { role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' },
      { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' },
    ] },
    { label: '窗口', submenu: [
      { label: '返回墨页', enabled: !!(win && !win.isDestroyed()), click: () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } } },
    ] },
  ];
}
function setMainMenu() {
  if (win && !win.isDestroyed()) Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate()));
}
function setDocxMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate(docxMenuTemplate()));
}
async function chooseDocxConflict(parent) {
  const answer = await dialog.showMessageBox(parent, { type: 'warning', buttons: ['覆盖', '另存为', '取消'], defaultId: 2, cancelId: 2, noLink: true, title: '文件已被修改', message: '磁盘上的 Word 文件在打开或上次保存后发生了变化。' });
  return ['overwrite', 'saveAs', 'cancel'][answer.response] || 'cancel';
}
async function pickDocxSavePath(state) {
  const defaultPath = state.filepath || path.join(app.getPath('documents'), docxEditor.ensureDocxExtension(safeDocumentName(state.filename)));
  const picked = await dialog.showSaveDialog(docxEditorWin, { title: '另存为 Word 文档', defaultPath, filters: [{ name: 'Word 文档', extensions: ['docx'] }] });
  if (picked.canceled || !picked.filePath) return null;
  return docxEditor.ensureDocxExtension(picked.filePath);
}
async function handleDocxClose(editor) {
  if (!docxEditorState || docxEditorWin !== editor || docxEditorState.closingPrompt) return;
  docxEditorState.closingPrompt = true;
  try {
    const answer = await dialog.showMessageBox(editor, { type: 'warning', buttons: ['保存', '不保存', '取消'], defaultId: 0, cancelId: 2, noLink: true, title: '未保存的修改', message: 'Word 文档有未保存的修改。' });
    if (!docxEditorState || docxEditorWin !== editor || editor.isDestroyed()) return;
    if (answer.response === 0) {
      docxEditorState.saveAfterClose = true;
      sendDocxCommand('save');
    } else if (answer.response === 1) {
      docxEditorState.allowClose = true;
      editor.destroy();
    }
  } finally {
    if (docxEditorState) docxEditorState.closingPrompt = false;
  }
}
// Word 编辑窗口：独立窗口、无 Node、禁弹窗与导航，只加载自定义协议下的构建产物；文件字节只走 IPC。
function openDocxEditor(doc) {
  docxEditorState = { filename: doc.filename, filepath: doc.filepath, fingerprint: doc.fingerprint, buffer: doc.buffer, dirty: false, saving: false, saveAfterClose: false, closingPrompt: false, allowClose: false, editRevision: 0 };
  const title = docxWindowTitle();
  setDocxMenu();
  if (docxEditorWin && !docxEditorWin.isDestroyed()) {
    docxEditorWin.setTitle(title);
    docxEditorWin.loadURL(docxEditor.VIEWER_URL);
    docxEditorWin.show();
    docxEditorWin.focus();
    return;
  }
  const editor = new BrowserWindow({ width: 1180, height: 880, minWidth: 720, minHeight: 520, show: false, title, backgroundColor: '#ecebe7', webPreferences: { preload: path.join(__dirname, 'docx-editor-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, nodeIntegrationInSubFrames: false, webviewTag: false } });
  docxEditorWin = editor;
  editor.once('ready-to-show', () => { if (!editor.isDestroyed()) editor.show(); });
  editor.on('focus', () => { if (docxEditorWin === editor) setDocxMenu(); });
  editor.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  editor.webContents.on('will-navigate', (event) => event.preventDefault());
  editor.webContents.on('will-redirect', (event) => event.preventDefault());
  editor.webContents.on('will-attach-webview', (event) => event.preventDefault());
  editor.webContents.on('render-process-gone', (_event, details) => {
    if (details?.reason === 'clean-exit' || docxEditorWin !== editor) return;
    // 渲染进程崩溃后编辑页无法再响应保存/关闭提示，释放窗口避免应用陷入无法关闭的状态。
    if (docxEditorState) { docxEditorState.saveAfterClose = false; docxEditorState.allowClose = true; }
    if (!editor.isDestroyed()) editor.destroy();
  });
  editor.on('close', (event) => {
    if (!docxEditorState) return;
    if (docxEditorState.allowClose) return;
    event.preventDefault();
    if (docxEditorState.saving || docxEditorState.saveAfterClose || docxEditorState.closingPrompt) return;
    if (!docxEditorState.dirty) {
      docxEditorState.allowClose = true;
      editor.destroy();
      return;
    }
    void handleDocxClose(editor);
  });
  editor.on('closed', () => {
    if (docxEditorWin === editor) { docxEditorWin = null; docxEditorState = null; }
    if (win && !win.isDestroyed()) { win.focus(); setMainMenu(); }
  });
  editor.loadURL(docxEditor.VIEWER_URL);
}
// 退出应用后静默运行 NSIS 安装器：安装器检测到应用仍在运行会中止安装，
// 所以让 PowerShell 等本进程退出，再拉起因而不需要用户手动点安装包。
function launchInstaller(installerPath) {
  const command = updates.buildInstallerCommand({ installerPath, pid: process.pid });
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', command], { detached: true, stdio: 'ignore' });
  ps.on('error', () => {
    const fallback = spawn(installerPath, ['/S'], { detached: true, stdio: 'ignore' });
    fallback.on('error', () => {});
    fallback.unref();
  });
  ps.unref();
  // 立即拆掉窗口：window-all-closed 会退出应用，安装器等到进程结束后再运行。
  installingUpdate = true;
  closing = true;
  if (closeFallbackTimer) { clearTimeout(closeFallbackTimer); closeFallbackTimer = null; }
  if (win && !win.isDestroyed()) win.destroy();
}
function menuTemplate() {
  const item = (label, action, accelerator) => ({ label, ...(accelerator ? { accelerator } : {}), click: () => action === 'fullscreen' ? win.setFullScreen(!win.isFullScreen()) : sendCommand(action) });
  const recentSubmenu = (sessionState?.recentDocs || []).map((doc) => ({
    label: doc.path,
    click: () => sendCommand('openRecent', doc.path),
  }));
  const recentItem = { label: '打开最近', submenu: recentSubmenu.length > 0 ? recentSubmenu : [{ label: '（暂无最近文档）', enabled: false }] };
  return [
    { label: '文件', submenu: [item('新建', 'new', 'CommandOrControl+N'), item('打开', 'open', 'CommandOrControl+O'), recentItem, item('打开文件夹…', 'folderAdd'), item('保存', 'save', 'CommandOrControl+S'), item('另存为', 'saveAs', 'CommandOrControl+Shift+S'), { type: 'separator' }, item('搜索文件夹…', 'search', 'CommandOrControl+Shift+F'), { type: 'separator' }, item('导出 HTML', 'exportHtml'), item('导出 PDF', 'exportPdf'), item('导出 Word (.docx)', 'exportDocx'), item('导入 Word (.docx)…', 'importDocx'), item('编辑 Word (.docx)…', 'editDocx'), item('导出 PDF 设置…', 'exportPdfSettings'), item('预览 PDF…', 'previewPdf'), item('查看图片…', 'previewImage'), item('插入图片…', 'insertImage'), { type: 'separator' }, item('关闭', 'close')] },
    { label: '编辑', submenu: [item('撤销', 'undo', 'CommandOrControl+Z'), item('重做', 'redo', 'CommandOrControl+Y'), { label: '重做（备用）', visible: false, accelerator: 'CommandOrControl+Shift+Z', click: () => sendCommand('redo') }, { type: 'separator' }, {role:'cut',label:'剪切'}, {role:'copy',label:'复制'}, {role:'paste',label:'粘贴'}, {role:'selectAll',label:'全选'}, { type: 'separator' }, item('粗体', 'bold', 'CommandOrControl+B'), item('斜体', 'italic', 'CommandOrControl+I'), item('链接', 'link', 'CommandOrControl+K'), item('查找替换…', 'find', 'CommandOrControl+F'), { label: '替换…', visible: false, accelerator: 'CommandOrControl+H', click: () => sendCommand('replace') }] },
    { label: '视图', submenu: [item('源文', 'source', 'CommandOrControl+/'), item('沉浸写作', 'focus', 'F8'), item('主题', 'theme'), item('液态玻璃', 'glass'), item('大纲', 'outline'), item('全屏', 'fullscreen', 'F11')] },
    { label: 'AI', submenu: [item('AI 助手面板', 'aiPanel', 'CommandOrControl+Shift+Space'), { type: 'separator' }, item('改写选中', 'aiRewrite'), item('精简选中', 'aiCondense'), item('扩写选中', 'aiExpand'), item('解释选中', 'aiExplain'), item('检查逻辑', 'aiLogic'), { type: 'separator' }, item('AI 服务设置…', 'aiSettings')] },
    { label: '帮助', submenu: [item('使用说明', 'help'), { type: 'separator' }, { label: '检查更新', id: 'check-updates', click: () => sendCommand('checkUpdates') }] }
  ];
}
function createWindow() {
  // 默认窗口 1360×860：评审实测 1200×820 下三层头部占 249px、工具栏折行；放宽到桌面常规宽度。
  // minWidth/minHeight 不动，窄窗仍走既有折叠/折行契约。
  win = new BrowserWindow({ width: 1360, height: 860, minWidth: 760, minHeight: 520, show: false, backgroundColor: '#f6f5f1', title: '墨页', webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.once('ready-to-show', () => win.show());
  win.on('focus', () => { if (win && !win.isDestroyed() && !(docxEditorWin && !docxEditorWin.isDestroyed() && docxEditorWin.isFocused())) setMainMenu(); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  // Renderer permissions: clipboard-read is needed for paste; everything else denied.
  win.webContents.session.setPermissionRequestHandler((_webContents, permission, callback) => {
    // Allow clipboard-read for paste operations, deny others
    if (permission === 'clipboard-read') callback(true);
    else callback(false);
  });
  win.webContents.session.setPermissionCheckHandler(() => false);
  win.webContents.session.on('will-download', (_event, item) => item.cancel());
  win.on('close', (event) => {
    if (closing) return;
    event.preventDefault();
    sendCommand('close');
    // Fallback: if the renderer never responds (crashed, hung, or busy too long),
    // force-close after a timeout so the user is never trapped.
    if (closeFallbackTimer) clearTimeout(closeFallbackTimer);
    closeFallbackTimer = setTimeout(() => {
      if (!closing && win && !win.isDestroyed()) {
        closing = true;
        win.destroy();
      }
    }, 10000);
  });
  win.webContents.on('render-process-gone', () => {
    if (!closing) { closing = true; }
    if (win && !win.isDestroyed()) win.destroy();
  });
  // 主窗口是应用的根：它关掉时预览窗口一并销毁，否则应用会挂着只剩一个预览窗口。
  win.on('closed', () => {
    if (pdfViewerWin && !pdfViewerWin.isDestroyed()) pdfViewerWin.destroy();
    if (imageViewerWin && !imageViewerWin.isDestroyed()) imageViewerWin.destroy();
    // 主窗口关闭时：Word 编辑器无未保存修改，或应用正在退出/更新，则一并销毁；
    // 有未保存修改时保留编辑窗口，避免静默丢失内容，等用户自己保存或关闭。
    if (docxEditorWin && !docxEditorWin.isDestroyed() && (installingUpdate || !docxEditorState?.dirty)) docxEditorWin.destroy();
    else if (docxEditorWin && !docxEditorWin.isDestroyed()) setDocxMenu();
  });
  setMainMenu();
  win.loadFile(ENTRY);
}
app.on('second-instance', (_event, commandLine) => {
  const candidate = commandLinePath(commandLine);
  if (candidate) pendingPath = candidate;
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.focus();
  sendCommand('openPending');
});
app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return app.quit();
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate()));
  // 预览协议：只服务 pdf-preview.cjs 的固定白名单（预览页三件套 + vendor/pdf/**），
  // 只读、只接受 GET，用户文档永不经过这里。
  protocol.handle(pdfPreview.SCHEME, async (request) => {
    if (request.method !== 'GET') return new Response('method not allowed', { status: 405 });
    let file = null;
    try {
      const url = new URL(request.url);
      if (url.host === pdfPreview.HOST) file = await pdfPreview.resolveExistingViewerAsset(WEB_ROOT, url.pathname);
    } catch { file = null; }
    if (!file) return new Response('not found', { status: 404 });
    try {
      const data = await fsp.readFile(file);
      return new Response(data, { status: 200, headers: { 'content-type': pdfPreview.contentType(file), 'cache-control': 'no-store' } });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });
  // 图片查看器协议：只服务 image-preview.cjs 的固定白名单（预览页四件套），
  // 只读、只接受 GET，用户图片永不经过这里（字节只走 IPC）。
  protocol.handle(imagePreview.SCHEME, async (request) => {
    if (request.method !== 'GET') return new Response('method not allowed', { status: 405 });
    let file = null;
    try {
      const url = new URL(request.url);
      if (url.host === imagePreview.HOST) file = await imagePreview.resolveExistingViewerAsset(WEB_ROOT, url.pathname);
    } catch { file = null; }
    if (!file) return new Response('not found', { status: 404 });
    try {
      const data = await fsp.readFile(file);
      return new Response(data, { status: 200, headers: { 'content-type': imagePreview.contentType(file), 'cache-control': 'no-store' } });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });
  // Word 编辑器协议：只服务 desktop/docx-editor-assets 里的构建产物白名单（页面、JS、CSS、wasm、字体）；
  // 只读、只接受 GET，用户 Word 文档字节永不经过这里（只走 IPC）。
  protocol.handle(docxEditor.SCHEME, async (request) => {
    if (request.method !== 'GET') return new Response('method not allowed', { status: 405 });
    let file = null;
    try {
      const url = new URL(request.url);
      if (url.host === docxEditor.HOST) file = await docxEditor.resolveExistingViewerAsset(DOCX_ASSETS_ROOT, url.pathname);
    } catch { file = null; }
    if (!file) return new Response('not found', { status: 404 });
    try {
      const data = await fsp.readFile(file);
      return new Response(data, { status: 200, headers: { 'content-type': docxEditor.contentType(file), 'cache-control': 'no-store' } });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });
  let ipcLock = Promise.resolve();
  ipcMain.handle('desktop:perform', (event, action, snapshot, params) => {
    if (!isTrusted(event)) throw new Error('不受信任的桌面请求');
    const result = ipcLock.then(() => perform(action, snapshot, params));
    ipcLock = result.catch(() => {});
    return result.catch(error => { throw new Error(error.message || '桌面操作失败'); });
  });
  // Local images never travel as file paths — only a validated data URL comes back, and
  // only when the path resolves inside the open document's own directory.
  ipcMain.handle('desktop:image', async (event, relativePath) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的桌面请求' };
    try {
      const image = await files.readImage(opened?.filepath ? path.dirname(opened.filepath) : null, relativePath);
      return { ok: true, dataUrl: image.dataUrl };
    } catch (error) {
      return { ok: false, message: error.message || '图片读取失败' };
    }
  });
  ipcMain.handle('desktop:exportHtml', async (event, html) => {
    if (!isTrusted(event)) return { canceled: true };
    try {
      if (typeof html !== 'string' || !html || Buffer.byteLength(html, 'utf8') > files.MAX_BYTES) throw new Error('导出内容超过 10 MB 限制');
      const defaultPath = path.join(app.getPath('documents'), safeDocumentName(state.filename).replace(/\.(md|markdown|txt)$/i, '') + '.html');
      const picked = await dialog.showSaveDialog(win, { title: '导出 HTML', defaultPath, filters: [{ name: 'HTML 文档', extensions: ['html', 'htm'] }] });
      if (picked.canceled || !picked.filePath) return { canceled: true };
      const written = await files.writeHtmlFile(picked.filePath, html);
      return { exported: true, filename: written.filename, filepath: written.filepath };
    } catch (error) {
      return { error: error.message || '导出失败' };
    }
  });
  // Clipboard images land next to the open document; the directory is derived from the
  // main process's own state, never from renderer input.
  ipcMain.handle('desktop:writeImage', async (event, mime, bytes) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的桌面请求' };
    try {
      if (!opened?.filepath) throw new Error('请先保存文档（Ctrl+S），再插入图片');
      const filename = await files.writeImageFile(path.dirname(opened.filepath), mime, Buffer.from(bytes));
      return { ok: true, filename };
    } catch (error) {
      return { ok: false, message: error.message || '图片写入失败' };
    }
  });
  // 本地选图（插入 / 替换）：对话框由主进程弹出，路径不出主进程；每张图片按写入文档的同一
  // 口径校验（5 MB、扩展名、魔数）后复制到当前文档目录，返回相对文件名与 alt 文本。
  ipcMain.handle('desktop:pickImages', async (event, multiple) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的桌面请求' };
    try {
      if (!opened?.filepath) throw new Error('请先保存文档（Ctrl+S），再插入图片');
      if (typeof multiple !== 'boolean') throw new Error('无效的图片选择参数');
      const picked = await dialog.showOpenDialog(win, {
        title: multiple ? '插入图片' : '替换图片',
        properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif'] }],
      });
      if (picked.canceled || !picked.filePaths?.length) return { canceled: true };
      const selected = multiple ? picked.filePaths : picked.filePaths.slice(0, 1);
      const dir = path.dirname(opened.filepath);
      const images = [];
      const errors = [];
      for (const selectedPath of selected) {
        try {
          const doc = await imagePreview.readImageDocument(selectedPath, fsp, { maxBytes: files.MAX_IMAGE_BYTES });
          const filename = await files.writeImageFile(dir, doc.mime, doc.buffer, fsp, { prefix: multiple ? '图片' : '替换图片' });
          const alt = path.basename(selectedPath, path.extname(selectedPath)).slice(0, 80) || '图片';
          images.push({ filename, alt });
        } catch (error) {
          errors.push(error.message || '图片导入失败');
        }
      }
      if (!images.length) return { ok: false, message: errors[0] || '没有可插入的图片' };
      return { ok: true, images, ...(errors.length ? { warning: errors[0] } : {}) };
    } catch (error) {
      return { ok: false, message: error.message || '图片选择失败' };
    }
  });
  // 灯箱旋转 / 翻转后的画面另存为新的 PNG；只写用户通过保存对话框确认的路径，绝不覆盖原图。
  ipcMain.handle('desktop:saveImage', async (event, bytes) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的桌面请求' };
    try {
      const buffer = Buffer.from(bytes);
      if (!buffer.length) throw new Error('图片内容为空');
      if (buffer.length > files.MAX_BYTES) throw new Error('导出图片超过 10 MB 限制');
      if (!files.sniffImageType('.png', buffer)) throw new Error('图片内容与 PNG 类型不一致');
      const base = safeDocumentName(state.filename).replace(/\.(md|markdown|txt)$/i, '') || '未命名';
      const defaultPath = path.join(app.getPath('documents'), `${base}-变换.png`);
      const picked = await dialog.showSaveDialog(win, { title: '另存变换后的图片', defaultPath, filters: [{ name: 'PNG 图片', extensions: ['png'] }] });
      if (picked.canceled || !picked.filePath) return { canceled: true };
      if (path.extname(picked.filePath).toLowerCase() !== '.png') throw new Error('仅支持另存为 .png 文件');
      const written = await files.writeBinaryFile(picked.filePath, buffer);
      return { ok: true, filepath: written.filepath, filename: written.filename };
    } catch (error) {
      return { ok: false, message: error.message || '图片另存失败' };
    }
  });
  // PDF export reuses the same offline HTML pipeline as "导出 HTML"; a hidden sandboxed
  // window prints it so formulas stay as MathML and images stay as embedded data URLs.
  // 第二个参数是导出选项（纸张 / 方向 / 页边距 / 页眉 / 页码 / 书签 / 分页保护）；
  // 缺省或 null 时等价于本功能上线前的行为。书签在打印后追加，任何失败都退回原始 PDF。
  ipcMain.handle('desktop:exportPdf', async (event, html, rawOptions) => {
    if (!isTrusted(event)) return { canceled: true };
    let printer = null;
    let printerSession = null;
    let tempHtml = null;
    try {
      if (typeof html !== 'string' || !html || Buffer.byteLength(html, 'utf8') > files.MAX_BYTES) throw new Error('导出内容超过 10 MB 限制');
      const options = validPdfExportOptions(rawOptions);
      const title = safeDocumentName(state.filename).replace(/\.(md|markdown|txt)$/i, '') || '未命名';
      const defaultPath = path.join(app.getPath('documents'), `${title}.pdf`);
      const picked = await dialog.showSaveDialog(win, { title: '导出 PDF', defaultPath, filters: [{ name: 'PDF 文档', extensions: ['pdf'] }] });
      if (picked.canceled || !picked.filePath) return { canceled: true };
      if (path.extname(picked.filePath).toLowerCase() !== '.pdf') throw new Error('仅支持导出为 .pdf 文件');
      // A temp file (not a data URL) keeps the pipeline free of navigation size limits.
      const stamp = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
      tempHtml = path.join(app.getPath('temp'), `inkstone-export-${stamp}.html`);
      // 临时 HTML 含正文与内嵌图片，限定仅当前用户可读写（Windows 上 mode 仅部分生效，目录 ACL 仍是主防线）。
      await fs.promises.writeFile(tempHtml, html, { encoding: 'utf8', mode: 0o600 });
      // 打印窗口用独立 temp: 分区会话并拦截非 file:/data:/blob: 请求，保证导出离线完成；
      // 不能挂默认会话的 webRequest（过滤器不随窗口销毁，会误伤主窗口后续加载的网络图片）。
      printer = new BrowserWindow({
        show: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          javascript: false,
          images: true,
          partition: `temp:inkstone-pdf-print-${stamp}`,
        },
      });
      printerSession = printer.webContents.session;
      printerSession.webRequest.onBeforeRequest((details, callback) => {
        callback({ cancel: !/^(file:|data:|blob:)/i.test(details.url) });
      });
      printer.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      printer.webContents.on('will-navigate', (event) => event.preventDefault());
      await printer.loadFile(tempHtml);
      let pdf = await printer.webContents.printToPDF(pdfExport.buildPrintToPdfOptions(options, { title }));
      const warnings = [];
      if (options.outline) {
        const outlined = await pdfOutline.addOutlineToPdf(pdf, pdfExport.extractHeadings(html));
        pdf = outlined.buffer;
        warnings.push(...outlined.warnings);
      }
      const written = await files.writeBinaryFile(picked.filePath, pdf);
      return { exported: true, filename: written.filename, filepath: written.filepath, warnings };
    } catch (error) {
      return { error: error.message || '导出失败' };
    } finally {
      if (printerSession && printerSession.webRequest) {
        try { printerSession.webRequest.onBeforeRequest(null); } catch { /* 会话已回收时忽略 */ }
      }
      if (printer && !printer.isDestroyed()) printer.destroy();
      if (tempHtml) fs.unlink(tempHtml, () => {});
    }
  });
  // 内置 PDF 预览：路径只由对话框产生，渲染层给不出路径；读入内存后交给预览窗口。
  ipcMain.handle('desktop:previewPdf', async (event) => {
    if (!isTrusted(event)) return { canceled: true };
    try {
      const picked = await dialog.showOpenDialog(win, { title: '预览 PDF', properties: ['openFile'], filters: [{ name: 'PDF 文档', extensions: ['pdf'] }] });
      if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
      const doc = await pdfPreview.readPdfDocument(picked.filePaths[0]);
      openPdfViewer(doc);
      // 不回传绝对路径：渲染层只用文件名提示，路径留在主进程，减少桥接泄露面。
      return { opened: true, filename: doc.filename };
    } catch (error) {
      return { error: error.message || '无法预览 PDF' };
    }
  });
  // 预览页只取「当前这份 PDF」，且只有预览窗口自己的 origin 能调用。
  ipcMain.handle('desktop:pdfDocument', (event) => {
    if (!isViewerTrusted(event)) return { error: '不受信任的预览请求' };
    if (!pdfViewerDoc) return { error: '没有已打开的 PDF' };
    return { filename: pdfViewerDoc.filename, bytes: pdfViewerDoc.buffer };
  });
  // 内置图片查看器：路径只由对话框产生，渲染层给不出路径；读入内存后交给查看器窗口。
  // 列表只取同目录的常规图片文件；选中的那张若不在列表里（例如它是软链接），
  // 就只放它自己——翻页永远只在列表内进行，不猜位置。
  ipcMain.handle('desktop:previewImage', async (event) => {
    if (!isTrusted(event)) return { canceled: true };
    try {
      const picked = await dialog.showOpenDialog(win, { title: '查看图片', properties: ['openFile'], filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif'] }] });
      if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
      const filePath = picked.filePaths[0];
      const doc = await imagePreview.readImageDocument(filePath);
      const dir = path.dirname(filePath);
      const siblings = await imagePreview.listSiblingImages(dir);
      const basename = path.basename(filePath);
      let index = siblings.names.indexOf(basename);
      if (index < 0) {
        const lower = basename.toLowerCase();
        index = siblings.names.findIndex((name) => name.toLowerCase() === lower);
      }
      // 选中的那张不在前 500 张列表里（例如软链接或排序在第 500 张之后）时只放它自己，
      // 但仍保留 siblings.truncated，让查看器如实提示目录内图片较多，而不是显示「1 / 1」。
      openImageViewer({ dir, files: index < 0 ? [basename] : siblings.names, truncated: siblings.truncated, index: index < 0 ? 0 : index, doc });
      // 不回传绝对路径：渲染层只用文件名提示，路径留在主进程，减少桥接泄露面。
      return { opened: true, filename: doc.filename };
    } catch (error) {
      return { error: error.message || '无法打开图片' };
    }
  });
  // 查看器只取「当前目录列表」与「当前这张图」，且只有查看器窗口自己的 origin 能调用。
  ipcMain.handle('desktop:imageList', (event) => {
    if (!isImageViewerTrusted(event)) return { error: '不受信任的预览请求' };
    if (!imageViewerState) return { error: '没有已打开的图片' };
    return { names: imageViewerState.files, index: imageViewerState.index, truncated: imageViewerState.truncated };
  });
  ipcMain.handle('desktop:imageDocument', (event) => {
    if (!isImageViewerTrusted(event)) return { error: '不受信任的预览请求' };
    if (!imageViewerState) return { error: '没有已打开的图片' };
    const doc = imageViewerState.doc;
    return { filename: doc.filename, mime: doc.mime, bytes: doc.buffer };
  });
  // 按序号换图：序号由主进程按当前列表长度复核，路径仍由主进程按目录拼出；
  // 读取时带 baseDir，包含判断走词法 + realpath 双重口径，目录里的软链接带不出这个目录。
  ipcMain.handle('desktop:imageOpen', async (event, index) => {
    if (!isImageViewerTrusted(event)) return { error: '不受信任的预览请求' };
    if (!imageViewerState) return { error: '没有已打开的图片' };
    try {
      const target = validImageIndex(index);
      if (target >= imageViewerState.files.length) throw new Error('图片序号超出范围');
      const doc = await imagePreview.readImageDocument(path.join(imageViewerState.dir, imageViewerState.files[target]), fsp, { baseDir: imageViewerState.dir });
      imageViewerState = { ...imageViewerState, index: target, doc };
      if (imageViewerWin && !imageViewerWin.isDestroyed()) imageViewerWin.setTitle(`图片 · ${doc.filename}`);
      return { filename: doc.filename, mime: doc.mime, bytes: doc.buffer };
    } catch (error) {
      return { error: error.message || '无法读取图片' };
    }
  });
  // 内置 Word 编辑器：路径只由主进程对话框产生，渲染层给不出路径；读入内存后交给编辑窗口。
  // 同一时刻只允许一个 Word 编辑窗口；当前文档有未保存修改时先提示保存/关闭，避免覆盖。
  ipcMain.handle('desktop:editDocx', async (event) => {
    if (!isTrusted(event)) return { canceled: true };
    try {
      if (dirtyDocxEditorOpen()) return blockDirtyDocxOpen();
      const picked = await dialog.showOpenDialog(win, { title: '编辑 Word', properties: ['openFile'], filters: [{ name: 'Word 文档', extensions: ['docx'] }] });
      if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
      // 对话框/读盘期间当前 Word 文档可能已变脏，提交新文档前必须复查，避免覆盖未保存修改。
      if (dirtyDocxEditorOpen()) return blockDirtyDocxOpen();
      const doc = await docxEditor.readDocxDocument(picked.filePaths[0]);
      if (dirtyDocxEditorOpen()) return blockDirtyDocxOpen();
      openDocxEditor(doc);
      // 不回传绝对路径：渲染层只用文件名提示，路径留在主进程，减少桥接泄露面。
      return { opened: true, filename: doc.filename };
    } catch (error) {
      return { error: error.message || '无法打开 Word 文档' };
    }
  });
  // 编辑窗口只取「当前这份 Word 文档」，且只有编辑窗口自己的 origin 能调用。
  ipcMain.handle('desktop:docxDocument', (event) => {
    if (!isDocxEditorTrusted(event)) return { error: '不受信任的编辑请求' };
    if (!docxEditorState) return { error: '没有已打开的 Word 文档' };
    return { filename: docxEditorState.filename, bytes: docxEditorState.buffer };
  });
  async function saveDocxFromRenderer(event, rawBytes, saveAs, revision) {
    if (!isDocxEditorTrusted(event)) return { error: '不受信任的编辑请求' };
    if (!docxEditorState) return { error: '没有已打开的 Word 文档' };
    const state = docxEditorState;
    if (state.saving) return { error: '正在保存，请稍候' };
    state.saving = true;
    try {
      if (!Number.isInteger(revision) || revision < 0) throw new Error('无效的编辑版本');
      state.editRevision = Math.max(state.editRevision || 0, revision);
      const bytes = docxEditor.validateDocxBytes(rawBytes);
      let targetPath;
      if (saveAs) {
        targetPath = await pickDocxSavePath(state);
        if (!targetPath) { state.saveAfterClose = false; return { canceled: true }; }
      } else if (!state.filepath) {
        targetPath = await pickDocxSavePath(state);
        if (!targetPath) { state.saveAfterClose = false; return { canceled: true }; }
      } else {
        targetPath = state.filepath;
        if (state.fingerprint) {
          const current = await docxEditor.currentFingerprint(targetPath);
          if (!docxEditor.sameFingerprint(current, state.fingerprint)) {
            const choice = await chooseDocxConflict(docxEditorWin);
            if (choice === 'cancel') { state.saveAfterClose = false; return { canceled: true }; }
            if (choice === 'saveAs') {
              targetPath = await pickDocxSavePath(state);
              if (!targetPath) { state.saveAfterClose = false; return { canceled: true }; }
            }
          }
        }
      }
      const written = await docxEditor.writeDocxAtomic(targetPath, bytes);
      state.filepath = written.filepath;
      state.filename = written.filename;
      state.fingerprint = written.fingerprint;
      state.buffer = bytes;
      // 保存的是调用时快照；写盘期间若收到更高版本号的编辑，文档必须保持未保存状态。
      const newerEdits = state.editRevision > revision;
      state.dirty = newerEdits;
      updateDocxEditorTitle();
      if (state.saveAfterClose) {
        state.saveAfterClose = false;
        if (!newerEdits) {
          state.allowClose = true;
          setTimeout(() => { if (docxEditorWin && !docxEditorWin.isDestroyed()) docxEditorWin.destroy(); }, 0);
        }
      }
      return { saved: true, filename: written.filename, dirty: newerEdits };
    } catch (error) {
      state.saveAfterClose = false;
      return { error: error.message || '保存失败' };
    } finally {
      if (docxEditorState) docxEditorState.saving = false;
    }
  }
  // Word 保存：串行化避免并发写同一文件；路径与冲突处理全在主进程。
  ipcMain.handle('desktop:docxSave', (event, bytes, revision) => {
    const run = docxSaveLock.then(() => saveDocxFromRenderer(event, bytes, false, revision));
    docxSaveLock = run.catch(() => {});
    return run;
  });
  ipcMain.handle('desktop:docxSaveAs', (event, bytes, revision) => {
    const run = docxSaveLock.then(() => saveDocxFromRenderer(event, bytes, true, revision));
    docxSaveLock = run.catch(() => {});
    return run;
  });
  ipcMain.on('desktop:docxDirty', (event, dirty, revision) => {
    if (!isDocxEditorTrusted(event) || !docxEditorState || typeof dirty !== 'boolean') return;
    if (!Number.isInteger(revision) || revision < 0) return;
    // 过期消息（例如保存完成后的旧 revision=false）不能覆盖更新的编辑状态。
    if (revision < docxEditorState.editRevision) return;
    docxEditorState.editRevision = revision;
    if (docxEditorState.dirty === dirty) return;
    docxEditorState.dirty = dirty;
    updateDocxEditorTitle();
  });
  // 渲染层保存前失败（如超过 50 MB、内核序列化失败）时通知主进程，解除「关闭后保存」的等待态。
  ipcMain.on('desktop:docxSaveFailed', (event) => {
    if (!isDocxEditorTrusted(event) || !docxEditorState) return;
    docxEditorState.saveAfterClose = false;
  });
  // Word (.docx) 导出：复用离线 HTML 管线，公式由注入的栅格化器转 PNG，其余降级纯文本；
  // 写盘只走 files.writeBinaryFile 原子写，失败如实报错。
  ipcMain.handle('desktop:exportDocx', async (event, html) => {
    if (!isTrusted(event)) return { canceled: true };
    try {
      validExportDocxHtml(html);
      const title = safeDocumentName(state.filename).replace(/\.(md|markdown|txt)$/i, '') || '未命名';
      const defaultPath = path.join(app.getPath('documents'), `${title}.docx`);
      const picked = await dialog.showSaveDialog(win, { title: '导出 Word', defaultPath, filters: [{ name: 'Word 文档', extensions: ['docx'] }] });
      if (picked.canceled || !picked.filePath) return { canceled: true };
      if (path.extname(picked.filePath).toLowerCase() !== '.docx') throw new Error('仅支持导出为 .docx 文件');
      const rasterizer = (htmlWithMarkers, items) => rasterizeFormulas({ html: htmlWithMarkers, items, BrowserWindow, tempDir: app.getPath('temp') });
      const { buffer, warnings } = await docxExport.htmlToDocxBuffer(html, { title, rasterizeFormulas: rasterizer });
      const written = await files.writeBinaryFile(picked.filePath, buffer);
      return { exported: true, filename: written.filename, filepath: written.filepath, warnings };
    } catch (error) {
      return { error: error.message || '导出失败' };
    }
  });
  // Word (.docx) 导入：文件按不可信输入处理（绝对路径、.docx 扩展名、≤ 10 MB；解压膨胀与
  // 条目上限由 docx-import 模块二次把关）。产物 .md 落在源文件同目录，绝不覆盖已有文档；
  // 之后走既有打开路径 perform('open')，与 desktop:perform 共用同一把 ipcLock 串行化。
  ipcMain.handle('desktop:importDocx', async (event) => {
    if (!isTrusted(event)) return { canceled: true };
    let sourcePath = null;
    let importedPath = null;
    let warnings = [];
    let images = 0;
    try {
      const picked = await dialog.showOpenDialog(win, { title: '导入 Word', properties: ['openFile'], filters: [{ name: 'Word 文档', extensions: ['docx'] }] });
      if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
      sourcePath = picked.filePaths[0];
      if (!path.isAbsolute(sourcePath)) throw new Error('只允许打开本地绝对路径');
      if (path.extname(sourcePath).toLowerCase() !== '.docx') throw new Error('仅支持导入 .docx 文件');
      const stat = await fsp.stat(sourcePath);
      if (!stat.isFile()) throw new Error('所选路径不是文件');
      if (stat.size > docxImport.DOCX_MAX_BYTES) throw new Error('文件超过 10 MB 限制');
      const buffer = await fsp.readFile(sourcePath);
      const converted = await docxImport.docxBufferToMarkdown(buffer);
      warnings = converted.warnings;
      images = converted.images;
      // 目标 .md：同目录 <原名>.md；已存在则 -导入、-导入-2… 递增，绝不覆盖。
      const dir = path.dirname(sourcePath);
      const stem = safeDocumentName(`${path.basename(sourcePath).replace(/\.docx$/i, '')}.md`).replace(/\.(md|markdown|txt)$/i, '');
      let candidate = path.join(dir, `${stem}.md`);
      let attempt = 1;
      for (;;) {
        let exists = null;
        try { exists = await fsp.stat(candidate); } catch (error) { if (error.code !== 'ENOENT') throw new Error(`导入失败：${error.message}`); }
        if (!exists) break;
        const suffix = attempt === 1 ? '-导入' : `-导入-${attempt}`;
        candidate = path.join(dir, `${stem}${suffix}.md`);
        attempt += 1;
      }
      importedPath = candidate;
      await files.writeDocumentAtomic(importedPath, converted.markdown, { eol: 'lf', bom: false });
      const resultPromise = ipcLock.then(() => perform('open', state, { path: importedPath }));
      ipcLock = resultPromise.catch(() => {});
      const result = await resultPromise;
      if (result && result.canceled) return { canceled: true, source: sourcePath, importedPath, warnings, images };
      return { ...result, imported: true, source: sourcePath, importedPath, warnings, images };
    } catch (error) {
      return { error: error.message || '导入失败', source: sourcePath, importedPath, warnings, images };
    }
  });
  ipcMain.on('desktop:state', (event, next) => { if (!isTrusted(event) || closing) return; try { if (sameDesktopState(next, state)) return; const checked = assertSnapshot(next); state = { ...state, ...checked }; if (state.dirty) scheduleRecovery(); else clearRecovery().catch(() => {}); if (pendingAfterRestore) { pendingAfterRestore = false; setImmediate(() => sendCommand('openPending')); } } catch {} });
  // AI 能力层：选区操作、文档问答、修改审阅、Provider 配置
  ipcMain.handle('ai:actions', async (event) => { if (!isTrusted(event)) throw new Error('不受信任的 AI 请求'); return ai.getAvailableActions(); });
  ipcMain.handle('ai:selection', async (event, action, selection, document) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的 AI 请求' };
    try {
      if (typeof action !== 'string' || typeof selection !== 'string') throw new Error('无效的 AI 请求参数');
      const proposal = await ai.runSelectionAction(action, selection, document);
      return { ok: true, proposal };
    } catch (error) {
      return { ok: false, message: error.message || 'AI 操作失败' };
    }
  });
  ipcMain.handle('ai:document', async (event, question, document, history) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的 AI 请求' };
    try {
      if (typeof question !== 'string') throw new Error('无效的问题');
      const result = await ai.askDocument(question, document, Array.isArray(history) ? history : []);
      // trace 让用户看到 AI 到底检索了哪些步骤；不含文档正文，可安全渲染。
      return { ok: true, answer: result.answer, trace: result.trace || [], truncated: !!result.truncatedByStepLimit };
    } catch (error) {
      return { ok: false, message: error.message || 'AI 问答失败' };
    }
  });
  ipcMain.handle('ai:review', async (event, instruction, document) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的 AI 请求' };
    try {
      if (typeof instruction !== 'string') throw new Error('无效的修改要求');
      const result = await ai.reviewDocument(instruction, document);
      return { ok: true, review: result };
    } catch (error) {
      return { ok: false, message: error.message || 'AI 审阅失败' };
    }
  });
  // 功能 7：多文档检索与问答。渲染层只声明范围意图（当前文档 + 勾选的已导入文件夹），
  // 实际读哪些文档、读多少字由主进程在这里固定；请求的文件夹必须命中已导入白名单。
  ipcMain.handle('ai:multidoc', async (event, question, scope, document) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的 AI 请求' };
    try {
      // 与 preload 的 validMultidocQuestion / validMultidocScope 同一口径（tests/scope.test.cjs 锁定）。
      const q = validateMultidocQuestion(question);
      const checkedScope = validateMultidocScope(scope);
      const checkedDocument = validateAiDocument(document);
      const resolved = resolveScopeFolders(checkedScope, sessionState?.folders || []);
      if (!resolved.ok) return { ok: false, message: resolved.reason };
      const gathered = await ai.gatherScopeDocuments({
        scope: checkedScope,
        folders: resolved.roots,
        document: checkedDocument,
      });
      if (!gathered.documents.length) return { ok: false, message: '请至少选择一份文档' };
      const answer = await ai.askMultiDocument(q, gathered.documents);
      return {
        ok: true,
        answer,
        references: gathered.references,
        report: gathered.report,
        trace: [],
        truncated: gathered.report.truncated,
      };
    } catch (error) {
      return { ok: false, message: error.message || '多文档问答失败' };
    }
  });
  // 功能 8：AI 生成新文档草稿。与多文档问答同一套范围解析与白名单复核；
  // 本通道只把模型产出的草稿文本回渲染层审阅，不写盘、不触碰原文档。
  ipcMain.handle('ai:generate', async (event, prompt, scope, document) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的 AI 请求' };
    try {
      const checkedPrompt = validateDraftPrompt(prompt);
      const checkedScope = validateMultidocScope(scope);
      const checkedDocument = validateAiDocument(document);
      const resolved = resolveScopeFolders(checkedScope, sessionState?.folders || []);
      if (!resolved.ok) return { ok: false, message: resolved.reason };
      const gathered = await ai.gatherScopeDocuments({
        scope: checkedScope,
        folders: resolved.roots,
        document: checkedDocument,
      });
      if (!gathered.documents.length) return { ok: false, message: '请至少选择一份参考资料' };
      const draft = await ai.generateDocument({ prompt: checkedPrompt, documents: gathered.documents });
      return {
        ok: true,
        draft,
        references: gathered.references,
        report: gathered.report,
        trace: [],
        truncated: gathered.report.truncated,
      };
    } catch (error) {
      return { ok: false, message: error.message || 'AI 生成失败' };
    }
  });
  // 功能 9：AI 整理与结构化。structure/card 产出待审阅的新文档草稿；
  // outline 产出修改提案条目，二者都不直接覆盖原文。
  ipcMain.handle('ai:organize', async (event, mode, scope, document) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的 AI 请求' };
    try {
      const checkedMode = validateOrganizeMode(mode);
      const checkedScope = validateMultidocScope(scope);
      const checkedDocument = validateAiDocument(document);
      const resolved = resolveScopeFolders(checkedScope, sessionState?.folders || []);
      if (!resolved.ok) return { ok: false, message: resolved.reason };
      const gathered = await ai.gatherScopeDocuments({
        scope: checkedScope,
        folders: resolved.roots,
        document: checkedDocument,
      });
      if (!gathered.documents.length) return { ok: false, message: '请至少选择一份整理范围' };
      const result = await ai.organizeDocument({ mode: checkedMode, documents: gathered.documents });
      return {
        ok: true,
        ...result,
        references: gathered.references,
        report: gathered.report,
        trace: [],
        truncated: gathered.report.truncated,
      };
    } catch (error) {
      return { ok: false, message: error.message || 'AI 整理失败' };
    }
  });
  ipcMain.handle('ai:provider:status', async (event) => { if (!isTrusted(event)) return { ok: false }; return ai.getProviderStatus(); });
  // 上下文阈值由主进程下发，前端不再硬编码，避免提示与实际发送范围漂移。
  ipcMain.handle('ai:limits', async (event) => { if (!isTrusted(event)) return { ok: false }; return { ok: true, limits: ai.getContextLimits() }; });
  // 工作区（H2）：文件夹归组的结构与链接关系。只在本地索引上查询，不经过模型。
  // 范围固定为 sessionState 里登记的已导入文件夹，渲染层无法指定任意路径。
  ipcMain.handle('ai:workspace', async (event) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的工作区请求' };
    try {
      return { ok: true, workspace: await ai.describeWorkspace(sessionState?.folders || []) };
    } catch (error) {
      return { ok: false, message: error.message || '工作区索引失败' };
    }
  });
  ipcMain.handle('ai:links', async (event, query) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的链接查询请求' };
    try {
      if (query !== undefined && query !== null) {
        if (typeof query !== 'object' || Array.isArray(query)) throw new Error('无效的链接查询参数');
        // 与 preload 的 validLinkQuery 同一口径：非法就拒绝，不静默降级成「未指定标题」。
        // 三处校验（preload / 这里 / 工具 schema）行为必须一致，否则同一请求在不同层得到不同语义。
        for (const key of ['title', 'filename']) {
          if (query[key] !== undefined && (typeof query[key] !== 'string' || query[key].length > 200)) {
            throw new Error('无效的链接查询参数');
          }
        }
        if (query.broken !== undefined && typeof query.broken !== 'boolean') throw new Error('无效的链接查询参数');
      }
      const options = {
        title: typeof query?.title === 'string' ? query.title : undefined,
        filename: typeof query?.filename === 'string' ? query.filename : undefined,
        broken: query?.broken === true,
      };
      return { ok: true, links: await ai.documentLinks(sessionState?.folders || [], options) };
    } catch (error) {
      return { ok: false, message: error.message || '链接查询失败' };
    }
  });
  // 文件可能在应用外被改动；用户点「刷新」时丢弃缓存重建索引。
  ipcMain.handle('ai:workspace:refresh', async (event) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的工作区请求' };
    try {
      ai.invalidateWorkspace();
      return { ok: true, workspace: await ai.describeWorkspace(sessionState?.folders || []) };
    } catch (error) {
      return { ok: false, message: error.message || '工作区刷新失败' };
    }
  });
  ipcMain.handle('ai:provider:save', async (event, config) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的 AI 请求' };
    try { return { ok: true, status: await ai.saveProviderConfig(config || {}) }; }
    catch (error) { return { ok: false, message: error.message || '配置保存失败' }; }
  });
  ipcMain.handle('ai:provider:clear', async (event) => { if (!isTrusted(event)) return { ok: false }; try { return { ok: true, status: await ai.clearProviderConfig() }; } catch (error) { return { ok: false, message: error.message || '配置清除失败' }; } });
  // 任务运行时（17C）：主进程只做接线——信任校验、事件出口、文件夹来源都在这里固定。
  // 渲染层给不了路径：scope.folders 只是一个开关，真正检索哪些文件夹由 sessionState 决定。
  let taskRuntime = null;
  const taskStore = ai.createTaskStore({
    read: readTasks,
    write: writeTasks,
    // 进程内没有活动任务时，磁盘上的 running 一定是上次崩溃的残留，不需要等 24 小时。
    hasActiveTask: () => taskRuntime?.isActive() === true,
  });
  // 关联文档路径由主进程给出，渲染层不发路径——与 resolveFolders 同一边界。
  taskRuntime = ai.createTaskRuntime({
    send: (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); },
    resolveFolders: () => sessionState?.folders || [],
    store: taskStore,
  });
  // WP5.5：第五参 folder 为可选的「归属哪个已导入文件夹」意图：
  //   undefined → 旧逻辑，按当前文档路径推导所在文件夹；
  //   null → 明确不归属任何文件夹（未归档）；
  //   字符串 → 必须命中 sessionState.folders 白名单，命中才作为任务记录 folderPath。
  // documentPath 仍如实反映任务实际读取的当前文档，不随归属意图伪造。
  ipcMain.handle('ai:task:start', async (event, goal, scope, document, requestedFolder) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的任务请求' };
    let checkedFolder;
    try { checkedFolder = validTaskFolder(requestedFolder); }
    catch (error) { return { ok: false, message: error.message || '无效的任务归属文件夹' }; }
    let folderPath = null;
    if (checkedFolder === undefined) {
      const derivedPath = scope?.document === false ? null : (state.filepath || null);
      const folder = derivedPath && sessionState ? sessionState.folders.find((f) => withinFolder(f.path, derivedPath)) : null;
      folderPath = folder?.path || null;
    } else if (checkedFolder !== null) {
      if (!sessionState) {
        try { sessionState = await readSession(); }
        catch (error) { return { ok: false, message: error.message || '文件夹会话无法读取' }; }
      }
      if (!sessionState.folders.some((f) => f.path === checkedFolder)) {
        return { ok: false, message: '文件夹未导入或已被移除' };
      }
      folderPath = checkedFolder;
    }
    const documentPath = scope?.document === false ? null : (state.filepath || null);
    return taskRuntime.start(goal, scope, { trusted: true, document, documentPath, folderPath });
  });
  ipcMain.handle('ai:task:cancel', (event, taskId) => taskRuntime.cancel(taskId, { trusted: isTrusted(event) }));
  ipcMain.handle('ai:task:list', async (event) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的任务请求' };
    try { return { ok: true, tasks: await taskStore.list() }; }
    catch (error) { return { ok: false, message: error.message || '任务历史读取失败' }; }
  });
  ipcMain.handle('ai:task:rename', async (event, taskId, title) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的任务请求' };
    try { await taskStore.rename(taskId, title); return { ok: true, tasks: await taskStore.list() }; }
    catch (error) { return { ok: false, message: error.message || '重命名失败' }; }
  });
  ipcMain.handle('ai:task:delete', async (event, taskId) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的任务请求' };
    try {
      if (!await taskStore.remove(taskId)) return { ok: false, message: '任务不存在或已被删除' };
      return { ok: true, tasks: await taskStore.list() };
    } catch (error) { return { ok: false, message: error.message || '删除失败' }; }
  });
  // D2 变更集（WP5.1，R10 获批的最小例外）：只做持久化记录的读 / 追加 / 状态更新三件事。
  // 不设主进程 revert 或任何写文档通道——回退在渲染层走编辑器流水线；入参只收结构化记录/标识，
  // 不接收任意路径；记录只由主进程写 changesets.json。每个 handler 先 isTrusted 再自身边界校验。
  const changesetStore = ai.createChangesetStore({ read: readChangesets, write: writeChangesets });
  ipcMain.handle('ai:changeset:list', async (event, docKey) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的变更集请求' };
    try {
      const key = docKey === undefined || docKey === null ? null : validChangesetDocKey(docKey);
      return { ok: true, changesets: await changesetStore.list(key === null ? {} : { docKey: key }) };
    } catch (error) { return { ok: false, message: error.message || '变更集读取失败' }; }
  });
  ipcMain.handle('ai:changeset:add', async (event, record) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的变更集请求' };
    try {
      const checked = validChangeset(record);
      return { ok: true, changeset: await changesetStore.add(checked) };
    } catch (error) { return { ok: false, message: error.message || '变更集保存失败' }; }
  });
  ipcMain.handle('ai:changeset:update', async (event, id, patch) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的变更集请求' };
    try {
      const checkedId = validChangesetId(id);
      const checkedPatch = validChangesetPatch(patch);
      const changeset = await changesetStore.update(checkedId, checkedPatch);
      if (!changeset) return { ok: false, message: '变更集不存在或已被淘汰' };
      return { ok: true, changeset };
    } catch (error) { return { ok: false, message: error.message || '变更集更新失败' }; }
  });
  // 全文搜索：跨已导入文件夹的纯内存扫描
  ipcMain.handle('desktop:search', async (event, query, options) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的搜索请求' };
    try {
      if (typeof query !== 'string' || !query.trim()) throw new Error('请输入搜索关键词');
      if (!sessionState) sessionState = await readSession();
      const results = [];
      for (const folder of sessionState.folders) {
        const search = await folders.searchFolder(folder.path, query, options || {});
        if (search.results.length > 0) results.push({ folder: folder.path, ...search });
      }
      return { ok: true, results, totalMatches: results.reduce((sum, r) => sum + r.totalMatches, 0) };
    } catch (error) {
      return { ok: false, message: error.message || '搜索失败' };
    }
  });
  // 更新服务：渲染层只触发检查 / 下载 / 安装；地址、落盘路径与校验都在主进程内决定。
  ipcMain.handle('update:check', async (event) => {
    if (!isTrusted(event)) return { status: 'failed', message: '不受信任的更新请求' };
    return updates.checkForUpdates({ net, app, endpoint: process.env.INKSTONE_UPDATE_API });
  });
  ipcMain.handle('update:download', async (event, asset) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的更新请求' };
    try {
      if (!asset || typeof asset.name !== 'string' || !asset.name.trim() || !updates.isAllowedAssetUrl(asset.url)) throw new Error('无效的安装包信息');
      if (updateDownloading) return { ok: false, message: '已有下载任务在进行中' };
      updateDownloading = true;
      const dir = path.join(app.getPath('temp'), 'inkstone-update');
      // 清掉上一次下载，避免同名安装包被复用。
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      const targetPath = path.join(dir, path.basename(asset.name).replace(/[^\w.\-]+/g, '_'));
      const result = await updates.downloadAsset({
        fetchImpl: (url, options) => net.fetch(url, options),
        asset,
        targetPath,
        onProgress: ({ received, total }) => { if (win && !win.isDestroyed()) win.webContents.send('update:progress', { received, total }); },
      });
      const digest = await updates.verifyDigest(targetPath, asset.digest);
      if (!digest.verified) await fsp.unlink(targetPath).catch(() => {});
      updateFilePath = targetPath;
      return { ok: true, filePath: targetPath, bytes: result.bytes, total: result.total, verified: digest.verified };
    } catch (error) {
      updateFilePath = null;
      return { ok: false, message: error.message || '下载失败' };
    } finally {
      updateDownloading = false;
    }
  });
  ipcMain.handle('update:install', async (event, filePath) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的更新请求' };
    try {
      // 安装更新会销毁所有窗口；Word 有未保存修改时必须先阻止，不能等到启动安装器前才检查。
      if (dirtyDocxEditorOpen()) {
        focusDocxEditor();
        return { ok: false, message: '当前 Word 文档有未保存的修改，请先保存或关闭 Word 编辑窗口，再安装更新。' };
      }
      if (!filePath || path.resolve(filePath) !== path.resolve(updateFilePath || '')) throw new Error('安装包不存在，请重新下载');
      if (process.platform !== 'win32') return { ok: false, message: '当前平台不支持自动安装，请手动运行安装包' };
      launchInstaller(filePath);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error.message || '安装失败' };
    }
  });
  ipcMain.handle('update:reveal', async (event, filePath) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的更新请求' };
    try {
      if (!filePath || path.resolve(filePath) !== path.resolve(updateFilePath || '')) throw new Error('安装包不存在');
      shell.showItemInFolder(filePath);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error.message || '无法定位安装包' };
    }
  });
  // 文档分析：结构大纲与统计（纯本地，不调用远程模型）
  ipcMain.handle('ai:analyze', async (event, document) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的 AI 请求' };
    try {
      if (!document || typeof document.text !== 'string') throw new Error('无效的文档数据');
      return { ok: true, analysis: ai.analyzeDocument(document) };
    } catch (error) {
      return { ok: false, message: error.message || '文档分析失败' };
    }
  });
  // 文档摘要：调用远程模型生成
  ipcMain.handle('ai:summarize', async (event, document) => {
    if (!isTrusted(event)) return { ok: false, message: '不受信任的 AI 请求' };
    try {
      if (!document || typeof document.text !== 'string') throw new Error('无效的文档数据');
      const summary = await ai.summarizeDocument(document);
      return { ok: true, summary };
    } catch (error) {
      return { ok: false, message: error.message || '文档摘要失败' };
    }
  });
  createWindow();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { if (!closing) { clearTimeout(draftTimer); saveRecovery().catch(() => {}); } });
module.exports = { assertSnapshot, normalize: files.normalize, perform, menuTemplate, validExportDocxHtml, validPdfExportOptions, validImageIndex };

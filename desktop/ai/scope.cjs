'use strict';

// 范围校验与解析（任务层工作包）。
//
// 这是「阶段 0 上下文服务」的后端底座：渲染层只声明范围意图（当前文档 + 勾选的已导入
// 文件夹），主进程在这里把意图解析成实际可读的文档集合。校验分两层：
//   1. 形状校验：preload 与主进程各带一份（preload 沙箱不能 require 本地文件），
//      两处口径由 tests/scope.test.cjs 的一致性用例锁定；
//   2. 来源白名单：请求的每个文件夹必须命中 sessionState 里登记过的已导入文件夹，
//      未登记的一律拒绝，不静默退化成「读全部」。
//
// 本模块是主进程侧（main.cjs）与单测共用的纯函数集合；不读盘、不碰模型。

const path = require('node:path');

// 与任务目标（TASK_GOAL_MAX）同一档长度上限；文件夹条目数与单条长度都设硬顶，
// 避免一个坏请求把主进程上下文撑爆。
const MULTIDOC_LIMITS = Object.freeze({
  questionMax: 4000,
  foldersMax: 50,
  folderEntryMax: 1024,
});

// 功能 8（生成新文档）/ 功能 9（整理与结构化）的入参档位，与多文档问答同一量级。
const DRAFT_PROMPT_MAX = 4000;
const ORGANIZE_MODES = Object.freeze(['structure', 'card', 'outline']);
// 当前文档正文上限：与桌面文档上限（10 MB）及 preload validAiDocument 同口径。
const AI_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

// Windows 路径大小写不敏感，且可能带 \\?\ 前缀；与 tools.mjs / workspace.mjs
// 同一套规范化口径，否则 C:\docs 与 c:/Docs 会被当成两个不同文件夹。
function normalizeForCompare(target) {
  let value = String(target || '');
  if (/^\\\\\?\\/.test(value)) value = value.slice(4);
  value = path.normalize(value);
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function validateMultidocQuestion(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('请输入问题');
  const question = value.trim();
  if (question.length > MULTIDOC_LIMITS.questionMax) throw new Error('问题超过 4000 字限制');
  return question;
}

// 范围形状校验。返回规范化后的 { document: boolean, folders: string[] }。
// 只认这两个字段；多余字段、非布尔 / 非数组形状一律拒绝。
function validateMultidocScope(value) {
  if (value === undefined || value === null) throw new Error('请选择问答范围');
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的问答范围');
  const out = { document: false, folders: [] };
  for (const key of Object.keys(value)) {
    if (key === 'document') {
      if (typeof value.document !== 'boolean') throw new Error('无效的问答范围');
      out.document = value.document;
    } else if (key === 'folders') {
      if (!Array.isArray(value.folders)) throw new Error('无效的问答范围');
      if (value.folders.length > MULTIDOC_LIMITS.foldersMax) throw new Error('选择的文件夹数量过多');
      const seen = new Set();
      out.folders = [];
      for (const entry of value.folders) {
        if (typeof entry !== 'string' || !entry.trim()) throw new Error('无效的问答范围');
        if (entry.length > MULTIDOC_LIMITS.folderEntryMax) throw new Error('文件夹标识过长');
        const trimmed = entry.trim();
        if (seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.folders.push(trimmed);
      }
    } else {
      throw new Error('无效的问答范围');
    }
  }
  if (!out.document && out.folders.length === 0) throw new Error('请至少选择一个问答范围');
  return out;
}

// 功能 8：生成请求的用户意图（想写什么）。与问题同档长度，只收非空字符串。
function validateDraftPrompt(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('请描述想生成的文档内容');
  const prompt = value.trim();
  if (prompt.length > DRAFT_PROMPT_MAX) throw new Error('生成要求超过 4000 字限制');
  return prompt;
}

// 功能 9：整理模式枚举。只认结构化整理 / 知识卡片 / 章节补全三种，其余形状一律拒绝。
function validateOrganizeMode(value) {
  if (typeof value !== 'string' || !ORGANIZE_MODES.includes(value)) throw new Error('无效的整理方式');
  return value;
}

// 当前文档入参形状守卫（纵深防御，第二道闸）。contextIsolation 下 preload 是唯一入口，
// 主进程这里再按同一口径复核：null/undefined → 放行 null；其余必须是纯对象、text 与
// filename 都是字符串、正文字节封顶 10 MB；文件名截到 200 字。形状不对直接拒绝，不静默降级。
// 口径与 preload 的 validAiDocument 一致，两侧结论由 tests/scope.test.cjs 一致性用例锁定。
function validateAiDocument(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的文档数据');
  if (typeof value.text !== 'string' || typeof value.filename !== 'string') throw new Error('无效的文档数据');
  if (Buffer.byteLength(value.text, 'utf8') > AI_DOCUMENT_MAX_BYTES) throw new Error('文档内容超过 AI 处理限制');
  return { text: value.text, filename: value.filename.slice(0, 200) };
}

// 来源白名单复核：请求的每个文件夹必须命中登记过的已导入文件夹。
// 命中后返回登记过的规范路径（用登记值，不用请求值）；任一未命中即整体拒绝。
function resolveScopeFolders(scope, registered) {
  const registeredList = (Array.isArray(registered) ? registered : [])
    .map((entry) => (entry && typeof entry === 'object' ? entry.path : entry))
    .filter((entry) => typeof entry === 'string' && entry);
  const roots = [];
  for (const requested of scope.folders || []) {
    const hit = registeredList.find((reg) => normalizeForCompare(reg) === normalizeForCompare(requested));
    if (!hit) return { ok: false, reason: '只能选择已在墨页中导入的文件夹' };
    if (!roots.includes(hit)) roots.push(hit);
  }
  return { ok: true, roots };
}

module.exports = {
  MULTIDOC_LIMITS,
  DRAFT_PROMPT_MAX,
  ORGANIZE_MODES,
  AI_DOCUMENT_MAX_BYTES,
  validateMultidocQuestion,
  validateMultidocScope,
  validateDraftPrompt,
  validateOrganizeMode,
  validateAiDocument,
  resolveScopeFolders,
  normalizeForCompare,
};

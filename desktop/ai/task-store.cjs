'use strict';
// 条目 22：任务持久化。只存元数据——描述、路径、状态、步骤、成果计数，不存文档正文。
// 文件读写由 main.cjs 注入（同一套 enqueueRecovery + tmp/rename），本模块不碰文件系统，
// 因此可以在测试里用内存 read/write 直接跑。

const path = require('node:path');
const { ALLOWED_EXTENSIONS } = require('../files.cjs');
const { validTaskId, validTaskGoal, validTaskScope, validStepEntry, TASK_MAX_TRACE } = require('./task-runtime.cjs');

const TASK_STORE_VERSION = 1;
// 上限只防膨胀，不做归档。超出时淘汰最旧的终态记录，running 永不淘汰。
const TASK_STORE_MAX = 200;
const TASK_TITLE_MAX = 80;
const TASK_SUMMARY_MAX = 4000;
const TASK_STATUSES = new Set(['running', 'done', 'cancelled', 'error']);
// 崩溃残留的 running 记录：超过这个时长仍然没终态，读取时按 error 处理。
const TASK_STALE_MS = 24 * 60 * 60 * 1000;
const STALE_SUMMARY = '上次运行未正常结束';
const SUPERSEDED_SUMMARY = '任务被新的运行取代';

// 截断时不留半个代理对（与 task-runtime 的 clip 同口径）。
function clip(value, max) {
  let text = String(value ?? '').slice(0, max);
  const last = text.charCodeAt(text.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1);
  return text;
}

function isoOrNull(value) {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  return new Date(time).toISOString();
}

// 路径由主进程给出，但读盘时仍当作不可信输入复核：绝对路径 + Markdown 扩展名。
function safeDocumentPath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return null;
  if (!ALLOWED_EXTENSIONS.has(path.extname(value).toLowerCase())) return null;
  return value;
}
function safeFolderPath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return null;
  return value;
}

function deriveTitle(goal) {
  const line = String(goal ?? '').split('\n').map((part) => part.trim()).find(Boolean) || '未命名任务';
  return clip(line, 60);
}

function validTitle(value) {
  if (typeof value !== 'string') throw new Error('无效的任务标题');
  const title = value.trim();
  if (!title) throw new Error('标题不能为空');
  if (title.length > TASK_TITLE_MAX) throw new Error(`标题超过 ${TASK_TITLE_MAX} 字限制`);
  return title;
}

function byCreatedDesc(a, b) { return Date.parse(b.createdAt) - Date.parse(a.createdAt); }

// 单条记录：任一关键字段不合规就整条丢弃，不做「修正成另一个值」。
// 唯一例外是 title——旧记录没有 title 时用 goal 首行补出来，信息没有损失。
function sanitizeTask(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  let id;
  try { id = validTaskId(entry.id); } catch { return null; }
  const goal = typeof entry.goal === 'string' ? clip(entry.goal.trim(), 4000) : '';
  if (!goal) return null;
  const createdAt = isoOrNull(entry.createdAt);
  if (!createdAt) return null;

  const steps = [];
  if (Array.isArray(entry.steps)) {
    for (const raw of entry.steps.slice(0, TASK_MAX_TRACE)) {
      try { steps.push(validStepEntry(raw, true)); } catch { /* 单步坏了只丢这一步 */ }
    }
  }

  return {
    id,
    title: typeof entry.title === 'string' && entry.title.trim() ? clip(entry.title.trim(), TASK_TITLE_MAX) : deriveTitle(goal),
    goal,
    status: TASK_STATUSES.has(entry.status) ? entry.status : 'error',
    createdAt,
    finishedAt: isoOrNull(entry.finishedAt),
    scope: validTaskScope(entry.scope),
    documentPath: safeDocumentPath(entry.documentPath),
    folderPath: safeFolderPath(entry.folderPath),
    steps,
    summary: typeof entry.summary === 'string' ? clip(entry.summary, TASK_SUMMARY_MAX) : '',
    proposalCount: Number.isInteger(entry.proposalCount) && entry.proposalCount >= 0 && entry.proposalCount <= Number.MAX_SAFE_INTEGER ? entry.proposalCount : 0,
  };
}

function trimTasks(state, now = Date.now(), hasActiveTask) {
  state.tasks.sort(byCreatedDesc);
  // running 校正：明确知道「当前没有活动任务」时，所有 running 都是上次崩溃的残留——
  // 这比按年龄猜准确（24 小时启发式会让崩掉的记录冒充「进行中」一整天）。
  // hasActiveTask 未知（纯函数调用、单测）时才退回时间启发式。
  for (const task of state.tasks) {
    if (task.status !== 'running') continue;
    const stale = hasActiveTask === false
      || (hasActiveTask === undefined && now - Date.parse(task.createdAt) > TASK_STALE_MS);
    // running 记录本不该有摘要，有也是异常写入；状态说明优先，直接覆盖。
    if (stale) {
      task.status = 'error';
      task.finishedAt = task.finishedAt || task.createdAt;
      task.summary = STALE_SUMMARY;
    }
  }
  // running 唯一：同一时间只允许一个任务，多出来的（异常写入）标成被取代。
  const running = state.tasks.filter((task) => task.status === 'running');
  for (const task of running.slice(1)) {
    task.status = 'error';
    task.finishedAt = task.finishedAt || task.createdAt;
    task.summary = SUPERSEDED_SUMMARY;
  }
  // 超限时从最旧的终态开始淘汰；全是 running 的极端情况保留全部。
  for (let i = state.tasks.length - 1; i >= 0 && state.tasks.length > TASK_STORE_MAX; i -= 1) {
    if (state.tasks[i].status !== 'running') state.tasks.splice(i, 1);
  }
  while (state.tasks.length > TASK_STORE_MAX) state.tasks.pop();
  return state;
}

function sanitizeTasks(data, { now = Date.now(), hasActiveTask } = {}) {
  const empty = { version: TASK_STORE_VERSION, tasks: [] };
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.tasks)) return empty;
  const seen = new Set();
  const tasks = [];
  for (const entry of data.tasks) {
    const task = sanitizeTask(entry);
    if (task && !seen.has(task.id)) { seen.add(task.id); tasks.push(task); }
  }
  return trimTasks({ version: TASK_STORE_VERSION, tasks }, now, hasActiveTask);
}

function cloneTasks(state) {
  return { version: TASK_STORE_VERSION, tasks: state.tasks.map((task) => ({ ...task, scope: { ...task.scope }, steps: task.steps.map((step) => ({ ...step })) })) };
}

function createTaskStore({ read, write, now = () => Date.now(), hasActiveTask = () => undefined }) {
  if (typeof read !== 'function' || typeof write !== 'function') throw new TypeError('createTaskStore 需要 read 与 write');
  let data = { version: TASK_STORE_VERSION, tasks: [] };
  // 缓存的是「正在读」的 promise，不是「读过了」的布尔量。先置位再 await 会让并发调用者
  // 拿到空列表，随后整体写盘把还没读进来的历史覆盖掉——这条路径会让整份历史静默消失。
  let loading = null;
  let loaded = false;
  // 读不出来时禁止写：否则下一次 create/finish 会把无法读取的原文件整体替换成「只有新任务」。
  let degraded = false;
  // 变更串行：终态写入与用户重命名可能同时发生，不串行会后写覆盖先写。
  let chain = Promise.resolve();

  async function ensure() {
    if (loaded) return data;
    if (loading) return loading;
    loading = (async () => {
      try {
        data = sanitizeTasks(await read(), { now: now(), hasActiveTask: hasActiveTask() });
        degraded = false;
        loaded = true;
      } catch {
        // 失败不置 loaded：下次调用重试；期间任何写入都被 persist 挡住。
        degraded = true;
        data = { version: TASK_STORE_VERSION, tasks: [] };
      } finally {
        loading = null;
      }
      return data;
    })();
    return loading;
  }

  function mutate(fn) {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  }

  // 先落盘再改内存：写失败时内存保持旧值，列表与磁盘不会各说一套。
  async function persist(next) {
    if (degraded) throw new Error('任务历史无法读取，本次不写入，避免覆盖原文件');
    await write(trimTasks(next, now(), hasActiveTask()));
    data = next;
  }

  function findIndex(id) {
    try { validTaskId(id); } catch { return -1; }
    return data.tasks.findIndex((task) => task.id === id);
  }

  async function createTask(input = {}) {
    await ensure();
    const id = validTaskId(input.id);
    const goal = validTaskGoal(input.goal);
    const task = {
      id,
      title: deriveTitle(goal),
      goal,
      status: 'running',
      createdAt: new Date(now()).toISOString(),
      finishedAt: null,
      scope: validTaskScope(input.scope),
      documentPath: safeDocumentPath(input.documentPath),
      folderPath: safeFolderPath(input.folderPath),
      steps: [],
      summary: '',
      proposalCount: 0,
    };
    const next = cloneTasks(data);
    next.tasks.unshift(task);
    await persist(next);
    return { ...task, scope: { ...task.scope }, steps: [] };
  }

  async function finishTask(id, patch = {}) {
    await ensure();
    let index = findIndex(id);
    const next = cloneTasks(data);
    if (index === -1) {
      // create 那次写盘失败过，任务却真的跑完了：写盘恢复后按 fallback 补一条终态，
      // 不让成果（含提案计数）因为一条没写进去的 running 记录凭空消失。
      const fallback = patch.fallback && typeof patch.fallback === 'object' ? patch.fallback : null;
      if (!fallback) return null;
      try {
        const goal = validTaskGoal(fallback.goal);
        next.tasks.unshift({
          id: validTaskId(id),
          title: deriveTitle(goal),
          goal,
          status: 'running',
          createdAt: isoOrNull(fallback.createdAt) || new Date(now()).toISOString(),
          finishedAt: null,
          scope: validTaskScope(fallback.scope),
          documentPath: safeDocumentPath(fallback.documentPath),
          folderPath: safeFolderPath(fallback.folderPath),
          steps: [],
          summary: '',
          proposalCount: 0,
        });
      } catch { return null; }
      index = 0;
    }
    const task = next.tasks[index];
    if (TASK_STATUSES.has(patch.status)) task.status = patch.status;
    task.finishedAt = isoOrNull(patch.finishedAt) || new Date(now()).toISOString();
    if (Array.isArray(patch.steps)) {
      task.steps = patch.steps.slice(0, TASK_MAX_TRACE).map((raw) => { try { return validStepEntry(raw, true); } catch { return null; } }).filter(Boolean);
    }
    if (typeof patch.summary === 'string') task.summary = clip(patch.summary, TASK_SUMMARY_MAX);
    if (Number.isInteger(patch.proposalCount) && patch.proposalCount >= 0 && patch.proposalCount <= Number.MAX_SAFE_INTEGER) task.proposalCount = patch.proposalCount;
    await persist(next);
    return { ...task, scope: { ...task.scope }, steps: task.steps.map((step) => ({ ...step })) };
  }

  async function renameTask(id, title) {
    await ensure();
    const index = findIndex(id);
    if (index === -1) throw new Error('任务不存在或已被删除');
    const checked = validTitle(title);
    const next = cloneTasks(data);
    next.tasks[index].title = checked;
    await persist(next);
    return checked;
  }

  async function removeTask(id) {
    await ensure();
    const index = findIndex(id);
    if (index === -1) return false;
    const next = cloneTasks(data);
    next.tasks.splice(index, 1);
    await persist(next);
    return true;
  }

  async function list() {
    await ensure();
    return cloneTasks(data).tasks;
  }

  return {
    load: ensure,
    create: (input) => mutate(() => createTask(input)),
    finish: (id, patch) => mutate(() => finishTask(id, patch)),
    rename: (id, title) => mutate(() => renameTask(id, title)),
    remove: (id) => mutate(() => removeTask(id)),
    list,
  };
}

module.exports = {
  TASK_STORE_VERSION,
  TASK_STORE_MAX,
  TASK_TITLE_MAX,
  TASK_SUMMARY_MAX,
  TASK_STALE_MS,
  deriveTitle,
  validTitle,
  sanitizeTask,
  sanitizeTasks,
  createTaskStore,
};

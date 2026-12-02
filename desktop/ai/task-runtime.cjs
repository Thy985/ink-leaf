'use strict';
// 17C 任务运行时：用户发起、可中断的单任务。本模块不依赖 Electron，
// preload 与主进程共用同一份校验（三处校验行为必须一致，两份实现迟早漂移）。
// 主进程（main.cjs）只做接线：isTrusted → 这里；webContents.send → 这里。

const TASK_GOAL_MAX = 4000;
const TASK_ID_PATTERN = /^t_[a-z0-9]{6,40}$/;
const TASK_EVENT_TYPES = new Set(['step-start', 'step-end', 'done', 'error', 'cancelled']);
const TASK_OUTCOMES = new Set(['ok', 'rejected', 'error']);
const TASK_TEXT_MAX = 60000;
const TASK_MAX_ITEMS = 50;
const TASK_MAX_TRACE = 30;
// parseReviewItems 对四个字段统一 truncateText(…, 2000)，这里取同一个上界。
const TASK_ITEM_FIELD_MAX = 2000;
const TASK_MESSAGE_MAX = 500;

// 生产者侧兜底截断：校验层对超长是整条丢弃，而错误文案 / 模型文本不该因为超长就让用户什么都看不到。
// 结尾若是被切断的高位代理对就去掉，避免留下半个字符。
function clip(value, max) {
  let text = String(value ?? '').slice(0, max);
  const last = text.charCodeAt(text.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1);
  return text;
}

function validTaskGoal(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('请输入任务目标');
  if (value.length > TASK_GOAL_MAX) throw new Error('任务目标超过 4000 字限制');
  return value;
}

// 范围只认两个布尔开关：当前文档 / 已导入文件夹。渲染层不能指定路径——
// 文件夹由主进程按 sessionState 固定（与 ai:workspace 同一边界）。
function validTaskScope(value) {
  if (value === undefined || value === null) return { document: true, folders: false };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的任务范围');
  const out = { document: true, folders: false };
  for (const key of Object.keys(value)) {
    if (key !== 'document' && key !== 'folders') throw new Error('无效的任务范围');
    if (typeof value[key] !== 'boolean') throw new Error('无效的任务范围');
    out[key] = value[key];
  }
  if (!out.document && !out.folders) throw new Error('任务范围不能为空');
  return out;
}

function validTaskId(value) {
  if (typeof value !== 'string' || !TASK_ID_PATTERN.test(value)) throw new Error('无效的任务标识');
  return value;
}

// ---------------------------------------------------------------------------
// 事件校验：preload 的 onTaskEvent 回调只接收经这里校验的对象。
// 任一字段不合规 → 整条丢弃（返回 null），不静默修正成另一个值。
// ---------------------------------------------------------------------------

function boundedString(value, max, field) {
  if (typeof value !== 'string') throw new Error(`任务事件字段无效：${field}`);
  if (value.length > max) throw new Error(`任务事件字段过长：${field}`);
  return value;
}
function optionalString(value, max, field) {
  if (value === undefined || value === null) return undefined;
  return boundedString(value, max, field);
}
function nonNegInteger(value, field) {
  if (!Number.isInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) throw new Error(`任务事件字段无效：${field}`);
  return value;
}
// 与 parseReviewItems 同口径：条目至少有原文或建议之一，四个字段都截到 2000。
// 校验层不得比生产者更严——否则真实产出的 done 会在 IPC 边界被整条丢掉，面板永远停在「进行中」。
function validTaskItem(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('任务事件字段无效：items');
  const checked = {};
  for (const key of ['original', 'suggested', 'position', 'reason']) {
    const value = optionalString(item[key], TASK_ITEM_FIELD_MAX, key);
    if (value !== undefined) checked[key] = value;
  }
  if (!checked.original && !checked.suggested) throw new Error('任务事件字段无效：items');
  return checked;
}
function nonNegNumber(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`任务事件字段无效：${field}`);
  return value;
}
function validStepEntry(entry, withTiming) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('任务事件字段无效：trace');
  const out = {
    stepIndex: nonNegInteger(entry.stepIndex, 'stepIndex'),
    toolName: boundedString(entry.toolName, 64, 'toolName'),
    label: optionalString(entry.label, 100, 'label'),
    target: optionalString(entry.target, 100, 'target'),
    outcome: TASK_OUTCOMES.has(entry.outcome) ? entry.outcome : (() => { throw new Error('任务事件字段无效：outcome'); })(),
    reason: optionalString(entry.reason, 200, 'reason'),
  };
  if (withTiming) {
    out.durationMs = nonNegNumber(entry.durationMs, 'durationMs');
    if (entry.resultCount !== undefined) out.resultCount = nonNegInteger(entry.resultCount, 'resultCount');
  }
  for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
  return out;
}

function validTaskEvent(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  try {
    const out = { taskId: validTaskId(payload.taskId), type: payload.type };
    if (!TASK_EVENT_TYPES.has(payload.type)) return null;
    switch (payload.type) {
      case 'step-start':
        out.stepIndex = nonNegInteger(payload.stepIndex, 'stepIndex');
        break;
      case 'step-end': {
        const entry = validStepEntry(payload, true);
        Object.assign(out, { stepIndex: entry.stepIndex, toolName: entry.toolName, outcome: entry.outcome, durationMs: entry.durationMs });
        for (const key of ['label', 'target', 'reason', 'resultCount']) if (entry[key] !== undefined) out[key] = entry[key];
        const text = optionalString(payload.text, TASK_TEXT_MAX, 'text');
        if (text !== undefined) out.text = text;
        break;
      }
      case 'done': {
        out.text = boundedString(payload.text ?? '', TASK_TEXT_MAX, 'text');
        out.truncated = payload.truncated === true;
        const notice = optionalString(payload.notice, 500, 'notice');
        if (notice !== undefined) out.notice = notice;
        if (!Array.isArray(payload.trace) || payload.trace.length > TASK_MAX_TRACE) throw new Error('任务事件字段无效：trace');
        out.trace = payload.trace.map((entry) => validStepEntry(entry, true));
        if (payload.items !== undefined && payload.items !== null) {
          if (!Array.isArray(payload.items) || payload.items.length > TASK_MAX_ITEMS) throw new Error('任务事件字段无效：items');
          // 单条不合规只丢这一条，不连带丢掉整条 done（同批其它成果与模型文本不该陪葬）。
          out.items = payload.items.map((item) => { try { return validTaskItem(item); } catch { return null; } }).filter(Boolean);
        }
        break;
      }
      case 'error':
        out.message = boundedString(payload.message ?? '任务失败', 500, 'message');
        break;
      case 'cancelled':
        out.text = boundedString(payload.text ?? '', TASK_TEXT_MAX, 'text');
        out.steps = nonNegInteger(payload.steps, 'steps');
        break;
      default:
        return null;
    }
    return out;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 运行时：同一时间最多一个任务；再启动则拒绝，不排队（AGENTS.md「不做任务间编排」）。
// ---------------------------------------------------------------------------

function createTaskRuntime({ run, send, resolveFolders = () => [] }) {
  if (typeof run !== 'function' || typeof send !== 'function') throw new TypeError('createTaskRuntime 需要 run 与 send');
  let active = null; // { id, controller }

  // 事件先过 validTaskEvent 再发：主进程这边拼错的 payload 不会以半合法形状漏到渲染层。
  const emit = (payload) => {
    const checked = validTaskEvent(payload);
    if (checked) send('ai:task:event', checked);
  };

  async function start(goal, scope, { trusted, document = null } = {}) {
    if (trusted !== true) return { ok: false, message: '不受信任的任务请求' };
    let checkedGoal;
    let checkedScope;
    try {
      checkedGoal = validTaskGoal(goal);
      checkedScope = validTaskScope(scope);
    } catch (error) {
      return { ok: false, message: error.message || '无效的任务请求' };
    }
    if (checkedScope.document && !document?.text) return { ok: false, message: '当前没有可供任务读取的文档' };
    if (active) return { ok: false, message: '已有一个任务正在进行，请先等待完成或中断' };

    const id = `t_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();
    active = { id, controller };
    const base = { taskId: id };

    // 不 await：start 立刻返回 taskId，进度经事件流推送。
    (async () => {
      let stepIndex = 0;
      try {
        const result = await run({
          goal: checkedGoal,
          scope: checkedScope,
          document: checkedScope.document ? document : null,
          folders: resolveFolders(),
          signal: controller.signal,
          onStepStart: () => emit({ ...base, type: 'step-start', stepIndex: stepIndex++ }),
          onStepFinish: (entry) => emit({ ...base, type: 'step-end', stepIndex: entry.stepIndex, toolName: entry.toolName, label: entry.label, target: entry.target, outcome: entry.outcome, durationMs: entry.durationMs, resultCount: entry.resultCount, reason: entry.reason }),
        });
        if (controller.signal.aborted) {
          emit({ ...base, type: 'cancelled', text: clip(result?.text, TASK_TEXT_MAX), steps: Array.isArray(result?.trace) ? result.trace.length : 0 });
          return;
        }
        emit({ ...base, type: 'done', text: clip(result?.text, TASK_TEXT_MAX), items: result?.items || null, trace: result?.trace || [], truncated: !!result?.truncatedByStepLimit, notice: result?.notice });
      } catch (error) {
        if (controller.signal.aborted) emit({ ...base, type: 'cancelled', text: '', steps: 0 });
        else emit({ ...base, type: 'error', message: clip(error?.message || error || '任务失败', TASK_MESSAGE_MAX) });
      } finally {
        if (active?.id === id) active = null;
      }
    })();
    return { ok: true, taskId: id };
  }

  function cancel(taskId, { trusted } = {}) {
    if (trusted !== true) return { ok: false, message: '不受信任的任务请求' };
    try { validTaskId(taskId); } catch (error) { return { ok: false, message: error.message }; }
    if (!active || active.id !== taskId) return { ok: false, message: '没有正在进行的任务' };
    active.controller.abort();
    return { ok: true };
  }

  return { start, cancel, isActive: () => !!active, activeId: () => active?.id || null };
}

module.exports = { TASK_GOAL_MAX, TASK_EVENT_TYPES, validTaskGoal, validTaskScope, validTaskId, validTaskEvent, createTaskRuntime };

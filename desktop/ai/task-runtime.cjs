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

// WP5.5：任务归属文件夹（可选）。undefined = 沿用旧逻辑由主进程按当前文档推导；
// null = 明确不归属任何文件夹；字符串 = 只表示「归到哪个已导入文件夹」的意图，
// 是否真的已导入由主进程按 sessionState.folders 复核，渲染层不能塞任意路径。
const TASK_FOLDER_MAX = 4096;
function validTaskFolder(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error('无效的任务归属文件夹');
  if (!value.trim()) throw new Error('任务归属文件夹不能为空');
  if (value.length > TASK_FOLDER_MAX) throw new Error('任务归属文件夹超过 4096 字限制');
  if (value.includes('\0')) throw new Error('任务归属文件夹包含无效字符');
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
// 展示类字段（toolName / label / target / reason）超长是常态，不是错误：
// harness 会把完整路径塞进 target，路径一长就超 100。这里截断而不是抛错——
// 校验层比生产者更严，代价是整个 done 事件被丢掉，面板永久停在「进行中」、提案卡不出现。
function clippedString(value, max, field) {
  if (typeof value !== 'string') throw new Error(`任务事件字段无效：${field}`);
  return value.length > max ? value.slice(0, max) : value;
}
function optionalString(value, max, field) {
  if (value === undefined || value === null) return undefined;
  return boundedString(value, max, field);
}
function optionalClipped(value, max, field) {
  if (value === undefined || value === null) return undefined;
  return clippedString(value, max, field);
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
    toolName: clippedString(entry.toolName, 64, 'toolName'),
    label: optionalClipped(entry.label, 100, 'label'),
    target: optionalClipped(entry.target, 100, 'target'),
    outcome: TASK_OUTCOMES.has(entry.outcome) ? entry.outcome : (() => { throw new Error('任务事件字段无效：outcome'); })(),
    reason: optionalClipped(entry.reason, 200, 'reason'),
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
        if (!Array.isArray(payload.trace)) throw new Error('任务事件字段无效：trace');
        // 单条不合格只丢该条：条数超限或某条字段缺失，都不该让整份成果（含提案卡片）消失。
        out.trace = payload.trace.slice(0, TASK_MAX_TRACE)
          .map((entry) => { try { return validStepEntry(entry, true); } catch { return null; } })
          .filter(Boolean);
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

function createTaskRuntime({ run, send, resolveFolders = () => [], store = null }) {
  if (typeof run !== 'function' || typeof send !== 'function') throw new TypeError('createTaskRuntime 需要 run 与 send');
  let active = null; // { id, controller }

  // 事件先过 validTaskEvent 再发：主进程这边拼错的 payload 不会以半合法形状漏到渲染层。
  const emit = (payload) => {
    const checked = validTaskEvent(payload);
    if (checked) send('ai:task:event', checked);
  };

  // 历史写入与任务本身解耦：写盘失败只留告警，不让用户因此做不了任务。
  async function record(id, patch) {
    if (!store) return;
    try { await store.finish(id, patch); }
    catch (error) { console.warn(`任务历史写入失败：${error?.message || error}`); }
  }

  // 终态先 emit 再落盘：写盘排在全局写队列里，可能被一次大文档保存堵上几十毫秒，
  // 面板不该等着磁盘才从「进行中」翻面。列表刷新等落盘完成后再发 changed。
  function settle(id, payload, patch) {
    emit(payload);
    record(id, patch).then(() => send('ai:task:changed', { taskId: id }));
  }

  async function start(goal, scope, { trusted, document = null, documentPath = null, folderPath = null } = {}) {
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
    // 终态补写用的原始信息：万一 create 那次写盘失败，任务跑完时还能把结果补进历史。
    const meta = { goal: checkedGoal, scope: checkedScope, documentPath, folderPath, createdAt: new Date(Date.now()).toISOString() };
    // 先落一条 running 再开跑：终态写入要能找到这条记录，崩溃时也留得下痕迹。
    // 但不阻塞 start 的返回——「start 立即返回 taskId」是 17C 的对外承诺，
    // 写盘延迟几毫秒也不能让面板按钮晚一拍才变。
    const created = store
      ? store.create({ id, goal: checkedGoal, scope: checkedScope, documentPath, folderPath })
        .catch((error) => { console.warn(`任务历史写入失败：${error?.message || error}`); })
      : Promise.resolve();
    const base = { taskId: id };

    // 不 await：start 立刻返回 taskId，进度经事件流推送。
    (async () => {
      await created;
      let stepIndex = 0;
      const steps = [];
      try {
        const result = await run({
          goal: checkedGoal,
          scope: checkedScope,
          document: checkedScope.document ? document : null,
          folders: resolveFolders(),
          signal: controller.signal,
          onStepStart: () => emit({ ...base, type: 'step-start', stepIndex: stepIndex++ }),
          onStepFinish: (entry) => {
            steps.push({ stepIndex: entry.stepIndex, toolName: entry.toolName, label: entry.label, target: entry.target, outcome: entry.outcome, durationMs: entry.durationMs, resultCount: entry.resultCount, reason: entry.reason });
            emit({ ...base, type: 'step-end', stepIndex: entry.stepIndex, toolName: entry.toolName, label: entry.label, target: entry.target, outcome: entry.outcome, durationMs: entry.durationMs, resultCount: entry.resultCount, reason: entry.reason });
          },
        });
        const trace = Array.isArray(result?.trace) ? result.trace : steps;
        if (controller.signal.aborted) {
          settle(id, { ...base, type: 'cancelled', text: clip(result?.text, TASK_TEXT_MAX), steps: trace.length },
            { status: 'cancelled', steps: trace, summary: result?.text || '', proposalCount: 0, fallback: meta });
          return;
        }
        const items = Array.isArray(result?.items) ? result.items : [];
        settle(id,
          { ...base, type: 'done', text: clip(result?.text, TASK_TEXT_MAX), items: result?.items || null, trace: result?.trace || [], truncated: !!result?.truncatedByStepLimit, notice: result?.notice },
          { status: 'done', steps: trace, summary: result?.text || '', proposalCount: items.length, fallback: meta });
      } catch (error) {
        if (controller.signal.aborted) {
          settle(id, { ...base, type: 'cancelled', text: '', steps: steps.length },
            { status: 'cancelled', steps, summary: '', proposalCount: 0, fallback: meta });
        } else {
          const message = clip(error?.message || error || '任务失败', TASK_MESSAGE_MAX);
          settle(id, { ...base, type: 'error', message },
            { status: 'error', steps, summary: message, proposalCount: 0, fallback: meta });
        }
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

module.exports = { TASK_GOAL_MAX, TASK_FOLDER_MAX, TASK_EVENT_TYPES, TASK_MAX_TRACE, validTaskGoal, validTaskScope, validTaskFolder, validTaskId, validTaskEvent, validStepEntry, createTaskRuntime };

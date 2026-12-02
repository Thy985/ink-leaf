// Agent Harness：把「模型 → 工具 → 观察 → 再问模型」的循环交给 Vercel AI SDK，
// 我们只负责三件 SDK 不提供的事：工具执行前的守卫、每步的 trace、以及步数上限。
import path from 'node:path';
import { generateText, tool, jsonSchema, stepCountIs } from 'ai';
import { digestArgs } from './schema.mjs';
import { guard } from './tools.mjs';

// 步数上限：一次问答最多几轮工具调用。超出即终止，不静默继续——
// 无限循环会把用户的 token 烧光，而用户看不到发生了什么。
export const DEFAULT_MAX_STEPS = 6;

// 把注册表转成 AI SDK 认识的 tools 对象。
// 每个 execute 内部先跑 guard：拒绝时返回结构化错误而不是抛异常，
// 这样模型能读到原因并自我纠正；同时该步骤会被记为 rejected。
function toSdkTools(registry) {
  const tools = {};
  for (const [name, spec] of Object.entries(registry)) {
    tools[name] = tool({
      description: spec.description,
      inputSchema: jsonSchema(spec.schema),
      execute: async (args) => {
        const verdict = await guard(name, args, registry);
        if (!verdict.ok) {
          // 用 _toolError 标记，便于 trace 与上层区分「工具拒绝」和「工具返回空结果」。
          return { _toolError: true, reason: verdict.reason };
        }
        return spec.run(verdict.value);
      },
    });
  }
  return tools;
}

// 根据一步的结果判定 outcome。三种失败要分开记：
//   rejected —— guard 主动拒绝（安全边界生效，属正常）
//   error    —— 工具执行异常，或模型调用了不存在的工具
// 未知工具这个 case 比较隐蔽：SDK 会直接丢弃该调用，toolResults 里**什么都不留**。
// 所以判据必须是「有 toolCall 却找不到对应 toolResult」，而不是看 toolResults 里有没有 error。
function classifyStep(step) {
  const toolResults = step?.toolResults || [];
  const rejected = toolResults.find((result) => result?.output?._toolError);
  if (rejected) return { outcome: 'rejected', reason: rejected.output.reason };
  const failed = toolResults.find((result) => result?.isError || result?.error);
  if (failed) {
    return { outcome: 'error', reason: typeof failed.error === 'string' ? failed.error.slice(0, 200) : '工具执行失败' };
  }
  const calls = step?.toolCalls || [];
  if (calls.length > toolResults.length) {
    return { outcome: 'error', reason: '模型调用了不存在的工具，该调用已被丢弃' };
  }
  return { outcome: 'ok' };
}

// 工具返回里的结果条数：各工具都以 results / backlinks / broken 数组承载"找到了多少"。
// 取不到就不带这个字段——面板显示"结果条数未知"比显示一个编出来的 0 诚实。
function countResults(output) {
  if (Array.isArray(output)) return output.length;
  if (!output || typeof output !== 'object') return undefined;
  for (const key of ['results', 'backlinks', 'broken']) {
    if (Array.isArray(output[key])) return output[key].length;
  }
  return undefined;
}

// 轨迹条目要能显示"对哪儿做的"：文件夹取 basename，文档取 title 参数。
// 不取 query——那是用户文档里的正文片段，trace 会进日志与 UI。
function targetOf(args) {
  if (!args || typeof args !== 'object') return undefined;
  // 取不到短名（如盘符根 basename 为空）就不带 target，而不是回显原值——原值可能是绝对路径。
  if (typeof args.folder === 'string' && args.folder) return path.basename(args.folder) || undefined;
  if (typeof args.title === 'string' && args.title) return args.title.slice(0, 100);
  return undefined;
}

/**
 * 跑一轮带工具的问答。
 *
 * @param {object} options
 * @param {object} options.model          由 provider.mjs 建立的语言模型
 * @param {string} options.system         系统提示词
 * @param {Array}  options.messages       对话消息
 * @param {object} options.registry       工具注册表（tools.mjs）
 * @param {number} [options.maxSteps]     工具循环步数上限
 * @param {number} [options.temperature]
 * @param {AbortSignal} [options.signal]  中断信号：透传给 SDK；中断后返回已完成部分而非抛错
 * @param {Function} [options.onStepStart]  (step) => void，每步开始（面板的「正在做什么」）
 * @param {Function} [options.onStepFinish] (entry) => void，每步结束，entry 与 trace 条目同形
 * @returns {{text: string, steps: number, toolCalls: number, usage: object, trace: Array, truncatedByStepLimit: boolean, cancelled?: boolean}}
 */
export async function runAgent({ model, system, messages, registry = {}, maxSteps = DEFAULT_MAX_STEPS, temperature = 0.2, signal, onStepStart, onStepFinish } = {}) {
  const trace = [];
  let stepStartedAt = Date.now();
  let finishedText = '';
  const recordStep = (step, outcome, reason) => {
    for (const call of step.toolCalls || []) {
      const entry = {
        stepIndex: trace.length,
        toolName: call.toolName,
        label: registry[call.toolName]?.label || '',
        argsDigest: digestArgs(call.input ?? call.args),
        // 单步耗时（17C）：面板要显示"这一步用了多久"，累计耗时没有这个含义。
        durationMs: Date.now() - stepStartedAt,
        outcome,
        ...(reason ? { reason } : {}),
        ...(targetOf(call.input ?? call.args) !== undefined ? { target: targetOf(call.input ?? call.args) } : {}),
      };
      const count = countResults(step.toolResults?.find((result) => result?.toolName === call.toolName)?.output);
      if (count !== undefined) entry.resultCount = count;
      trace.push(entry);
      if (typeof onStepFinish === 'function') onStepFinish(entry);
    }
  };

  try {
    const result = await generateText({
      model,
      system,
      messages,
      tools: toSdkTools(registry),
      stopWhen: stepCountIs(maxSteps),
      temperature,
      ...(signal ? { abortSignal: signal } : {}),
      // 关掉 SDK 的重试：原先的实现不做重试，用户看到「立刻失败并给出中文原因」。
      // SDK 默认会重试 2 次，让 401/429 这类确定性错误白等十几秒，也会把真实原因包进 AI_RetryError。
      maxRetries: 0,
      onStepStart(step) {
        stepStartedAt = Date.now();
        if (typeof onStepStart === 'function') onStepStart(step);
      },
      onStepFinish(step) {
        finishedText += step.text ? `${step.text}\n` : '';
        const { outcome, reason } = classifyStep(step);
        recordStep(step, outcome, reason);
      },
    });

    // 达到步数上限时 SDK 只是停下，不会报错；这里显式告知调用方，
    // 避免把「没答完」当成「答完了」呈现给用户。
    const hitStepLimit = result.steps?.length >= maxSteps && (result.steps.at(-1)?.toolCalls?.length || 0) > 0;

    return {
      text: result.text,
      steps: result.steps?.length || 0,
      toolCalls: result.toolCalls?.length || 0,
      usage: result.usage || {},
      trace,
      truncatedByStepLimit: hitStepLimit,
    };
  } catch (error) {
    // 用户中断不是错误：已完成的步骤与文本都还在，如实返回并标记 cancelled。
    // 判定以信号为准而不是错误名——不同传输层对 abort 抛的名字不保证一致。
    if (signal?.aborted) {
      return { text: finishedText.trim(), steps: trace.length, toolCalls: trace.length, usage: {}, trace, truncatedByStepLimit: false, cancelled: true };
    }
    throw error;
  }
}

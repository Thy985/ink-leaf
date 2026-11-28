'use strict';

// 工具注册表（H0 只读）。安全边界的唯一挂载点：
// 模型提出的每次工具调用，先过 guard（工具名白名单 → 入参 schema 复核 → 文件夹范围复核），
// 再执行。拒绝时不抛异常中断整轮对话，而是把结构化错误回填给模型并记入 trace。

import { tool } from 'ai';
import { searchFolderInput, validateSearchFolderArgs } from './schema.mjs';

// 单次工具结果的上限：防止把整个文件夹塞进上下文（AGENTS.md「工具检索结果限量」）。
export const MAX_TOOL_FILES = 10;
export const MAX_TOOL_MATCHES_PER_FILE = 5;
export const MAX_CONTEXT_CHARS = 200;

// 入参摘要只留首尾，既能让 trace 可读，又不把用户检索词全文写进日志。
export function argsDigest(args) {
  try {
    const json = JSON.stringify(args ?? {});
    return json.length <= 120 ? json : `${json.slice(0, 117)}…`;
  } catch {
    return '[无法序列化]';
  }
}

// searchFolder 依赖注入：folderRoots 是主进程已登记的文件夹绝对路径。
// 只有调用方（主进程）能设定范围，模型无法通过入参扩展搜索范围。
export function createToolRegistry({ searchFolder, folderRoots, extensions = null }) {
  if (typeof searchFolder !== 'function') throw new Error('缺少 searchFolder 实现');
  const roots = Array.isArray(folderRoots) ? folderRoots.filter((root) => typeof root === 'string' && root) : [];
  if (roots.length === 0) throw new Error('尚未导入任何文件夹，无法检索');

  // 只接受与已登记文件夹完全一致的路径：不允许模型用相对路径或拼接近似路径。
  function resolveRoots(requested) {
    if (requested === undefined || requested === null || requested === '') return roots;
    if (typeof requested !== 'string') return null;
    return roots.includes(requested) ? [requested] : null;
  }

  const REGISTRY = {
    search_folder: {
      description: '在用户已导入的 Markdown 文件夹内做全文检索，返回命中的文件与上下文片段。这是你唯一能读取本地文档的途径。',
      inputSchema: searchFolderInput,
      async run(args) {
        const targets = resolveRoots(args.folder);
        if (!targets) return { ok: false, error: '只能搜索已导入的文件夹' };
        const results = [];
        let totalMatches = 0;
        for (const root of targets) {
          const found = await searchFolder(root, args.query, {
            regex: args.regex === true,
            caseSensitive: args.caseSensitive === true,
            extensions,
          });
          totalMatches += found.totalMatches || 0;
          for (const file of found.results) {
            if (results.length >= MAX_TOOL_FILES) break;
            results.push({
              folder: root,
              path: file.path,
              name: file.name,
              matches: file.matches.slice(0, MAX_TOOL_MATCHES_PER_FILE).map((match) => ({
                lineNumber: match.lineNumber,
                context: typeof match.context === 'string' ? match.context.slice(0, MAX_CONTEXT_CHARS) : '',
              })),
            });
          }
        }
        return { ok: true, query: args.query, totalMatches, results, truncated: results.length >= MAX_TOOL_FILES };
      },
    },
  };

  return REGISTRY;
}

// 执行前钩子（吸收自 Pi Agent SDK 的 beforeToolCall）：返回 { allowed, result }。
// 任何一步不通过都返回结构化失败，不抛异常。
export async function guardToolCall(registry, name, args) {
  if (typeof name !== 'string' || !Object.hasOwn(registry, name)) {
    return { allowed: false, reason: `未注册的工具：${String(name).slice(0, 60)}` };
  }
  if (name === 'search_folder') {
    const checked = validateSearchFolderArgs(args);
    if (!checked.ok) return { allowed: false, reason: checked.reason };
  }
  return { allowed: true };
}

// 把注册表包成 AI SDK 的 tools 对象，并在 execute 入口跑 guard。
// tool() 在 SDK 里是恒等函数，所以钩子必须落在 execute 内。
export function buildSdkTools(registry, { onTrace } = {}) {
  const tools = {};
  for (const [name, definition] of Object.entries(registry)) {
    tools[name] = tool({
      description: definition.description,
      inputSchema: definition.inputSchema,
      execute: async (args) => {
        const startedAt = Date.now();
        const verdict = await guardToolCall(registry, name, args);
        if (!verdict.allowed) {
          const outcome = { ok: false, error: verdict.reason, rejected: true };
          onTrace?.({ toolName: name, argsDigest: argsDigest(args), durationMs: Date.now() - startedAt, outcome: 'rejected', message: verdict.reason });
          // 回填给模型的是数据而不是指令：明确告知它无法访问该范围，让它调整策略。
          return { error: verdict.reason, hint: '该调用被安全边界拒绝，请不要重试同样的参数。' };
        }
        try {
          const result = await definition.run(args);
          onTrace?.({ toolName: name, argsDigest: argsDigest(args), durationMs: Date.now() - startedAt, outcome: result.ok ? 'ok' : 'failed' });
          return result;
        } catch (error) {
          const message = error?.message || '工具执行失败';
          onTrace?.({ toolName: name, argsDigest: argsDigest(args), durationMs: Date.now() - startedAt, outcome: 'failed', message });
          return { error: message };
        }
      },
    });
  }
  return tools;
}

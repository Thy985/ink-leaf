'use strict';

// 工具入参的 JSON Schema 定义。集中一处，供工具注册表与安全钩子共用同一份校验依据。

import { jsonSchema } from 'ai';

export const SEARCH_FOLDER_SCHEMA = {
  type: 'object',
  properties: {
    query: { type: 'string', minLength: 1, maxLength: 200, description: '要在已导入文件夹中搜索的关键词或短语' },
    folder: { type: 'string', description: '可选的文件夹路径；留空则在所有已导入文件夹内搜索' },
    regex: { type: 'boolean', description: '是否按正则表达式匹配，默认 false' },
    caseSensitive: { type: 'boolean', description: '是否区分大小写，默认 false' },
  },
  required: ['query'],
  additionalProperties: false,
};

export const searchFolderInput = jsonSchema(SEARCH_FOLDER_SCHEMA);

// 轻量的运行时校验：SDK 已按 schema 约束模型输出，但模型可能被提示注入绕过，
// 所以钩子独立复核一次，绝不信任模型侧的合规性。
const STRING_FIELDS = { query: { max: 200 }, folder: { max: 1024 } };
const BOOLEAN_FIELDS = new Set(['regex', 'caseSensitive']);

export function validateSearchFolderArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, reason: '入参必须是对象' };
  for (const key of Object.keys(args)) {
    if (!(key in STRING_FIELDS) && !BOOLEAN_FIELDS.has(key)) return { ok: false, reason: `不允许的入参字段：${key}` };
  }
  for (const [key, rule] of Object.entries(STRING_FIELDS)) {
    const value = args[key];
    if (value === undefined) {
      if (key === 'query') return { ok: false, reason: '缺少 query' };
      continue;
    }
    if (typeof value !== 'string') return { ok: false, reason: `${key} 必须是字符串` };
    if (value.length > rule.max) return { ok: false, reason: `${key} 超过长度限制` };
  }
  if (!args.query || !args.query.trim()) return { ok: false, reason: 'query 不能为空' };
  for (const key of BOOLEAN_FIELDS) {
    if (args[key] !== undefined && typeof args[key] !== 'boolean') return { ok: false, reason: `${key} 必须是布尔值` };
  }
  return { ok: true };
}

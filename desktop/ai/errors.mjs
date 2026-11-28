'use strict';

// 上游中文错误映射：SDK 的 AI_APICallError / APICallError 不带可读的中文提示，
// 必须把 statusCode + 上游文本映射回用户能看懂的句子（见 ai.cjs providerErrorMessage）。

const RATE_LIMIT_PATTERN = /(^|\D)429(\D|$)|rate.?limit|too many requests|\brpm\b|请求过于频繁|限流/i;
const MODEL_UNAVAILABLE_PATTERN = /no active credentials|model_not_found|unknown model|invalid model|model does not exist/i;

export function providerErrorMessage(statusCode, message) {
  const text = typeof message === 'string' ? message.trim() : '';
  if (statusCode === 401) return 'API Key 无效或已过期';
  if (statusCode === 403) return 'API Key 无权访问该模型，请检查服务配置';
  if (statusCode === 404) return 'AI 服务地址或模型不存在，请检查服务地址与模型名称';
  if (statusCode === 429 || RATE_LIMIT_PATTERN.test(text)) return 'AI 服务请求过于频繁，请稍后重试';
  if (MODEL_UNAVAILABLE_PATTERN.test(text)) return '该模型暂不可用，请检查模型名称或服务地址';
  if (statusCode >= 500) return 'AI 服务暂时不可用，请稍后重试';
  if (text) return text;
  return statusCode >= 400 ? `AI 服务返回错误（HTTP ${statusCode}）` : 'AI 服务返回解析失败';
}

// 把 SDK 抛出的异常转成一条中文 Error；不泄漏上游英文细节。
// 非 SDK 异常原样抛，由调用方兜底。
export function toChineseError(error, fallback = 'AI 操作失败') {
  if (!error) return new Error(fallback);
  const statusCode = typeof error.statusCode === 'number' ? error.statusCode : 0;
  if (statusCode) {
    const detail = error.message || error.responseBody || '';
    return new Error(providerErrorMessage(statusCode, detail));
  }
  return error;
}

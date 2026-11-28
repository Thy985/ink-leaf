'use strict';

// Provider 适配：用 Vercel AI SDK 的 OpenAI-compatible Provider 替换手写 http/https 调用。
// 纠偏 fetch 中间件是唯一保留的手写部分（见 fetch-shim.mjs）。

import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { tolerantFetch } from './fetch-shim.mjs';

// 与旧 callProvider 一致的超时语义：服务端挂起不能让人永远停在「处理中」。
export const DEFAULT_TIMEOUT_MS = 120000;

// 把配置里的超时包成 SDK 的 fetch：超时直接中止请求，
// 否则 SDK 内部的重试会让整体等待时间成倍增长。
export function createTimeoutFetch(timeoutMs, fetchImpl = globalThis.fetch) {
  const bounded = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
  return async (url, init = {}) => {
    const controller = new AbortController();
    const upstream = init.signal;
    // 调用方自己的取消信号也要生效：两者任一触发都中止。
    if (upstream) {
      if (upstream.aborted) controller.abort();
      else upstream.addEventListener('abort', () => controller.abort(), { once: true });
    }
    const timer = setTimeout(() => controller.abort(new Error('AI 服务响应超时，请稍后重试')), bounded);
    try {
      return await fetchImpl(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };
}

// 由已读出的配置构造 Provider 与 Model。baseURL 已经去掉尾部斜杠。
// SDK 的重试会放大超时；AI 面板是一次性请求，失败就如实报错，因此禁掉自动重试。
export function createProvider(config, options = {}) {
  const fetchImpl = createTimeoutFetch(options.timeoutMs, options.fetchImpl);
  const provider = createOpenAICompatible({
    name: config.name || 'openai-compatible',
    baseURL: config.baseUrl,
    apiKey: config.apiKey,
    fetch: tolerantFetch(fetchImpl),
  });
  return { provider, model: provider(config.model), maxTokens: config.maxTokens };
}

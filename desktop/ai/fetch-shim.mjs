'use strict';

// 协议纠偏中间件：部分网关无视 stream:false，仍返回 SSE（`data:` 前缀，末尾 `data: [DONE]`）。
// Vercel AI SDK 严格按 content-type 判断解析方式，遇到非 JSON 会直接抛 Invalid JSON response，
// 比旧的 parseProviderPayload 宽容度更低。这里在 SDK 拿到响应前把 SSE 归一到 JSON，
// 等价于把 parseProviderPayload 的宽容能力迁移进 fetch 层（见 2026-11-26-ai-office-upgrade H0）。

// 解析 OpenAI 兼容的非标准负载：先试整段 JSON，再取花括号区间，最后逐行取最后一个可解析的 data: 事件。
export function parseProviderPayload(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch { /* 继续尝试非标准格式 */ }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(trimmed.slice(start, end + 1)); } catch { /* 继续尝试 SSE */ }
  }
  let payload = null;
  for (const line of trimmed.split(/\r?\n/)) {
    const match = /^data:\s*(.+)$/.exec(line.trim());
    if (!match || match[1].trim() === '[DONE]') continue;
    try { payload = JSON.parse(match[1]); } catch { /* 跳过无法解析的事件 */ }
  }
  return payload;
}

// 把任意 Response 归一成 application/json（当内容能被解析成 JSON 时）。
// 不是 JSON 时原样透传，让上游报出更准确的错误，不要静默造一个假响应。
export function normalizeResponse(response) {
  if (!response) return response;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) return response;
  return response.text().then((text) => {
    const parsed = parseProviderPayload(text);
    if (!parsed) {
      return new Response(text, { status: response.status, statusText: response.statusText, headers: { 'content-type': contentType || 'text/plain' } });
    }
    return new Response(JSON.stringify(parsed), {
      status: response.status,
      statusText: response.statusText,
      headers: { 'content-type': 'application/json' },
    });
  });
}

// createOpenAICompatible 的 fetch 选项：只纠偏不改变请求语义。
export function tolerantFetch(fetchImpl) {
  return async (url, init) => normalizeResponse(await fetchImpl(url, init));
}

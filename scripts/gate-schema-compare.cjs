'use strict';

// schema 门禁的纯比较逻辑（0.17 裁定②③）。
// 本模块只做值比对：不碰文件系统、不加载 Electron、不执行门禁；
// 被 scripts/gate-schema.mjs 与 tests/gate-schema-compare.test.cjs 共同导入。

// 会被写路径刷新的时间戳：恢复重开最近文档时 recordSessionDoc 用当前时刻覆盖。
// 校验：在场 + ISO 合法 + 不得早于导出时的值；若值被刷新，还不得早于导出时刻。
const REFRESHABLE_TIME_FIELDS = ['openedAt'];

// 不会被刷新的时间戳：落盘什么就是什么，必须逐字段完全相等（null 与 null 相等）。
const FIXED_TIME_FIELDS = ['addedAt', 'createdAt', 'finishedAt', 'appliedAt', 'rolledBackAt'];

function isValidIso(value) {
  if (value === null) return true;
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isTimeField(key) {
  return REFRESHABLE_TIME_FIELDS.includes(key) || FIXED_TIME_FIELDS.includes(key);
}

// 比对单个时间戳字段；返回差异描述对象或 null。
// exportAISO：门禁导出 A 那一刻的 ISO 字符串；仅对「被刷新」的可刷新字段生效。
function compareTimeField(key, expected, actual, pathStr, exportAISO) {
  if (expected === undefined || actual === undefined) {
    return { path: pathStr, expected, actual };
  }
  if (REFRESHABLE_TIME_FIELDS.includes(key)) {
    if (!isValidIso(expected) || !isValidIso(actual)) return { path: pathStr, expected, actual };
    const expMs = Date.parse(expected);
    const actMs = Date.parse(actual);
    if (actMs < expMs) return { path: `${pathStr}（倒退）`, expected, actual };
    if (actual !== expected && exportAISO !== undefined && actMs < Date.parse(exportAISO)) {
      return { path: `${pathStr}（刷新早于导出时刻）`, expected, actual };
    }
    return null;
  }
  // 不可刷新：完全相等（null === null 通过；null vs 字符串即失败）。
  if (expected !== actual) return { path: pathStr, expected, actual };
  return null;
}

// 深比较。opts.exportAISO 见 compareTimeField。时间戳字段走 compareTimeField，其余递归。
function diffJson(expected, actual, pathStr, out, opts = {}) {
  const { exportAISO } = opts;
  const expectedObj = expected !== null && typeof expected === 'object';
  const actualObj = actual !== null && typeof actual === 'object';
  if (expectedObj !== actualObj) {
    out.push({ path: pathStr, expected, actual });
    return;
  }
  if (!expectedObj) {
    if (expected !== actual) out.push({ path: pathStr, expected, actual });
    return;
  }
  if (Array.isArray(expected)) {
    if (expected.length !== actual.length) {
      out.push({ path: `${pathStr}.length`, expected: expected.length, actual: actual.length });
      return;
    }
    expected.forEach((value, index) => diffJson(value, actual[index], `${pathStr}[${index}]`, out, opts));
    return;
  }
  for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    if (!(key in expected)) {
      out.push({ path: `${pathStr}.${key}`, expected: '(缺省)', actual: actual[key] });
    } else if (!(key in actual)) {
      out.push({ path: `${pathStr}.${key}`, expected: expected[key], actual: '(缺省)' });
    } else if (isTimeField(key)) {
      const diff = compareTimeField(key, expected[key], actual[key], `${pathStr}.${key}`, exportAISO);
      if (diff) out.push(diff);
    } else {
      diffJson(expected[key], actual[key], `${pathStr}.${key}`, out, opts);
    }
  }
}

// 对外 DTO vs 落盘 schema：白名单允许在 DTO 中省略的字段（附理由）。
// 落盘是事实来源；白名单之外的字段在 DTO 缺失即报错，避免将来真丢字段脚本不报警。
const DTO_ALLOWED_OMISSIONS = [
  {
    path: 'version',
    reason: '持久化格式标记，仅主进程读盘清洗（sanitizeSession）时使用，会话 DTO 不向渲染层暴露。',
  },
  {
    path: 'folders[].addedAt',
    reason: '对外 publicFolders() 只暴露 {path, lastDoc}；落盘 session.json 完整保留 addedAt，属有意为之，不算契约丢字段。',
  },
];

function whitelistMatch(pattern, dottedPath) {
  const regex = new RegExp(`^${pattern.replace(/\[\]/g, '\\[\\d+\\]').replace(/\./g, '\\.')}$`);
  return regex.test(dottedPath);
}

// 以落盘 schema 为事实来源，检查对外 DTO 的字段覆盖：
// 白名单外的字段在 DTO 缺失即记差异；已出现的字段再递归比对值。
function checkDtoFields(dto, persisted, pathStr, out, whitelist = DTO_ALLOWED_OMISSIONS) {
  if (persisted === null || typeof persisted !== 'object') {
    if (persisted !== dto) out.push({ path: pathStr, expected: persisted, actual: dto });
    return;
  }
  if (Array.isArray(persisted)) {
    if (!Array.isArray(dto) || dto.length !== persisted.length) {
      out.push({ path: `${pathStr}.length`, expected: persisted.length, actual: Array.isArray(dto) ? dto.length : '(非数组)' });
      return;
    }
    persisted.forEach((item, index) => checkDtoFields(dto[index], item, `${pathStr}[${index}]`, out, whitelist));
    return;
  }
  for (const key of Object.keys(persisted)) {
    const rel = pathStr ? `${pathStr}.${key}` : key;
    if (!(key in dto)) {
      if (!whitelist.some((entry) => whitelistMatch(entry.path, rel))) {
        out.push({ path: rel, expected: persisted[key], actual: '(DTO 缺省)' });
      }
      continue;
    }
    checkDtoFields(dto[key], persisted[key], rel, out, whitelist);
  }
}

module.exports = {
  REFRESHABLE_TIME_FIELDS,
  FIXED_TIME_FIELDS,
  isValidIso,
  compareTimeField,
  diffJson,
  DTO_ALLOWED_OMISSIONS,
  checkDtoFields,
};

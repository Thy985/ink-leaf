/**
 * 版本号的运行时镜像。
 *
 * 唯一权威仍是 package.json 的 `version`；这个常量只是浏览器端读不到 package.json 时的
 * 副本。tests/version.test.cjs 会在 `npm test` 里比对两者，写歪了会红——不是第二来源，
 * 是一次被测试锁住的投影。
 */
export const APP_VERSION = '0.14.0';

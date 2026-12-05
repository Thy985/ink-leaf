# 条目 22：任务持久化与文件夹归属（2026-12-05）

前置：17C 任务运行时已合入（`desktop/ai/task-runtime.cjs`、`ai:task:start|cancel`、`web/ai.js` 任务 tab）。范围决策见路线图条目 24（单 Agent、本地工作区、人逐条确认）。

## 一、盘点（main `ab2ea85`）

| 目标 | 现状 | 缺口 |
| --- | --- | --- |
| 任务可持久化 | 任务只活在 `createTaskRuntime` 的 `active` 变量里，结束即消失；关应用全丢 | 全部 |
| 标题 / 时间 / 所属文件夹 / 关联文档 | 有 goal、document.text、folders（内存），没有落盘 | 全部 |
| 步骤与成果 | trace 随 `done` 事件发到渲染层，渲染完即丢；提案进仓库但不落盘 | 步骤归档 + 成果计数 |
| 重命名 / 删除 / 检索 | 无 | 全部 |
| 关闭再开恢复 | 无 | 全部 |

**可复用**：`main.cjs` 的 `sessionPath/readSession/updateSession/enqueueRecovery`（原子写 + 串行队列）、`json-store.cjs` 的 `readJsonFile`、`files.cjs` 的 `ALLOWED_EXTENSIONS`、`task-runtime.cjs` 的校验常量。

## 二、决策

1. **独立文件 `tasks.json`**，`{ version: 1, tasks: [...] }`，与 `session.json`、`ai-provider.json`、`recovery.json` 并列，互不混存。写盘走 `enqueueRecovery` 串行队列 + 临时文件 rename，`mode: 0o600`——与 session 同一套语义，不新造第二种写盘方式。
2. **只存元数据，不存文档正文**（AGENTS.md 条目 24）。`documentPath` 存路径不存文本；`summary` 是模型产出（≤4000 字截断），不是文档内容；提案只存条数，提案本体仍随文档走（重开后文档里的变更块由 17B 重建）。
3. **任务即会话**，一个任务一条记录，不做「会话包含多个任务」的第二层结构。重命名改的是这条记录的 `title`。
4. **上限 200 条**，超出时淘汰最旧的**终态**记录（`running` 永不淘汰，同一时间最多一个）。这是防膨胀的唯一策略，不做归档/压缩。
5. **不做**：跨设备同步、任务重跑、多任务并发（运行时已有单任务约束）、持久化提案正文、后台常驻。

## 三、字段

```js
{
  id: 't_…',                  // 复用 validTaskId
  title: '…',                 // 默认取 goal 首行 ≤ 60 字，可重命名
  goal: '…',                  // ≤ 4000
  status: 'running' | 'done' | 'cancelled' | 'error',
  createdAt: ISO,
  finishedAt: ISO | null,
  scope: { document: boolean, folders: boolean },
  documentPath: string | null, // 绝对路径 + 扩展名白名单，不存正文
  folderPath: string | null,   // documentPath 命中已导入文件夹时取其根
  steps: [ … ],                // ≤ 30 条，形状 = validStepEntry（含 durationMs / resultCount）
  summary: '…',                // ≤ 4000，模型文本
  proposalCount: number        // 本次产出的提案条数
}
```

## 四、实现

### T1 `desktop/ai/task-store.cjs`（新建，CommonJS，无 electron）

- `sanitizeTask(entry)`：逐字段校验，非法整条丢弃；`title` 空则回退到 goal 首行；`steps` 逐条复用 `validStepEntry(entry, true)` 口径（要求带 timing），超 30 条截断；`status` 枚举；时间字符串校验（`Number.isNaN(Date.parse())` 即丢弃）；路径必须绝对且扩展名在白名单。
- `sanitizeTasks(data)`：`{version: 1, tasks: []}`，去重（同 id 保留第一条）、按 `createdAt` 降序、上限 200（淘汰最旧终态）。
- `createTaskStore({ read, write, now = () => Date.now() })`：
  - `load()` → sanitize 后的数据（读失败返回空，不抛——历史坏了不能挡住新任务）
  - `create(task)` / `finish(id, patch)` / `rename(id, title)` / `remove(id)` / `search(keyword)`
  - 每次变更：内存改 → `write(next)`；写失败则回滚内存并抛错（不静默）
  - `search` 大小写不敏感，匹配 `title / goal / summary / steps[].label / steps[].target`
- `deriveTitle(goal)`：取首个非空行，≤ 60 字，超出加省略号。

### T2 `task-runtime.cjs`：接 store

- `createTaskRuntime({ run, send, resolveFolders, store = null })`，`store` 缺省时行为与今天完全一致（单测和 Web 端不传）。
- `start` 成功创建后：`store.create({ id, goal, scope, documentPath, folderPath })`——两个路径都由 main 从 `state.filepath` 与 `sessionState.folders` 推出，渲染层不发路径；写失败不阻断任务（历史缺失不该让用户做不了事），但记 `console.warn`。`create` 不阻塞 `start` 返回，run 在内部 IIFE 里等它落盘后再开跑。
- `step-end`：累积到内存 `steps`。
- 终态：`done` 写 `{ status:'done', finishedAt, steps, summary, proposalCount: items.length }`；`cancelled` 写 `cancelled` + 已完成 steps；`error` 写 `error` + message 进 summary（截断）。
- 终态**先 emit 再落盘**（写盘排在全局写队列里，面板不该等磁盘才翻面）；落盘完成后 `send('ai:task:changed', { taskId })`——渲染层收到后重拉列表，不在事件里塞整条记录。

### T3 `main.cjs` + `preload.cjs`

- `tasksPath()`、`readTasks()`（`readJsonFile` + `sanitizeTasks`）、`writeTasks(next)`（`sanitizeTasks` → `enqueueRecovery` + tmp/rename，`0o600`）。
  - 只有 **解析失败** 才当作损坏：备份成 `.corrupt-<ts>` 后以空列表继续；
  - **IO 失败（EBUSY / EPERM / 磁盘错误）原样抛出**，store 据此进入只读降级，期间拒绝任何写入——否则会把还在的原文件整体替换成「只有新任务」的列表。
- `ai.createTaskStore({ read: readTasks, write: writeTasks, hasActiveTask })` → `ai.createTaskRuntime({ …, store })`：store 的读写函数由 main 注入，`ai.cjs` 不碰文件系统；`hasActiveTask` 取 runtime 的 `isActive()`，用于在读盘时判定磁盘上的 `running` 是不是崩溃残留。
- IPC：`ai:task:list` / `ai:task:rename` / `ai:task:delete`，全部 `isTrusted`，rename 的 title 校验 ≤ 80 字且非空。
- `preload`：`taskList()`、`taskRename(id, title)`、`taskDelete(id)`、`onTaskChanged(cb)`；校验函数自带一份（sandbox 下不能 require 本地模块），用单测锁两处口径一致。

### T4 `web/ai.js`：任务 tab 历史区

- 任务 tab 下方新增 `#ai-task-history`：搜索框 + 列表（标题、状态、相对时间、步数与提案数、关联文档名）。
- 点条目展开：步骤轨迹（只读）+ 摘要文本；右侧「重命名 / 删除」。
- 重命名走行内 input（Enter 提交、Esc 取消、失焦提交），成功后原地更新标题，不重绘整页。
- 删除二次确认（行内「确认删除」按钮，不弹 `confirm()`）。
- 任务 `done/cancelled/error` 或收到 `ai:task:changed` → 重拉列表；切文档不重拉（历史是全局的）。
- Web / Android 端面板是空态，不建历史区（`ensureAgentPanelShell` 已保证）。

### T5 测试

| 层 | 文件 | 覆盖 |
| --- | --- | --- |
| store | `tests/task-store.test.cjs`（新） | 非法条目丢弃；200 条上限只淘汰终态；rename/remove；写失败回滚（create/finish/rename/remove 全覆盖）；首次读盘期间并发写入不覆盖历史；读盘失败只读降级不写盘；无活动任务时 running 按崩溃残留纠正；deriveTitle 边界（空行 / 超长 / 代理对） |
| runtime | `tests/task-runtime.test.cjs` 增 | start 写 running；done/cancelled/error 各写终态；store 抛错不阻断任务；不传 store 行为不变 |
| preload/main | 同上，`Module._load` 打桩 | 未信任 `ai:task:rename` 被拒；title 超长被拒；两处 title 校验一致（一致性向量） |
| 渲染层契约 | `tests/web/task_history_test.py`（新） | 列表渲染；重命名 Enter 提交 / Esc 取消；删除二次确认；搜索过滤；任务完成后自动出现 |
| 桌面 e2e | `tests/desktop-e2e.cjs` R3 | 真机：start → done → 重启应用 → 历史仍在（用独立 `INKSTONE_USER_DATA`，跑完删除） |

登记：`AGENTS.md` 套件列表、`web.yml`、README「未发布」、路线图条目 22 实施记录。

### T6 机器门

`npm run check && npm test` → 新增网页回归 → `npm run test:desktop`。任何一环红都不进入下一步。

## 五、风险

- **写盘频率**：只在 start / 终态写，不在每步写——步骤在内存累积，终态一次落盘。崩溃时 running 记录会残留；读取时主进程用 `hasActiveTask()` 精确判定（进程内没有活动任务 → 一律归为 `error`，「上次运行未正常结束」），24 小时只作为拿不到活动状态时的兜底。
- **路径泄漏**：`tasks.json` 里有绝对路径，但这是本机文件（0o600），与 `session.json` 同级别，不新增暴露面。
- **文档改名/移动**：`documentPath` 变成悬挂路径。本期只做「找不到文件时在列表里标注」，不做自动重定位（复用 `folders.cjs` 索引的重定位属条目 22 之外的增量）。
- **UI 膨胀**：历史区是任务 tab 内的二级区块，不新开 tab，不引入路由。

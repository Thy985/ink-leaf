// 范围选择（阶段 0 上下文服务 / 功能 7 / @ chip 共用的数据层）。
//
// 单一事实：范围意图只有两种元素——「当前文档」与「通过 @ 引用选中的已导入文件夹」。
// 本模块只负责把工作区元数据（desktop.ai.workspace() 返回的 roots / documents）
// 整理成可引用的选项，并生成发送前给用户看的范围说明。它不碰模型、不碰桥接通道；
// 真正读什么、读多少字仍由主进程在通道侧复核与截断。
//
// 红线：这里绝不允许把任意磁盘路径当作可选范围；文件夹选项只能来自已导入白名单，
// 渲染层只持有「展示名 + 根路径」，回传主进程时再由主进程二次复核。

// 从工作区概览里去重出可选文件夹（roots 是绝对路径字符串数组）。
export function folderOptions(workspace) {
  const roots = Array.isArray(workspace?.roots) ? workspace.roots : [];
  const seen = new Set();
  const options = [];
  for (const root of roots) {
    if (typeof root !== 'string' || !root || seen.has(root)) continue;
    seen.add(root);
    const name = root.split(/[\\/]/).filter(Boolean).pop() || root;
    options.push({ root, name });
  }
  return options;
}

// 工作区里文档总数（仅用于发送前的范围说明，不进模型上下文）。
export function workspaceDocCount(workspace) {
  return Number(workspace?.totalDocs) || (Array.isArray(workspace?.documents) ? workspace.documents.length : 0);
}

// 发送前的范围说明：哪些文件夹、当前文档、文档数量与单篇/合集字数上限。
// 这个文案就是红线要求的「发送前必须让用户知道本次发送的上下文范围」。
export function describeScope(scope, workspace, limits) {
  const parts = [];
  if (scope?.document) parts.push('当前文档');
  const folders = Array.isArray(scope?.folders) ? scope.folders : [];
  for (const root of folders) {
    const option = folderOptions(workspace).find((item) => item.root === root);
    parts.push(option?.name || root);
  }
  const docCount = workspaceDocCount(workspace);
  const bits = [];
  if (parts.length) bits.push(`范围：${parts.join('、')}`);
  if (docCount) bits.push(`共 ${docCount} 篇`);
  if (limits) bits.push(`单篇 ≤ ${limits.document} 字，合集 ≤ ${limits.folder} 字`);
  return bits.join(' · ') || '尚未选择范围';
}

// 解析输入里的 @ 提及：返回被 @ 到的文件夹/文档标题（用于 chip 回填）。
// 只做匹配候选，不绕过主进程校验——chip 选中的条目仍按普通范围项回传（WP4.1：@ 引用即范围展示）。
export function parseMentions(text, workspace) {
  const source = String(text || '');
  const names = new Set();
  const re = /@([^\s@]+)/g;
  let match;
  while ((match = re.exec(source)) !== null) names.add(match[1]);
  const picked = [];
  for (const name of names) {
    const folder = folderOptions(workspace).find((item) => item.name === name || item.root === name);
    if (folder) picked.push({ kind: 'folder', root: folder.root, name: folder.name });
    const doc = (workspace?.documents || []).find((item) => item.title === name || item.path === name);
    if (doc) picked.push({ kind: 'document', root: doc.root, path: doc.path, title: doc.title });
  }
  return picked;
}

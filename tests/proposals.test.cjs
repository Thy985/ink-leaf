'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('提案仓库：状态转换、快照冻结与订阅', async () => {
  const { addProposal, setProposalStatus, getProposals, clearProposals, subscribe, planEdits, blockRanges, blocksIn } = await import('../web/proposals.js');
  const base = { source: 'selection', actionKey: 'rewrite', label: '改写', original: { text: '甲', start: 0, end: 1 }, suggested: '乙' };
  const seen = [];
  const off = subscribe(() => seen.push(getProposals('a.md').map((p) => p.status).join(',')));
  const p1 = addProposal('a.md', { ...base, id: 'p_1', createdAt: 1 });
  addProposal('a.md', { ...base, id: 'p_2', createdAt: 2, original: { text: '丙', start: 5, end: 6 }, suggested: '丁' });
  assert.deepEqual(getProposals('a.md').map((p) => p.id), ['p_1', 'p_2']);
  assert.equal(Object.isFrozen(getProposals('a.md')), true);
  assert.throws(() => addProposal('a.md', { ...base, id: 'p_1' }), /重复/);
  assert.throws(() => addProposal('', { ...base, id: 'p_9' }), /docKey/);
  setProposalStatus('a.md', 'p_1', 'selected');
  assert.equal(getProposals('a.md')[0].status, 'selected');
  setProposalStatus('a.md', 'p_1', 'pending');
  setProposalStatus('a.md', 'p_1', 'pending');
  assert.equal(seen.length, 4, '只在状态真正变化时通知（新增×2、选中、取消）');
  assert.equal(setProposalStatus('a.md', 'nope', 'selected'), null);
  setProposalStatus('a.md', 'p_1', 'applied');
  assert.throws(() => setProposalStatus('a.md', 'p_1', 'pending'), /终态/);
  const plan = planEdits(getProposals('a.md'), () => ({ start: 0, end: 1 }));
  assert.deepEqual(plan, { ok: true, edits: [] }, '只有 selected 进入计划');
  setProposalStatus('a.md', 'p_2', 'selected');
  const okPlan = planEdits(getProposals('a.md'), (p) => (p.id === 'p_2' ? { start: 5, end: 6 } : null));
  assert.deepEqual(okPlan.edits.map((e) => e.id), ['p_2']);
  assert.equal(planEdits(getProposals('a.md'), () => null).ok, false, '任一条定位失败整体失败');
  off();
  clearProposals('a.md');
  assert.equal(getProposals('a.md').length, 0);
  assert.equal(seen.length, 6, '退订后不再通知');
});

test('planEdits 按 start 降序并拒绝重叠', async () => {
  const { addProposal, setProposalStatus, getProposals, planEdits } = await import('../web/proposals.js');
  const base = { original: { text: 'x', start: 0, end: 1 }, suggested: 'y' };
  addProposal('b.md', { ...base, id: 'a', createdAt: 1 });
  addProposal('b.md', { ...base, id: 'b', createdAt: 2 });
  setProposalStatus('b.md', 'a', 'selected');
  setProposalStatus('b.md', 'b', 'selected');
  const pos = { a: [0, 2], b: [10, 12] };
  const plan = planEdits(getProposals('b.md'), (p) => ({ start: pos[p.id][0], end: pos[p.id][1] }));
  assert.deepEqual(plan.edits.map((e) => [e.id, e.start]), [['b', 10], ['a', 0]]);
  pos.b = [1, 3];
  const overlap = planEdits(getProposals('b.md'), (p) => ({ start: pos[p.id][0], end: pos[p.id][1] }));
  assert.equal(overlap.ok, false);
  assert.equal(overlap.overlap, true);
});

test('blockRanges 与 serialize 同口径，blocksIn 取覆盖块', async () => {
  const { blockRanges, blocksIn } = await import('../web/proposals.js');
  const { parseBlocks, serialize } = await import('../web/model.js');
  const blocks = parseBlocks('# 标题\n\n第一段\n\n第二段');
  const ranges = blockRanges(blocks);
  assert.equal(ranges.at(-1).end, serialize(blocks).length);
  // 两个块之间是一个换行：第二段的起点 = 第一块 raw 长度 + 1
  assert.equal(ranges[1].start, blocks[0].raw.length + 1);
  assert.deepEqual(blocksIn(ranges, 0, 3), [blocks[0].id]);
  assert.deepEqual(blocksIn(ranges, 6, 20), [blocks[2].id, blocks[3].id, blocks[4].id], '区间内的空行块也算覆盖；装饰侧按需过滤空行');
  assert.deepEqual(blocksIn(ranges, 7, 7), [blocks[2].id], '折叠区间取起点所在块');
});

test('applyEditsToText：合成顺序、非法输入一律返回 null 不抛', async () => {
  const { applyEditsToText } = await import('../web/proposals.js');
  const text = '甲乙丙丁戊己庚辛';
  assert.equal(applyEditsToText(text, [{ start: 5, end: 7, value: 'X' }, { start: 0, end: 2, value: 'Y' }]), 'Y丙丁戊X辛', '乱序传入也按升序合成');
  assert.equal(applyEditsToText(text, [{ start: 2, end: 2, value: '插' }]), '甲乙插丙丁戊己庚辛', '折叠区间即插入');
  assert.equal(applyEditsToText(text, [{ start: 0, end: 8, value: '' }]), '', '整段替换为空');
  const bad = [
    ['null', null], ['undefined', undefined], ['非数组', 'x'], ['空数组', []],
    ['元素 null', [null]], ['空对象', [{}]], ['元素非对象', [42]],
    ['start 非整数', [{ start: 1.5, end: 2, value: '' }]], ['end 非整数', [{ start: 1, end: 2.5, value: '' }]],
    ['start 字符串', [{ start: '1', end: 2, value: '' }]], ['缺 value', [{ start: 1, end: 2 }]],
    ['value 非字符串', [{ start: 1, end: 2, value: 3 }]],
    ['start 负数', [{ start: -1, end: 2, value: '' }]], ['end < start', [{ start: 3, end: 2, value: '' }]], ['end 越界', [{ start: 0, end: 9, value: '' }]],
    ['重叠', [{ start: 0, end: 3, value: 'a' }, { start: 2, end: 5, value: 'b' }]],
    ['包含', [{ start: 0, end: 3, value: 'a' }, { start: 1, end: 2, value: 'b' }]],
    ['首尾相接后再重叠', [{ start: 0, end: 3, value: 'a' }, { start: 3, end: 5, value: 'b' }, { start: 3, end: 4, value: 'c' }]],
    ['同起点', [{ start: 2, end: 3, value: 'a' }, { start: 2, end: 2, value: 'b' }]],
  ];
  for (const [label, input] of bad) assert.equal(applyEditsToText(text, input), null, `非法输入：${label}`);
  assert.equal(applyEditsToText(text, [{ start: 0, end: 2, value: 'a' }, { start: 2, end: 4, value: 'b' }]), 'ab戊己庚辛', '首尾相接不算重叠');
  assert.equal(applyEditsToText(42, [{ start: 0, end: 0, value: '' }]), null, '原文非字符串');
});

test('moveProposals：改键时整桶搬走，目标桶被替换，空桶不通知', async () => {
  const { addProposal, setProposalStatus, getProposals, moveProposals, subscribe } = await import('../web/proposals.js');
  const base = { original: { text: 'x', start: 0, end: 1 }, suggested: 'y' };
  const seen = [];
  const off = subscribe(() => seen.push(1));
  addProposal('old.md', { ...base, id: 'm1', createdAt: 1 });
  addProposal('old.md', { ...base, id: 'm2', createdAt: 2 });
  setProposalStatus('old.md', 'm1', 'selected');
  assert.equal(moveProposals('old.md', 'old.md'), false, '同键不搬');
  assert.equal(moveProposals('nope.md', 'new.md'), false, '源桶不存在');
  const before = seen.length;
  assert.equal(moveProposals('old.md', 'new.md'), true);
  assert.equal(seen.length, before + 1);
  assert.equal(getProposals('old.md').length, 0, '旧桶清空');
  assert.deepEqual(getProposals('new.md').map((p) => [p.id, p.status]), [['m1', 'selected'], ['m2', 'pending']], '状态随桶保留');
  off();
});

test('权限模式（D2 拍板）：规范枚举 direct/confirmed，默认 direct；旧值 manual/auto 只做迁移', async () => {
  const { isValidApplyMode, normalizeApplyMode, APPLY_MODES, DEFAULT_APPLY_MODE } = await import('../web/proposals.js');
  assert.deepEqual([...APPLY_MODES], ['direct', 'confirmed']);
  assert.equal(DEFAULT_APPLY_MODE, 'direct');
  assert.equal(isValidApplyMode('direct'), true);
  assert.equal(isValidApplyMode('confirmed'), true);
  assert.equal(isValidApplyMode('manual'), false, '旧值不再是规范枚举');
  assert.equal(isValidApplyMode('auto'), false, '旧值不再是规范枚举');
  assert.equal(isValidApplyMode('ban'), false);
  assert.equal(isValidApplyMode(''), false);
  assert.equal(isValidApplyMode(null), false);
  assert.equal(isValidApplyMode(undefined), false);
  // 迁移口径：17A 的 auto（提案即写入）= direct；manual（逐条确认）= confirmed；非法/缺失回落 direct。
  assert.equal(normalizeApplyMode('auto'), 'direct');
  assert.equal(normalizeApplyMode('manual'), 'confirmed');
  assert.equal(normalizeApplyMode('confirmed'), 'confirmed');
  assert.equal(normalizeApplyMode(null), 'direct');
  assert.equal(normalizeApplyMode('ban'), 'direct');
});

test('提案记录：position 字段落库，缺省为空字符串并冻结', async () => {
  const { addProposal, getProposals, clearProposals } = await import('../web/proposals.js');
  const base = { source: 'review', actionKey: 'review', label: '审阅建议 1', original: { text: '原文', start: 0, end: 2 }, suggested: '改后', reason: '理由' };
  clearProposals('pos.md');
  addProposal('pos.md', { ...base, id: 'r_1', position: '## 标题下 · 第 3 段', createdAt: 1 });
  addProposal('pos.md', { ...base, id: 'r_2', createdAt: 2 });
  const [p1, p2] = getProposals('pos.md');
  assert.equal(p1.position, '## 标题下 · 第 3 段');
  assert.equal(p2.position, '');
  assert.equal(Object.isFrozen(p1), true, '记录冻结');
});

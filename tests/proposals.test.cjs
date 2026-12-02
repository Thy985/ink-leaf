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

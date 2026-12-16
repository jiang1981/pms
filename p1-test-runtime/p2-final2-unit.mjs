import { acceptanceDecision } from '../p2-final2/src/lib/acceptance-flow.ts';

const cases = [
  { name: '多选未确认', input: { ids: [1, 2], result: 'approved' }, want: 'confirm' },
  { name: '多选已确认', input: { ids: [1, 2], result: 'approved', confirmed: true }, want: 'run' },
  { name: '单条通过', input: { ids: [3], result: 'approved' }, want: 'run' },
  { name: '退回无原因', input: { ids: [1], result: 'returned' }, want: 'need-reason' },
  { name: '退回有原因', input: { ids: [1], result: 'returned', reason: '证据不足' }, want: 'run' },
  { name: '空选择', input: { ids: [], result: 'approved' }, want: 'noop' }
];
const out = cases.map((c) => {
  const step = acceptanceDecision(c.input);
  return { name: c.name, got: step.kind, ok: step.kind === c.want };
});
console.log(JSON.stringify(out));

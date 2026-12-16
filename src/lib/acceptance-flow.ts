/**
 * P2 交付页批量验收的决策编排（纯函数，便于回归测试）。
 * 关键：确认后的回调必须直接执行，不能再次走回「需要确认」分支，
 * 否则确认弹窗会自循环（UI/UX 终验阻塞 1）。
 */
export type AcceptanceDecisionStep =
  | { kind: 'noop' }
  | { kind: 'need-reason' }
  | { kind: 'confirm'; ids: number[] }
  | { kind: 'run'; ids: number[] };

export function acceptanceDecision(input: {
  ids: number[];
  result: 'approved' | 'returned';
  reason?: string;
  confirmed?: boolean;
}): AcceptanceDecisionStep {
  const ids = Array.from(new Set((input.ids || []).filter((id) => Number.isInteger(id) && id > 0)));
  if (!ids.length) return { kind: 'noop' };
  if (input.result === 'returned' && !String(input.reason || '').trim()) {
    return { kind: 'need-reason' };
  }
  if (input.result === 'approved' && ids.length > 1 && !input.confirmed) {
    return { kind: 'confirm', ids };
  }
  return { kind: 'run', ids };
}

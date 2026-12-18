import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acceptanceDecision } from '../src/lib/acceptance-flow.ts';

/**
 * P2 终验 UI 回归（无 DOM 测试框架）：
 * - 批量验收决策编排用纯函数覆盖，防止确认弹窗自循环；
 * - 抽屉/响应式断点/概览动态条数用源码契约断言，避免回退。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('P2U-1：批量通过确认后直接执行，不再回到确认分支', () => {
  const first = acceptanceDecision({ ids: [11, 12], result: 'approved' });
  assert.equal(first.kind, 'confirm');
  const confirmed = acceptanceDecision({ ids: [11, 12], result: 'approved', confirmed: true });
  assert.equal(confirmed.kind, 'run');
  assert.deepEqual(confirmed.kind === 'run' ? confirmed.ids : [], [11, 12]);

  assert.equal(acceptanceDecision({ ids: [11], result: 'approved' }).kind, 'run');
  assert.equal(acceptanceDecision({ ids: [11], result: 'returned' }).kind, 'need-reason');
  assert.equal(acceptanceDecision({ ids: [11], result: 'returned', reason: '证据不足' }).kind, 'run');
  assert.equal(acceptanceDecision({ ids: [], result: 'approved' }).kind, 'noop');

  const detail = read('src/pages/ProjectDetail.tsx');
  assert.match(detail, /acceptanceDecision\(\{ ids, result, reason, confirmed \}\)/);
  assert.match(detail, /decideAcceptances\(step\.ids, result, reason, true\)/);
});

test('P2U-2：看板下钻抽屉 X 走脏态拦截', () => {
  const board = read('src/pages/Board.tsx');
  assert.match(board, /const requestClose = \(\) => \{/);
  assert.match(board, /onClick=\{requestClose\}/, 'X 关闭必须走 requestClose');
  assert.doesNotMatch(
    board,
    /<button className="icon-button" onClick=\{onClose\} aria-label="关闭"/,
    'X 不能直接调用 onClose'
  );
});

test('P2U-3：820 概览高度预算（动态固定 3 行 + 卡片收紧）', () => {
  const css = read('src/styles/pages.css');
  assert.match(css, /@media \(max-width: 960px\)[\s\S]*?\.pm-metric-rail/);
  assert.doesNotMatch(css, /@media \(max-width: 1081px\)[\s\S]{0,40}\.pm-metric-rail/);
  assert.match(css, /\.overview-activity-body\s*\{[^}]*max-height:\s*140px[^}]*overflow-y:\s*auto/s);
  assert.match(css, /\.overview-panel\s*\{[^}]*margin-bottom:\s*10px/s);
  assert.match(css, /\.overview-today-body li > button\s*\{[^}]*padding-top:\s*5px/s);

  const detail = read('src/pages/ProjectDetail.tsx');
  assert.match(detail, /api\.getProjectActivity\(id!, \{ size: 3 \}\)/);
  assert.match(detail, /recentActivity\.data\.items\.slice\(0, 3\)/);
  assert.match(detail, /className="overview-today-body /);
  assert.match(detail, /className="overview-activity-body /);
});

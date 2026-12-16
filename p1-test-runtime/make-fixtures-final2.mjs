import { DatabaseSync } from 'node:sqlite';

const DB = '/workspace/pms-28ibeemc/p1-test-runtime/data-p2f2-fix/pms.db';
const d = new DatabaseSync(DB);
const now = new Date().toISOString();
const REQ_CHECKLIST = JSON.stringify([
  '需求背景与现状问题属实，确为本室提出',
  '业务收益与验收标准可验证，不是口头诉求',
  '优先级与期望完成时间已和提出人对齐'
]);
const exec = (q, ...a) => d.prepare(q).run(...a);

// 1) 历史需求评审（REQ-2026-002，节点待周扬处理）
exec("DELETE FROM requirementReviewNodes WHERE requirementId=2");
exec(
  `INSERT INTO requirementReviewNodes (requirementId, roleKey, roleLabel, sequence, nodeType, skipped, skipReason, reviewers, decision, reviewer, note, checklist, createdAt, decidedAt)
   VALUES (2, 'proposerLead', '提出人主管', 1, 'approval', 0, '', '["周扬"]', 'pending', NULL, '', ?, ?, NULL)`,
  REQ_CHECKLIST,
  now
);

// 2) 历史需求变更（RC-R2）
exec("DELETE FROM requirementChangeNodes WHERE changeId IN (SELECT id FROM requirementChanges WHERE code='RC-R2')");
exec("DELETE FROM requirementChanges WHERE code='RC-R2'");
const rc = exec(
  `INSERT INTO requirementChanges (requirementId, code, status, applicant, reason, summary, before, patch, projectId, projectNotice, abortedNodes, notifiers, createdAt)
   VALUES (2, 'RC-R2', 'reviewing', '林一', '历史变更迁移复测', '历史变更迁移复测', '{}', '{}', NULL, '', '[]', '[]', ?)`,
  now
);
exec(
  `INSERT INTO requirementChangeNodes (changeId, roleKey, roleLabel, sequence, nodeType, reviewers, decision, reviewer, note, checklist, createdAt, decidedAt)
   VALUES (?, 'proposerLead', '提出人主管', 1, 'approval', '["周扬"]', 'pending', NULL, '', ?, ?, NULL)`,
  Number(rc.lastInsertRowid), REQ_CHECKLIST, now
);

// 3) 历史项目变更（PC-R2，项目 4，发起人陈晨；林一审批）
exec("DELETE FROM projectChangeNodes WHERE changeId IN (SELECT id FROM projectChanges WHERE code='PC-R2')");
exec("DELETE FROM projectChanges WHERE code='PC-R2'");
const pc = exec(
  `INSERT INTO projectChanges (projectId, code, status, applicant, reason, impact, notifiers, createdAt)
   VALUES (4, 'PC-R2', 'reviewing', '陈晨', '历史项目变更迁移复测', '', '[]', ?)`,
  now
);
exec(
  `INSERT INTO projectChangeNodes (changeId, roleKey, roleLabel, sequence, nodeType, reviewers, decision, reviewer, note, createdAt, decidedAt)
   VALUES (?, 'owner', '项目负责人', 1, 'approval', '["林一"]', 'pending', NULL, '', ?, NULL)`,
  Number(pc.lastInsertRowid), now
);

// 4) 历史任务验收（任务 18，验收人林一）
exec("DELETE FROM taskAcceptances WHERE taskId=18");
exec(
  `INSERT INTO taskAcceptances (taskId, applicant, result, reason, reviewer, appliedAt, evidence)
   VALUES (18, '周扬', 'pending', '历史验收迁移复测', '林一', ?, '[]')`,
  now
);

console.log(JSON.stringify({
  reviewNodes: d.prepare('SELECT COUNT(*) c FROM requirementReviewNodes WHERE requirementId=2').get().c,
  requirementChanges: d.prepare("SELECT COUNT(*) c FROM requirementChanges WHERE code='RC-R2'").get().c,
  projectChanges: d.prepare("SELECT COUNT(*) c FROM projectChanges WHERE code='PC-R2'").get().c,
  acceptances: d.prepare('SELECT COUNT(*) c FROM taskAcceptances WHERE taskId=18').get().c
}));
d.close();

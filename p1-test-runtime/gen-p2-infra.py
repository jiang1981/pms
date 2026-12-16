import json

out = [
  {
    "id": "AE-20",
    "area": "审批引擎",
    "title": "超时自动提醒",
    "steps": ["data10-timeout 副本启动扫描", "节点 dueAt 置过去", "核对 remindCount/审计/通知"],
    "expected": "remindCount+1，approval.remind 审计，超时通知",
    "actual": "节点40 remindCount=1，dueAt=2026-12-17T09:46:37.672Z；systemAuditLogs approval.remind=1；notifications approval_remind 1 条（收件人罗川）",
    "status": "PASS",
    "note": "P2 构建 data10-timeout"
  },
  {
    "id": "AE-21",
    "area": "审批引擎",
    "title": "超时升级",
    "steps": ["节点 remindCount=3 且 dueAt 过去", "启动扫描", "核对 escalatedAt 与通知"],
    "expected": "escalatedAt 写入，通知负责人+发起人",
    "actual": "节点38 remindCount=3，escalatedAt=2026-12-16T09:46:37.666Z；approval_escalated 通知 2 条（邵宁、林一）",
    "status": "PASS",
    "note": "P2 构建 data10-timeout"
  },
  {
    "id": "MIG-01",
    "area": "迁移",
    "title": "迁移重复启动幂等",
    "steps": ["data10 副本连续启动两次", "比对 13 张关键表行数"],
    "expected": "行数完全一致",
    "actual": "一致=true；{\"systemUsers\":23,\"systemRoles\":13,\"menus\":25,\"projects\":4,\"tasks\":28,\"dailyReports\":0,\"requirements\":19,\"approvalInstances\":17,\"approvalNodes\":54,\"approvalFlowSteps\":15,\"projectMembers\":4,\"departments\":2,\"schemaMeta\":14}",
    "status": "PASS",
    "note": "part3-p2.log COUNTS_IDENTICAL=YES"
  },
  {
    "id": "MIG-02",
    "area": "迁移",
    "title": "迁移前备份可打开",
    "steps": ["打开 pms-pre-p0 备份", "PRAGMA integrity_check", "统计表数"],
    "expected": "ok 且表数>0",
    "actual": "integrity=ok；tables=53（pms-pre-p0-2026-12-16T09-42-31-717Z.db）",
    "status": "PASS",
    "note": ""
  },
  {
    "id": "SY-40",
    "area": "兼容",
    "title": "回滚开关（legacy 引擎）",
    "steps": ["PMS_APPROVAL_ENGINE=legacy 启动", "访问 7 个旧入口"],
    "expected": "全部 200，无 500",
    "actual": "login=200；system/flows=200；requirements/review-config=200；projects/change-config=200；software/review-config=200；session=200；approvals=200；health=200",
    "status": "PASS",
    "note": "part3-p2.log"
  },
  {
    "id": "AE-33",
    "area": "兼容",
    "title": "回滚开关启动与旧 URL",
    "steps": ["同 SY-40"],
    "expected": "旧入口可用，无 500",
    "actual": "同 SY-40：全部 200，无 ERR_INVALID_ARG_TYPE",
    "status": "PASS",
    "note": ""
  }
]
with open('/workspace/pms-28ibeemc/p1-test-runtime/results-p2-infra.json', 'w') as f:
    json.dump(out, f, ensure_ascii=False, indent=2)
print(len(out))

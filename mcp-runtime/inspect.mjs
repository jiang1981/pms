import { DatabaseSync } from 'node:sqlite';
const d = new DatabaseSync('/workspace/pms-28ibeemc/mcp-runtime/data/pms.db', { readOnly: true });
const q = (s, ...a) => d.prepare(s).all(...a);
console.log('notif', q("SELECT id,kind,title,recipient FROM notifications WHERE title LIKE '%令牌写入%' ORDER BY id DESC LIMIT 5"));
console.log('acc', q('SELECT id,taskId,applicant,result FROM taskAcceptances ORDER BY id DESC LIMIT 3'));
console.log('tasks', q("SELECT id,title,remainingHours,status FROM tasks WHERE title LIKE 'MCPX%'"));
console.log('issue', q("SELECT id,title,status,owner,verifier,reporter FROM issues WHERE title LIKE 'MCPX%' ORDER BY id"));

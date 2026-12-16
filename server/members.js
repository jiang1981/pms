import { db } from './db.js';

/**
 * 统一成员目录 / 成员校验器（R-B1 / R-S5）：
 * 读接口 `/api/members` 与写接口（快速创建、详细创建、批量、任务责任人）共用同一份查询，
 * 保证"列得出就选得中"，并统一排除停用账号与服务账号。
 */
const ACTIVE_MEMBER_SELECT = `
  SELECT u.id, u.name, u.employeeId, u.email, u.departmentId, d.name AS departmentName,
         r.key AS roleKey, r.label AS roleLabel
  FROM systemUsers u
  JOIN systemRoles r ON r.id = u.roleId
  LEFT JOIN departments d ON d.id = u.departmentId
  WHERE u.status = 'active' AND COALESCE(u.isService, 0) = 0`;

export function listActiveMembers() {
  return db.prepare(`${ACTIVE_MEMBER_SELECT} ORDER BY u.departmentId, u.id`).all();
}

export function findActiveMember(name) {
  const value = String(name || '').trim();
  if (!value) return null;
  return db.prepare(`${ACTIVE_MEMBER_SELECT} AND u.name = ?`).get(value) || null;
}

export function isActiveMember(name) {
  return Boolean(findActiveMember(name));
}

/** 成员主部门；不存在或未分配时返回 null */
export function activeMemberDepartmentId(name) {
  const member = findActiveMember(name);
  return member ? member.departmentId ?? null : null;
}

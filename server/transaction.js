import { db } from './db.js';

/**
 * P2 写路径统一事务：业务行 + 审计 + 事件 + version 同一事务，
 * 任一写入失败整体回滚，避免「500 但数据已落库」。
 * 仅用于最外层写入口；已在事务内调用会直接抛错，便于尽早发现嵌套。
 */
export function inTransaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 回滚失败保留原始错误 */
    }
    throw error;
  }
}

import { useSyncExternalStore } from 'react';
import { api } from './api';
import { setMemberDirectory } from './constants';
import type { MemberDirectoryRow } from './types';

/**
 * 成员目录（R-B2）：可订阅的单一数据源。
 * - 业务页在 `authenticated` 之前完成加载，选择器从本 store 派生，不再对种子数组做快照；
 * - 区分 idle / loading / ready / error，空目录与失败都显式暴露，不回退种子；
 * - 同时把结果写回 `MEMBERS`，兼容仍按姓名取角色/头像的旧组件。
 */
export type MemberDirectoryStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface MemberDirectoryState {
  status: MemberDirectoryStatus;
  members: MemberDirectoryRow[];
  error: string;
}

let state: MemberDirectoryState = { status: 'idle', members: [], error: '' };
const listeners = new Set<() => void>();

function publish(next: MemberDirectoryState): void {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getMemberDirectory(): MemberDirectoryState {
  return state;
}

export function useMemberDirectory(): MemberDirectoryState {
  return useSyncExternalStore(subscribe, getMemberDirectory, getMemberDirectory);
}

export function resetMemberDirectory(): void {
  publish({ status: 'idle', members: [], error: '' });
}

export async function loadMemberDirectory(): Promise<MemberDirectoryState> {
  if (state.status === 'loading') return state;
  publish({ ...state, status: 'loading', error: '' });
  try {
    const data = await api.getMembers();
    const members = Array.isArray(data?.members) ? (data.members as MemberDirectoryRow[]) : [];
    if (members.length) setMemberDirectory(members);
    publish({ status: 'ready', members, error: '' });
    return state;
  } catch (error) {
    const message = error instanceof Error ? error.message : '成员目录加载失败';
    publish({ status: 'error', members: [], error: message });
    return state;
  }
}

/** 本部门优先：非 all 档位只保留本部门成员；未分配部门的成员仅全局档位可见 */
export function membersForScope(
  members: MemberDirectoryRow[],
  actor: { dataScope?: string; departmentId?: number | null } | null
): MemberDirectoryRow[] {
  if (!actor || actor.dataScope === 'all' || !actor.departmentId) return members;
  return members.filter((member) => member.departmentId === actor.departmentId);
}

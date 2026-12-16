/**
 * P2e：项目详情四页签与旧深链重定向（契约 §6.1）。
 * - 唯一来源：`?tab=overview|tasks|delivery|activity`；
 * - 旧 `?tab=documents|journey|daily|changes` 永久重定向并保留筛选参数；
 * - 未知 tab 回落到概览，不报错。
 *
 * 该模块保持纯函数、无 React 依赖，便于 Node 测试直接导入断言。
 */

export type DetailTab = 'overview' | 'tasks' | 'delivery' | 'activity';

export const DETAIL_TABS: DetailTab[] = ['overview', 'tasks', 'delivery', 'activity'];

const LEGACY_TABS: Record<string, { tab: DetailTab; patch: Record<string, string> }> = {
  documents: { tab: 'delivery', patch: { section: 'documents' } },
  journey: { tab: 'activity', patch: {} },
  daily: { tab: 'activity', patch: { view: 'daily' } },
  changes: { tab: 'activity', patch: { types: 'change' } }
};

export interface DetailTabResolution {
  tab: DetailTab;
  /** 需要 replace 的规范化参数；null 表示当前 URL 已是规范形态 */
  canonical: URLSearchParams | null;
}

export function resolveDetailTab(params: URLSearchParams): DetailTabResolution {
  const requested = String(params.get('tab') || '').trim();
  const copy = () => new URLSearchParams(params.toString());

  const legacy = LEGACY_TABS[requested];
  if (legacy) {
    const canonical = copy();
    canonical.set('tab', legacy.tab);
    for (const [key, value] of Object.entries(legacy.patch)) {
      if (!canonical.get(key)) canonical.set(key, value);
    }
    return { tab: legacy.tab, canonical };
  }

  if (requested && !DETAIL_TABS.includes(requested as DetailTab)) {
    const canonical = copy();
    canonical.delete('tab');
    return { tab: 'overview', canonical };
  }

  const tab = (requested || 'overview') as DetailTab;
  if (tab === 'overview') {
    if (!requested) return { tab, canonical: null };
    const canonical = copy();
    canonical.delete('tab');
    return { tab, canonical };
  }
  return { tab, canonical: null };
}

/** 旧 URL 字符串到规范 URL 字符串（测试与文档示例复用） */
export function canonicalDetailQuery(search: string): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const { canonical } = resolveDetailTab(params);
  if (!canonical) return search;
  const text = canonical.toString();
  return text ? `?${text}` : '';
}

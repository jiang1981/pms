/**
 * 证据链接识别：只做类型归类，不请求外部平台、不校验链接有效性。
 * 返回值用于日报/验收页面展示 badge，边界在页面标注「仅按链接特征识别」。
 */

const RULES = [
  {
    kind: 'commit',
    label: '代码提交',
    test: (host, path) =>
      /(^|\.)(github\.com|gitlab\.com|gitee\.com|bitbucket\.org)$/.test(host) &&
      /\/(commit|commits|-{1}\/commit)\//.test(path)
  },
  {
    kind: 'doc',
    label: '文档',
    test: (host, path) =>
      (/feishu\.cn|larksuite\.com/.test(host) && /\/(docx|wiki|sheets|slides|base)\//.test(path)) ||
      /confluence\.atlassian\.net/.test(host) ||
      /notion\.(so|site)/.test(host) ||
      /yuque\.com/.test(host)
  },
  {
    kind: 'design',
    label: '设计稿',
    test: (host) => /figma\.com|axure\.com|mastergo\.com|zeplin\.io|sketch\.com/.test(host)
  },
  {
    kind: 'issue',
    label: '缺陷/任务',
    test: (host, path) =>
      /jira\./.test(host) ||
      /zentao/.test(host) ||
      (/(^|\.)(github\.com|gitlab\.com)$/.test(host) && /\/(issues|merge_requests)\//.test(path))
  },
  {
    kind: 'test',
    label: '测试记录',
    test: (host, path) => /testrail|testlink|xray/.test(host) || /\/test(s)?\//.test(path)
  }
];

function providerOf(host) {
  if (/github/.test(host)) return 'GitHub';
  if (/gitlab/.test(host)) return 'GitLab';
  if (/gitee/.test(host)) return 'Gitee';
  if (/bitbucket/.test(host)) return 'Bitbucket';
  if (/feishu|larksuite/.test(host)) return '飞书';
  if (/confluence/.test(host)) return 'Confluence';
  if (/notion/.test(host)) return 'Notion';
  if (/yuque/.test(host)) return '语雀';
  if (/figma/.test(host)) return 'Figma';
  if (/axure/.test(host)) return 'Axure';
  if (/mastergo/.test(host)) return 'MasterGo';
  if (/jira/.test(host)) return 'Jira';
  if (/zentao/.test(host)) return '禅道';
  if (/testrail/.test(host)) return 'TestRail';
  return host.replace(/^www\./, '');
}

export function classifyEvidence(url, type = '') {
  const raw = String(url || '').trim();
  if (!raw) {
    return {
      kind: type === 'attachment' ? 'attachment' : 'other',
      label: type === 'attachment' ? '附件' : '未填写链接',
      provider: '',
      note: '空链接'
    };
  }
  if (!/^https?:\/\//i.test(raw)) {
    return { kind: 'attachment', label: '本地附件', provider: '本地上传', note: '非 http(s) 链接按附件处理' };
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { kind: 'other', label: '其它链接', provider: '', note: '链接格式无法解析' };
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname || '/';
  for (const rule of RULES) {
    if (rule.test(host, path)) {
      return { kind: rule.kind, label: rule.label, provider: providerOf(host), note: '按链接特征识别，未拉取外部平台' };
    }
  }
  return { kind: 'other', label: '其它链接', provider: providerOf(host), note: '未匹配到已知代码/文档/设计平台' };
}

export function classifyRow(row) {
  if (!row) return row;
  return { ...row, classification: classifyEvidence(row.url, row.type) };
}

export function classifyRows(rows) {
  return (rows || []).map(classifyRow);
}

export const EVIDENCE_KINDS = {
  commit: { label: '代码提交', tone: 'info' },
  doc: { label: '文档', tone: 'success' },
  design: { label: '设计稿', tone: 'warning' },
  issue: { label: '缺陷/任务', tone: 'danger' },
  test: { label: '测试记录', tone: 'neutral' },
  attachment: { label: '附件', tone: 'neutral' },
  other: { label: '其它', tone: 'neutral' }
};

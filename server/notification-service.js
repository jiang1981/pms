import { configValue, notify } from './db.js';

/** 站内已接通；IM 走可配置 webhook，邮件与信鸿通道仍登记为待接入 */
function imConfigured() {
  const url = String(configValue('imWebhookUrl', '') || '').trim();
  return /^https?:\/\//i.test(url);
}

const imChannel = {
  key: 'im',
  label: 'IM 通知',
  get ready() {
    return imConfigured();
  }
};

export const NOTIFY_CHANNELS = [
  { key: 'inbox', label: '站内通知', ready: true },
  { key: 'email', label: '邮件通知', ready: false },
  { key: 'xinhong', label: '信鸿通知', ready: false },
  imChannel
];

let lastImDelivery = null;

export function resolveChannels(input) {
  const wanted = Array.isArray(input) ? input.map((item) => String(item)) : [];
  const picked = NOTIFY_CHANNELS.filter((channel) => wanted.includes(channel.key));
  return picked.length ? picked : [NOTIFY_CHANNELS[0]];
}

function imPayload({ title = '', body = '', link = '', kind = '' }) {
  const text = [title, body, link ? `链接：${link}` : ''].filter(Boolean).join('\n');
  const type = String(configValue('imWebhookType', 'generic') || 'generic');
  if (type === 'feishu') return { msg_type: 'text', content: { text } };
  if (type === 'wecom') return { msgtype: 'text', text: { content: text } };
  return { title, text, kind, link };
}

/** 异步投递，不阻塞站内通知；失败只记录状态，不影响主流程 */
function sendIm(payload) {
  const url = String(configValue('imWebhookUrl', '') || '').trim();
  if (!/^https?:\/\//i.test(url)) return;
  const timeout = Number(configValue('imTimeoutMs', 3000)) || 3000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  lastImDelivery = { at: new Date().toISOString(), ok: false, status: 0, error: '', kind: payload.kind || '' };
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(imPayload(payload)),
    signal: controller.signal
  })
    .then((response) => {
      lastImDelivery = {
        at: new Date().toISOString(),
        ok: response.ok,
        status: response.status,
        error: response.ok ? '' : `HTTP ${response.status}`,
        kind: payload.kind || ''
      };
    })
    .catch((error) => {
      lastImDelivery = {
        at: new Date().toISOString(),
        ok: false,
        status: 0,
        error: error?.name === 'AbortError' ? '投递超时' : String(error?.message || error),
        kind: payload.kind || ''
      };
    })
    .finally(() => clearTimeout(timer));
}

/**
 * 一次投递可勾选多个通道：站内直接落库，IM 走 webhook，
 * 未接通的通道只回执「待接入」，不产生数据。
 */
export function dispatchNotification({ recipients = [], channels = ['inbox'], ...payload }) {
  const targets = Array.from(new Set(recipients.filter(Boolean)));
  return resolveChannels(channels).map((channel) => {
    if (channel.key === 'im') {
      if (!channel.ready) {
        return { key: channel.key, label: channel.label, ready: false, delivered: 0, queued: targets.length };
      }
      sendIm({ title: payload.title, body: payload.body, link: payload.link, kind: payload.kind });
      return { key: channel.key, label: channel.label, ready: true, delivered: targets.length, queued: 0, note: '已提交 IM 投递' };
    }
    if (!channel.ready) {
      return { key: channel.key, label: channel.label, ready: false, delivered: 0, queued: targets.length };
    }
    let delivered = 0;
    for (const recipient of targets) {
      if (recipient === payload.sender) continue;
      notify({ ...payload, recipient });
      delivered += 1;
    }
    return { key: channel.key, label: channel.label, ready: true, delivered, queued: 0 };
  });
}

export function channelSummary(results) {
  const delivered = results.filter((item) => item.ready);
  const pending = results.filter((item) => !item.ready);
  const names = delivered.reduce((total, item) => total + item.delivered, 0);
  return {
    delivered: names,
    pendingChannels: pending.map((item) => item.label),
    note: pending.length ? `${pending.map((item) => item.label).join('、')}通道待接入` : ''
  };
}

export function imStatus() {
  return {
    key: 'im',
    label: 'IM 通知',
    configured: imConfigured(),
    type: String(configValue('imWebhookType', 'generic') || 'generic'),
    timeoutMs: Number(configValue('imTimeoutMs', 3000)) || 3000,
    lastDelivery: lastImDelivery
  };
}

export function channelStatus() {
  return {
    channels: NOTIFY_CHANNELS.map((channel) => ({ key: channel.key, label: channel.label, ready: channel.ready })),
    im: imStatus()
  };
}

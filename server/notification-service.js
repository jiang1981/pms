import { notify } from './db.js';

/** 站内已接通；邮件与信鸿通道先登记在注册表里，接入后补 deliver 实现，调用方无需改动 */
export const NOTIFY_CHANNELS = [
  { key: 'inbox', label: '站内通知', ready: true },
  { key: 'email', label: '邮件通知', ready: false },
  { key: 'xinhong', label: '信鸿通知', ready: false }
];

export function resolveChannels(input) {
  const wanted = Array.isArray(input) ? input.map((item) => String(item)) : [];
  const picked = NOTIFY_CHANNELS.filter((channel) => wanted.includes(channel.key));
  return picked.length ? picked : [NOTIFY_CHANNELS[0]];
}

/** 一次投递可勾选多个通道：站内直接落库，未接通的通道只回执「待接入」，不产生数据 */
export function dispatchNotification({ recipients = [], channels = ['inbox'], ...payload }) {
  const targets = Array.from(new Set(recipients.filter(Boolean)));
  return resolveChannels(channels).map((channel) => {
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

import crypto from 'node:crypto';
import { configValue, db, notify } from './db.js';
import { emitActivity } from './audit-write.js';

/** 站内已接通；IM 走可配置 webhook，邮件与信鸿通道仍登记为待接入 */
function imConfigured() {
  const url = String(configValue('imWebhookUrl', '') || '').trim();
  return /^https?:\/\//i.test(url);
}

/** 外发通道重试节奏（P1.5 收尾）：1、5、15、20 分钟后进入死信（共 4 次重试） */
const OUTBOX_BACKOFF_MINUTES = [1, 5, 15, 20];

function nowIso() {
  return new Date().toISOString();
}

function listOf(value) {
  if (Array.isArray(value)) return value.map((item) => String(item || '').trim()).filter(Boolean);
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map((item) => String(item || '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function objectOf(value) {
  if (value && typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function kindGroupOf(kind) {
  const value = String(kind || '');
  if (value.startsWith('approval_')) return 'approval';
  if (value.startsWith('project_')) return 'project';
  if (value.startsWith('issue_')) return 'issue';
  if (value.startsWith('daily_report_') || value.startsWith('daily_')) return 'daily';
  if (value.startsWith('system_') || value.startsWith('token_')) return 'system';
  return '';
}

function preferenceOf(recipient, kind) {
  const group = kindGroupOf(kind);
  if (!group) return null;
  const user = db.prepare('SELECT id FROM systemUsers WHERE name = ?').get(String(recipient || ''));
  if (!user) return null;
  return (
    db
      .prepare('SELECT * FROM notificationPreferences WHERE userId = ? AND kind = ?')
      .get(Number(user.id), group) || null
  );
}

function minutesOf(value) {
  const matched = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || ''));
  if (!matched) return null;
  return Number(matched[1]) * 60 + Number(matched[2]);
}

function withinQuietHours(pref, now = new Date()) {
  if (!pref?.quietHoursStart || !pref?.quietHoursEnd) return false;
  const start = minutesOf(pref.quietHoursStart);
  const end = minutesOf(pref.quietHoursEnd);
  if (start === null || end === null || start === end) return false;
  const current = now.getHours() * 60 + now.getMinutes();
  return start < end ? current >= start && current < end : current >= start || current < end;
}

function enqueueOutbox({ channel, recipient, templateKey, payload, lastError = '' }) {
  const stamp = nowIso();
  const nextRetryAt = new Date(Date.now() + OUTBOX_BACKOFF_MINUTES[0] * 60 * 1000).toISOString();
  const result = db
    .prepare(
      `INSERT INTO notificationOutbox (channel, recipient, templateKey, payload, status, attempts, lastError, nextRetryAt, createdAt)
       VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?)`
    )
    .run(channel, recipient, templateKey || '', JSON.stringify(payload || {}), lastError, nextRetryAt, stamp);
  return Number(result.lastInsertRowid);
}

function updateOutbox(id, { status, attempts, lastError, nextRetryAt = null, sentAt = null }) {
  db.prepare(
    'UPDATE notificationOutbox SET status = ?, attempts = ?, lastError = ?, nextRetryAt = ?, sentAt = ? WHERE id = ?'
  ).run(status, Number(attempts) || 0, lastError || '', nextRetryAt, sentAt, Number(id));
}

function markDeadLetter(row, reason) {
  updateOutbox(row.id, {
    status: 'dead',
    attempts: Number(row.attempts || 0),
    lastError: reason
  });
  try {
    emitActivity({
      scopeType: 'notification',
      scopeId: `notification:${row.id}`,
      type: 'notification.dead_letter',
      actor: 'system',
      actorType: 'system',
      payload: {
        outboxId: row.id,
        channel: row.channel,
        recipient: row.recipient,
        templateKey: row.templateKey,
        attempts: Number(row.attempts || 0),
        reason
      }
    });
  } catch {
    /* 事件写入失败不影响死信落库 */
  }
  // P1.5 收尾：死信同时站内通知管理员，避免静默丢失
  try {
    const admins = db
      .prepare(
        `SELECT u.name FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
         WHERE u.status = 'active' AND (r.key = 'admin' OR r.permissions LIKE '%system:audit%')`
      )
      .all()
      .map((row) => row.name);
    for (const name of admins) {
      notify({
        kind: 'system_notification_dead_letter',
        title: `通知投递失败（死信）：${row.templateKey || row.channel}`,
        body: `收件人 ${row.recipient || '—'}，重试 ${Number(row.attempts || 0)} 次仍失败：${reason}`,
        recipient: name,
        sender: '系统',
        link: '/notifications'
      });
    }
  } catch {
    /* 管理员通知失败不阻断死信落库 */
  }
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

function imPayload({ title = '', body = '', link = '', kind = '', extra = null }) {
  const text = [title, body, link ? `链接：${link}` : ''].filter(Boolean).join('\n');
  const type = String(configValue('imWebhookType', 'generic') || 'generic');
  if (type === 'feishu') return { msg_type: 'text', content: { text } };
  if (type === 'wecom') return { msgtype: 'text', text: { content: text } };
  const base = { title, text, kind, link };
  // P1.5：Issue 事件按契约附带 app/event/issue（id、code、severity、status、url）
  if (extra && typeof extra === 'object' && !Array.isArray(extra)) return { ...base, ...extra, text };
  return base;
}

/** 异步投递，不阻塞站内通知；失败只记录状态，不影响主流程 */
function sendIm(payload, onResult = null) {
  const url = String(configValue('imWebhookUrl', '') || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    onResult?.(false, 'IM 通道未配置（待接入）');
    return;
  }
  const timeout = Number(configValue('imTimeoutMs', 3000)) || 3000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const body = JSON.stringify(imPayload(payload));
  const headers = { 'Content-Type': 'application/json' };
  // 契约 §6.2：可选 HMAC 签名，供接收端校验来源
  const secret = String(configValue('imWebhookSecret', '') || '');
  if (secret) {
    headers['X-PMS-Signature'] = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  }
  lastImDelivery = { at: new Date().toISOString(), ok: false, status: 0, error: '', kind: payload.kind || '' };
  fetch(url, {
    method: 'POST',
    headers,
    body,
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
      onResult?.(response.ok, response.ok ? '' : `HTTP ${response.status}`);
    })
    .catch((error) => {
      const message = error?.name === 'AbortError' ? '投递超时' : String(error?.message || error);
      lastImDelivery = {
        at: new Date().toISOString(),
        ok: false,
        status: 0,
        error: message,
        kind: payload.kind || ''
      };
      onResult?.(false, message);
    })
    .finally(() => clearTimeout(timer));
}

function deliverImRow(rowId, payload) {
  sendIm(payload, (ok, error) => {
    try {
      const row = db
        .prepare('SELECT attempts, recipient, templateKey, channel FROM notificationOutbox WHERE id = ?')
        .get(Number(rowId));
      if (!row) return;
      const attempts = Number(row.attempts || 0) + 1;
      if (ok) {
        updateOutbox(rowId, { status: 'sent', attempts, lastError: '', sentAt: nowIso() });
        return;
      }
      if (attempts >= OUTBOX_BACKOFF_MINUTES.length) {
        // N7：死信事件显式带收件人与模板，不再被通知正文覆盖
        markDeadLetter(
          {
            id: rowId,
            attempts,
            channel: row.channel || 'im',
            recipient: row.recipient || '',
            templateKey: row.templateKey || ''
          },
          error
        );
        return;
      }
      updateOutbox(rowId, {
        status: 'failed',
        attempts,
        lastError: error,
        nextRetryAt: new Date(Date.now() + OUTBOX_BACKOFF_MINUTES[attempts] * 60 * 1000).toISOString()
      });
    } catch {
      /* 异步回写失败只影响发件箱状态，不影响主流程 */
    }
  });
}

/**
 * 一次投递可勾选多个通道：站内直接落库；IM/邮件/信鸿统一写发件箱（I4）。
 * N1：只有已接通的通道才入队；未接通通道只计数为 waiting，不产生 pending 行，
 * 因此默认部署（IM 未配置）不会把审批通知堆成死信。
 */
export function dispatchNotification({ recipients = [], channels = ['inbox'], ...payload }) {
  const targets = Array.from(new Set(recipients.filter(Boolean)));
  return resolveChannels(channels).map((channel) => {
    if (channel.key === 'inbox') {
      let delivered = 0;
      for (const recipient of targets) {
        if (recipient === payload.sender) continue;
        notify({ ...payload, recipient });
        delivered += 1;
      }
      return { key: channel.key, label: channel.label, ready: true, delivered, queued: 0, waiting: 0 };
    }
    let delivered = 0;
    let queued = 0;
    let skipped = 0;
    let waiting = 0;
    for (const recipient of targets) {
      if (recipient === payload.sender) continue;
      const pref = preferenceOf(recipient, payload.kind);
      if (pref) {
        const wanted = listOf(pref.channels);
        if (Number(pref.enabled) === 0 || (wanted.length && !wanted.includes(channel.key))) {
          skipped += 1;
          continue;
        }
      }
      // N1：通道未接通（IM 未配置 / 邮件与信鸿待接入）时不入队
      if (!channel.ready) {
        waiting += 1;
        continue;
      }
      const quiet = withinQuietHours(pref);
      const id = enqueueOutbox({
        channel: channel.key,
        recipient,
        templateKey: payload.kind || '',
        payload: {
          title: payload.title || '',
          body: payload.body || '',
          link: payload.link || '',
          extra: payload.extra || null
        }
      });
      queued += 1;
      if (channel.key === 'im' && !quiet) deliverImRow(id, payload);
    }
    if (channel.key === 'im' && channel.ready) {
      return {
        key: channel.key,
        label: channel.label,
        ready: true,
        delivered: queued,
        queued: 0,
        waiting,
        skipped,
        note: '已提交 IM 投递'
      };
    }
    return {
      key: channel.key,
      label: channel.label,
      ready: channel.ready,
      delivered,
      queued,
      waiting,
      skipped,
      note: channel.ready ? '已提交 IM 投递' : `${channel.label}通道待接入，未入队`
    };
  });
}

/**
 * 发件箱扫描（I4）：到期的 pending/failed 行按 1/5/15/20 分钟重试（共 4 次），
 * 第 4 次仍不可投递则置 dead，写 notification.dead_letter 事件并通知管理员。
 * N1：未接通通道的存量行改为 waiting_channel（不计 attempts、不进死信）；
 * 通道接通后一次性回填为 pending 并立即投递。
 */
export function scanNotificationOutbox(now = new Date()) {
  const stamp = now.toISOString();
  let promoted = 0;
  const parkedRows = db
    .prepare("SELECT * FROM notificationOutbox WHERE status = 'waiting_channel' ORDER BY id LIMIT 200")
    .all();
  for (const row of parkedRows) {
    const channel = NOTIFY_CHANNELS.find((item) => item.key === row.channel);
    if (!channel?.ready) continue;
    updateOutbox(row.id, { status: 'pending', attempts: Number(row.attempts || 0), lastError: '', nextRetryAt: stamp });
    promoted += 1;
  }

  const rows = db
    .prepare(
      `SELECT * FROM notificationOutbox
       WHERE status IN ('pending','failed') AND (nextRetryAt IS NULL OR nextRetryAt <= ?)
       ORDER BY id LIMIT 50`
    )
    .all(stamp);
  let retried = 0;
  let dead = 0;
  let dispatched = 0;
  let parked = 0;
  for (const row of rows) {
    const channel = NOTIFY_CHANNELS.find((item) => item.key === row.channel);
    if (!channel || !channel.ready) {
      updateOutbox(row.id, {
        status: 'waiting_channel',
        attempts: Number(row.attempts || 0),
        lastError: `${channel?.label || row.channel}通道待接入，暂停投递`
      });
      parked += 1;
      continue;
    }
    if (channel.key === 'im') {
      deliverImRow(row.id, objectOf(row.payload));
      dispatched += 1;
    }
  }
  return { scanned: rows.length, retried, dead, dispatched, parked, promoted };
}

let outboxTimer = null;
export function startNotificationOutboxScheduler() {
  const interval = Number(process.env.PMS_NOTIFY_SCAN_MS) || 60000;
  const run = () => {
    try {
      scanNotificationOutbox();
    } catch (error) {
      console.warn('[notify] 发件箱扫描失败：', error?.message || error);
    }
  };
  run();
  outboxTimer = setInterval(run, interval);
  outboxTimer.unref?.();
  return outboxTimer;
}

export function channelSummary(results) {
  const delivered = results.filter((item) => item.ready);
  const pending = results.filter((item) => !item.ready);
  const names = delivered.reduce((total, item) => total + item.delivered, 0);
  const waiting = results.reduce((total, item) => total + (Number(item.waiting) || 0), 0);
  return {
    delivered: names,
    waiting,
    pendingChannels: pending.map((item) => item.label),
    note: pending.length ? `${pending.map((item) => item.label).join('、')}通道待接入，未入队` : ''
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

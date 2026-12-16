import crypto from 'node:crypto';

/** scrypt 参数固定写入哈希串，后续调参不影响存量校验 */
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const SALT_BYTES = 32;

export function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const hash = crypto.scryptSync(String(password), salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored.startsWith('scrypt$')) return false;
  const parts = stored.split('$');
  if (parts.length !== 6) return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  try {
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p)
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** 常见弱口令表：命中直接拒绝，避免初始随机密码之外的人为弱口令 */
const WEAK_PASSWORDS = new Set([
  '12345678', '123456789', '1234567890', '1234567890a', 'password', 'password1', 'password123',
  'passw0rd', 'p@ssw0rd', 'qwerty123', 'qwertyuiop', 'abc12345', 'abcd1234', 'admin123',
  'admin1234', 'administrator', 'letmein123', 'welcome123', 'iloveyou1', 'monkey123',
  'dragon123', 'sunshine1', 'princess1', 'football1', 'baseball1', 'superman1',
  'a12345678', 'a123456789', '1qaz2wsx3edc', '1q2w3e4r5t', 'qazwsxedc1', 'zxcvbnm123',
  'asdfghjkl1', 'zaq12wsx', 'pms12345678', 'pmsadmin123', 'shixiang123', 'company123',
  'test123456', 'test12345678', 'guest12345', 'changeme123', 'welcome2024', 'welcome2025',
  'welcome2026', 'pass12345678', 'hello12345', 'manager123', 'system1234', 'service123',
  'temp12345678', 'initial123', 'default123', '1234abcd5678', 'aa12345678', 'qq12345678',
  'wx12345678', 'abc123456789', 'password2024', 'password2025', 'password2026', 'pms@123456'
]);

/**
 * 密码策略：长度 10–72、必须同时含字母与数字、不得等于用户名/姓名、不得命中弱口令表。
 * 返回中文错误说明；通过时返回 null。
 */
export function passwordPolicyError(password, { username = '', name = '' } = {}) {
  const value = String(password ?? '');
  if (value.length < 10) return '密码至少 10 位';
  if (value.length > 72) return '密码最多 72 位';
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) return '密码必须同时包含字母与数字';
  const lowered = value.toLowerCase();
  if (username && lowered === String(username).toLowerCase()) return '密码不能与登录名相同';
  if (name && value === String(name)) return '密码不能与姓名相同';
  if (WEAK_PASSWORDS.has(lowered)) return '密码过于常见，请更换更复杂的密码';
  return null;
}

/** 去掉易混淆字符的随机密码，保证同时含字母与数字 */
export function randomPassword(length = 16) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let value = '';
  while (value.length < length) {
    const bytes = crypto.randomBytes(length * 2);
    for (const byte of bytes) {
      if (byte >= 248) continue;
      value += alphabet[byte % alphabet.length];
      if (value.length >= length) break;
    }
  }
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) return `${value.slice(0, length - 2)}a9`;
  return value;
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

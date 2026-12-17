import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { httpError } from './validate.js';
import {
  absoluteArtifactPath,
  absoluteNasPath,
  artifactNasRoot,
  artifactsRoot,
  artifactsTmpDir
} from './p5-paths.js';

/**
 * 制品存储与流式上传（契约 §3.1/§3.3）：
 * - 自写 multipart 解析，不引入新依赖；文件边写临时文件边算 SHA-256；
 * - 单文件超限立即中止并清理临时文件；
 * - 完成后 rename 到 <softwareId>/<versionId>/<platform>/<sha256>.<ext>；
 * - 签名对原始字节验签（RSA 流式；Ed25519 受 Node API 限制需整文件，默认上限 256MB）。
 */

export const ARTIFACT_PLATFORMS = ['windows-x64', 'windows-x86', 'linux-x64', 'linux-arm64'];
export const ARTIFACT_TYPES = ['installer', 'zip', 'patch', 'manifest'];

const EXTENSION_WHITELIST = {
  installer: ['exe', 'msi', 'pkg', 'deb', 'rpm', 'appimage', 'bin'],
  zip: ['zip', '7z', 'tar', 'gz', 'tgz', 'rar'],
  patch: ['patch', 'diff', 'zip', '7z', 'exe', 'msi', 'bin'],
  manifest: ['json', 'txt', 'xml', 'yaml', 'yml']
};

const SIGNATURE_ALGOS = ['rsa-sha256', 'ed25519'];

const CRLF = Buffer.from('\r\n');
const HEADER_END = Buffer.from('\r\n\r\n');

export function isPlatform(value) {
  return ARTIFACT_PLATFORMS.includes(String(value || ''));
}

export function isArtifactType(value) {
  return ARTIFACT_TYPES.includes(String(value || ''));
}

/** 原始文件名只保留 basename，去掉控制字符与路径分隔符，防穿越 */
export function sanitizeFileName(name) {
  const base = String(name || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const cleaned = base.replace(/^\.+/, '').slice(0, 180);
  return cleaned || 'artifact';
}

export function extensionOf(fileName) {
  const match = /\.([A-Za-z0-9]{1,12})$/.exec(String(fileName || ''));
  return match ? match[1].toLowerCase() : '';
}

export function assertArtifactFileName(artifactType, fileName) {
  const extension = extensionOf(fileName);
  const allowed = EXTENSION_WHITELIST[artifactType] || [];
  if (!extension || !allowed.includes(extension)) {
    throw httpError(
      400,
      `制品类型 ${artifactType} 仅支持 ${allowed.join(' / ')} 格式`,
      { code: 'ARTIFACT_TYPE_INVALID' }
    );
  }
  return extension;
}

export function normalizeSha256(value) {
  const raw = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^sha256:/, '');
  return /^[a-f0-9]{64}$/.test(raw) ? raw : '';
}

function failMultipart(status, code, message) {
  return httpError(status, message, { code });
}

/**
 * 解析 multipart/form-data：只接受一个小文件 + 若干文本字段。
 * 返回 { fields, file: { tempPath, fileName, mimeType, sizeBytes, sha256 } }。
 */
export async function parseMultipartUpload(req, { maxFileBytes, maxFieldBytes = 64 * 1024 } = {}) {
  const contentType = String(req.headers['content-type'] || '');
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!/^multipart\/form-data/i.test(contentType) || !boundaryMatch) {
    throw failMultipart(400, 'ARTIFACT_TYPE_INVALID', '请使用 multipart/form-data 上传制品');
  }
  const boundary = (boundaryMatch[1] || boundaryMatch[2]).trim();
  if (!boundary) throw failMultipart(400, 'ARTIFACT_TYPE_INVALID', 'multipart boundary 缺失');
  const delimiter = Buffer.from(`\r\n--${boundary}`);
  const firstBoundary = Buffer.from(`--${boundary}`);

  const iterator = req[Symbol.asyncIterator]();
  let buffer = Buffer.alloc(0);
  let ended = false;
  const tmpDir = artifactsTmpDir();
  fs.mkdirSync(tmpDir, { recursive: true });

  const fill = async () => {
    const { value, done } = await iterator.next();
    if (done) {
      ended = true;
      return false;
    }
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    return true;
  };

  // 找到第一个 boundary（允许前导 preamble）
  let start = -1;
  while ((start = buffer.indexOf(firstBoundary)) === -1) {
    if (buffer.length > 1024 * 1024) {
      throw failMultipart(400, 'ARTIFACT_TYPE_INVALID', 'multipart 头部过长');
    }
    if (!(await fill())) throw failMultipart(400, 'ARTIFACT_TYPE_INVALID', 'multipart 内容不完整');
  }
  buffer = buffer.subarray(start + firstBoundary.length);

  const fields = {};
  let file = null;

  while (true) {
    if (buffer.length < 2 && !ended) await fill();
    if (buffer.length >= 2 && buffer[0] === 0x2d && buffer[1] === 0x2d) {
      // 结束 boundary：--boundary--
      break;
    }
    if (buffer.length < 2 && ended) break;
    if (buffer[0] !== 0x0d || buffer[1] !== 0x0a) {
      if (ended) break;
      await fill();
      continue;
    }
    buffer = buffer.subarray(2);

    let headerEnd = -1;
    while ((headerEnd = buffer.indexOf(HEADER_END)) === -1) {
      if (buffer.length > 64 * 1024) {
        throw failMultipart(400, 'ARTIFACT_TYPE_INVALID', 'multipart 分段头部过长');
      }
      if (!(await fill())) throw failMultipart(400, 'ARTIFACT_TYPE_INVALID', 'multipart 头部不完整');
    }
    const headerText = buffer.subarray(0, headerEnd).toString('utf8');
    buffer = buffer.subarray(headerEnd + HEADER_END.length);
    const headers = {};
    for (const line of headerText.split('\r\n')) {
      const index = line.indexOf(':');
      if (index <= 0) continue;
      headers[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim();
    }
    const disposition = headers['content-disposition'] || '';
    const nameMatch = /(?:^|;)\s*name="([^"]*)"/i.exec(disposition);
    const fileNameMatch = /(?:^|;)\s*filename="([^"]*)"/i.exec(disposition);
    const fieldName = nameMatch ? nameMatch[1] : '';
    const isFile = Boolean(fileNameMatch);

    if (!isFile) {
      let at = -1;
      while ((at = buffer.indexOf(delimiter)) === -1) {
        if (buffer.length > maxFieldBytes + delimiter.length) {
          throw failMultipart(400, 'ARTIFACT_TYPE_INVALID', `字段 ${fieldName} 过长`);
        }
        if (!(await fill())) throw failMultipart(400, 'ARTIFACT_TYPE_INVALID', 'multipart 字段不完整');
      }
      const value = buffer.subarray(0, at).toString('utf8');
      buffer = buffer.subarray(at + delimiter.length);
      if (fieldName) fields[fieldName] = value;
      continue;
    }

    if (file) {
      throw failMultipart(400, 'ARTIFACT_TYPE_INVALID', '一次只能上传一个制品文件');
    }
    const fileName = sanitizeFileName(fileNameMatch[1]);
    const tempPath = path.join(tmpDir, `${crypto.randomUUID()}.part`);
    const fd = fs.openSync(tempPath, 'w');
    const hash = crypto.createHash('sha256');
    let sizeBytes = 0;
    try {
      while (true) {
        const at = buffer.indexOf(delimiter);
        if (at !== -1) {
          const piece = buffer.subarray(0, at);
          if (piece.length) {
            fs.writeSync(fd, piece);
            hash.update(piece);
            sizeBytes += piece.length;
            if (sizeBytes > maxFileBytes) {
              throw failMultipart(413, 'ARTIFACT_TOO_LARGE', `制品超过单文件上限 ${maxFileBytes} 字节`);
            }
          }
          buffer = buffer.subarray(at + delimiter.length);
          break;
        }
        // 保留可能跨块的分隔符长度
        const keep = delimiter.length + 4;
        if (buffer.length > keep) {
          const piece = buffer.subarray(0, buffer.length - keep);
          fs.writeSync(fd, piece);
          hash.update(piece);
          sizeBytes += piece.length;
          buffer = buffer.subarray(buffer.length - keep);
          if (sizeBytes > maxFileBytes) {
            throw failMultipart(413, 'ARTIFACT_TOO_LARGE', `制品超过单文件上限 ${maxFileBytes} 字节`);
          }
        }
        if (!(await fill())) throw failMultipart(400, 'ARTIFACT_TYPE_INVALID', '上传中断，制品不完整');
      }
    } catch (error) {
      fs.closeSync(fd);
      fs.rmSync(tempPath, { force: true });
      throw error;
    }
    fs.closeSync(fd);
    file = {
      tempPath,
      fileName,
      mimeType: headers['content-type'] || 'application/octet-stream',
      sizeBytes,
      sha256: hash.digest('hex')
    };
  }

  if (!file) throw failMultipart(400, 'ARTIFACT_TYPE_INVALID', '缺少制品文件');
  return { fields, file };
}

/** 计算文件 SHA-256（校验接口用） */
export async function hashFile(filePath) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  return hash.digest('hex');
}

function readPublicKey(publicKeys, signerKeyId) {
  const raw = String(publicKeys || '').trim();
  let map = {};
  try {
    map = raw ? JSON.parse(raw) : {};
  } catch {
    map = {};
  }
  const key = map?.[signerKeyId];
  return typeof key === 'string' ? key.trim() : '';
}

/**
 * 对原始字节验签：rsa-sha256 流式；ed25519 受 Node API 限制读取整文件。
 * 返回 { ok, reason }，不抛错，由调用方决定错误码。
 */
export async function verifyArtifactSignature({ filePath, sizeBytes, signature, signatureAlgo, signerKeyId, publicKeys, ed25519MaxBytes }) {
  const sig = String(signature || '').trim();
  if (!sig) return { ok: false, reason: 'missing' };
  const algo = String(signatureAlgo || 'none');
  if (!SIGNATURE_ALGOS.includes(algo)) return { ok: false, reason: 'algo' };
  const publicKey = readPublicKey(publicKeys, signerKeyId);
  if (!publicKey) return { ok: false, reason: 'key' };
  let signatureBuffer;
  try {
    signatureBuffer = Buffer.from(sig, 'base64');
  } catch {
    return { ok: false, reason: 'format' };
  }
  if (!signatureBuffer.length) return { ok: false, reason: 'format' };
  try {
    if (algo === 'rsa-sha256') {
      const verifier = crypto.createVerify('RSA-SHA256');
      await new Promise((resolve, reject) => {
        const stream = fs.createReadStream(filePath);
        stream.on('data', (chunk) => verifier.update(chunk));
        stream.on('end', resolve);
        stream.on('error', reject);
      });
      return { ok: verifier.verify(publicKey, signatureBuffer), reason: 'verify' };
    }
    const limit = Number(ed25519MaxBytes) || 268435456;
    if (Number(sizeBytes) > limit) return { ok: false, reason: 'size' };
    const data = fs.readFileSync(filePath);
    return { ok: crypto.verify(null, data, publicKey, signatureBuffer), reason: 'verify' };
  } catch {
    return { ok: false, reason: 'verify' };
  }
}

/** 磁盘水位检查：超过阈值返回 true（默认 85%） */
export function diskWatermarkExceeded(percent) {
  const threshold = Math.min(99.9, Math.max(1, Number(percent) || 85));
  try {
    const stat = fs.statfsSync(artifactsRoot());
    const total = Number(stat.blocks) * Number(stat.bsize);
    const free = Number(stat.bavail) * Number(stat.bsize);
    if (!total) return false;
    return ((total - free) / total) * 100 >= threshold;
  } catch {
    return false;
  }
}

/** 临时文件 → 正式路径（同一根目录内 rename 原子落盘） */
export function commitTempFile(tempPath, relativePath) {
  const target = absoluteArtifactPath(relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.renameSync(tempPath, target);
  return target;
}

export function removeQuietly(filePath) {
  if (!filePath) return;
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    /* 清理失败不影响主流程 */
  }
}

export function diskUsageOf(relativePath) {
  try {
    return fs.statSync(absoluteArtifactPath(relativePath)).size;
  } catch {
    return 0;
  }
}

/** 本地制品镜像到 NAS；未配置 NAS 返回 skipped，失败返回 failed 不回滚本地 */
export function mirrorToNas(relativePath) {
  const root = artifactNasRoot();
  if (!root) return { status: 'skipped', nasPath: '' };
  try {
    const source = absoluteArtifactPath(relativePath);
    const target = absoluteNasPath(relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    return { status: 'done', nasPath: relativePath };
  } catch {
    return { status: 'failed', nasPath: '' };
  }
}

export function storedRelativePath({ softwareId, versionId, platform, sha256, extension }) {
  const ext = String(extension || '').replace(/[^a-z0-9]/gi, '').slice(0, 12) || 'bin';
  return path.posix.join(String(softwareId), String(versionId), String(platform), `${sha256}.${ext}`);
}

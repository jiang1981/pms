import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './db.js';

/**
 * P5 制品存储路径（契约 §3.1）：
 * - 默认 <data>/artifacts，PMS_ARTIFACT_DIR 可覆盖；
 * - 上传中文件放 .tmp，完成后原子 rename；
 * - NAS 目录可选，PMS_ARTIFACT_NAS_DIR 为空时只保留本地。
 */

export function artifactsRoot() {
  const configured = String(process.env.PMS_ARTIFACT_DIR || '').trim();
  return configured ? path.resolve(configured) : path.join(dataDir, 'artifacts');
}

export function artifactsTmpDir() {
  return path.join(artifactsRoot(), '.tmp');
}

export function artifactNasRoot() {
  const configured = String(process.env.PMS_ARTIFACT_NAS_DIR || '').trim();
  return configured ? path.resolve(configured) : '';
}

/** 相对路径规范化：禁止绝对路径与 .. 穿越（安全 §11.3） */
export function safeRelativePath(relativePath) {
  const normalized = path.posix.normalize(String(relativePath || '').replace(/\\/g, '/'));
  if (!normalized || normalized === '.' || normalized.startsWith('/') || normalized.includes('..')) {
    throw new Error(`非法制品路径：${relativePath}`);
  }
  return normalized;
}

export function absoluteArtifactPath(relativePath) {
  return path.join(artifactsRoot(), safeRelativePath(relativePath));
}

export function absoluteNasPath(relativePath) {
  const root = artifactNasRoot();
  if (!root) return '';
  return path.join(root, safeRelativePath(relativePath));
}

function sleepSync(ms) {
  if (!(ms > 0)) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 制品读取源解析：优先本地，其次 NAS；NAS 抖动时按 retries 重试。
 * 返回首个存在的路径；都不存在时回退本地路径，由调用方给出 404/巡检报告。
 */
export function resolveArtifactSource(relativePath, { retries = 2, delayMs = 150 } = {}) {
  const local = absoluteArtifactPath(relativePath);
  const nas = absoluteNasPath(relativePath);
  const candidates = nas ? [local, nas] : [local];
  for (const candidate of candidates) {
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch {
        /* NAS 暂时不可用，重试 */
      }
      if (attempt < retries) sleepSync(delayMs);
    }
  }
  return local;
}

